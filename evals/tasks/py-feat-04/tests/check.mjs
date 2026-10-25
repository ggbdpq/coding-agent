import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from orders import summarize
records = [
    {'category': 'fruit', 'amount': 10.0},
    {'category': 'meat', 'amount': 30.0},
    {'category': 'fruit', 'amount': 5.0},
    {'category': 'drink', 'amount': 15.0},
]
out = summarize(records)
assert list(out.items()) == [('meat', 30.0), ('drink', 15.0), ('fruit', 15.0)], out
ties = [{'category': 'b', 'amount': 5}, {'category': 'a', 'amount': 5}]
assert list(summarize(ties).items()) == [('a', 5), ('b', 5)], '同额按类目名升序'
assert summarize([]) == {}
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /ok/);
console.log('PASS 汇总排序语义正确');
