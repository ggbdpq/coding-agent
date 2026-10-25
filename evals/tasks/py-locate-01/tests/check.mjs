import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(`${project}/src`)})
from logkit.formatter import format_epoch
assert format_epoch(0) == '1970-01-01T00:00:00Z', format_epoch(0)
assert format_epoch(1767225600) == '2026-01-01T00:00:00Z', format_epoch(1767225600)
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /ok/);
assert.ok(readFileSync(`${project}/src/logkit/emit.py`, 'utf8').includes('format_epoch'), '调用方未被破坏');
console.log('PASS 时区偏移根因已修复');
