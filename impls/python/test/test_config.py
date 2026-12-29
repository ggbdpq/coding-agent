import os
import unittest
from unittest.mock import patch

from pcode.kernel.config import load_config
from pcode.plugins.tools.pathguard import resolve_path


class AllowDirsTest(unittest.TestCase):
    def test_空配置不回退环境变量(self) -> None:
        env = {'PCODE_API_KEY': 'k', 'PCODE_MODEL': 'm', 'PCODE_BASE_URL': 'http://localhost'}
        with patch.dict(os.environ, env, clear=True):
            for n in range(1, 8):
                dirs = [f'..dir{i}' for i in range(n)]
                os.environ['PCODE_ALLOW_WRITE'] = os.pathsep.join(['', *dirs, ' '])
                with patch('pcode.kernel.config._read_json_config', return_value={'allowWriteDirs': []}):
                    self.assertEqual(load_config().allow_write_dirs, [])
                with patch('pcode.kernel.config._read_json_config', return_value={}):
                    self.assertEqual(load_config().allow_write_dirs, [os.path.realpath(d) for d in dirs])
                self.assertFalse(any(resolve_path(d).outside for d in dirs))
