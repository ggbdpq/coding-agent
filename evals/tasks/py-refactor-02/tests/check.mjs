import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from shop import format_price, compute_total, in_stock, reserve
assert format_price(1999) == '¥19.99'
items = [{'price_cents': 500, 'qty': 2}, {'price_cents': 300, 'qty': 1}]
assert compute_total(items) == 1300
inv = {'A': 3, 'B': 0}
assert in_stock(inv, 'A') and not in_stock(inv, 'B')
assert reserve(inv, 'A', 2) is True and inv['A'] == 1
assert reserve(inv, 'B', 1) is False
from shop.pricing import compute_total as ct2
from shop.inventory import reserve as rs2
assert ct2(items) == 1300 and rs2(inv, 'A', 1) is True
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /ok/);
assert.ok(!existsSync(`${project}/shop.py`), '原 shop.py 应已移除（改为 shop/ 包）');
for (const f of ['shop/__init__.py', 'shop/pricing.py', 'shop/inventory.py']) {
  assert.ok(existsSync(`${project}/${f}`), `缺 ${f}`);
}
console.log('PASS 拆包后导入兼容且行为不变');
