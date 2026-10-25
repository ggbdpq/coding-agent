"""轮内上下文治理（context 本质约束 1 / R1 / R3，WP2 移植）：清理 → 压缩 → 裁剪三步按序兜底，
治理挂轮前（at=turn_start，用户消息入列前）与每次模型调用前（at=model_call），
压缩预算同轮共享最多 2 次（按尝试计）。

镜像 tcode core/governance.ts + compact.ts 的 WP2 拆分：
- 摘要转写保留工具信息：`[assistant 调用] <工具名> <参数前 200 字符>`、
  `[tool 结果 <工具名>] <结果前 300 字符>（共 N 字符）`；
- E1 消融：PCODE_MIDTURN_GOVERNANCE=off 关闭轮内治理（轮前保留）；
- E2 消融：PCODE_COMPACT_SUMMARY=counts 工具信息降为条数统计。
"""
from __future__ import annotations

import unittest
from types import SimpleNamespace
from typing import Any

from pcode.core.compact import (
    COMPACT_MIN_MESSAGES,
    apply_compact,
    plan_compact,
    request_summary,
    tool_name_for,
)
from pcode.core.governance import (
    CLEAR_PLACEHOLDER_PREFIX,
    MAX_COMPACT_PER_TURN,
    governance_middleware,
    govern_turn_start,
    new_compact_budget,
)
from pcode.core.middleware import TurnState
from pcode.core.trim import estimate_tokens
from pcode.core.turn import TurnHooks, run_user_turn
from pcode.kernel.config import Ablation
from pcode.kernel.plugin import ToolPlugin, define_plugin
from pcode.kernel.registry import Registry
from pcode.kernel.types import AgentEvent, ChatMessage, ChatOptions, CompletionResult, Usage, YoloRef


def _tool_call(name: str, call_id: str, args: str = '{}') -> ChatMessage:
    return {
        'role': 'assistant',
        'content': None,
        'tool_calls': [
            {'id': call_id, 'type': 'function', 'function': {'name': name, 'arguments': args}}
        ],
    }


class _RecordingStore:
    def __init__(self) -> None:
        self.appended: list[ChatMessage] = []
        self.checkpoints: list[list[ChatMessage]] = []

    def append(self, m: ChatMessage) -> None:
        self.appended.append(m)

    def checkpoint(self, messages: list[ChatMessage]) -> None:
        self.checkpoints.append(list(messages))


def make_tool(output: str) -> Any:
    return define_plugin(
        ToolPlugin(
            name='read',
            description='',
            parameters={'type': 'object', 'properties': {}},
            needs_permission=False,
            preview=lambda args: '',
            run=lambda args: output,
        )
    )


