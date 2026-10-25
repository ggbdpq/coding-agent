"""轮内上下文治理（context 本质约束 1 / R1 / R3，WP2 移植 tcode core/governance.ts）：
清理旧工具输出 → 压缩 → 裁剪，三步按序兜底，任一步后降到阈值
（context_limit × 0.8）以下即停；每步都发规范事件并携带 at。

两个入口共享同一套策略（govern_once）：
- governance_middleware()：run_turn 每次 before_model（含强制总结）前执行；改写经
  state.replace_messages（统一校验 I1–I4 并 checkpoint），摘要走 state.call_model。
- govern_turn_start()：run_user_turn 在用户消息入列前执行（at='turn_start'）——治理中止
  时本轮输入不入列、不发 user 事件（锁定语义）；改写经 store.checkpoint + 原地替换。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from pcode.core.compact import (
    COMPACT_MIN_MESSAGES,
    SummaryMode,
    apply_compact,
    plan_compact,
    request_summary,
    tool_name_for,
)
from pcode.core.middleware import TurnMiddleware, TurnState
from pcode.core.trim import TRIM_PLACEHOLDER, estimate_tokens, trim_context
from pcode.kernel.types import ChatMessage, ChatOptions, Compact, ContextEdit, Trimmed, Usage


# 触发阈值：估算 > contextLimit × 0.8（严格大于，与轮前检查一致）
THRESHOLD = 0.8
# 清理时保留最近多少条工具输出不动
KEEP_RECENT_TOOLS = 3
# 同一轮最多压缩次数（含轮前那次，预算由 turn 在两个入口间共享）
MAX_COMPACT_PER_TURN = 2
# 清理占位前缀（幂等标记：已是清理占位的正文不再重复替换）
CLEAR_PLACEHOLDER_PREFIX = '[已清理：'


@dataclass
class CompactBudget:
    """压缩预算：轮内最多 MAX_COMPACT_PER_TURN 次（按尝试计，失败也消耗，防重试风暴）。"""

    left: int


def new_compact_budget() -> CompactBudget:
    return CompactBudget(left=MAX_COMPACT_PER_TURN)


def _est(messages: list[ChatMessage]) -> int:
    return estimate_tokens(list(messages))


def clear_old_tool_outputs(messages: list[ChatMessage]) -> dict[str, Any]:
    """步骤 1 清理：除最近 KEEP_RECENT_TOOLS 条外，tool 正文替换为占位；不动消息结构（I2/I4）。"""
    tool_indexes = [i for i, m in enumerate(messages) if m.get('role') == 'tool']
    candidates = tool_indexes[: max(0, len(tool_indexes) - KEEP_RECENT_TOOLS)]
    before = _est(messages)
    cleared = 0
    next_msgs = [dict(m) for m in messages]
    for i in candidates:
        m = next_msgs[i]
        body = m.get('content') or ''
        # 空内容无物可省（替换反而增加预算）；trim 占位与清理占位都已无正文，跳过保证幂等
        if not body or body == TRIM_PLACEHOLDER or body.startswith(CLEAR_PLACEHOLDER_PREFIX):
            continue
        name = tool_name_for(messages, i) or '工具输出'
        m['content'] = f'{CLEAR_PLACEHOLDER_PREFIX}{name} 输出 {len(body)} 字符，需要时重新读取]'
        cleared += 1
    return {'next': next_msgs, 'cleared': cleared, 'saved_tokens': max(0, before - _est(next_msgs)) if cleared > 0 else 0}


@dataclass
class _GovernanceIO:
    """一次治理执行的输入输出：messages 为活引用（commit 后反映最新序列）。"""

    messages: list[ChatMessage]
    limit: int
    at: str
    # 本轮用户消息下标（I4 保护）；-1 = 轮前（用户尚未入列，无保护对象）
    protected_user_index: int
    call_model: Callable[[list[ChatMessage]], Any]
    # 统一改写入口：轮前 = checkpoint+原地替换；轮内 = state.replace_messages
    commit: Callable[[list[ChatMessage]], None]
    emit: Callable[[Any], None]
    compact_budget: CompactBudget
    # E2 消融：压缩转写模式（缺省视同 full）
    summary_mode: SummaryMode = 'full'


def _summary_mode_of(app: Any) -> SummaryMode:
    config = getattr(app, 'config', None)
    ablation = getattr(config, 'ablation', None) if config is not None else None
    return 'counts' if getattr(ablation, 'compact_summary', None) == 'counts' else 'full'


def govern_once(io: _GovernanceIO) -> None:
    """三步策略：清理 → 压缩（预算内，失败退裁剪、中止上抛）→ 裁剪；每步后 ≤80% 即停。"""
    # 1 清理旧工具输出（零成本优先，05 R1）
    clear = clear_old_tool_outputs(io.messages)
    if clear['cleared'] > 0:
        io.commit(clear['next'])
        io.emit(
            ContextEdit(
                strategy='clear_tool_outputs',
                cleared=clear['cleared'],
                saved_tokens=clear['saved_tokens'],
                at=io.at,
            )
        )
        if _est(io.messages) <= io.limit * THRESHOLD:
            return
    # 2 压缩：同轮预算内才尝试；转写为空（没有可压缩内容）时跳过
    plan = plan_compact(io.messages, io.protected_user_index, io.summary_mode)
    if io.compact_budget.left > 0 and len(io.messages) > COMPACT_MIN_MESSAGES and plan['transcript']:
        io.compact_budget.left -= 1
        try:
            before = _est(io.messages)
            summary = request_summary(io.call_model, plan['transcript'])
            io.commit(apply_compact(io.messages, plan, summary))
            io.emit(Compact(saved_tokens=max(0, before - _est(io.messages)), at=io.at))
            if _est(io.messages) <= io.limit * THRESHOLD:
                return
        except Exception as e:
            # 用户中止向上穿透（历史未动）；其余摘要失败退裁剪兜底
            if isinstance(e, KeyboardInterrupt):
                raise
    # 3 裁剪兜底：trim_context 的 limit 是 100% context_limit（spec context R3）
    candidate = [dict(m) for m in io.messages]
    cut = trim_context(candidate, io.limit)
    if cut.trimmed > 0:
        io.commit(candidate)
        io.emit(Trimmed(count=cut.trimmed, at=io.at))


def governance_middleware(
    options: dict[str, Any] | None = None,
) -> TurnMiddleware:
    """治理中间件（WP2）：挂进 run_turn 的 middleware 数组，在每次 provider.chat 前执行。

    - 第 0 次 before_model（state.model_calls == 0）记 at:'turn_start'，其余记 'model_call'；
      run_user_turn 已在用户消息入列前执行过轮前治理，故以 skip_turn_start 跳过第 0 次，
      直连 run_turn 的调用方（脚本/测试）不传该选项即可获得完整的轮前治理。
    - compact_budget 跨入口共享（turn 传入），保证"同一轮最多压缩 2 次"按全轮计。
    """
    options = options or {}
    compact_budget = options.get('compact_budget') or new_compact_budget()
    skip_turn_start = bool(options.get('skip_turn_start'))

    class _GovernanceMiddleware:
        name = 'governance'

        def before_model(self, state: TurnState) -> None:
            limit = getattr(getattr(state.app, 'config', None), 'context_limit', 0) if state.app else 0
            if not limit:
                return None
            if skip_turn_start and state.model_calls == 0:
                return None
            if _est(state.messages) <= limit * THRESHOLD:
                return None
            at = 'turn_start' if state.model_calls == 0 else 'model_call'
            govern_once(
                _GovernanceIO(
                    messages=state.messages,
                    limit=limit,
                    at=at,
                    protected_user_index=state.mark,
                    call_model=lambda msgs: state.call_model(msgs),
                    commit=state.replace_messages,
                    emit=state.emit,
                    compact_budget=compact_budget,
                    summary_mode=_summary_mode_of(state.app),
                )
            )
            return None

    return _GovernanceMiddleware()  # type: ignore[return-value]


def govern_turn_start(
    app: Any,
    *,
    emit: Callable[[Any], None],
    compact_budget: CompactBudget,
    signal: Any = None,
) -> None:
    """轮前治理（run_user_turn 专用，at:'turn_start'）：在用户消息入列前执行，保持既有锁定语义——
    治理中止/落盘失败时本轮输入不入列、不发 user 事件、不追加会话文件。"""
    limit = getattr(app.config, 'context_limit', 0)
    if not limit or _est(app.messages) <= limit * THRESHOLD:
        return

    def commit(next_msgs: list[ChatMessage]) -> None:
        # 快照落盘失败必须在改动内存前抛出（历史不动，见"压缩快照落盘失败"锁定语义）
        checkpoint = getattr(getattr(app, 'store', None), 'checkpoint', None)
        if checkpoint is not None:
            checkpoint(next_msgs)
        app.messages[:] = next_msgs

    def call_model(msgs: list[ChatMessage]) -> Any:
        def on_usage(prompt: int, completion: int) -> None:
            emit(Usage(prompt_tokens=prompt, completion_tokens=completion))

        return app.provider.chat(msgs, ChatOptions(on_usage=on_usage))

    govern_once(
        _GovernanceIO(
            messages=app.messages,
            limit=limit,
            at='turn_start',
            protected_user_index=-1,
            call_model=call_model,
            commit=commit,
            emit=emit,
            compact_budget=compact_budget,
            summary_mode=_summary_mode_of(app),
        )
    )
