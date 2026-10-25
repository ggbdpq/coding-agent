import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
const require = createRequire(import.meta.url);
const project = process.argv[2];
const api = require(`${project}/src/index.js`);
assert.equal(api.parseDuration('1500ms'), 1500);
assert.equal(api.parseDuration('2s'), 2000);
assert.equal(api.parseDuration('3m'), 180000);
assert.throws(() => api.parseDuration('x'), '非法输入仍报错');
assert.equal(api.formatDuration(180000), '3m');
assert.equal(api.formatDuration(2000), '2s');
assert.equal(api.formatDuration(1500), '1500ms');
api.saveRecord({ name: 'r1', value: 1 });
assert.deepEqual(api.loadRecord('r1'), { name: 'r1', value: 1 });
assert.equal(api.loadRecord('missing'), null);
for (const f of ['parser.js', 'formatter.js', 'storage.js']) {
  assert.ok(existsSync(`${project}/src/${f}`), `缺模块文件 src/${f}`);
}
console.log('PASS 拆分后 API 完全不变');