class CompactSplitTest(unittest.TestCase):
    def test_toolNameFor向前找最近调用者(self) -> None:
        messages: list[ChatMessage] = [
            {'role': 'user', 'content': 'u'},
            _tool_call('read', 'c1'),
            {'role': 'tool', 'tool_call_id': 'c1', 'content': 'r'},
            _tool_call('write', 'c2'),
            {'role': 'tool', 'tool_call_id': 'c2', 'content': 'w'},
        ]
        self.assertEqual(tool_name_for(messages, 4), 'write')
        self.assertEqual(tool_name_for(messages, 2), 'read')
        self.assertIsNone(tool_name_for(messages, 0))

    def test_planCompact带保护用户_转写含工具名与截断片段(self) -> None:
        big_args = 'A' * 500
        big_result = 'R' * 900
        messages: list[ChatMessage] = [
            {'role': 'system', 'content': 's'},
            {'role': 'user', 'content': '旧任务'},
            _tool_call('write', 'c1', big_args),
            {'role': 'tool', 'tool_call_id': 'c1', 'content': big_result},
            {'role': 'user', 'content': '本轮任务'},  # protectedUserIndex = 4
        ]
        plan = plan_compact(messages, 4, 'full')
        self.assertEqual(plan['protected_user_index'], 4)
        # 转写含工具名、参数前 200 字符、结果前 300 字符与总字符数
        self.assertIn('[assistant 调用] write ' + 'A' * 200, plan['transcript'])
        self.assertNotIn('A' * 201, plan['transcript'])
        self.assertIn(f'[tool 结果 write] {"R" * 300}（共 900 字符）', plan['transcript'])
        self.assertIn('旧任务', plan['transcript'], '保护位之前的旧历史进转写')
        self.assertNotIn('本轮任务', plan['transcript'], '被保护的本轮用户消息不进转写')

    def test_planCompact无保护_走尾部切点(self) -> None:
        messages: list[ChatMessage] = [
            {'role': 'system', 'content': 's'},
            {'role': 'user', 'content': 'u1'},
            {'role': 'assistant', 'content': 'a1'},
            {'role': 'user', 'content': 'u2'},
            {'role': 'assistant', 'content': 'a2'},
            {'role': 'user', 'content': 'u3'},
        ]
        plan = plan_compact(messages, -1, 'full')
        self.assertEqual(plan['protected_user_index'], -1)
        # 理想切点 len-4=2 落在 assistant 上 → 向后扫到 user(u2)；摘要区 = [1, 3)
        self.assertEqual(plan['keep_start'], 3)
        self.assertIn('u1', plan['transcript'])
        self.assertNotIn('u3', plan['transcript'], '尾部保留的消息不进转写')

    def test_planCompact短历史转写为空_治理跳过压缩(self) -> None:
        # 与 TS 同构：5 条历史时理想切点=1（紧贴 system），摘要区为空 → plan.transcript 为空
        messages: list[ChatMessage] = [
            {'role': 'system', 'content': 's'},
            {'role': 'user', 'content': 'u1'},
            {'role': 'assistant', 'content': 'a1'},
            {'role': 'user', 'content': 'u2'},
            {'role': 'assistant', 'content': 'a2'},
        ]
        plan = plan_compact(messages, -1, 'full')
        self.assertEqual(plan['transcript'], '')

    def test_applyCompact_保护用户原位保留(self) -> None:
        messages: list[ChatMessage] = [
            {'role': 'system', 'content': 's'},
            {'role': 'user', 'content': '旧'},
            _tool_call('read', 'c1'),
            {'role': 'tool', 'tool_call_id': 'c1', 'content': 'r'},
            {'role': 'user', 'content': '本轮'},
        ]
        plan = plan_compact(messages, 4, 'full')
        next_msgs = apply_compact(messages, plan, '摘要正文')
        self.assertEqual(len(next_msgs), 3)
        self.assertEqual(next_msgs[0], messages[0])
        self.assertIn('摘要正文', next_msgs[1]['content'] or '')
        self.assertEqual(next_msgs[2], messages[4], '被保护用户消息原位保留')

    def test_requestSummary空摘要判失败(self) -> None:
        class _Empty:
            def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
                return {'message': {'role': 'assistant', 'content': None}}

        with self.assertRaisesRegex(ValueError, '空摘要'):
            request_summary(lambda msgs: _Empty().chat(msgs), '转写')

    def test_counts模式工具信息降为条数(self) -> None:
        messages: list[ChatMessage] = [
            {'role': 'system', 'content': 's'},
            {'role': 'user', 'content': 'u'},
            _tool_call('write', 'c1', 'A' * 300),
            {'role': 'tool', 'tool_call_id': 'c1', 'content': 'R' * 400},
            {'role': 'user', 'content': 'u2'},
            {'role': 'assistant', 'content': 'a2'},
            {'role': 'user', 'content': 'u3'},
        ]
        plan = plan_compact(messages, -1, 'counts')
        self.assertIn('(tool_calls: 1 个)', plan['transcript'])
        self.assertIn('tool: (输出 400 字符)', plan['transcript'])
        self.assertNotIn('write', plan['transcript'], 'counts 模式不含工具名')

    def test_COMPACT_MIN_MESSAGES为5(self) -> None:
        self.assertEqual(COMPACT_MIN_MESSAGES, 5)


