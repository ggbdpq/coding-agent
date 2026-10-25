"""逐条落盘与断尾修复（session-turn / event R8）：

- 落盘时机 = 每产生一条消息就 append（用户消息 push 后立即写，轮内消息逐条写）——
  工具执行中进程被强杀（SC-010 第一阶段）不再丢整轮；
- 断尾修复 = 轮内中断（turn 异常路径）与加载旧会话（session.load）复用同一个
  纯函数 repair_dangling_tool_calls，占位文案家族统一「（用户中止，未执行）」。
"""
from __future__ import annotations

import json
import os
import tempfile
import unittest
from types import SimpleNamespace
from typing import Any

from pcode.core.agent_loop import TurnDeps, run_turn
from pcode.core.repair import INTERRUPTED_TOOL_PLACEHOLDER, repair_dangling_tool_calls
from pcode.core.session import SessionStore
from pcode.core.turn import TurnHooks, run_user_turn
from pcode.kernel.plugin import ToolPlugin, define_plugin
from pcode.kernel.registry import Registry
from pcode.kernel.types import AgentEvent, ChatMessage, CompletionResult, YoloRef


def _tool_call_message() -> ChatMessage:
    return {
        'role': 'assistant',
        'content': None,
        'tool_calls': [
            {'id': 'c1', 'type': 'function', 'function': {'name': 'fake', 'arguments': '{}'}}
        ],
    }


class _FakeStore:
    """假会话存储：只记录 append 调用与调用时刻的快照标记。"""

    def __init__(self) -> None:
        self.appended: list[ChatMessage] = []

    def append(self, m: ChatMessage) -> None:
        self.appended.append(m)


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


def fake_app(provider: Any, store: _FakeStore) -> SimpleNamespace:
    return SimpleNamespace(
        config=SimpleNamespace(context_limit=1_000_000),
        registry=Registry().register(fake_tool),
        provider=provider,
        store=store,
        yolo=YoloRef(value=True),
        plan_mode=YoloRef(value=False),
        messages=[],
    )


class RepairFunctionTest(unittest.TestCase):
    def test_悬空调用补占位_已回应不补(self) -> None:
        messages: list[ChatMessage] = [
            {'role': 'user', 'content': '做'},
            _tool_call_message(),
        ]
        repaired = repair_dangling_tool_calls(messages)
        self.assertEqual(len(repaired), 1)
        self.assertEqual(repaired[0]['role'], 'tool')
        self.assertEqual(repaired[0]['tool_call_id'], 'c1')
        self.assertEqual(repaired[0]['content'], '（用户中止，未执行）')

        answered = messages + [{'role': 'tool', 'tool_call_id': 'c1', 'content': '好'}]
        self.assertEqual(repair_dangling_tool_calls(answered), [], '已回应不补')

    def test_只看from之后最后一个带tool_calls的assistant_多调用只补缺的(self) -> None:
        messages: list[ChatMessage] = [
            {'role': 'user', 'content': '做'},
            _tool_call_message(),  # 旧轮，已有回应
            {'role': 'tool', 'tool_call_id': 'c1', 'content': '好'},
            {
                'role': 'assistant',
                'content': None,
                'tool_calls': [
                    {'id': 'c2', 'type': 'function', 'function': {'name': 'fake', 'arguments': '{}'}},
                    {'id': 'c3', 'type': 'function', 'function': {'name': 'fake', 'arguments': '{}'}},
                ],
            },
            {'role': 'tool', 'tool_call_id': 'c2', 'content': '好'},
        ]
        repaired = repair_dangling_tool_calls(messages)
        self.assertEqual([m['tool_call_id'] for m in repaired], ['c3'], '只补最后一个 assistant 缺的回应')
        # from 之后没有带 tool_calls 的 assistant → 空数组
        self.assertEqual(repair_dangling_tool_calls(messages, from_index=len(messages)), [])
        self.assertEqual(repair_dangling_tool_calls([{'role': 'user', 'content': 'x'}]), [])

    def test_不修改入参(self) -> None:
        messages: list[ChatMessage] = [{'role': 'user', 'content': '做'}, _tool_call_message()]
        before = json.dumps(messages, ensure_ascii=False)
        repair_dangling_tool_calls(messages)
        self.assertEqual(json.dumps(messages, ensure_ascii=False), before)


