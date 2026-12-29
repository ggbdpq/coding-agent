"""scoped 第四态权限（permission R2/R3b / WP4）：

- 四态决定 allow/deny/always/scoped；scoped = 按授权键的进程内会话记忆
  （Set<grantKey>，不持久化）；always（R3 契约）仍是会话级全局放行不变；
- 授权键缺省 = 工具名；bash 声明 `bash:<首词>`，复合命令（; && || | $() ` > < 换行）
  与解释器/包装器首词返回 None = 不可 scoped（壳保持原三档）；
- 声明 grant_key 的工具以其返回值为授权键（返回 None = 不可 scoped），未声明才兜底
  用工具名——两种情况不能合并成 `grant_key(args) or name`，否则复合命令会被兜底成可 scoped。
"""
from __future__ import annotations

import unittest
from types import SimpleNamespace
from typing import Any

from pcode.core.agent_loop import TurnDeps, run_turn
from pcode.core.permission import (
    PermissionDecision,
    PermissionRequest,
    create_permission_gate,
    grant_label_for,
)
from pcode.kernel.plugin import ToolPlugin, define_plugin
from pcode.kernel.types import ChatMessage, CompletionResult, YoloRef


class _FakeIO:
    """记录请求并按剧本应答的假权限 UI。"""

    def __init__(self, decisions: list[PermissionDecision]) -> None:
        self._decisions = list(decisions)
        self.requests: list[PermissionRequest] = []

    def ask(self, req: PermissionRequest) -> PermissionDecision:
        self.requests.append(req)
        return self._decisions.pop(0)


class GateDecisionTest(unittest.TestCase):
    def test_scoped按授权键记忆_其他工具仍询问(self) -> None:
        io = _FakeIO(['scoped'])
        yolo = YoloRef(value=False)
        grants: set[str] = set()
        gate = create_permission_gate(io, yolo, grants)

        self.assertTrue(gate('bash', '预览', 'bash:cp'), 'scoped 决定放行本键')
        self.assertEqual(grants, {'bash:cp'})
        self.assertFalse(yolo.value, 'scoped 不得等价会话级 yolo')
        # 另一工具（write）：闸门重新询问——scoped 记忆不跨键
        io2 = _FakeIO(['deny'])
        gate2 = create_permission_gate(io2, yolo, grants)
        self.assertFalse(gate2('write', '预览', 'write'))
        self.assertEqual(len(io2.requests), 1, 'write 未被 bash 的 scoped 放行')

    def test_scoped后同键免审_异键仍问(self) -> None:
        io = _FakeIO(['scoped', 'deny'])
        yolo = YoloRef(value=False)
        grants: set[str] = set()
        gate = create_permission_gate(io, yolo, grants)
        self.assertTrue(gate('bash', 'p1', 'bash:cp'))
        self.assertTrue(gate('bash', 'p2', 'bash:cp'), '同授权键第二次免审')
        self.assertFalse(gate('bash', 'p3', 'bash:rm'), '异键仍走询问')

    def test_always仍是会话级全局放行_R3回归锁(self) -> None:
        io = _FakeIO(['always'])
        yolo = YoloRef(value=False)
        gate = create_permission_gate(io, yolo, set())
        self.assertTrue(gate('write', 'p'))
        self.assertTrue(yolo.value, 'always 置会话级 yolo')
        # yolo 后任何工具不再询问
        self.assertTrue(gate('bash', 'p', 'bash:cp'))

    def test_不可scoped键请求不带键_壳保持原三档(self) -> None:
        io = _FakeIO(['allow'])
        gate = create_permission_gate(io, YoloRef(value=False), set())
        self.assertTrue(gate('bash', 'p', None))
        req = io.requests[0]
        self.assertIsNone(req.grant_key)
        self.assertIsNone(req.grant_label)

    def test_scoped答复遇空键不入记忆(self) -> None:
        # 与 TS 同构：scoped 无键时不写记忆，返回值仍按"非 deny"（该状态只能由壳误用触发，
        # repl UI 只在带 grant_key 的请求上接受 s 并返回 scoped——test_smoke 场景 F 覆盖 UI 面）
        io = _FakeIO(['scoped'])
        grants: set[str] = set()
        gate = create_permission_gate(io, YoloRef(value=False), grants)
        self.assertTrue(gate('bash', 'p', None))
        self.assertEqual(grants, set(), '空键不污染 scoped 记忆')

    def test_grantLabel文案(self) -> None:
        self.assertEqual(grant_label_for('bash:npm'), '本会话允许 npm 命令')
        self.assertEqual(grant_label_for('edit'), '本会话允许所有 edit')


# —— bash 工具的授权键（R3b 表格） ——


