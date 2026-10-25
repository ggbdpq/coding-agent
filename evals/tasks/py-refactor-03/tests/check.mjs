import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const project = process.argv[2];
function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}
for (const p of walk(project)) {
  const text = readFileSync(p, 'utf8');
  assert.ok(!/calc_total/.test(text), `${p} 仍引用 calc_total`);
}
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from price import compute_total
from invoice import invoice_total
from report import daily_report
items = [{"price_cents": 100, "qty": 2}]
assert compute_total(items) == 200
assert invoice_total(items) == 200
assert daily_report(items) == {"total": 200}
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
const t = spawnSync('python3.13', ['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.'], { cwd: project, encoding: 'utf8' });
assert.equal(t.status, 0, `可见测试应通过：${t.stderr}`);
assert.match(t.stderr, /OK/, 'unittest 摘要应为 OK');
console.log('PASS 改名同步完整且行为不变');
