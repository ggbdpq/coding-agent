import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from cart import add_item
a = add_item('apple')
b = add_item('banana')
assert a == ['apple'], a
assert b == ['banana'], b
base = ['x']
assert add_item('y', base) == ['x', 'y']
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /ok/);
console.log('PASS 可变默认参数已修复');