class IncrementalPersistTest(unittest.TestCase):
    def test_用户消息在首个模型请求前已落盘(self) -> None:
        store = _FakeStore()

        class _CrashImmediately:
            def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
                raise KeyboardInterrupt()

        app = fake_app(_CrashImmediately(), store)
        with self.assertRaises(KeyboardInterrupt):
            run_user_turn(app, '输入不丢', TurnHooks(emit=lambda ev: None))
        self.assertEqual(
            [m['content'] for m in store.appended],
            ['输入不丢'],
            '用户消息已先行落盘（异常路径不重复补写）',
        )

    def test_轮内消息逐条落盘_不等轮末(self) -> None:
        store = _FakeStore()

        class _CheckDuringSecondCall:
            def __init__(self) -> None:
                self.n = 0

            def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
                self.n += 1
                roles = [m['role'] for m in store.appended]
                if self.n == 1:
                    # 第 1 次请求时只有用户消息已落盘（逐条写：assistant 尚未产生）
                    assert roles == ['user'], roles
                    return {'message': _tool_call_message()}
                if self.n == 2:
                    # 第 2 次请求前，第 1 轮的 assistant 与 tool 消息必须已逐条落盘（不等轮末）
                    assert roles == ['user', 'assistant', 'tool'], roles
                    return {'message': {'role': 'assistant', 'content': '完成'}}
                return {'message': {'role': 'assistant', 'content': '完成'}}

        app = fake_app(_CheckDuringSecondCall(), store)
        events: list[AgentEvent] = []
        run_user_turn(app, '做', TurnHooks(emit=events.append))
        self.assertEqual([m['role'] for m in store.appended], ['user', 'assistant', 'tool', 'assistant'])
        self.assertEqual(len(app.messages), 4, '内存序列与落盘一一对应，无重复补写')

    def test_工具执行中异常_占位补写落盘且复用同一修复函数(self) -> None:
        store = _FakeStore()

        def _interrupt_run(args: dict[str, Any]) -> str:
            raise KeyboardInterrupt()

        tool = define_plugin(
            ToolPlugin(
                name='fake',
                description='',
                parameters={'type': 'object', 'properties': {}},
                needs_permission=False,
                preview=lambda args: '',
                run=_interrupt_run,
            )
        )
        app = fake_app(_ToolThenTextStub(), store)
        app.registry = Registry().register(tool)
        with self.assertRaises(KeyboardInterrupt):
            run_user_turn(app, '做', TurnHooks(emit=lambda ev: None))
        self.assertEqual(
            [m['content'] for m in store.appended],
            ['做', None, INTERRUPTED_TOOL_PLACEHOLDER],
            '断尾占位与加载修复同一文案（家族契约）',
        )
        self.assertEqual(len(store.appended), len(app.messages), '落盘与内存条数一致')


class _ToolThenTextStub:
    """（占位 client：永远先要工具；实际在本文件各用例中被替换或只用到首轮。）"""

    def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
        if not any(m['role'] == 'tool' for m in messages):
            return {'message': _tool_call_message()}
        return {'message': {'role': 'assistant', 'content': '完成'}}


class RunTurnOnMessageTest(unittest.TestCase):
    def test_轮内每push一条消息就回调on_message(self) -> None:
        pushed: list[ChatMessage] = []
        client = _ToolThenTextStub()
        messages: list[ChatMessage] = [{'role': 'user', 'content': '做'}]
        run_turn(
            messages,
            TurnDeps(provider=client, tools=[fake_tool], on_message=pushed.append),
        )
        # user 由 turn 层负责；run_turn 内 push 的三条（assistant/tool/assistant）都回调
        self.assertEqual([m['role'] for m in pushed], ['assistant', 'tool', 'assistant'])


class LoadRepairTest(unittest.TestCase):
    def _store(self) -> tuple[SessionStore, str]:
        root = tempfile.mkdtemp(prefix='pcode-session-test-')
        self.addCleanup(lambda: __import__('shutil').rmtree(root, ignore_errors=True))
        return SessionStore(root), root

    def test_模拟崩溃后加载_悬空调用补占位首个请求不被拒(self) -> None:
        store, _ = self._store()
        store.start()
        file = store._file_path
        assert file is not None
        # 模拟工具执行中 SIGKILL：meta 之后只有 user 与 assistant(tool_calls) 两行
        with open(file, 'a', encoding='utf-8', newline='\n') as f:
            for m in (
                {'role': 'user', 'content': '跑一个耗时命令'},
                _tool_call_message(),
            ):
                f.write(json.dumps({'type': 'message', 'message': m}, ensure_ascii=False) + '\n')

        loaded = store.load(file)
        roles = [m['role'] for m in loaded]
        self.assertEqual(roles, ['user', 'assistant', 'tool'], '加载即补占位，悬空消除')
        self.assertEqual(loaded[-1]['tool_call_id'], 'c1')
        self.assertEqual(loaded[-1]['content'], '（用户中止，未执行）')
        # 消息序列对 API 合法：每个 tool_call 都有回应
        call_ids = {tc['id'] for m in loaded for tc in (m.get('tool_calls') or [])}
        reply_ids = {m['tool_call_id'] for m in loaded if m['role'] == 'tool'}
        self.assertEqual(call_ids, reply_ids)

    def test_正常会话加载不补占位(self) -> None:
        store, _ = self._store()
        store.start()
        file = store._file_path
        assert file is not None
        with open(file, 'a', encoding='utf-8', newline='\n') as f:
            for m in (
                {'role': 'user', 'content': '做'},
                _tool_call_message(),
                {'role': 'tool', 'tool_call_id': 'c1', 'content': '好'},
            ):
                f.write(json.dumps({'type': 'message', 'message': m}, ensure_ascii=False) + '\n')
        loaded = store.load(file)
        self.assertEqual([m['role'] for m in loaded], ['user', 'assistant', 'tool'])


if __name__ == '__main__':
    unittest.main()
