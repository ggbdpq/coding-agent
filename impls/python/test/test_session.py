"""会话持久化单测：append 静默失败契约——写失败（任何异常）不打断对话。

镜像 tcode core/session.ts 的纪律「记会话是锦上添花，不该打断对话」：
append 的静默不限于 OSError，任何写路径异常都不许穿透到对话层。
"""
from __future__ import annotations

from pathlib import Path
import tempfile
import unittest
from unittest import mock

from pcode.core.session import SessionStore


class AppendSilentTest(unittest.TestCase):
    def test_忽略坏行与同名目录(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = SessionStore(tmp)
            (Path(tmp) / 'bad.jsonl').mkdir()
            file = Path(tmp) / 'ok.jsonl'
            for bad in [b'\xff', b'null', b'{"type":"message","message":{}}']:
                file.write_bytes(bad + b'\n{"type":"message","message":{"role":"user","content":"hello"}}')
                self.assertEqual([s.label for s in store.list_recent(3)], ['hello'])
                self.assertEqual(store.load(str(file)), [{'role': 'user', 'content': 'hello'}])
                self.assertEqual(store.list_recent(-1), [])


    def test_快照写失败必须通知调用方(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = SessionStore(tmp)
            store.start({})
            for error in (OSError, PermissionError):
                with mock.patch('builtins.open', side_effect=error), self.assertRaises(error):
                    store.checkpoint([{'role': 'user', 'content': 'test'}])

    def test_append未start时直接返回(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = SessionStore(tmp)
            store.append({'role': 'user', 'content': 'hi'})  # 无会话文件，静默返回

    def test_append任何异常静默_永不打断对话(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = SessionStore(tmp)
            store.start({})
            for error in (OSError, RuntimeError, TypeError, ValueError, UnicodeError):
                with self.subTest(error=error), mock.patch('builtins.open', side_effect=error('磁盘炸了')):
                    store.append({'role': 'user', 'content': 'hi'})


if __name__ == '__main__':
    unittest.main()
