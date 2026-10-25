import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from sessions import cleanup
out = cleanup({'a': 1, 'b': 2, 'c': 3}, {'b', 'c'})
assert out == {'a': 1}, out
assert cleanup({}, set()) == {}
assert cleanup({'k': None}, {'missing'}) == {'k': None}
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /ok/);
console.log('PASS 字典清理不再迭代爆雷');
