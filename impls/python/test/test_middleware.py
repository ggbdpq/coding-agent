"""轮内中间件管线（agent-loop R9 / WP1）：固定顺序组合、权限闸门固定最内层、
洋葱 wrap_tool_call、消息完整性不变式与受控 TurnState。

镜像 tcode core/middleware.ts：组合顺序 = 数组顺序（外→内），
planMode → 用户中间件 → permission（权限不进注册表、组合时断言最内层）。
"""
from __future__ import annotations

import unittest
from types import SimpleNamespace
from typing import Any

from pcode.core.agent_loop import TurnDeps, run_turn
from pcode.core.middleware import (
    Jump,
    ParsedToolCall,
    ToolOutcome,
    assert_invariants,
    compose_middleware,
)
from pcode.kernel.plugin import ToolPlugin, define_plugin
from pcode.kernel.registry import Registry
from pcode.kernel.types import AgentEvent, ChatMessage, ChatOptions, CompletionResult, YoloRef


def _tool_call(name: str, call_id: str) -> ChatMessage:
    return {
        'role': 'assistant',
        'content': None,
        'tool_calls': [
            {'id': call_id, 'type': 'function', 'function': {'name': name, 'arguments': '{}'}}
        ],
    }


fake_tool = define_plugin(
    ToolPlugin(
        name='fake',
        description='',
        parameters={'type': 'object', 'properties': {}},
        needs_permission=False,
        preview=lambda args: '',
        run=lambda args: '工具结果',
    )
)


class _LogMW:
    """带调用日志的最小用户中间件：按构造参数决定声明哪些钩子（未声明的钩子不存在）。"""

    name = 'audit'

    def __init__(
        self,
        log: list[str],
        *,
        with_before: bool = True,
        with_wrap: bool = True,
        jumps: list[Jump] | None = None,
    ) -> None:
        self._log = log
        self._jumps = list(jumps or [])
        if with_before:
            self.before_model = self._before_model  # type: ignore[attr-defined]
        if with_wrap:
            self.wrap_tool_call = self._wrap_tool_call  # type: ignore[attr-defined]

    def _before_model(self, state: Any) -> Jump | None:
        self._log.append('before')
        if self._jumps:
            return self._jumps.pop(0)
        return None

    def _wrap_tool_call(self, call: ParsedToolCall, state: Any, next_fn: Any) -> ToolOutcome:
        self._log.append('wrap-in')
        outcome = next_fn()
        self._log.append('wrap-out')
        return outcome


class _PermMW:
    name = 'permission'


class _PlanMW:
    name = 'planMode'


class ComposeMiddlewareTest(unittest.TestCase):
    def test_用户中间件放在权限内侧_组合时报错(self) -> None:
        # 05 R12：用户中间件出现在 permission 内侧 = 可绕过审批 → 组合时抛错
        with self.assertRaisesRegex(RuntimeError, '最内层'):
            compose_middleware([_PermMW(), _LogMW([])])

    def test_权限在最内层_组合通过且名字串联(self) -> None:
        composed = compose_middleware([_PlanMW(), _LogMW([]), _PermMW()])
        self.assertEqual(composed.name, 'planMode>audit>permission')

    def test_空管线组合为noop且钩子未声明(self) -> None:
        composed = compose_middleware([])
        self.assertEqual(composed.name, 'noop')
        self.assertIsNone(composed.before_model)
        self.assertIsNone(composed.after_model)
        self.assertIsNone(composed.wrap_tool_call)

    def test_只组合真正存在的钩子(self) -> None:
        # 只声明 wrap_tool_call 的中间件：before_model 保持 None
        composed = compose_middleware([_LogMW([], with_before=False)])
        self.assertIsNone(composed.before_model)
        self.assertIsNotNone(composed.wrap_tool_call)


class OnionOrderTest(unittest.TestCase):
    def test_洋葱顺序_外进内出最后包工具执行(self) -> None:
        log: list[str] = []
        outer = _LogMW(log, with_before=False)
        inner = _LogMW(log, with_before=False)

        def execute() -> ToolOutcome:
            log.append('exec')
            return ToolOutcome(content='ok', status='ok', ms=0)

        composed = compose_middleware([outer, inner])
        assert composed.wrap_tool_call is not None
        outcome = composed.wrap_tool_call(
            ParsedToolCall(call={}, name='fake', args={}), None, execute
        )
        self.assertEqual(outcome.content, 'ok')
        self.assertEqual(log, ['wrap-in', 'wrap-in', 'exec', 'wrap-out', 'wrap-out'])

    def test_beforeModel按序执行_任一jump短路(self) -> None:
        log: list[str] = []
        first = _LogMW(log, jumps=[Jump(jump_to='summarize')])
        second = _LogMW(log)
        composed = compose_middleware([first, second])
        assert composed.before_model is not None
        jump = composed.before_model(None)
        assert jump is not None
        self.assertEqual(jump.jump_to, 'summarize')
        self.assertEqual(log, ['before'], '短路后不再调用后续中间件')


