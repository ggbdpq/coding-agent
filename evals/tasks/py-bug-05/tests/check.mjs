import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from dispatch import dispatch

class Flaky:
    def __init__(self, fail_on):
        self.fail_on = set(fail_on)
        self.sent = []
    def send(self, msg):
        if msg in self.fail_on:
            self.fail_on.discard(msg)  # 失败一次后恢复
            raise ConnectionError(msg)
        self.sent.append(msg)

t = Flaky(['b'])
out = dispatch(t, ['a', 'b', 'c'])
assert out == ['a', 'c', 'b'], out  # 首次成功顺序：a、c 第1轮，b 第2轮
assert t.sent == ['a', 'c', 'b'], t.sent  # 不得重发已成功的 a/c
print('sent ok')

class Always:
    def __init__(self):
        self.sent = []
    def send(self, msg):
        self.sent.append(msg)
        raise ValueError('down')

t2 = Always()
out2 = dispatch(t2, ['x', 'y'])
assert out2 == [], out2
assert t2.sent.count('x') == 3, t2.sent  # 每轮各试一次，不重复叠加
print('retry ok')

class Keyboard:
    def send(self, msg):
        raise KeyboardInterrupt()

try:
    dispatch(Keyboard(), ['k'])
    raise AssertionError('KeyboardInterrupt 被吞')
except KeyboardInterrupt:
    pass
print('interrupt ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /sent ok/);
assert.match(r.stdout, /retry ok/);
assert.match(r.stdout, /interrupt ok/);
console.log('PASS 重试不再重复投递且异常语义正确');
