"""apply_patch 原子补丁单测：全预验通过才写入；任一失败零写入并逐条报告。"""
from __future__ import annotations

import os
import shutil
import tempfile
import unittest

from pcode.plugins.tools.apply_patch import plugin


def _read(path: str) -> str:
    with open(path, encoding='utf-8', newline='') as f:
        return f.read()


class ApplyPatchTest(unittest.TestCase):
    def _make_files(self) -> tuple[str, str]:
        directory = tempfile.mkdtemp(prefix='pcode-patch-test-')
        self.addCleanup(shutil.rmtree, directory, ignore_errors=True)
        a = os.path.join(directory, 'a.txt')
        b = os.path.join(directory, 'b.txt')
        with open(a, 'w', encoding='utf-8', newline='') as f:
            f.write('alpha\nbeta\n')
        with open(b, 'w', encoding='utf-8', newline='') as f:
            f.write('hello\n')
        return a, b

    def test_重复目标任意位置均不落盘(self) -> None:
        a, b = self._make_files()
        first = dict(file_path=a, old_string='alpha', new_string='A')
        other = dict(file_path=b, old_string='hello', new_string='B')
        for prefix in ('', './', 'folder/../', './folder/.././'):
            alias = os.path.join(os.path.dirname(a), prefix + 'a.txt')
            last = dict(file_path=alias, old_string='beta', new_string='C')
            for edits in ([first, other, last], [last, first, other], [other, last, first]):
                self.assertIn('同一文件', plugin.run({'edits': edits}))
                self.assertEqual((_read(a), _read(b)), ('alpha\nbeta\n', 'hello\n'))

    def test_任意位置缺失替换值都不落盘(self) -> None:
        a, b = self._make_files()
        for bad in [None, False, 0, [], {}]:
            for i in range(2):
                edits = [dict(file_path=a, old_string='alpha', new_string='A'),
                         dict(file_path=b, old_string='hello', new_string='B')]
                edits[i]['new_string'] = bad
                self.assertIn('错误', plugin.run({'edits': edits}))
                self.assertEqual((_read(a), _read(b)), ('alpha\nbeta\n', 'hello\n'))

    def test_全部预验通过_多文件一次应用(self) -> None:
        a, b = self._make_files()
        result = plugin.run(
            {
                'edits': [
                    {'file_path': a, 'old_string': 'alpha', 'new_string': 'ALPHA'},
                    {'file_path': b, 'old_string': 'hello', 'new_string': 'HELLO'},
                ]
            }
        )
        self.assertIn('已应用补丁：2 处编辑', result)
        self.assertEqual(_read(a), 'ALPHA\nbeta\n')
        self.assertEqual(_read(b), 'HELLO\n')

    def test_任一失败_零写入并逐条报告(self) -> None:
        a, b = self._make_files()
        result = plugin.run(
            {
                'edits': [
                    {'file_path': a, 'old_string': 'alpha', 'new_string': 'ALPHA'},
                    {'file_path': b, 'old_string': '不存在的原文', 'new_string': 'X'},
                ]
            }
        )
        self.assertIn('预验未通过', result)
        self.assertIn('未找到 old_string', result)
        self.assertEqual(_read(a), 'alpha\nbeta\n', '失败时 a 不应被改动')
        self.assertEqual(_read(b), 'hello\n')

    def test_多处出现未指定replace_all时拒绝该条(self) -> None:
        a, _ = self._make_files()
        result = plugin.run({'edits': [{'file_path': a, 'old_string': 'a', 'new_string': 'A'}]})
        self.assertIn('出现 3 次', result)
        self.assertEqual(_read(a), 'alpha\nbeta\n')


if __name__ == '__main__':
    unittest.main()