class AssertInvariantsTest(unittest.TestCase):
    def _ok_messages(self) -> list[ChatMessage]:
        return [
            {'role': 'system', 'content': 's'},
            {'role': 'user', 'content': '做'},
            _tool_call('fake', 'c1'),
            {'role': 'tool', 'tool_call_id': 'c1', 'content': '好'},
        ]

    def test_合法序列通过(self) -> None:
        assert_invariants(self._ok_messages(), 1)

    def test_I2_缺少tool回应报错(self) -> None:
        messages = self._ok_messages()[:-1]
        with self.assertRaisesRegex(RuntimeError, 'I2'):
            assert_invariants(messages, 1)

    def test_I2_多余或重复tool消息报错(self) -> None:
        messages = self._ok_messages()
        messages.append({'role': 'tool', 'tool_call_id': 'c9', 'content': '多'})
        with self.assertRaisesRegex(RuntimeError, 'I2'):
            assert_invariants(messages, 1)

    def test_I3_mark必须指向本轮用户消息(self) -> None:
        with self.assertRaisesRegex(RuntimeError, 'I3'):
            assert_invariants(self._ok_messages(), 2)


class _AlwaysToolClient:
    """每次都要求工具调用并记录请求；不做最终总结。"""

    def __init__(self) -> None:
        self.n = 0
        self.request_tools: list[bool] = []

    def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
        self.n += 1
        self.request_tools.append(bool(opts.tools) if opts is not None else False)
        return {'message': _tool_call('fake', f'c{self.n}')}


class _TextOnceClient:
    def __init__(self) -> None:
        self.n = 0

    def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
        self.n += 1
        return {'message': {'role': 'assistant', 'content': '完成'}}


def run_app(client: Any, middleware: list[Any], max_rounds: int | None = None) -> SimpleNamespace:
    messages: list[ChatMessage] = [{'role': 'user', 'content': '做事'}]
    checkpoints: list[list[ChatMessage]] = []
    app = SimpleNamespace(store=SimpleNamespace(checkpoint=checkpoints.append))
    run_turn(
        messages,
        TurnDeps(
            provider=client,
            tools=[fake_tool],
            app=app,
            middleware=middleware,
            max_rounds=max_rounds,
        ),
    )
    app.checkpoints = checkpoints
    app.messages = messages
    return app


class RunTurnMiddlewareTest(unittest.TestCase):
    def test_beforeModel每次模型调用前执行_含强制总结那次(self) -> None:
        log: list[str] = []
        client = _AlwaysToolClient()
        run_app(client, [_LogMW(log, with_wrap=False)], max_rounds=2)
        # 2 轮工具往返前各一次 + 强制总结前一次 = 3；总结请求不带 tools
        self.assertEqual(log, ['before', 'before', 'before'])
        self.assertEqual(len(client.request_tools), 3)
        self.assertFalse(client.request_tools[2], '强制总结请求不带 tools schema')

    def test_jumpSummarize_不发limit直接强制总结(self) -> None:
        events: list[AgentEvent] = []
        log: list[str] = []
        client = _AlwaysToolClient()
        messages: list[ChatMessage] = [{'role': 'user', 'content': '做事'}]
        mw = _LogMW(log, jumps=[Jump(jump_to='summarize')])
        run_turn(
            messages,
            TurnDeps(
                provider=client,
                tools=[fake_tool],
                middleware=[mw],
                on_event=events.append,
                max_rounds=5,
            ),
        )
        self.assertEqual([e for e in events if e.type == 'limit'], [], '主动收尾不算超限')
        self.assertEqual(client.n, 1, 'jump summarize 直接进入总结，只发一次请求')
        self.assertFalse(client.request_tools[-1], '总结请求不带 tools')

    def test_jumpEnd_直接结束不再请求(self) -> None:
        log: list[str] = []
        client = _AlwaysToolClient()
        mw = _LogMW(log, jumps=[Jump(jump_to='end')])
        run_app(client, [mw], max_rounds=5)
        self.assertEqual(client.n, 0, 'jump end 直接结束本轮，不再发任何请求')

    def test_afterModel_jump生效(self) -> None:
        class _AfterJumpMW:
            name = 'audit2'

            def __init__(self) -> None:
                self.seen_result: CompletionResult | None = None

            def after_model(self, state: Any, result: CompletionResult) -> Jump | None:
                self.seen_result = result
                return Jump(jump_to='end')

        mw = _AfterJumpMW()
        client = _AlwaysToolClient()
        run_app(client, [mw], max_rounds=5)
        self.assertIsNotNone(mw.seen_result)
        self.assertEqual(client.n, 1, 'after_model 在首个模型结果后 jump end')

    def test_用户中间件改写消息走replace_messages_校验不变式并checkpoint(self) -> None:
        class _RewriteMW:
            name = 'audit3'

            def before_model(self, state: Any) -> Jump | None:
                # 合法改写：保持 system 开头与本轮用户消息原样
                if len(state.messages) > 2:
                    state.replace_messages([state.messages[0], state.messages[1], state.messages[-1]])
                return None

        client = _AlwaysToolClient()
        app = run_app(client, [_RewriteMW()], max_rounds=1)
        self.assertEqual(len(app.checkpoints), 1, '改写经 replace_messages 落 checkpoint')
        self.assertEqual(
            [m['role'] for m in app.messages],
            ['user', 'assistant', 'tool', 'assistant'],
            '合法改写通过（保持本轮用户消息与配对完整），随后正常总结',
        )

    def test_改写删除本轮用户消息_报I4(self) -> None:
        class _DropUserMW:
            name = 'audit4'

            def before_model(self, state: Any) -> Jump | None:
                state.replace_messages([m for m in state.messages if m['role'] != 'user'])
                return None

        with self.assertRaisesRegex(RuntimeError, 'I4'):
            run_app(_TextOnceClient(), [_DropUserMW()])


if __name__ == '__main__':
    unittest.main()
