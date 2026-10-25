"""轮次上限（agent-loop R2）：上限可配、到限先发 limit 事件、强制总结请求不带工具 schema。

到限不是失败：turn_end 仍为 completed，原因由 limit 事件表达（event.md 修订草案）。
"""
from __future__ import annotations

import os
import unittest
from types import SimpleNamespace
from typing import Any

from pcode.core.agent_loop import TurnDeps, run_turn
from pcode.core.turn import TurnHooks, run_user_turn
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


class _AlwaysToolCallClient:
    """每次都要求同一个工具调用，并记录每次请求是否带 tools schema。"""

    def __init__(self) -> None:
        self.request_log: list[bool | None] = []  # None=总结类轮外调用不记

    def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
        self.request_log.append(bool(opts.tools) if opts is not None else None)
        return {'message': _tool_call('fake', f'c{len(self.request_log)}')}


def fake_app(client: Any, tools: list[Any]) -> SimpleNamespace:
    registry = Registry()
    for t in tools:
        registry = registry.register(t)
    return SimpleNamespace(
        config=SimpleNamespace(context_limit=1_000_000),
        registry=registry,
        provider=client,
        store=SimpleNamespace(append=lambda m: None),
        yolo=YoloRef(value=True),
        plan_mode=YoloRef(value=False),
        messages=[],
    )


class LimitEventTest(unittest.TestCase):
    def test_到限先发limit事件再不带工具强制总结(self) -> None:
        client = _AlwaysToolCallClient()
        app = fake_app(client, [fake_tool])
        events: list[AgentEvent] = []
        run_user_turn(app, '做事', TurnHooks(emit=events.append))

        limits = [e for e in events if e.type == 'limit']
        self.assertEqual(len(limits), 1, '到限恰发一个 limit 事件')
        limit = limits[0]
        self.assertEqual(limit.kind, 'model_calls')
        self.assertEqual(limit.limit, 40, '缺省上限 40')
        self.assertEqual(limit.behavior, 'summarize')
        # 40 轮带工具 + 1 次总结；总结请求不带工具 schema
        self.assertEqual(len(client.request_log), 41)
        self.assertTrue(all(client.request_log[:40]), '前 40 次请求带 tools')
        self.assertFalse(client.request_log[40], '强制总结请求不带 tools schema')
        end = events[-1]
        self.assertEqual(end.type, 'turn_end')
        self.assertEqual(end.reason, 'completed', '到限不是失败')

    def test_未到限自然收尾不发limit事件(self) -> None:
        class _ToolThenText:
            def __init__(self) -> None:
                self.n = 0

            def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
                self.n += 1
                if self.n == 1:
                    return {'message': _tool_call('fake', 'c1')}
                return {'message': {'role': 'assistant', 'content': '完成'}}

        client = _ToolThenText()
        app = fake_app(client, [fake_tool])
        events: list[AgentEvent] = []
        run_user_turn(app, '做事', TurnHooks(emit=events.append))
        self.assertEqual([e for e in events if e.type == 'limit'], [], '自然收尾不发 limit')

    def test_max_rounds可配_按配置轮数熔断(self) -> None:
        client = _AlwaysToolCallClient()
        events: list[AgentEvent] = []
        messages: list[ChatMessage] = [{'role': 'user', 'content': '做事'}]
        run_turn(
            messages,
            TurnDeps(
                provider=client,
                tools=[fake_tool],
                max_rounds=2,
                on_event=events.append,
            ),
        )
        limits = [e for e in events if e.type == 'limit']
        self.assertEqual(len(limits), 1)
        self.assertEqual(limits[0].limit, 2)
        self.assertEqual(len(client.request_log), 3, '2 轮带工具 + 1 次总结')
        self.assertFalse(client.request_log[2], '总结请求不带 tools')


class MaxToolRoundsConfigTest(unittest.TestCase):
    def _load(self, rounds: str | None) -> Any:
        from pcode.kernel.config import load_config

        old = {k: os.environ.get(k) for k in (
            'PCODE_API_KEY', 'PCODE_BASE_URL', 'PCODE_MODEL', 'PCODE_MAX_TOOL_ROUNDS', 'PCODE_APPROVAL',
            'PCODE_PROTOCOL', 'PCODE_ALLOW_WRITE', 'PCODE_CONTEXT_LIMIT',
        )}
        os.environ['PCODE_API_KEY'] = 'k'
        os.environ['PCODE_BASE_URL'] = 'http://127.0.0.1:1/v1'
        os.environ['PCODE_MODEL'] = 'm'
        if rounds is None:
            os.environ.pop('PCODE_MAX_TOOL_ROUNDS', None)
        else:
            os.environ['PCODE_MAX_TOOL_ROUNDS'] = rounds
        try:
            return load_config()
        finally:
            for k, v in old.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    def test_缺省40_环境变量可覆盖(self) -> None:
        self.assertEqual(self._load(None).max_tool_rounds, 40)
        self.assertEqual(self._load('7').max_tool_rounds, 7)

    def test_非法值报错不静默回退(self) -> None:
        for bad in ('0', '-3', 'abc', '2.5'):
            with self.assertRaises(RuntimeError, msg=bad):
                self._load(bad)


if __name__ == '__main__':
    unittest.main()
