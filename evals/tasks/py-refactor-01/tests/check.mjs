import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from report import render_line
from exporter import export_row
from moneyfmt import format_money
assert render_line('n1', 1234) == 'n1: 12.34'
assert export_row('n2', 5) == 'n2,0.05'
assert format_money(1000) == '10.00'
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /ok/);
let defs = 0;
for (const f of readdirSync(`${project}`)) {
  if (f.endsWith('.py')) defs += (readFileSync(`${project}/${f}`, 'utf8').match(/def format_money/g) ?? []).length;
}
assert.equal(defs, 1, `format_money 定义应恰好 1 处，实际 ${defs}`);
console.log('PASS 收敛完成且行为不变');