class BashGrantKeyTest(unittest.TestCase):
    def _key(self, command: str) -> str | None:
        from pcode.plugins.tools.bash import grant_key

        return grant_key({'command': command})

    def test_单一命令可scoped(self) -> None:
        self.assertEqual(self._key('cp notes/a.txt notes/b.txt'), 'bash:cp')
        self.assertEqual(self._key('npm test'), 'bash:npm')

    def test_复合命令不可scoped(self) -> None:
        for separator in ('&', '&&', '|', '||', ';', '\n', '\r'):
            for space in ('', ' '):
                self.assertIsNone(self._key(f'echo a{space}{separator}{space}echo b'))
        for command in (
            'cp a b; rm c',
            'cp a b && rm c',
            'cp a b || rm c',
            'cat a | grep x',
            'echo $(whoami)',
            'echo `whoami`',
            'cp a b > c',
            'cp a b < c',
            'cp a b\ncp c d',
        ):
            self.assertIsNone(self._key(command), command)

    def test_解释器包装器首词不可scoped(self) -> None:
        for first in ('bash', 'sh', 'zsh', 'fish', 'env', 'xargs', 'sudo', 'eval', 'exec', 'nohup', 'time'):
            self.assertIsNone(self._key(f'{first} something'), first)

    def test_空命令不可scoped(self) -> None:
        self.assertIsNone(self._key(''))


# —— agent_loop 接线：授权键解析与闸门传参 ——


class _ScriptedClient:
    def __init__(self, calls: list[tuple[str, str]]) -> None:
        self._calls = list(calls)
        self.n = 0

    def chat(self, messages: list[ChatMessage], opts: Any = None) -> CompletionResult:
        self.n += 1
        if self.n <= len(self._calls):
            name, call_id = self._calls[self.n - 1]
            return {
                'message': {
                    'role': 'assistant',
                    'content': None,
                    'tool_calls': [
                        {'id': call_id, 'type': 'function', 'function': {'name': name, 'arguments': '{}'}}
                    ],
                }
            }
        return {'message': {'role': 'assistant', 'content': '完成'}}


def _tool_call_msg(name: str, call_id: str) -> ChatMessage:
    return {
        'role': 'assistant',
        'content': None,
        'tool_calls': [
            {'id': call_id, 'type': 'function', 'function': {'name': name, 'arguments': '{}'}}
        ],
    }


class GateWiringTest(unittest.TestCase):
    def test_声明grantKey的工具按返回值传闸门_含None(self) -> None:
        seen: list[tuple[str, str | None]] = []

        def check(tool_name: str, preview: str, grant_key: str | None = None) -> bool:
            seen.append((tool_name, grant_key))
            return True

        def grant_key_fn(args: dict[str, Any]) -> str | None:
            return 'bash:cp'  # 声明即以其返回值为准

        tool = define_plugin(
            ToolPlugin(
                name='bash',
                description='',
                parameters={'type': 'object', 'properties': {}},
                needs_permission=True,
                preview=lambda args: '',
                run=lambda args: 'ok',
                grant_key=grant_key_fn,
            )
        )
        messages: list[ChatMessage] = [{'role': 'user', 'content': '做'}]
        run_turn(messages, TurnDeps(provider=_ScriptedClient([('bash', 'c1')]), tools=[tool], check=check))
        self.assertEqual(seen, [('bash', 'bash:cp')], '声明 grant_key：以返回值为授权键')

    def test_声明grantKey返回None_闸门收到None不兜底工具名(self) -> None:
        seen: list[tuple[str, str | None]] = []

        def check(tool_name: str, preview: str, grant_key: str | None = None) -> bool:
            seen.append((tool_name, grant_key))
            return True

        tool = define_plugin(
            ToolPlugin(
                name='bash',
                description='',
                parameters={'type': 'object', 'properties': {}},
                needs_permission=True,
                preview=lambda args: '',
                run=lambda args: 'ok',
                grant_key=lambda args: None,  # 复合命令：不可 scoped
            )
        )
        messages: list[ChatMessage] = [{'role': 'user', 'content': '做'}]
        run_turn(messages, TurnDeps(provider=_ScriptedClient([('bash', 'c1')]), tools=[tool], check=check))
        self.assertEqual(seen, [('bash', None)], '不能兜底成工具名（否则复合命令被当成可 scoped）')

    def test_未声明grantKey_兜底工具名(self) -> None:
        seen: list[tuple[str, str | None]] = []

        def check(tool_name: str, preview: str, grant_key: str | None = None) -> bool:
            seen.append((tool_name, grant_key))
            return True

        tool = define_plugin(
            ToolPlugin(
                name='write',
                description='',
                parameters={'type': 'object', 'properties': {}},
                needs_permission=True,
                preview=lambda args: '',
                run=lambda args: 'ok',
            )
        )
        messages: list[ChatMessage] = [{'role': 'user', 'content': '做'}]
        run_turn(messages, TurnDeps(provider=_ScriptedClient([('write', 'c1')]), tools=[tool], check=check))
        self.assertEqual(seen, [('write', 'write')])


if __name__ == '__main__':
    unittest.main()