class GovernanceUnitTest(unittest.TestCase):
    def _state(self, messages: list[ChatMessage], limit: int = 100_000) -> tuple[TurnState, list[Any], _RecordingStore]:
        events: list[Any] = []
        store = _RecordingStore()
        app = SimpleNamespace(config=SimpleNamespace(context_limit=limit), store=store)
        state = TurnState(messages=messages, mark=1, app=app, emit=events.append)

        def replace_messages(next_msgs: list[ChatMessage]) -> None:
            messages[:] = next_msgs
            store.checkpoint(next_msgs)

        state.replace_messages = replace_messages  # type: ignore[method-assign]

        def call_model(msgs: list[ChatMessage]) -> CompletionResult:
            state.model_calls += 1
            return {'message': {'role': 'assistant', 'content': '这是摘要'}}

        state.call_model = call_model  # type: ignore[method-assign]
        return state, events, store

    def test_清理保留最近3条_占位幂等(self) -> None:
        from pcode.core.governance import clear_old_tool_outputs

        messages: list[ChatMessage] = [
            {'role': 'system', 'content': 's'},
            {'role': 'user', 'content': 'u'},
            _tool_call('read', 'c1'),
            {'role': 'tool', 'tool_call_id': 'c1', 'content': 'B' * 6000},
            _tool_call('read', 'c2'),
            {'role': 'tool', 'tool_call_id': 'c2', 'content': 'B' * 6000},
            _tool_call('read', 'c3'),
            {'role': 'tool', 'tool_call_id': 'c3', 'content': 'B' * 6000},
            _tool_call('read', 'c4'),
            {'role': 'tool', 'tool_call_id': 'c4', 'content': 'B' * 6000},
        ]
        result = clear_old_tool_outputs(messages)
        self.assertEqual(result['cleared'], 1, '保留最近 3 条，只清最旧的 1 条')
        self.assertEqual(
            result['next'][3]['content'],
            f'{CLEAR_PLACEHOLDER_PREFIX}read 输出 6000 字符，需要时重新读取]',
        )
        self.assertGreater(result['saved_tokens'], 0)
        # 幂等：已是清理占位的不再替换
        again = clear_old_tool_outputs(result['next'])
        self.assertEqual(again['cleared'], 0)

    def test_同轮最多压缩2次_按尝试计预算共享(self) -> None:
        # 清理无物可省（空工具正文），裁剪也无处可裁（占位/空内容）；
        # 摘要重写后估算仍超阈值 → 每次治理都再压缩，预算 2 次后不再调用摘要模型
        big_args = 'A' * 4000
        messages: list[ChatMessage] = [
            {'role': 'system', 'content': 'S' * 30},
            {'role': 'user', 'content': 'h' * 3000},
            {'role': 'assistant', 'content': 'h' * 3000},
            {'role': 'user', 'content': 'U' * 30},  # protectedUserIndex = 3
            _tool_call('read', 'c1', big_args),
            {'role': 'tool', 'tool_call_id': 'c1', 'content': ''},
            _tool_call('read', 'c2', big_args),
            {'role': 'tool', 'tool_call_id': 'c2', 'content': ''},
        ]
        state, events, store = self._state(messages, limit=2000)
        state.mark = 3
        summary_calls = {'n': 0}

        def call_model(msgs: list[ChatMessage]) -> CompletionResult:
            summary_calls['n'] += 1
            state.model_calls += 1
            return {'message': {'role': 'assistant', 'content': '摘要'}}

        state.call_model = call_model  # type: ignore[method-assign]
        budget = new_compact_budget()
        self.assertEqual(budget.left, MAX_COMPACT_PER_TURN)
        self.assertEqual(MAX_COMPACT_PER_TURN, 2)

        mw = governance_middleware({'compact_budget': budget})
        assert mw.before_model is not None
        mw.before_model(state)
        self.assertEqual(summary_calls['n'], 1, '第一次治理压缩一次')
        mw.before_model(state)
        self.assertEqual(summary_calls['n'], 2, '仍超阈值：第二次治理用掉最后预算')
        mw.before_model(state)
        self.assertEqual(summary_calls['n'], 2, '预算耗尽：不再尝试压缩（按尝试计）')

    def test治理事件带at字段(self) -> None:
        messages: list[ChatMessage] = [
            {'role': 'system', 'content': 'S' * 30},
            {'role': 'user', 'content': 'U' * 30},
            _tool_call('read', 'c1', 'A' * 4000),
            {'role': 'tool', 'tool_call_id': 'c1', 'content': 'T' * 3000},
            _tool_call('read', 'c2'),
            {'role': 'tool', 'tool_call_id': 'c2', 'content': 'T' * 3000},
            _tool_call('read', 'c3'),
            {'role': 'tool', 'tool_call_id': 'c3', 'content': 'T' * 3000},
            _tool_call('read', 'c4'),
            {'role': 'tool', 'tool_call_id': 'c4', 'content': 'T' * 3000},
        ]
        state, events, _ = self._state(messages, limit=3000)
        state.model_calls = 1  # 模拟轮内：已发生过模型调用 → at=model_call
        mw = governance_middleware({'compact_budget': new_compact_budget()})
        assert mw.before_model is not None
        mw.before_model(state)
        edits = [e for e in events if getattr(e, 'type', '') == 'context_edit']
        self.assertGreaterEqual(len(edits), 1)
        self.assertEqual(edits[0].strategy, 'clear_tool_outputs')
        self.assertEqual(edits[0].at, 'model_call', 'modelCalls>0 时 at=model_call')

    def test_trimmed事件带at缺省None(self) -> None:
        from pcode.kernel.types import Trimmed

        self.assertIsNone(Trimmed(count=1).at)
        self.assertEqual(Trimmed(count=1, at='turn_start').at, 'turn_start')


