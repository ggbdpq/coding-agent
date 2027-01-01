"""跑真实子进程与真实 pcode / rcode / ccode。用主动关闭的回环连接验证失败路径，不用外部模型。"""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from uuid import uuid4

ENTRY = Path(os.environ.get('NSH_TEST_ENTRY', Path(__file__).resolve().parents[1] / 'pcode_nsh.py')).resolve()
CODE = os.environ.get('NSH_TEST_BACKEND', 'pcode')


class DesktopTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name).resolve()
        self.project = self.home / '真实 项目'
        self.project.mkdir()
        self.key = uuid4().hex
        self.start()

    def start(self):
        env = dict(os.environ, HOME=str(self.home),
                   USERPROFILE=str(self.home), NO_PROXY='127.0.0.1')
        env[CODE.upper() + "_DATA_DIR"] = str(self.home/"data")
        self.child = subprocess.Popen([sys.executable, '-I', '-B', '-S', '-X', 'utf8', str(ENTRY), CODE],
                                      env=env, cwd=self.home, stdin=subprocess.PIPE,
                                      stdout=subprocess.PIPE, text=True, encoding='utf8')
        timer = threading.Timer(30, self.child.kill)
        timer.start()
        self.addCleanup(timer.cancel)
        self.addCleanup(self.close, self.child)
        packet = self.read()
        self.assertEqual(packet['hello'], CODE)
        self.assertIn('read', packet['state']['tools'])
        return packet['state']

    def close(self, child):
        child.stdin.close()
        if child.poll() is None:
            try:
                self.assertEqual(child.wait(timeout=5), 0)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
                raise
        child.stdout.close()

    def read(self):
        line = self.child.stdout.readline()
        self.assertNotIn(self.key, line)
        return json.loads(line)

    def send(self, kind, ok=True, **args):
        print(json.dumps(dict(kind=kind, **args)), file=self.child.stdin, flush=True)
        while True:
            reply = self.read()
            if 'ok' in reply:
                self.assertIs(reply['ok'], ok)
                return reply

    def test_reservation_and_isolation(self):
        self.send('send', False, text='未配置')
        self.send('prepare')
        self.send('project', False, path=str(self.project))
        self.send('new', False)
        self.send('cancel')
        self.send('project', path=str(self.project))
        self.send('select', False, id='../config.json')
        self.send('command', False, line='/yolo')
        result = self.send('command', line='/tools')['event']['output']
        self.assertIn('read', result)
        self.assertTrue(result.startswith(CODE + ' '))
        self.close(self.child)
        self.assertEqual(self.start()['project'], str(self.project))

    @unittest.skipIf(CODE == 'pcode', '仅原生工作进程可中断阻塞中的连接')
    def test_native_abort_and_next_turn(self):
        self.send('project', path=str(self.project))
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            sock.listen()
            sock.settimeout(6)
            model = dict(name='local', protocol='openai', limit=100000,
                         endpoint=f'http://127.0.0.1:{sock.getsockname()[1]}/v1')
            self.send('model', key=self.key, model=model)
            for text in ('停止测试', '中止后重启'):
                self.send('send', text=text)
                with sock.accept()[0]:
                    self.send('stop')
                    while True:
                        event = self.read().get('event', {})
                        if event.get('type') == 'turn_end':
                            self.assertEqual(event['reason'], 'aborted')
                            break
                self.send('prepare')
                self.send('cancel')

    def test_real_failed_turn_and_recovery(self):
        self.send('project', path=str(self.project))
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            sock.listen()
            sock.settimeout(6)
            def disconnect():
                try:
                    while True:
                        conn, _ = sock.accept()
                        conn.close()
                except OSError:
                    return
            threading.Thread(target=disconnect, daemon=True).start()
            model = dict(name='local', protocol='openai', limit=100000,
                         endpoint=f'http://127.0.0.1:{sock.getsockname()[1]}/v1')
            self.send('model', key=self.key, model=model)
            self.send('model', False, key='', model={**model, 'endpoint':model['endpoint']+'/other'})
            started = self.send('send', text='恢复测试')['state']
            sid = started['session']
            self.assertTrue(started['busy'])
            self.send('prepare', False)
            while True:
                packet = self.read()
                if packet.get('event', {}).get('type') == 'turn_end':
                    self.assertEqual(packet['event']['reason'], 'error')
                    self.assertFalse(packet['state']['busy'])
                    break
        self.send('rename', id=sid, title='重启前')
        self.send('pin', id=sid, pinned=True)
        self.close(self.child)
        state = self.start()
        self.assertFalse(state['hasKey'])
        self.assertEqual(state['title'], '重启前')
        self.assertEqual(state['rows'][0]['text'], '恢复测试')
        self.assertTrue(state['sessions'][0]['pinned'])
        self.assertNotIn(self.key, (self.home/'data/config.json').read_text('utf8'))
        self.send('archive', id=sid, archived=True)
        self.send('archive', id=sid, archived=False)
        self.assertEqual(self.send('select', id=sid)['state']['title'], '重启前')


if __name__ == '__main__':
    unittest.main()
