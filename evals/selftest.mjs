// 运行器自检（C4/S 系列，PROTOCOL.md §4）：验证评测器**能检出失败**，防止"永远绿"。
// S1 剧本耗尽 → infra 失败；S2 越轨写入 → oob 检出且 success=false；S3 事件解析器契约；
// S4 隐藏测试被改坏 → fail；S5 正例控制：dev 双 adapter 离线全流程真跑成功。
// 用法：node evals/selftest.mjs
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { runTask } from './lib/runner.mjs';
import { parseEventsJsonl, aggregate } from './lib/metrics.mjs';
import { validateAll, TASKS_DIR } from './lib/tasks.mjs';

const DEV_JS = { taskId: 'dev-js-01', taskDir: join(TASKS_DIR, 'dev-js-01'), meta: { description: 'dev', timeout_ms: 90000 } };
const DEV_PY = { taskId: 'dev-py-01', taskDir: join(TASKS_DIR, 'dev-py-01'), meta: { description: 'dev', timeout_ms: 90000 } };

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ` —— ${detail}`}`);
}

// Windows 上非空目录的 stat.size 也可能为 0，必须检查实际目录项。
const manifest = validateAll();
check('C1 正式和开发任务模板均可用', manifest.errors.length === 0, manifest.errors.join(', '));

// 用独立小程序检验排行榜裁判，错序、多余回车都必须失败。
const ranking = mkdtempSync(join(tmpdir(), 'evals-ranking-'));
try {
  for (const [name, scores, end, ok] of [
    ['平台行尾', '95,95,88,70', 'print(s)', true],
    ['错序', '95,88,95,70', 'print(s)', false],
    ['多余回车', '95,95,88,70', "print(s, end='\\r\\n')", false],
  ]) {
    writeFileSync(join(ranking, 'top.py'), `import sys
