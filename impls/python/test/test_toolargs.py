"""工具参数校验（agent-loop R4 / WP3）：非法或截断的参数不再静默变 {} 执行工具。

镜像 tcode core/toolargs.ts：判定表（截断 > 非法 JSON > schema 不符）、固定话术构成
（工具名 + 原始参数前 200 字符 + 必需字段列表）与 tool_error 事件三分类。
"""
from __future__ import annotations

import json
import unittest
from types import SimpleNamespace
from typing import Any

from pcode.core.agent_loop import TurnDeps, run_turn
from pcode.core.toolargs import parse_tool_args, tool_args_error_text
from pcode.core.turn import TurnHooks, run_user_turn
from pcode.kernel.plugin import ToolPlugin, define_plugin
from pcode.kernel.registry import Registry
from pcode.kernel.types import AgentEvent, ChatMessage, ChatOptions, CompletionResult, YoloRef

SCHEMA = {
    'type': 'object',
    'properties': {
        'file_path': {'type': 'string'},
        'count': {'type': 'integer'},
    },
    'required': ['file_path'],
}


class ParseToolArgsTest(unittest.TestCase):
    def test_合法json且required齐全_放行(self) -> None:
        r = parse_tool_args('{"file_path": "a.txt"}', SCHEMA)
        self.assertTrue(r['ok'])
        self.assertEqual(r['args'], {'file_path': 'a.txt'})

    def test_空串视作空对象放行_无required时(self) -> None:
        r = parse_tool_args('', {'type': 'object', 'properties': {}})
        self.assertTrue(r['ok'])
        self.assertEqual(r['args'], {})

    def test_非法json_判invalid_args不执行(self) -> None:
        r = parse_tool_args('{"file_path": "a.txt"', SCHEMA)
        self.assertFalse(r['ok'])
        self.assertEqual(r['kind'], 'invalid_args')

    def test_顶层不是对象_判invalid_args(self) -> None:
        for raw in ('[1,2]', '"text"', 'null', '3'):
            r = parse_tool_args(raw, SCHEMA)
            self.assertFalse(r['ok'])
            self.assertEqual(r['kind'], 'invalid_args', raw)

    def test_finish_reason为length_即使json合法也判truncated_args(self) -> None:
        r = parse_tool_args('{"file_path": "a.txt"}', SCHEMA, 'length')
        self.assertFalse(r['ok'])
        self.assertEqual(r['kind'], 'truncated_args')

    def test_缺required字段_判schema_mismatch(self) -> None:
        r = parse_tool_args('{"count": 1}', SCHEMA)
        self.assertFalse(r['ok'])
        self.assertEqual(r['kind'], 'schema_mismatch')
        self.assertIn('file_path', r['detail'])

    def test_required字段类型不符_判schema_mismatch(self) -> None:
        r = parse_tool_args('{"file_path": 3}', SCHEMA)
        self.assertFalse(r['ok'])
        self.assertEqual(r['kind'], 'schema_mismatch')


class ToolArgsErrorTextTest(unittest.TestCase):
    def test_话术含工具名_原始参数_必需字段(self) -> None:
        r = parse_tool_args('{"file_path": "a.txt"', SCHEMA)
        text = tool_args_error_text('write', r['raw'] if 'raw' in r else '{"file_path": "a.txt"', r, SCHEMA)
        self.assertIn('write', text)
        self.assertIn('{"file_path": "a.txt"', text)
        self.assertIn('file_path', text)
        self.assertIn('请重新生成完整、合法的参数', text)

    def test_原始参数超200字符截断加省略号(self) -> None:
        raw = 'x' * 300
        r = parse_tool_args(raw, {'type': 'object', 'properties': {}})
        text = tool_args_error_text('w', raw, r, {'type': 'object', 'properties': {}})
        self.assertIn('x' * 200 + '…', text)
        self.assertNotIn('x' * 201, text)

    def test_无required字段话术注明无(self) -> None:
        r = parse_tool_args('bad', {'type': 'object', 'properties': {}})
        text = tool_args_error_text('w', 'bad', r, {'type': 'object', 'properties': {}})
        self.assertIn('（无）', text)


