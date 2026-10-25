"""轮内中间件（agent-loop R9 / WP1，移植 tcode core/middleware.ts）：固定顺序组合、
洋葱 wrap_tool_call 与消息完整性不变式校验。

设计约束（01-目标架构 §2）：中间件不进 Registry，由 turn 固定顺序组装；
权限闸门固定在最内层；钩子只拿受控的 TurnState，改写消息必须走 replace_messages；
中间件不得调用 provider.chat 重试（需要调模型走 state.call_model）。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Literal, Protocol

from pcode.kernel.types import ChatMessage, CompletionResult


@dataclass
class Jump:
    """before_model/after_model 的短路信号：跳过本轮剩余模型调用去总结，或直接结束本轮。"""

    jump_to: Literal['summarize', 'end']


@dataclass
class ParsedToolCall:
    """解析成功的工具调用：agent_loop 把线格式 ToolCall 拆成这三份传给中间件。"""

    call: Any
    name: str
    args: dict[str, Any]


@dataclass
class ToolOutcome:
    content: str
    # 'denied' / 'blocked' 不计入 tool_calls
    status: Literal['ok', 'error', 'denied', 'blocked']
    ms: int


class TurnState:
    """中间件钩子拿到的受控轮内状态：messages 只读，改写走 replace_messages。

    replace_messages / call_model 由 run_turn 注入（改写需比对原数组校验不变式，
    辅助调用需计入 usage）——本类只承载字段。
    """

    def __init__(
        self,
        *,
        messages: list[ChatMessage],
        mark: int,
        app: Any,
        emit: Callable[[Any], None],
    ) -> None:
        self.messages = messages
        self.mark = mark
        self.model_calls = 0
        self.tool_calls = 0
        self.app = app
        self.emit = emit
        # 以下两个由 run_turn 注入：
        self.replace_messages: Callable[[list[ChatMessage]], None]
        self.call_model: Callable[[list[ChatMessage]], CompletionResult]


class TurnMiddleware(Protocol):
    """轮内中间件：三个钩子都可省略（组合器按 getattr 判存在）；name 必填。

    - before_model(state) / after_model(state, result)：按数组顺序调用（外→内），
      返回 Jump 立即短路，返回 None 继续；
    - wrap_tool_call(call, state, next_fn)：洋葱组合（外层最先进、最后出）。
    """

    name: str

    def before_model(self, state: TurnState) -> Jump | None: ...

    def after_model(self, state: TurnState, result: CompletionResult) -> Jump | None: ...

    def wrap_tool_call(
        self, call: ParsedToolCall, state: TurnState, next_fn: Callable[[], ToolOutcome]
    ) -> ToolOutcome: ...


def _hook(mw: Any, name: str) -> Any:
    """取中间件声明的钩子；未声明的钩子返回 None（调用方据此跳过——空管线不引入额外跳变）。"""
    hook = getattr(mw, name, None)
    return hook if callable(hook) else None


class _ComposedMiddleware:
    """组合结果：name 串联；钩子属性只在有中间件声明时才存在（否则为 None）。"""

    def __init__(self, name: str) -> None:
        self.name = name
        self.before_model: Any = None
        self.after_model: Any = None
        self.wrap_tool_call: Any = None


def compose_middleware(middlewares: list[Any]) -> _ComposedMiddleware:
    """组合器（WP1）：固定顺序组合，权限闸门必须最内层。

    - 组合顺序 = 数组顺序（外→内）；run_turn 构建为 planMode → 用户中间件 → permission（R9）。
    - permission 不在最内层（05 R12：用户中间件出现在 permission 内侧 = 可绕过审批）→ 组合时抛错。
    - before_model/after_model 按顺序执行，任一返回 Jump 立即短路。
    - wrap_tool_call 从最内层向外包裹：外→内→工具→内→外。
    - 只组合真正存在的钩子：无中间件声明某钩子时该属性为 None，
      调用方据此跳过——空管线不引入任何额外跳变（行为与无中间件时逐位一致）。
    """
    permission_idx = next(
        (i for i, m in enumerate(middlewares) if getattr(m, 'name', '') == 'permission'), -1
    )
    if permission_idx != -1 and permission_idx != len(middlewares) - 1:
        raise RuntimeError(
            f'composeMiddleware：permission 必须是最内层中间件（数组最后一位），'
            f'当前位于第 {permission_idx} 位（spec agent-loop R9 / 05 R12）'
        )

    composed = _ComposedMiddleware('>'.join(getattr(m, 'name', '?') for m in middlewares) or 'noop')

    if any(_hook(m, 'before_model') is not None for m in middlewares):

        def before_model(state: TurnState) -> Jump | None:
            for m in middlewares:
                hook = _hook(m, 'before_model')
                if hook is None:
                    continue
                jump = hook(state)
                if jump is not None:
                    return jump
            return None

        composed.before_model = before_model

    if any(_hook(m, 'after_model') is not None for m in middlewares):

        def after_model(state: TurnState, result: CompletionResult) -> Jump | None:
            for m in middlewares:
                hook = _hook(m, 'after_model')
                if hook is None:
                    continue
                jump = hook(state, result)
                if jump is not None:
                    return jump
            return None

        composed.after_model = after_model

    if any(_hook(m, 'wrap_tool_call') is not None for m in middlewares):

        def wrap_tool_call(
            call: ParsedToolCall, state: TurnState, next_fn: Callable[[], ToolOutcome]
        ) -> ToolOutcome:
            # 从最后一个中间件（最内层）向第一个（最外层）包裹，最后包上真正的工具执行
            dispatch: Callable[[], ToolOutcome] = next_fn
            for m in reversed(middlewares):
                hook = _hook(m, 'wrap_tool_call')
                if hook is None:
                    continue
                inner = dispatch

                def _step(_hook: Any = hook, _inner: Callable[[], ToolOutcome] = inner) -> ToolOutcome:
                    return _hook(call, state, _inner)

                dispatch = _step
            return dispatch()

        composed.wrap_tool_call = wrap_tool_call

    return composed


def assert_invariants(messages: list[ChatMessage], mark: int) -> None:
    """消息完整性不变式校验（01-目标架构 §3）：

    I2 每个 assistant.tool_calls 后必须紧跟对应 id 的全部 tool 消息，不多不少；
    I3 mark 必须指向本轮用户消息。
    I1/I4 需要"改写前"的信息，由 replace_messages 调用方（agent_loop）比对原数组后调用本函数。
    """
    # I3：mark 必须指向本轮用户消息
    if not (0 <= mark < len(messages)) or messages[mark].get('role') != 'user':
        raise RuntimeError(f'不变式 I3：mark({mark}) 必须指向本轮用户消息')
    # I2：每个带 tool_calls 的 assistant 消息，后面必须紧跟对应 id 的全部 tool 消息，不多不少
    for i, m in enumerate(messages):
        if m.get('role') != 'assistant' or not m.get('tool_calls'):
            continue
        pending = {tc['id'] for tc in m['tool_calls']}
        j = i + 1
        while j < len(messages) and messages[j].get('role') == 'tool':
            tid = messages[j].get('tool_call_id') or ''
            if tid not in pending:
                raise RuntimeError(
                    f'不变式 I2：assistant({i}) 后存在多余或重复的 tool 消息（tool_call_id={tid}）'
                )
            pending.discard(tid)
            j += 1
        if pending:
            raise RuntimeError(
                f'不变式 I2：assistant({i}) 缺少对应 tool 消息（tool_call_id={", ".join(sorted(pending))}）'
            )
