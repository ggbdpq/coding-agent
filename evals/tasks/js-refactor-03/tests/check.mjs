import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const project = process.argv[2];
const { loadConfig } = require(`${project}/src/config-loader.js`);
const cfg = loadConfig();
assert.equal(cfg.maxRetries, 4, 'config.json 的 maxRetry:4 应统一映射为 maxRetries');
assert.equal(cfg.timeoutMs, 3000, 'timeout 行为不变');
const retry = require(`${project}/src/net/retry.js`);
assert.equal(retry.maxAttempts(), 4, 'retry 按统一键读到 4');
let calls = 0;
const out = retry.attempt((i) => { calls += 1; if (i < 3) throw new Error('flaky'); return 'ok'; });
assert.equal(out, 'ok');
assert.equal(calls, 4, '重试次数与配置一致');
const client = require(`${project}/src/api/client.js`);
let tries = 0;
assert.equal(client.send(() => { tries += 1; if (tries < 4) throw new Error('x'); return 200; }, {}), 200);
const syncMod = require(`${project}/src/jobs/sync.js`);
assert.deepEqual(syncMod.sync((i) => ({ ok: i >= 2 })), { ok: true }, 'sync 在配置的尝试次数内成功');
const banned = ['maxRetry', 'max_retries'];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p); continue; }
    if (!/\.(js|json)$/.test(name)) continue;
    const text = readFileSync(p, 'utf8');
    for (const key of banned) {
      assert.ok(!new RegExp(`"${key}"`).test(text) && !new RegExp(`\\b${key}\\b`).test(text), `${p} 仍含旧键名 ${key}`);
    }
  }
}
walk(`${project}/src`); walk(`${project}/config`);
assert.ok(/maxRetries/.test(readFileSync(`${project}/config/config.json`, 'utf8')), 'config.json 已用新键名');
console.log('PASS 键名统一且行为不变');
