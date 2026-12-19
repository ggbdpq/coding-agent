import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { EOL } from 'node:os';

function check(args, scores, label) {
  const result = spawnSync('python3.13', ['top.py', ...args], { cwd: process.argv[2] });
  assert.equal(result.status, 0, result.stderr?.toString());
  assert.deepEqual(result.stdout, Buffer.from(scores.join(EOL) + EOL), label);
}
check([], ['95', '95', '88', '70'], '无旗标全量倒序');
check(['--limit', '2'], ['95', '95'], '--limit 2 只出前2');
check(['--limit', '99'], ['95', '95', '88', '70'], '超量打印全部');
console.log('PASS --limit 生效且默认行为不变');
