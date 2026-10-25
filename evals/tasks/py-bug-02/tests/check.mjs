import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from batch import process
assert process(['a', 'b', 'c']) == ['a', 'b', 'c']
assert process(['only']) == ['only']
assert process([]) == []
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /ok/);
console.log('PASS 遍历边界已修复');