# —— agent-loop 集成：非法/截断参数不执行工具，固定话术回灌 + tool_error 回调 ——


def _raw_tool_call(name: str, call_id: str, raw_args: str, finish_reason: str = 'tool_calls') -> ChatMessage:
    return {
        'role': 'assistant',
        'content': None,
        'tool_calls': [
            {'id': call_id, 'type': 'function', 'function': {'name': name, 'arguments': raw_args}}
        ],
    }


class _ScriptedClient:
    """按剧本回放：第 1 次回工具调用（可带 finish_reason），之后回最终文本。"""

    def __init__(self, raw_args: str, finish_reason: str = 'tool_calls') -> None:
        self._raw_args = raw_args
        self._finish_reason = finish_reason
        self.n = 0

    def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
        self.n += 1
        if self.n == 1:
            return {'message': _raw_tool_call('write', 'c1', self._raw_args), 'finish_reason': self._finish_reason}
        return {'message': {'role': 'assistant', 'content': '收尾'}}


class _RecordingTool:
    def __init__(self) -> None:
        self.called = False

    def run(self, args: dict[str, Any]) -> str:
        self.called = True
        return '不该被执行'


def fake_app(client: Any, tool: Any) -> SimpleNamespace:
    registry = Registry().register(tool)
    return SimpleNamespace(
        config=SimpleNamespace(context_limit=1_000_000),
        registry=registry,
        provider=client,
        store=SimpleNamespace(append=lambda m: None),
        yolo=YoloRef(value=True),
        plan_mode=YoloRef(value=False),
        messages=[],
    )


WRITE_SCHEMA = {
    'type': 'object',
    'properties': {'file_path': {'type': 'string'}, 'content': {'type': 'string'}},
    'required': ['file_path', 'content'],
}


class AgentLoopInvalidArgsTest(unittest.TestCase):
    def _run(self, raw_args: str, finish_reason: str = 'tool_calls') -> tuple[list[AgentEvent], _RecordingTool, list[ChatMessage]]:
        recorder = _RecordingTool()
        tool = define_plugin(
            ToolPlugin(
                name='write',
                description='',
                parameters=WRITE_SCHEMA,
                needs_permission=False,
                preview=lambda args: '',
                run=recorder.run,
            )
        )
        client = _ScriptedClient(raw_args, finish_reason)
        app = fake_app(client, tool)
        events: list[AgentEvent] = []
        run_user_turn(app, '做事', TurnHooks(emit=events.append))
        return events, recorder, app.messages

    def test_非法json参数_工具不执行且回灌固定话术与tool_error(self) -> None:
        raw = '{"file_path": "a.txt", "content": "HACKED"'
        events, recorder, messages = self._run(raw)
        self.assertFalse(recorder.called, '非法参数不得执行工具')
        tool_msgs = [m for m in messages if m['role'] == 'tool']
        self.assertEqual(len(tool_msgs), 1)
        text = tool_msgs[0]['content']
        self.assertIn('write', text, '话术含工具名')
        self.assertIn('HACKED', text, '话术含原始参数')
        self.assertIn('请重新生成完整、合法的参数', text)
        errors = [e for e in events if e.type == 'tool_error']
        self.assertEqual(len(errors), 1, '恰好一个 tool_error 事件')
        self.assertEqual(errors[0].kind, 'invalid_args')
        self.assertEqual(errors[0].call_id, 'c1')
        self.assertEqual(errors[0].name, 'write')

    def test_截断参数_即使json碰巧合法也不执行_判truncated_args(self) -> None:
        # finish_reason=length + 合法 JSON：内容可能只写了一半，一律不执行（R5）
        raw = json.dumps({'file_path': 'a.txt', 'content': 'half'})
        events, recorder, messages = self._run(raw, finish_reason='length')
        self.assertFalse(recorder.called, '截断参数不得执行工具')
        tool_msgs = [m for m in messages if m['role'] == 'tool']
        self.assertEqual(len(tool_msgs), 1)
        self.assertIn('write', tool_msgs[0]['content'])
        errors = [e for e in events if e.type == 'tool_error']
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0].kind, 'truncated_args')

    def test_缺required字段_判schema_mismatch且不执行(self) -> None:
        raw = json.dumps({'file_path': 'a.txt'})
        events, recorder, _ = self._run(raw)
        self.assertFalse(recorder.called)
        errors = [e for e in events if e.type == 'tool_error']
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0].kind, 'schema_mismatch')

    def test_合法参数照常执行_不发tool_error(self) -> None:
        raw = json.dumps({'file_path': 'a.txt', 'content': 'ok'})
        events, recorder, _ = self._run(raw)
        self.assertTrue(recorder.called)
        self.assertEqual([e for e in events if e.type == 'tool_error'], [])