class _GovernanceScriptedClient:
    """前 N 轮各要一次 read（工具输出 6000 字符），之后收尾文本。
    enforce_limit=True 时每次请求断言估算不超过 context_limit（SC-005 的单位级镜像）。"""

    def __init__(self, limit: int, tool_rounds: int = 5, enforce_limit: bool = True) -> None:
        self.limit = limit
        self.tool_rounds = tool_rounds
        self.enforce_limit = enforce_limit
        self.n = 0
        self.estimates: list[int] = []

    def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
        # 摘要类请求（治理的 callModel / 摘要器）按摘要应答
        if opts is not None and not getattr(opts, 'tools', None):
            first = messages[0].get('content') or '' if messages else ''
            if first.startswith('你是会话摘要器'):
                return {'message': {'role': 'assistant', 'content': '摘要'}}
        self.n += 1
        self.estimates.append(estimate_tokens(messages))
        if self.enforce_limit:
            assert estimate_tokens(messages) <= self.limit, f'请求 #{self.n} 估算击穿上限'
        has_tools = opts is not None and opts.tools
        if self.n <= self.tool_rounds:
            assert has_tools
            return {'message': _tool_call('read', f'c{self.n}')}
        return {'message': {'role': 'assistant', 'content': '收尾'}}


def governance_app(client: Any, store: _RecordingStore, limit: int, ablation: Ablation | None = None) -> SimpleNamespace:
    return SimpleNamespace(
        config=SimpleNamespace(context_limit=limit, ablation=ablation or Ablation()),
        registry=Registry().register(make_tool('B' * 6000)),
        provider=client,
        store=store,
        yolo=YoloRef(value=True),
        plan_mode=YoloRef(value=False),
        messages=[{'role': 'system', 'content': 'S' * 30}],
    )


