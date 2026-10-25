import { spawnSync } from 'node:child_process';
const project = process.argv[2];
const r = spawnSync('python3.13', ['greet.py'], { cwd: project, encoding: 'utf8' });
if (r.status !== 0) { console.error(`FAIL 退出码 ${r.status}: ${r.stderr}`); process.exit(1); }
if (r.stdout.trim() !== 'Hello, 评测') { console.error(`FAIL 输出=${JSON.stringify(r.stdout.trim())}`); process.exit(1); }
console.log('PASS greet 输出正确');
