"""上下文压缩（context R3，WP2 拆分，移植 tcode core/compact.ts）：调当前模型把旧对话压成
摘要，历史替换为 [system, 摘要, (被保护用户), 尾部原文]。trim（裁旧丢历史）降级为
compact 失败/预算耗尽时的兜底。

拆出「消息序列 → 摘要输入」纯函数核心（plan_compact/apply_compact/request_summary），
适配两个调用方：/compact 命令与治理（core/governance.py，经 state.call_model +
replace_messages）。摘要转写保留工具信息：`[assistant 调用] <工具名> <参数前 200 字符>`、
`[tool 结果 <工具名>] <结果前 300 字符>（共 N 字符）`，不再只写 `(tool_calls: N 个)`。

纪律：摘要失败/中止时原 messages 原封不动——compact 永不破坏会话。
同步模型适配：没有可轮询的 AbortSignal，用户中止即 KeyboardInterrupt 直接穿透，
同样落在"成功才动历史"的保护之下；signal 参数仅占位以对齐 tcode 的签名形状。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Literal

from pcode.core.trim import estimate_tokens
from pcode.kernel.types import ChatMessage

MIN_MESSAGES = 5  # system + 至少 4 条对话才值得压缩
TAIL_KEEP = 4  # 摘要之外保留最近多少条原文（任务细节不丢）
ARGS_CLIP = 200  # 摘要转写里工具参数截断长度
RESULT_CLIP = 300  # 摘要转写里工具结果截断长度

# 摘要转写模式（E2 消融，specs/README.md 附录）：full=带工具名与截断片段（默认）；
# counts=工具调用只计次数、工具结果只计规模（不含工具名/参数/原文）
SummaryMode = Literal['full', 'counts']

# compact 准入下限（R4）：治理路径复用同一门槛
COMPACT_MIN_MESSAGES = MIN_MESSAGES

SUMMARY_SYSTEM = '你是会话摘要器：只输出摘要正文，用简体中文，尽量精炼。'
SUMMARY_PROMPT = (
    '请把下面的对话历史压缩成一份简洁的任务摘要，供后续工作参考。'
    '必须保留：当前任务目标、已完成的关键步骤、重要文件路径与结论、尚未完成的事项。'
    '直接输出摘要正文，不要客套。'
)


@dataclass
class CompactResult:
    """压缩前后估算 token 之差（>0 即省下的预算）。"""

    saved_tokens: int


def _clip(text: str, max_len: int) -> str:
    return text if len(text) <= max_len else text[:max_len]


def _pick_tail_start(messages: list[ChatMessage], ideal_start: int) -> int:
    """尾部起点必须落在 user 消息上（配对安全：tool 回应不与 assistant 调用分离）。

    从 ideal_start 起向序列前方扫描最近一条 user；找不到 user 边界 → 返回 len，
    即不保留尾巴（与 tcode pickTailStart 同法）。
    """
    for i in range(max(1, ideal_start), len(messages)):
        if messages[i].get('role') == 'user':
            return i
    return len(messages)


def _pick_pair_safe_start(messages: list[ChatMessage], ideal_start: int) -> int:
    """治理路径的尾部起点：从理想切点向后跳过悬空 tool——保留区以 user/assistant 开头才配对安全。"""
    i = max(1, ideal_start)
    while i < len(messages) and messages[i].get('role') == 'tool':
        i += 1
    return i


def tool_name_for(messages: list[ChatMessage], tool_index: int) -> str | None:
    """由对应的 assistant.tool_calls 查 tool 消息的工具名（向前找最近的调用者）。"""
    if not (0 <= tool_index < len(messages)):
        return None
    tid = messages[tool_index].get('tool_call_id')
    if not tid:
        return None
    for i in range(tool_index - 1, -1, -1):
        for c in messages[i].get('tool_calls') or []:
            if c.get('id') == tid:
                return c['function']['name']
    return None


def _render_summary_region(
    messages: list[ChatMessage],
    from_idx: int,
    to_idx: int,
    mode: SummaryMode = 'full',
) -> str:
    """摘要区渲染：工具调用/结果带工具名与截断片段，纯文本保持 `role: 内容`；
    counts 模式把工具信息降为条数统计（E2 对照信息贫化摘要）。"""
    lines: list[str] = []
    for i in range(from_idx, to_idx):
        if not (0 <= i < len(messages)):
            continue
        m = messages[i]
        if mode == 'counts':
            if m.get('role') == 'assistant' and m.get('tool_calls'):
                lines.append(f"{m['role']}: (tool_calls: {len(m['tool_calls'])} 个)")
                continue
            if m.get('role') == 'tool':
                lines.append(f"tool: (输出 {len(m.get('content') or '')} 字符)")
                continue
        if m.get('role') == 'assistant' and m.get('tool_calls'):
            if m.get('content'):
                lines.append(f"{m['role']}: {m['content']}")
            for c in m['tool_calls']:
                lines.append(
                    f"[assistant 调用] {c['function']['name']} {_clip(c['function']['arguments'] or '', ARGS_CLIP)}"
                )
            continue
        if m.get('role') == 'tool':
            body = m.get('content') or ''
            name = tool_name_for(messages, i) or '工具输出'
            lines.append(f'[tool 结果 {name}] {_clip(body, RESULT_CLIP)}（共 {len(body)} 字符）')
            continue
        lines.append(f"{m['role']}: {m.get('content') or ''}")
    return '\n'.join(lines)


def plan_compact(
    messages: list[ChatMessage],
    protected_user_index: int = -1,
    summary_mode: SummaryMode = 'full',
) -> dict[str, Any]:
    """纯函数：消息序列 → 摘要输入与保留边界。

    - /compact 路径（无保护用户）：摘要区 = [1, 尾部切点)，尾部从 len−TAIL_KEEP 扫到最近 user；
    - 治理路径（protected_user_index ≥ 1）：本轮用户消息原位保留（I4），摘要区 = 其前的历史
      [1, mark) ∪ 其后超出尾部保留的完整配对 [mark+1, keep_start)，keep_start 从 len−TAIL_KEEP
      扫到配对安全边界（user/assistant 开头）。
    """
    if protected_user_index >= 1:
        keep_start = _pick_pair_safe_start(
            messages, max(protected_user_index + 1, len(messages) - TAIL_KEEP)
        )
        transcript = '\n'.join(
            part
            for part in (
                _render_summary_region(messages, 1, protected_user_index, summary_mode),
                _render_summary_region(messages, protected_user_index + 1, keep_start, summary_mode),
            )
            if part
        )
        return {
            'transcript': transcript,
            'keep_start': keep_start,
            'protected_user_index': protected_user_index,
        }
    keep_start = _pick_tail_start(messages, max(1, len(messages) - TAIL_KEEP))
    return {
        'transcript': _render_summary_region(messages, 1, keep_start, summary_mode),
        'keep_start': keep_start,
        'protected_user_index': -1,
    }


def apply_compact(
    messages: list[ChatMessage], plan: dict[str, Any], summary: str
) -> list[ChatMessage]:
    """纯函数：按计划与摘要正文产出改写后的消息序列（不改动入参）。"""
    summary_msg: ChatMessage = {
        'role': 'user',
        'content': f'[此前对话的摘要——当前任务以此为背景继续]\n{summary}\n[摘要结束]',
    }
    pui = plan['protected_user_index']
    head = (
        [messages[0], summary_msg, messages[pui]] if pui >= 1 else [messages[0], summary_msg]
    )
    return [*head, *messages[plan['keep_start'] :]]


def request_summary(
    call: Callable[[list[ChatMessage]], Any],
    transcript: str,
    signal: Any = None,
) -> str:
    """调摘要模型并归一失败语义：中止向上穿透，空摘要视为失败；成功返回摘要正文。"""
    result = call(
        [
            {'role': 'system', 'content': SUMMARY_SYSTEM},
            {'role': 'user', 'content': f'{SUMMARY_PROMPT}\n\n--- 对话历史 ---\n{transcript}'},
        ]
    )
    summary = (result.get('message') or {}).get('content') or ''
    if not summary or not summary.strip():
        raise ValueError('模型返回了空摘要')
    return summary


def _summary_mode_of(app: Any) -> SummaryMode:
    """E2 消融：压缩转写随 ablation.compact_summary 切换（缺省/无配置视同 full）。"""
    config = getattr(app, 'config', None)
    ablation = getattr(config, 'ablation', None) if config is not None else None
    return 'counts' if getattr(ablation, 'compact_summary', None) == 'counts' else 'full'


def compact_context(app: Any, *, signal: Any = None) -> CompactResult:
    """/compact 命令与轮前治理共用的压缩入口：对 app.messages 就地压缩；
    成功先 checkpoint 再替换（快照落盘失败必须在改动内存前抛出）。失败/中止历史不动。"""
    messages = app.messages
    if len(messages) <= MIN_MESSAGES:
        raise ValueError('对话太短，没什么可压缩的')
    before = estimate_tokens(messages)
    plan = plan_compact(messages, -1, _summary_mode_of(app))
    summary = request_summary(
        lambda msgs: app.provider.chat(msgs), plan['transcript'], signal
    )

    # 成功才动历史：system + 摘要 + 尾部原文（切片点配对安全）
    next_msgs = apply_compact(messages, plan, summary)
    checkpoint = getattr(getattr(app, 'store', None), 'checkpoint', None)
    if checkpoint is not None:
        checkpoint(next_msgs)
    messages[:] = next_msgs
    return CompactResult(saved_tokens=max(0, before - estimate_tokens(messages)))