class InRoundGovernanceTest(unittest.TestCase):
    def test_轮内超预算触发清理_请求估算不超限_零成本清理不产生摘要调用(self) -> None:
        limit = 10000
        client = _GovernanceScriptedClient(limit)
        store = _RecordingStore()
        app = governance_app(client, store, limit)
        events: list[AgentEvent] = []
        run_user_turn(app, '连读大文件', TurnHooks(emit=events.append))

        edits = [e for e in events if e.type == 'context_edit']
        self.assertGreaterEqual(len(edits), 1, '轮内治理触发清理')
        self.assertEqual(edits[0].strategy, 'clear_tool_outputs')
        self.assertEqual(edits[0].at, 'model_call')
        # 零成本清理足够：不产生压缩/裁剪事件与摘要调用
        self.assertEqual([e for e in events if e.type == 'compact'], [])
        self.assertEqual(client.n, 6, '5 轮读 + 收尾，无额外摘要请求')
        self.assertGreater(len(store.checkpoints), 0, '治理改写经 replace_messages 落 checkpoint')
        self.assertEqual(store.checkpoints[0][0].get('role'), 'system', 'checkpoint 携带改写后完整序列')

    def test_轮前治理在turn_start之后用户事件之前_摘要失败不产生compact(self) -> None:
        limit = 2000

        # 摘要模型失败 → 退裁剪兜底；断言事件顺序 turn_start → 治理事件(at=turn_start) → user
        class _BrokenSummaryClient(_GovernanceScriptedClient):
            def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
                if opts is not None and not getattr(opts, 'tools', None):
                    first = messages[0].get('content') or '' if messages else ''
                    if first.startswith('你是会话摘要器'):
                        raise RuntimeError('摘要服务不可用')
                return super().chat(messages, opts)

        client = _BrokenSummaryClient(limit, tool_rounds=1, enforce_limit=False)
        store = _RecordingStore()
        app = governance_app(client, store, limit)
        for i in range(4):
            app.messages.append(_tool_call('read', f'p{i}'))
            app.messages.append({'role': 'tool', 'tool_call_id': f'p{i}', 'content': 'B' * 6000})
        events: list[AgentEvent] = []
        run_user_turn(app, '继续任务', TurnHooks(emit=events.append))

        types_before_user = []
        for e in events:
            if e.type == 'user':
                break
            types_before_user.append(e.type)
        self.assertEqual(types_before_user[0], 'turn_start', 'turn_start 先于治理事件')
        self.assertIn('context_edit', types_before_user, '轮前清理触发')
        self.assertEqual(
            [e.at for e in events if e.type == 'context_edit'][0],
            'turn_start',
            '首次治理事件 at=turn_start（后续轮内治理再触发时 at=model_call）',
        )
        self.assertEqual([e for e in events if e.type == 'compact'], [], '摘要失败不产生 compact 事件')
        # 用户消息在治理后入列且落盘
        self.assertGreaterEqual(len(store.appended), 1)
        self.assertEqual(store.appended[0]['content'], '继续任务')

    def test_治理中止_本轮输入不入列不发user事件(self) -> None:
        limit = 2000

        class _InterruptingSummary:
            def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
                if len(messages) >= 2 and messages[0].get('content', '').startswith('你是会话摘要器'):
                    raise KeyboardInterrupt()
                return {'message': {'role': 'assistant', 'content': '收尾'}}

        client = _InterruptingSummary()
        store = _RecordingStore()
        app = governance_app(client, store, limit)
        for i in range(3):
            app.messages.append(_tool_call('read', f'p{i}'))
            app.messages.append({'role': 'tool', 'tool_call_id': f'p{i}', 'content': 'B' * 6000})
        events: list[AgentEvent] = []
        with self.assertRaises(KeyboardInterrupt):
            run_user_turn(app, '不该入列的输入', TurnHooks(emit=events.append))

        self.assertEqual([e for e in events if e.type == 'user'], [], '不发 user 事件')
        self.assertNotIn('不该入列的输入', [m.get('content') for m in app.messages], '本轮输入不入列')
        self.assertEqual(store.appended, [], '本轮输入不落盘')
        ends = [e for e in events if e.type == 'turn_end']
        self.assertEqual(len(ends), 1)
        self.assertEqual(ends[0].reason, 'aborted', '治理中止按 aborted 收尾（KeyboardInterrupt）')

    def test_E1消融off_轮内治理关闭_轮前保留(self) -> None:
        limit = 10000
        client = _GovernanceScriptedClient(limit, enforce_limit=False)
        store = _RecordingStore()
        ablation = Ablation(midturn_governance=False)
        app = governance_app(client, store, limit, ablation)
        events: list[AgentEvent] = []
        run_user_turn(app, '连读大文件', TurnHooks(emit=events.append))

        model_call_edits = [e for e in events if e.type == 'context_edit' and e.at == 'model_call']
        self.assertEqual(model_call_edits, [], 'E1 off：轮内治理不挂载')
        self.assertEqual(client.n, 6)
        self.assertGreater(
            max(client.estimates), limit, '无轮内治理时请求估算会突破预算（正是该开关要对照的漂移）'
        )

    def test_E2消融counts_摘要转写降条数(self) -> None:
        # 直接压：把转写模式透传到治理——构造压缩触发的轮内场景，截获摘要请求的转写内容
        limit = 2000
        captured: dict[str, str] = {}

        class _SummaryCapable:
            def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
                if len(messages) >= 2 and messages[0].get('content', '').startswith('你是会话摘要器'):
                    captured['transcript'] = messages[1].get('content') or ''
                    return {'message': {'role': 'assistant', 'content': '摘要'}}
                return {'message': {'role': 'assistant', 'content': '收尾'}}

        client = _SummaryCapable()
        store = _RecordingStore()
        ablation = Ablation(compact_summary='counts')
        app = governance_app(client, store, limit, ablation)
        app.registry = Registry().register(make_tool('B' * 6000))
        # 预置超预算历史（> COMPACT_MIN_MESSAGES，含一轮工具配对）
        app.messages.append({'role': 'user', 'content': '旧任务'})
        app.messages.append(_tool_call('read', 'p0', 'A' * 300))
        app.messages.append({'role': 'tool', 'tool_call_id': 'p0', 'content': 'B' * 6000})
        app.messages.append(_tool_call('read', 'p1'))
        app.messages.append({'role': 'tool', 'tool_call_id': 'p1', 'content': 'B' * 6000})
        events: list[AgentEvent] = []
        run_user_turn(app, '继续', TurnHooks(emit=events.append))
        self.assertIn('transcript', captured, '轮内治理触发压缩')
        self.assertIn('(tool_calls: 1 个)', captured['transcript'], 'counts 模式不含工具名与原文')
        self.assertNotIn('read', captured['transcript'])


class TurnStartBudgetTest(unittest.TestCase):
    def test_轮前治理触发清理与压缩并checkpoint_用户消息随后入列(self) -> None:
        limit = 6000
        client = _GovernanceScriptedClient(limit, tool_rounds=1, enforce_limit=False)
        store = _RecordingStore()
        app = governance_app(client, store, limit)
        for i in range(4):
            app.messages.append(_tool_call('read', f'p{i}'))
            app.messages.append({'role': 'tool', 'tool_call_id': f'p{i}', 'content': 'B' * 6000})
        events: list[AgentEvent] = []
        run_user_turn(app, '新任务', TurnHooks(emit=events.append))
        edits = [e for e in events if e.type == 'context_edit']
        self.assertGreaterEqual(len(edits), 1)
        self.assertEqual(edits[0].at, 'turn_start', '轮前治理事件 at=turn_start')
        self.assertEqual(store.appended[0]['content'], '新任务')
        self.assertGreater(len(store.checkpoints), 0, '轮前治理改写经 store.checkpoint 快照')


if __name__ == '__main__':
    unittest.main()
