"""核心循环：一轮对话 = 往传入的 messages 数组推进，直到模型不再要工具。

不持有全局状态，方便测试与将来换壳（REPL/TUI/单发）。
注意：按分层规则 loop 不插件化（与 tcode 的 Q4 决策一致）——它是这个项目的灵魂考点，
保持普通导出函数，接口化可替换但不进注册表。
WP1：Plan Mode 拦截与权限检查改为 run_turn 内部固定顺序的中间件
（planMode → 用户中间件 → permission，权限闸门固定最内层、不进注册表）；
每次 provider.chat 前执行 before_model、返回后执行 after_model（强制总结那次
调用前同样执行 before_model，spec agent-loop R2 修订）。
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Callable

from pcode.core.middleware import (
    ParsedToolCall,
    ToolOutcome,
    TurnMiddleware,
    TurnState,
    assert_invariants,
    compose_middleware,
)
from pcode.core.toolargs import parse_tool_args, tool_args_error_text
from pcode.kernel.plugin import ToolDef
from pcode.kernel.registry import to_schemas
from pcode.kernel.types import ChatClient, ChatMessage, ChatOptions, Limit

if TYPE_CHECKING:
    from pcode.kernel.app import App

# 防失控：单轮对话最多允许的工具往返次数
MAX_TOOL_ROUNDS = 40

# Plan Mode 拒写固定话术（spec agent-loop R6，五版逐字同文）
PLAN_MODE_DENY_TEXT = (
    '当前处于 Plan Mode（只读规划）：禁止执行写类操作。'
    '请继续只读探索，并输出一份分步计划；完成后告知用户用 /plan 切回普通模式执行。'
)

# 用户拒绝固定话术（spec agent-loop R7）
PERMISSION_DENY_TEXT = '用户拒绝了本次操作。请询问用户怎么办，或换一种方式；不要未经允许重试同样的操作。'


@dataclass
class TurnDeps:
    provider: ChatClient
    tools: list[ToolDef]
    # 白名单免确认（skip_permission）所需的运行环境（config.allow_write_dirs）
    app: App | None = None
    # 权限闸门（needs_permission 的工具会被询问）；第三参为授权键（scoped 记忆粒度），缺省视为全部放行
    check: Callable[..., bool] | None = None
    on_text: Callable[[str], None] | None = None
    # token 用量回调（R5）：provider 每解析到一次 usage 就回调 (prompt, completion)
    on_usage: Callable[[int, int], None] | None = None
    # 工具回调带 call_id（turn 层据此发 tool_call/tool_result 事件）
    on_tool_call: Callable[[str, str, dict[str, Any]], None] | None = None
    on_tool_result: Callable[[str, str, str, int], None] | None = None
    # WP3/R4：参数校验失败/未知工具事件；发生时工具不执行、tool 消息为固定话术
    on_tool_error: Callable[[str, str, str, str], None] | None = None
    # WP0 契约补丁 2：中间件/限额事件（context_edit/compact/trimmed/limit 等）由此到达壳
    on_event: Callable[[Any], None] | None = None
    # WP5：轮内工具往返上限；缺省 MAX_TOOL_ROUNDS（40）；turn 层从 config.max_tool_rounds 传入
    max_rounds: int | None = None
    # WP6：每 push 一条消息就回调（增量持久化用）
    on_message: Callable[[ChatMessage], None] | None = None
    # WP1：轮内用户中间件（外→内）；组合顺序固定 planMode → 用户中间件 → permission
    middleware: list[TurnMiddleware] | None = None


class _PlanModeMiddleware:
    """Plan Mode（只读规划）：写类工具拒绝执行，引导模型产出计划。

    （R6：判定在 preview、白名单、权限闸门之前——不执行、不询问、不算工具次数）
    """

    name = 'planMode'

    def __init__(self, deps: TurnDeps) -> None:
        self._deps = deps

    def wrap_tool_call(self, call: ParsedToolCall, state: TurnState, next_fn: Any) -> ToolOutcome:
        deps = self._deps
        tool = next((t for t in deps.tools if t.name == call.name), None)
        plan_mode = getattr(deps.app, 'plan_mode', None)
        if plan_mode is not None and plan_mode.value and tool is not None and tool.needs_permission:
            return ToolOutcome(content=PLAN_MODE_DENY_TEXT, status='blocked', ms=0)
        if deps.on_tool_call:
            deps.on_tool_call(call.call['id'], call.name, call.args)
        return next_fn()


class _PermissionMiddleware:
    """权限闸门（最内层）：白名单优先（skip_permission 声明受信）→ 闸门逐次确认。"""

    name = 'permission'

    def __init__(self, deps: TurnDeps) -> None:
        self._deps = deps

    def wrap_tool_call(self, call: ParsedToolCall, state: TurnState, next_fn: Any) -> ToolOutcome:
        deps = self._deps
        tool = next((t for t in deps.tools if t.name == call.name), None)
        if tool is None:
            return next_fn()
        # 白名单优先（skip_permission 声明受信）→ 闸门逐次确认。
        # 授权键（WP4）：工具声明 grant_key 就用它的返回值（复合 bash 命令返回 None = 不可 scoped）；
        # 未声明才兜底用工具名。两种情况不能合并成 `grant_key(args) or name`，否则复合命令会被兜底成可 scoped。
        grant_key = tool.grant_key(call.args) if tool.grant_key is not None else tool.name
        allowed = True
        if tool.needs_permission and deps.check:
            skipped = tool.skip_permission is not None and tool.skip_permission(call.args, deps.app)
            if not skipped:
                allowed = deps.check(tool.name, tool.preview(call.args), grant_key)
        if not allowed:
            return ToolOutcome(content=PERMISSION_DENY_TEXT, status='denied', ms=0)
        return next_fn()


def run_turn(messages: list[ChatMessage], deps: TurnDeps) -> None:
    schemas = to_schemas(deps.tools)

    def push(msg: ChatMessage) -> None:
        # WP6：每 push 一条消息就回调（增量持久化用）
        messages.append(msg)
        if deps.on_message:
            deps.on_message(msg)

    # —— 受控轮内状态（TurnState）：messages 只读视图，改写必须走 replace_messages ——
    # 本轮用户消息：turn 在 push 用户消息之后调用 run_turn，故位于末尾（不变式 I3 的 mark）
    mark = len(messages) - 1
    turn_user: ChatMessage | None = (
        messages[mark] if messages and messages[mark].get('role') == 'user' else None
    )
    turn_user_snapshot: ChatMessage | None = dict(turn_user) if turn_user is not None else None

    def replace_messages(next_msgs: list[ChatMessage]) -> None:
        nonlocal mark
        # I1：原来以 system 开头，改写后仍必须以 system 开头
        if messages and messages[0].get('role') == 'system':
            if not next_msgs or next_msgs[0].get('role') != 'system':
                raise RuntimeError('不变式 I1：messages[0] 必须保持 system')
        # I4：本轮用户消息不得被删除或改写（按对象身份定位，容忍克隆，不容忍改内容）
        next_mark = -1
        if turn_user is not None:
            next_mark = next((i for i, m in enumerate(next_msgs) if m is turn_user), -1)
            if next_mark == -1 and turn_user_snapshot is not None:
                next_mark = next(
                    (i for i, m in enumerate(next_msgs) if m == turn_user_snapshot), -1
                )
            if (
                next_mark == -1
                or turn_user_snapshot is None
                or next_msgs[next_mark] != turn_user_snapshot
            ):
                raise RuntimeError('不变式 I4：本轮用户消息不得被删除或改写')
        assert_invariants(next_msgs, next_mark)
        messages[:] = next_msgs
        mark = next_mark
        store = getattr(deps.app, 'store', None) if deps.app is not None else None
        checkpoint = getattr(store, 'checkpoint', None)
        if checkpoint is not None:
            checkpoint(next_msgs)  # 不变式 I5：持久化与内存一致

    state = TurnState(messages=messages, mark=mark, app=deps.app, emit=_emit_for(deps))
    state.replace_messages = replace_messages  # type: ignore[method-assign]

    def call_model(msgs: list[ChatMessage]) -> Any:
        # 不带工具的辅助调用（压缩摘要专用）：计入 usage；不触发钩子（调用方就是中间件，避免自递归）
        state.model_calls += 1
        return deps.provider.chat(msgs, ChatOptions(on_usage=deps.on_usage))

    state.call_model = call_model  # type: ignore[method-assign]

    # —— 固定管线（loop 不插件化）：planMode → 用户中间件 → permission（最内层）——
    mw = compose_middleware([_PlanModeMiddleware(deps), *(deps.middleware or []), _PermissionMiddleware(deps)])

    def find_tool(name: str) -> ToolDef | None:
        return next((t for t in deps.tools if t.name == name), None)

    # 真正的工具执行（洋葱最内层）：异常折叠为「错误：」文本回流，不中断本轮
    def execute_tool(parsed: ParsedToolCall) -> ToolOutcome:
        tool = find_tool(parsed.name)
        assert tool is not None  # 能走到这里说明 parse_tool_args 已按名找到工具
        started = time.perf_counter()
        try:
            result = tool.run(parsed.args)
            return ToolOutcome(content=result, status='ok', ms=_elapsed_ms(started))
        except Exception as e:  # 工具错误以"错误：..."文本回给模型，不抛异常
            return ToolOutcome(content=f'错误：{e}', status='error', ms=_elapsed_ms(started))

    # WP5：轮次上限可配（TurnDeps.max_rounds / config.max_tool_rounds），缺省仍 40
    max_rounds = deps.max_rounds if deps.max_rounds is not None else MAX_TOOL_ROUNDS
    # 仅循环自然耗尽（达到上界）才算熔断；中间件 jump summarize 是主动收尾，不发 limit 事件
    summarize_by_jump = False
    for _round in range(max_rounds):
        # jump 语义（spec R2 修订）：summarize → 跳出循环走强制总结；end → 直接结束本轮
        if mw.before_model is not None:
            jump_before = mw.before_model(state)
            if jump_before is not None:
                if jump_before.jump_to == 'end':
                    return
                summarize_by_jump = True
                break
        opts = ChatOptions(tools=schemas, on_text=deps.on_text, on_usage=deps.on_usage)
        result = deps.provider.chat(messages, opts)
        message = result['message']
        finish_reason = result.get('finish_reason')
        state.model_calls += 1
        push(message)
        if mw.after_model is not None:
            jump_after = mw.after_model(state, result)
            if jump_after is not None:
                if jump_after.jump_to == 'end':
                    return
                summarize_by_jump = True
                break
        tool_calls = message.get('tool_calls') or []
        if not tool_calls:
            return

        for call in tool_calls:
            name = call['function']['name']
            tool = find_tool(name)
            if tool is None:
                push(
                    {
                        'role': 'tool',
                        'tool_call_id': call['id'],
                        'content': (
                            f'错误：未知工具 {name}。'
                            f"可用工具：{', '.join(t.name for t in deps.tools)}"
                        ),
                    }
                )
                if deps.on_tool_error:
                    deps.on_tool_error(
                        call['id'],
                        name,
                        'unknown_tool',
                        f"未知工具 {name}，可用工具：{', '.join(t.name for t in deps.tools)}",
                    )
                continue
            # WP3/R4：非法/截断/缺字段的参数不再静默变 {}——不执行工具，固定话术回灌 + tool_error 事件
            # （事件规范 R5：未知工具不发任何事件；tool_call 事件只在参数解析通过后发出）
            parsed_result = parse_tool_args(call['function']['arguments'], tool.parameters, finish_reason)
            if not parsed_result['ok']:
                raw_args = call['function']['arguments'] or ''
                text = tool_args_error_text(tool.name, raw_args, parsed_result, tool.parameters)
                push({'role': 'tool', 'tool_call_id': call['id'], 'content': text})
                if deps.on_tool_error:
                    deps.on_tool_error(call['id'], tool.name, parsed_result['kind'], parsed_result['detail'])
                continue
            args: dict[str, Any] = parsed_result['args']
            # WP1：Plan Mode / 权限检查经中间件洋葱（外→内），此处只按 ToolOutcome 归一落账
            parsed = ParsedToolCall(call=call, name=tool.name, args=args)
            if mw.wrap_tool_call is not None:
                outcome = mw.wrap_tool_call(parsed, state, lambda: execute_tool(parsed))
            else:
                outcome = execute_tool(parsed)
            if outcome.status == 'denied':
                push({'role': 'tool', 'tool_call_id': call['id'], 'content': outcome.content})
                if deps.on_tool_result:
                    deps.on_tool_result(call['id'], tool.name, '（用户已拒绝）', 0)
                continue
            if outcome.status == 'blocked':
                push({'role': 'tool', 'tool_call_id': call['id'], 'content': outcome.content})
                if deps.on_tool_result:
                    deps.on_tool_result(call['id'], tool.name, outcome.content, 0)
                continue
            push({'role': 'tool', 'tool_call_id': call['id'], 'content': outcome.content})
            if deps.on_tool_result:
                deps.on_tool_result(call['id'], tool.name, outcome.content, outcome.ms)
            state.tool_calls += 1  # denied/blocked 不计入

    # 轮次熔断（WP5）：达到上界先发 limit 事件（中间件 jump 主动收尾不算超限，不发），
    # 再走 before_model（R2 修订：总结调用同样过治理钩子），最后不带工具再要一次总结。
    # 到限不是失败：turn_end 仍为 completed，原因由 limit 事件表达（与 agent-loop R2 同构）。
    if not summarize_by_jump and deps.on_event:
        deps.on_event(Limit(kind='model_calls', limit=max_rounds, behavior='summarize'))
    if mw.before_model is not None:
        jump_summary = mw.before_model(state)
        if jump_summary is not None and jump_summary.jump_to == 'end':
            return
    message = deps.provider.chat(
        messages, ChatOptions(on_text=deps.on_text, on_usage=deps.on_usage)
    )['message']
    if message.get('tool_calls'):
        message = {'role': 'assistant', 'content': message.get('content') or '（已达到轮次上限，未执行额外工具请求）'}
    push(message)


def _elapsed_ms(started: float) -> int:
    return int((time.perf_counter() - started) * 1000)


def _emit_for(deps: TurnDeps) -> Callable[[Any], None]:
    def emit(ev: Any) -> None:
        if deps.on_event:
            deps.on_event(ev)

    return emit
