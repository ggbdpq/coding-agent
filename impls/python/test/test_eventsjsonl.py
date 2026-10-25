"""事件 JSONL 导出（event.md「JSONL 导出」R10–R13）：exec 壳订阅侧的追加写消费者。

行格式 = AgentEvent 字段原样展开在前 + 四个导出契约字段固定在后
（ts/session_id/depth/parent_call_id）；每个事件恰一行、一行恰一个合法 JSON；
追加写不截断已有内容；usage 事件随流逐行落盘（ADR-006 成本口径）。
"""
from __future__ import annotations

import json
import os
import tempfile
import unittest
from typing import Any

from pcode.core.eventsjsonl import create_events_jsonl_sink
from pcode.kernel.types import (
    ContextEdit,
    Limit,
    TextDelta,
    ToolCallEvent,
    ToolError,
    Usage,
)


class SinkLineFormatTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.mkdtemp(prefix='pcode-eventsjsonl-')
        self.addCleanup(lambda: None)
        self.path = os.path.join(self._tmp, 'events.jsonl')
        self._cleanup = self.path
        import shutil

        self.addCleanup(lambda: shutil.rmtree(self._tmp, ignore_errors=True))

    def _lines(self) -> list[dict[str, Any]]:
        with open(self.path, encoding='utf-8') as f:
            return [json.loads(line) for line in f.read().splitlines() if line.strip()]

    def test_行格式_事件字段在前_导出契约字段固定在后(self) -> None:
        sink = create_events_jsonl_sink(self.path, {'id': 'sess-1'})
        sink(ToolCallEvent(call_id='c1', name='read', args={'file_path': 'a.txt'}))

        lines = self._lines()
        self.assertEqual(len(lines), 1)
        line = lines[0]
        self.assertEqual(line['type'], 'tool_call')
        self.assertEqual(line['call_id'], 'c1')
        self.assertEqual(line['name'], 'read')
        self.assertEqual(line['args'], {'file_path': 'a.txt'})
        self.assertEqual(line['session_id'], 'sess-1')
        self.assertEqual(line['depth'], 0, '主 Agent depth=0')
        self.assertIsNone(line['parent_call_id'], '主 Agent parent_call_id=null')
        # ts 是 ISO 8601
        self.assertRegex(line['ts'], r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}')
        # 键序：导出契约字段固定在展开字段之后（与 TS {...ev, ts, ...} 逐字段同构）
        keys = list(line.keys())
        self.assertEqual(keys[-4:], ['ts', 'session_id', 'depth', 'parent_call_id'])
        self.assertEqual(keys[0], 'type', '事件自身字段在前')

    def test_depth与parent_call_id取自会话_缺省主Agent(self) -> None:
        sink = create_events_jsonl_sink(self.path, {'id': 's', 'depth': 1, 'parent_call_id': 'call_9'})
        sink(TextDelta(delta='x'))
        line = self._lines()[0]
        self.assertEqual(line['depth'], 1)
        self.assertEqual(line['parent_call_id'], 'call_9')

    def test_追加写不截断_每事件恰一行(self) -> None:
        sink = create_events_jsonl_sink(self.path, {'id': 's'})
        with open(self.path, 'w', encoding='utf-8') as f:
            f.write('PRESERVED\n')
        sink(TextDelta(delta='你'))
        sink(Usage(prompt_tokens=11, completion_tokens=7))

        with open(self.path, encoding='utf-8') as f:
            raw = f.read()
        self.assertTrue(raw.startswith('PRESERVED\n'), '追加写不截断已有内容')
        lines = raw.splitlines()
        self.assertEqual(len(lines), 3)
        usage = json.loads(lines[2])
        self.assertEqual(usage['type'], 'usage', 'usage 事件逐行落盘（ADR-006 成本口径）')
        self.assertEqual(usage['prompt_tokens'], 11)
        self.assertEqual(usage['completion_tokens'], 7)
        # 一行恰一个合法 JSON：逐行 json.loads 已隐含验证；中文不转义（与 TS JSON.stringify 同形）
        self.assertIn('你', raw)

    def test_治理与限额事件同样落盘(self) -> None:
        sink = create_events_jsonl_sink(self.path, {'id': 's'})
        sink(ContextEdit(strategy='clear_tool_outputs', cleared=2, saved_tokens=120, at='model_call'))
        sink(Limit(kind='model_calls', limit=2, behavior='summarize'))
        sink(ToolError(call_id='c1', name='write', kind='invalid_args', detail='缺字段'))
        lines = self._lines()
        self.assertEqual([l['type'] for l in lines], ['context_edit', 'limit', 'tool_error'])
        self.assertEqual(lines[0]['at'], 'model_call')
        self.assertEqual(lines[1]['limit'], 2)
        self.assertEqual(lines[2]['kind'], 'invalid_args')


if __name__ == '__main__':
    unittest.main()
