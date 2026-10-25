"""一轮用户输入的完整编排：治理（compact/trim）→ 入列 → 工具循环 → 断尾修复 → 会话落盘。

REPL 与将来的其他壳共用这里，保证治理/落盘/修复语义全项目只有一份。
R1 事件模型：turn 是唯一生产者，通过 emit 发出规范 AgentEvent（kernel/types），
壳只订阅不拼装——加功能=加事件类型，不动消费端接口。
"""
from __future__ import annotations

from dataclasses import dataclass
from uuid import uuid4
from typing import Any, Callable

from pcode.core.agent_loop import TurnDeps, run_turn
from pcode.core.governance import governance_middleware, govern_turn_start, new_compact_budget
from pcode.core.repair import repair_dangling_tool_calls
from pcode.core.trim import estimate_tokens
from pcode.kernel.app import App
from pcode.kernel.types import (
    AgentEvent,
    TextDelta,
    ToolCallEvent,
    ToolError,
    ToolResult,
    TurnEnd,
    TurnStart,
    Usage,
    User,
)


@dataclass
class TurnHooks:
    # 规范事件出口：壳渲染（REPL 直写）、审计与测试断言都消费它
    emit: Callable[[AgentEvent], None]
    # 权限闸门（needs_permission 的工具会被询问）；缺省视为全部放行
    check: Callable[..., bool] | None = None
    # WP1：轮内用户中间件（外→内）；组合顺序固定 planMode → 用户中间件 → permission
    middleware: list[Any] | None = None


def run_user_turn(app: App, line: str, hooks: TurnHooks) -> None:
    emit = hooks.emit

    emit(TurnStart(id=str(uuid4())))

    mark = len(app.messages)
    try:
        # 轮前上下文治理（WP2，at:'turn_start'）：在用户消息入列前执行——治理中止或
        # 快照落盘失败时本轮输入不入列、不发 user 事件（锁定语义）。
        # 压缩预算与轮内治理共享：同一轮最多压缩 2 次。
        compact_budget = new_compact_budget()
        if estimate_tokens(app.messages) > app.config.context_limit * 0.8:
            govern_turn_start(app, emit=emit, compact_budget=compact_budget)
        emit(User(text=line))

        app.messages.append({'role': 'user', 'content': line})
        # WP6 增量落盘：用户消息 push 后立即写，中断不丢本轮输入
        app.store.append(app.messages[-1])
        mark = len(app.messages) - 1

        # WP2：轮内治理每次模型调用前执行（skip_turn_start：轮前那次已由 govern_turn_start
        # 在用户消息入列前完成）；其余用户中间件依次内层排列（固定管线见 agent_loop）。
        # E1 消融：PCODE_MIDTURN_GOVERNANCE=off 时不挂轮内治理中间件（轮前治理保留）
        ablation = getattr(app.config, 'ablation', None)
        middleware: list[Any] = []
        if ablation is None or getattr(ablation, 'midturn_governance', True):
            middleware.append(
                governance_middleware(
                    {'skip_turn_start': True, 'compact_budget': compact_budget}
                )
            )
        if hooks.middleware:
            middleware.extend(hooks.middleware)

        run_turn(
            app.messages,
            TurnDeps(
                provider=app.provider,
                tools=app.registry.tools(),
                # 白名单免确认（skip_permission）需要 config.allow_write_dirs
                app=app,
                check=hooks.check,
                on_text=lambda delta: emit(TextDelta(delta=delta)),
                # R5：provider 解析到的 token 用量转成规范事件
                on_usage=lambda prompt, completion: emit(
                    Usage(prompt_tokens=prompt, completion_tokens=completion)
                ),
                on_tool_call=lambda call_id, name, args: emit(
                    ToolCallEvent(call_id=call_id, name=name, args=args)
                ),
                on_tool_result=lambda call_id, name, result, ms: emit(
                    ToolResult(
                        call_id=call_id,
                        name=name,
                        summary=result.split('\n')[0],
                        ms=ms,
                    )
                ),
                # WP3/R4：参数校验失败/未知工具事件（工具不执行，固定话术回灌）
                on_tool_error=lambda call_id, name, kind, detail: emit(
                    ToolError(call_id=call_id, name=name, kind=kind, detail=detail)
                ),
                # WP0 补丁 2：中间件/限额事件（limit/context_edit 等）经 on_event 到达壳
                on_event=emit,
                # WP5：轮次上限可配（缺省 40）
                max_rounds=getattr(app.config, 'max_tool_rounds', None),
                # WP6：轮内每 push 一条消息就落盘
                on_message=app.store.append,
                # WP1：用户中间件（治理中间件在最外层用户侧，planMode 仍最外）
                middleware=middleware,
            ),
        )
    except BaseException as e:
        # 中断可能留下"有工具调用、无回应"的断尾，补占位保证消息序列对 API 合法。
        # 同步模型里 Ctrl+C（KeyboardInterrupt）也走这里：先修复并落盘，再上抛给壳处理。
        # 终态事件与 tcode/go/csharp 对齐：KeyboardInterrupt=aborted，其余=error；
        # 每轮恰发一个 turn_end，发完仍上抛（展示方式是壳的事）。
        # 断尾修复复用加载会话的同一个纯函数（session-turn：全项目只有一份语义）；
        # 增量落盘下此前消息都已写盘，这里只把新补的占位逐条 append。
        for m in repair_dangling_tool_calls(app.messages, mark):
            app.messages.append(m)
            app.store.append(m)
        if isinstance(e, KeyboardInterrupt):
            emit(TurnEnd(reason='aborted'))
        else:
            emit(TurnEnd(reason='error', error=str(e)))
        raise
    emit(TurnEnd(reason='completed'))
