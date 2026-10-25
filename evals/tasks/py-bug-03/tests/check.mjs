import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from billing import discount_amount
assert abs(discount_amount(105, 15) - 15.75) < 1e-9, discount_amount(105, 15)
assert abs(discount_amount(100, 15) - 15.0) < 1e-9
assert abs(discount_amount(33, 33) - 10.89) < 1e-9
assert isinstance(discount_amount(10, 10), float)
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /ok/);
console.log('PASS 折扣四舍五入正确');