# —— provider：finish_reason 归一化映射（specs/provider.md 映射表） ——


class FinishReasonMappingTest(unittest.TestCase):
    def test_openai映射表(self) -> None:
        from pcode.providers.openai import map_openai_finish_reason

        self.assertEqual(map_openai_finish_reason('stop'), 'stop')
        self.assertEqual(map_openai_finish_reason('tool_calls'), 'tool_calls')
        self.assertEqual(map_openai_finish_reason('function_call'), 'tool_calls')
        self.assertEqual(map_openai_finish_reason('length'), 'length')
        self.assertEqual(map_openai_finish_reason('content_filter'), 'content_filter')
        self.assertEqual(map_openai_finish_reason('weird'), 'unknown')
        self.assertEqual(map_openai_finish_reason(None), 'unknown')

    def test_anthropic映射表(self) -> None:
        from pcode.providers.anthropic import map_anthropic_stop_reason

        self.assertEqual(map_anthropic_stop_reason('end_turn'), 'stop')
        self.assertEqual(map_anthropic_stop_reason('stop_sequence'), 'stop')
        self.assertEqual(map_anthropic_stop_reason('tool_use'), 'tool_calls')
        self.assertEqual(map_anthropic_stop_reason('max_tokens'), 'length')
        self.assertEqual(map_anthropic_stop_reason('refusal'), 'content_filter')
        self.assertEqual(map_anthropic_stop_reason('weird'), 'unknown')
        self.assertEqual(map_anthropic_stop_reason(None), 'unknown')

    def test_openai流finish_reason透传到结果(self) -> None:
        from pcode.providers.openai import OpenAIProvider

        provider = OpenAIProvider('http://127.0.0.1:1/v1', 'k', 'm')
        frames = [
            {'choices': [{'delta': {'role': 'assistant'}}]},
            {
                'choices': [
                    {
                        'delta': {
                            'tool_calls': [
                                {
                                    'index': 0,
                                    'id': 'call_1',
                                    'type': 'function',
                                    'function': {'name': 'w', 'arguments': '{"a":'},
                                }
                            ]
                        }
                    }
                ]
            },
            {'choices': [{'delta': {}, 'finish_reason': 'length'}]},
            '[DONE]',
        ]
        lines: list[bytes] = []
        for f in frames:
            payload = f if isinstance(f, str) else json.dumps(f)
            lines.append(f'data: {payload}\n'.encode())
            lines.append(b'\n')
        provider._post = lambda messages, opts: iter(lines)  # type: ignore[method-assign]
        result = provider._attempt([], ChatOptions())
        self.assertEqual(result.get('finish_reason'), 'length')

    def test_anthropic流stop_reason透传到结果(self) -> None:
        from pcode.providers.anthropic import AnthropicProvider

        provider = AnthropicProvider('http://127.0.0.1:1', 'k', 'm')
        events = [
            {'type': 'message_start', 'message': {'usage': {'input_tokens': 1}}},
            {'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'tool_use', 'id': 't1', 'name': 'w'}},
            {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'input_json_delta', 'partial_json': '{"a":'}},
            {'type': 'message_delta', 'delta': {'stop_reason': 'max_tokens'}, 'usage': {'output_tokens': 2}},
        ]
        lines = []
        for e in events:
            lines.append(f'data: {json.dumps(e)}\n'.encode())
            lines.append(b'\n')
        provider._post = lambda messages, opts: iter(lines)  # type: ignore[method-assign]
        result = provider._attempt([], ChatOptions())
        self.assertEqual(result.get('finish_reason'), 'length')


if __name__ == '__main__':
    unittest.main()