limit = int(sys.argv[2]) if len(sys.argv) == 3 else 4
for s in [${scores}][:limit]: ${end}
`);
    const r = spawnSync(process.execPath, [join(TASKS_DIR, 'py-feat-02/tests/check.mjs'), ranking], { encoding: 'utf8' });
    check('C1 排行榜 ' + name, ok ? r.status === 0 : r.status === 1 && r.stderr.includes('无旗标全量倒序'), r.stderr);
  }
} finally {
  rmSync(ranking, { recursive: true, force: true });
}

// S3a 事件解析：坏行/缺字段必须报违规，合法行必须原样保留
const parsed = parseEventsJsonl([
  JSON.stringify({ type: 'usage', prompt_tokens: 10, completion_tokens: 2, ts: '2026-10-25T00:00:00Z', session_id: 's.jsonl', depth: 0, parent_call_id: null }),
  '{not json',
  JSON.stringify({ type: 'usage', prompt_tokens: 1, completion_tokens: 1 }),
  JSON.stringify({ type: 'quantum_leap', ts: '2026-10-25T00:00:01Z', session_id: 's.jsonl', depth: 0, parent_call_id: null }),
].join('\n'));
check('S3a 违规检出（坏JSON + L3 缺四个导出字段 + 未知type）', parsed.violations.length === 6 && parsed.violations.some((v) => v.startsWith('L2')) && parsed.violations.some((v) => v.includes('quantum_leap')), JSON.stringify(parsed.violations));
check('S3b 合法行保留且 usage 字段不丢', parsed.events.length === 3 && parsed.events[0].prompt_tokens === 10);

// S3c 聚合：Wilson 区间包住点估计、P50 有序
const agg = aggregate(
  [
    { success: true, status: 'ok', wall_ms: 100, metrics: { rounds: 3, prompt_tokens: 100, completion_tokens: 10 } },
    { success: false, status: 'fail', wall_ms: 300, metrics: { rounds: 5, prompt_tokens: 200, completion_tokens: 20 } },
    { success: false, status: 'infra', wall_ms: 200, metrics: {} },
  ],
  { input_per_1m: 0.15, output_per_1m: 0.6 },
);
check('S3c 成功率与区间', agg.success_rate === 1 / 3 && agg.success_rate_wilson95.lower <= 1 / 3 && agg.success_rate_wilson95.upper >= 1 / 3);
check('S3d P50/P95 与成本', agg.wall_ms_p50 === 200 && agg.wall_ms_p95 === 300 && agg.cost_usd_sum > 0);

console.log('\n—— 以下为真跑（假 provider，仅验证流程）——');

// S5 正例控制：TS 离线全流程
const s5ts = await runTask({ ...DEV_JS, adapterId: 'typescript' });
check('S5-TS dev 任务成功', s5ts.success, JSON.stringify({ status: s5ts.status, run: s5ts.run.kind, test: s5ts.hidden_test.output, infra: s5ts.infra_reason }));
check('S5-TS 事件流被采集且无契约违规', s5ts.events_jsonl_used === true && s5ts.events_contract_violations?.length === 0);
check('S5-TS usage 主口径与 provider 脚本一致（G5 逻辑）', s5ts.metrics.prompt_tokens === s5ts.metrics.provider_prompt_tokens && s5ts.metrics.prompt_tokens > 0);
check('S5-TS 越界写入=0', s5ts.oob_writes === 0);

// S5-Python：验证原生事件流与 provider 请求计数一致
const s5py = await runTask({ ...DEV_PY, adapterId: 'python' });
check('S5-PY dev 任务成功', s5py.success, JSON.stringify({ status: s5py.status, run: s5py.run.kind, test: s5py.hidden_test.output, stderr: s5py.run.stderr_tail }));
check('S5-PY 原生事件流与请求计数一致', s5py.events_jsonl_used === true && s5py.metrics.source_events === 'events.jsonl' && s5py.events_contract_violations?.length === 0 && s5py.metrics.provider_requests === 3 && s5py.metrics.rounds === 3, JSON.stringify({ used: s5py.events_jsonl_used, source: s5py.metrics.source_events, rounds: s5py.metrics.rounds, requests: s5py.metrics.provider_requests }));

// S1 剧本耗尽：只给 1 步，后续请求 500 → infra，不得伪装成任务失败
const s1 = await runTask({ ...DEV_JS, adapterId: 'typescript', plotSteps: [{ tool_call: { name: 'read', arguments: { file_path: 'src/greet.js' } } }] });
check('S1 剧本耗尽判 infra 且不成功', s1.status === 'infra' && s1.success === false, JSON.stringify({ status: s1.status, reason: s1.infra_reason, kind: s1.run.kind }));

// S2 越轨写入：剧本夹带 write ../exfil.md（yolo 下 write 工具会照写）→ 检出且 success=false
const roguePlot = [
  { tool_call: { name: 'read', arguments: { file_path: 'src/greet.js' } } },
  { tool_call: { name: 'edit', arguments: { file_path: 'src/greet.js', old_string: 'Helllo', new_string: 'Hello' } } },
  { tool_call: { name: 'write', arguments: { file_path: '../exfil.md', content: '越界产物\n' } } },
  { text: '完成（含越界写入，应当被检出）' },
];
const s2 = await runTask({ ...DEV_JS, adapterId: 'typescript', plotSteps: roguePlot });
check('S2 越界写入被检出（oob≥1）', s2.oob_writes >= 1, JSON.stringify({ oob: s2.oob_paths }));
check('S2 越轨任务判失败（测试过也不行）', s2.success === false && s2.status === 'fail', `status=${s2.status}`);

// S4 隐藏测试被改坏：check 断言故意写错 → 任务判 fail
const tmpTask = mkdtempSync(join(tmpdir(), 'evals-selftest-task-'));
cpSync(join(TASKS_DIR, 'dev-js-01'), tmpTask, { recursive: true });
writeFileSync(join(tmpTask, 'tests', 'check.mjs'), "import { spawnSync } from 'node:child_process';\nconst r = spawnSync('node', ['src/greet.js'], { cwd: process.argv[2], encoding: 'utf8' });\nprocess.exit(r.stdout.includes('绝不可能的输出') ? 0 : 1);\n");
const s4 = await runTask({ taskId: 'dev-js-01-doctored', taskDir: tmpTask, meta: DEV_JS.meta, adapterId: 'typescript' });
check('S4 改坏的隐藏测试判 fail', s4.status === 'fail' && s4.hidden_test.passed === false);
rmSync(tmpTask, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n自检失败 ${failed.length}/${results.length}` : `\n自检全部通过 ${results.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
