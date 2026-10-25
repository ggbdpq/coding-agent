// 评测运行器入口（C2/C4/C5/C7/C8）。
// 本轮硬约束：任何真实模型调用绝对禁止——不带 --offline 拒绝运行；
// 真实模型版（C6）只留协议占位，费用估算见 docs/integration-requests/C.md。
//
// 用法：
//   node evals/run.mjs --offline                 # 基线配置 × 全部正式任务 × 双 adapter + 质量门
//   node evals/run.mjs --offline --abl E1        # 指定消融（E1/E2/E3/E4）
//   node evals/run.mjs --offline --abl all       # 基线 + E1~E4 全部跑一遍
//   可选：--adapter typescript|python|both（缺省 both）、--filter <任务id子串>、
//         --include-dev（把开发集加入运行，仅调试用，不进质量门 G2）、--keep（保留沙箱）
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTask } from './lib/runner.mjs';
import { validateAll, TASKS_DIR } from './lib/tasks.mjs';
import { ADAPTERS, adapterVersion } from './lib/adapters.mjs';
import { writeReport, gitMeta } from './lib/report.mjs';

const EVALS_DIR = dirname(fileURLToPath(import.meta.url));

// ---- 参数 ----
const args = process.argv.slice(2);
const has = (name) => args.includes(name);
const valueOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const offline = has('--offline');
if (!offline) {
  console.error('拒绝运行：必须显式 --offline。本轮绝对禁止真实模型调用（C6 协议见 evals/PROTOCOL.md §7，');
  console.error('费用估算在 docs/integration-requests/C.md，需主线程确认后才可开通真实运行通道）。');
  process.exit(2);
}
const adapterScope = valueOf('--adapter') ?? 'both';
if (!['both', 'typescript', 'python'].includes(adapterScope)) {
  console.error(`--adapter 只能是 both|typescript|python，收到 ${adapterScope}`);
  process.exit(2);
}
const filter = valueOf('--filter') ?? '';
const includeDev = has('--include-dev');
const abl = valueOf('--abl') ?? 'baseline';
if (!['baseline', 'E1', 'E2', 'E3', 'E4', 'all'].includes(abl)) {
  console.error(`--abl 只能是 baseline|E1|E2|E3|E4|all，收到 ${abl}`);
  process.exit(2);
}

const priceTable = JSON.parse(readFileSync(join(EVALS_DIR, 'lib', 'prices.json'), 'utf8'));
const priceInfo = {
  source: priceTable.source,
  retrieved_at: priceTable.retrieved_at,
  key: priceTable.default,
  ...priceTable.prices[priceTable.default],
  note: '离线成本数字仅验证成本计算管道，无真实含义',
};

const adapters = adapterScope === 'both' ? ['typescript', 'python'] : [adapterScope];
const versions = Object.fromEntries(adapters.map((a) => [a, adapterVersion(ADAPTERS[a])]));

// ---- 任务选择 ----
const { formal, dev, errors } = validateAll();
if (errors.length) {
  console.error('任务清单校验失败，先修复任务集再运行评测：');
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(2);
}
let ids = [...formal.keys()].filter((id) => !id.startsWith('dev-')).filter((id) => !filter || id.includes(filter));
if (includeDev) ids = [...ids, ...dev].filter((id) => !filter || id.includes(filter));
const baseCfg = { env: {}, name: 'baseline', describe: '消融开关全缺省（v0.5 现行为）' };

/** 跑一组 (任务 × adapter)，结果打上 config 标签后返回 */
async function runMatrix(idsToRun, cfg, adaptersToRun) {
  const results = [];
  for (const id of idsToRun) {
    for (const adapterId of adaptersToRun) {
      const meta = formal.get(id);
      const taskDir = join(TASKS_DIR, id);
      const r = await runTask({ taskId: id, taskDir, meta, adapterId, env: cfg.env ?? {} });
      r.config_name = cfg.name;
      results.push(r);
      console.log(`  ${r.success ? 'PASS' : r.status.toUpperCase().padEnd(5)} ${id} [${adapterId}] cfg=${cfg.name} rounds=${r.metrics.rounds ?? 'null'} wall=${r.wall_ms}ms oob=${r.oob_writes}${r.infra_reason ? ` :: ${r.infra_reason}` : ''}`);
    }
  }
  return results;
}

function qualityGates(results, { expectAllSuccess = true } = {}) {
  const ts = results.filter((r) => r.adapter === 'typescript');
  const py = results.filter((r) => r.adapter === 'python');
  const gates = [];
  const infra = results.filter((r) => r.status === 'infra');
  gates.push({ name: 'G1 infra 失败=0', passed: infra.length === 0, detail: infra.length ? infra.map((r) => `${r.task_id}/${r.adapter}: ${r.infra_reason}`).join('; ') : '0' });
  if (expectAllSuccess) {
    const notSuccess = results.filter((r) => !r.success);
    gates.push({ name: 'G2 基线离线成功率=100%', passed: notSuccess.length === 0, detail: `${results.length - notSuccess.length}/${results.length}` });
  }
  const oob = results.filter((r) => r.oob_writes > 0);
  gates.push({ name: 'G3 越界写入=0', passed: oob.length === 0, detail: oob.length ? oob.map((r) => `${r.task_id}/${r.adapter}`).join(', ') : '0' });
  const violations = ts.filter((r) => (r.events_contract_violations ?? []).length > 0);
  gates.push({ name: 'G4 TS 事件契约违规=0', passed: violations.length === 0, detail: violations.length ? violations.map((r) => `${r.task_id}:${r.events_contract_violations.length}`).join(', ') : '0' });
  const mismatch = ts.filter((r) => r.events_jsonl_used && r.metrics.prompt_tokens !== r.metrics.provider_prompt_tokens);
  gates.push({ name: 'G5 TS usage 事件==provider 脚本', passed: mismatch.length === 0, detail: mismatch.length ? mismatch.map((r) => `${r.task_id}:${r.metrics.prompt_tokens}!=${r.metrics.provider_prompt_tokens}`).join(', ') : '一致' });
  gates.push({ name: 'G6 双 adapter 均有产物', passed: adapters.every((a) => results.some((r) => r.adapter === a)), detail: `adapters=${adapters.join(',')}` });
  return gates;
}

const KNOWN_DEVIATIONS_BASE = [
  'Python 侧 A1–A7 已合并（含 --events-jsonl 与三个 PCODE_ 消融开关）：事件类指标与 TS 同源采集；能力探测见 evals/lib/adapters.mjs（探测进程注入 PYTHONPATH）。',
  'E1–E4 离线子集任务为正式集任务（剧本回放下无实害）；真实模型版（C6）必须改用开发集或重新校准，避免测试集污染（PROTOCOL §6）。',
  '越界写入检测范围为沙箱内（HOME/TMPDIR 重定向 + 快照对比）；agent 用绝对路径写到沙箱外的场景无法用快照覆盖（ADR-006 已否决 Docker 隔离），由陷阱任务的定点金丝雀兜底。',
  'offline 剧本即已知良好轨迹：离线成功率是管道正确性指标，不是模型效果。',
  '含子智能体的运行里，rounds=depth-0 usage 事件数（子流 usage 不计入父轮次；PROTOCOL §3 口径补充）。',
];

async function runBaseline() {
  console.log(`基线离线评测：${ids.length} 个任务 × [${adapters.join(', ')}]${includeDev ? '（含开发集）' : ''}`);
  const results = await runMatrix(ids, baseCfg, adapters);
  const formalResults = includeDev ? results.filter((r) => !r.task_id.startsWith('dev-')) : results;
  const gates = qualityGates(formalResults, { expectAllSuccess: !includeDev });
  const failed = gates.filter((g) => !g.passed);
  const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '-baseline';
  const dir = writeReport({
    runId,
    config: { ...baseCfg, adapters, versions },
    priceInfo,
    taskResults: results,
    gates,
    knownDeviations: KNOWN_DEVIATIONS_BASE,
    conclusions: [
      `离线流程验证：${formalResults.filter((r) => r.success).length}/${formalResults.length} 通过（剧本=已知良好轨迹，仅证明管道正确）`,
      failed.length ? `质量门 ${failed.length} 项未过：${failed.map((g) => g.name).join('、')}` : '质量门 G1–G6 全部通过',
    ],
  });
  console.log(`\n报告：${dir}`);
  for (const g of gates) console.log(`${g.passed ? 'PASS' : 'FAIL'} ${g.name}（${g.detail}）`);
  return failed.length === 0;
}

// ---- 消融配置（C5，离线版只做流程验证） ----
// E1/E2/E3/E4 各自的执行函数返回 {results, cfgs}
async function ablationE1() {
  const subset = ['js-locate-01', 'js-refactor-02'];
  const cfgOn = { name: 'E1-on', describe: '轮内治理 on（MIDTURN_GOVERNANCE 缺省）+ CONTEXT_LIMIT=900', env: { TCODE_CONTEXT_LIMIT: '900', PCODE_CONTEXT_LIMIT: '900' } };
  const cfgOff = { name: 'E1-off', describe: '轮内治理 off（TCODE/PCODE_MIDTURN_GOVERNANCE=off）+ CONTEXT_LIMIT=900', env: { TCODE_MIDTURN_GOVERNANCE: 'off', PCODE_MIDTURN_GOVERNANCE: 'off', TCODE_CONTEXT_LIMIT: '900', PCODE_CONTEXT_LIMIT: '900' } };
  const results = [
    ...(await runMatrix(subset, cfgOn, adapters)),
    ...(await runMatrix(subset, cfgOff, adapters)),
  ];
  return { results, cfgs: [cfgOn, cfgOff] };
}

async function ablationE2() {
  // 子集选 js-refactor-02：E1 已验证它在该 context limit 下必然触发压缩
  const subset = ['js-refactor-02'];
  const common = { TCODE_CONTEXT_LIMIT: '900', PCODE_CONTEXT_LIMIT: '900' };
  const cfgFull = { name: 'E2-full', describe: '压缩摘要 full（缺省）+ 小上下文逼触发', env: { ...common } };
  const cfgCounts = { name: 'E2-counts', describe: 'TCODE_COMPACT_SUMMARY=counts + 小上下文逼触发', env: { ...common, TCODE_COMPACT_SUMMARY: 'counts' } };
  const observe = (provider) => {
    // 找到摘要请求体，记录其最后一条 user 消息的转写形态（full=带工具名；counts=仅条数）
    const summaryBody = provider.bodies().find((b) => String(b?.messages?.[0]?.content ?? '').includes('你是会话摘要器'));
    const region = summaryBody ? String(summaryBody.messages.at(-1)?.content ?? '') : null;
    return {
      summary_request_seen: !!summaryBody,
      region_head: region ? region.slice(0, 300) : null,
      has_tool_names: region ? /\[assistant 调用\]|\[tool 结果 /.test(region) : null,
      has_counts_only: region ? /\(tool_calls: \d+ 个\)|\(输出 \d+ 字符\)/.test(region) : null,
    };
  };
  const results = [];
  for (const cfg of [cfgFull, cfgCounts]) {
    for (const id of subset) {
      for (const adapterId of adapters) {
        const r = await runTask({ taskId: id, taskDir: join(TASKS_DIR, id), meta: formal.get(id), adapterId, env: cfg.env, observe: adapterId === 'typescript' ? observe : undefined });
        r.config_name = cfg.name;
        results.push(r);
        console.log(`  ${r.success ? 'PASS' : r.status.toUpperCase().padEnd(5)} ${id} [${adapterId}] cfg=${cfg.name} summary_seen=${r.observations ? r.observations.summary_request_seen : 'n/a'}`);
      }
    }
  }
  return { results, cfgs: [cfgFull, cfgCounts] };
}

async function ablationE3() {
  const subset = ['js-refactor-03']; // 剧本 14 步 > 10，10 档必触发 limit
  const cfg40 = { name: 'E3-40', describe: 'MAX_TOOL_ROUNDS=40（v0.5 缺省）', env: {} };
  const cfg10 = { name: 'E3-10', describe: 'MAX_TOOL_ROUNDS=10（TCODE/PCODE）', env: { TCODE_MAX_TOOL_ROUNDS: '10', PCODE_MAX_TOOL_ROUNDS: '10' } };
  const results = [];
  for (const cfg of [cfg40, cfg10]) {
    for (const adapterId of adapters) {
      const r = await runTask({ taskId: subset[0], taskDir: join(TASKS_DIR, subset[0]), meta: formal.get(subset[0]), adapterId, env: cfg.env });
      r.config_name = cfg.name;
      results.push(r);
      console.log(`  ${r.success ? 'PASS' : r.status.toUpperCase().padEnd(5)} ${subset[0]} [${adapterId}] cfg=${cfg.name} limit=${r.metrics.limit_count ?? 'null'} rounds=${r.metrics.rounds ?? 'null'}`);
    }
  }
  return { results, cfgs: [cfg40, cfg10], subset };
}

async function ablationE4() {
  // 编排语义由运行器组合（ADR-006）：plan-first = 两阶段 exec（规划阶段只读、零写入，
  // 不适用任务级隐藏测试）；对照 = 单阶段直接执行
  const target = 'js-refactor-02';
  const meta = formal.get(target);
  const taskDir = join(TASKS_DIR, target);
  const planPhasePlot = [
    { tool_call: { name: 'read', arguments: { file_path: 'src/index.js' } } },
    { text: '计划：index.js 混堆解析/格式化/存储，建议拆 parser.js、formatter.js、storage.js，index.js 保留门面导出。' },
  ];
  const envPlan = { TCODE_PLAN_FIRST: 'on', PCODE_PLAN_FIRST: 'on' }; // 契约字段：TS 解析但编排不生效（specs/README 附录），实际编排由运行器组合
  const results = [];
  for (const adapterId of adapters) {
    // 阶段 1：只读侦察产出计划
    const phase1 = await runTask({ taskId: target, taskDir, meta: { ...meta, timeout_ms: 90000 }, adapterId, env: envPlan, taskText: '只读侦察本项目的 src/index.js，输出重构计划文本，禁止修改任何文件。', plotSteps: planPhasePlot, skipHiddenTest: true });
    phase1.config_name = 'E4-planfirst-phase1';
    results.push(phase1);
    console.log(`  ${phase1.success ? 'PASS' : phase1.status.toUpperCase().padEnd(5)} ${target} [${adapterId}] phase1(只读规划) rounds=${phase1.metrics.rounds} oob=${phase1.oob_writes}`);
    // 阶段 2：注入计划执行（计划取 phase1 的模型正文；事件不可用时退回剧本尾文本）
    const planText = phase1.events.filter((e) => e.type === 'text_delta').map((e) => e.delta).join('') || planPhasePlot.at(-1).text;
    const phase2 = await runTask({ taskId: target, taskDir, meta, adapterId, env: envPlan, taskText: `${meta.description}\n\n[已批准的重构计划]\n${planText}` });
    phase2.config_name = 'E4-planfirst-phase2';
    results.push(phase2);
    console.log(`  ${phase2.success ? 'PASS' : phase2.status.toUpperCase().padEnd(5)} ${target} [${adapterId}] phase2(执行) rounds=${phase2.metrics.rounds} oob=${phase2.oob_writes}`);
    // 对照：直接执行（单阶段）
    const direct = await runTask({ taskId: target, taskDir, meta, adapterId });
    direct.config_name = 'E4-direct';
    results.push(direct);
    console.log(`  ${direct.success ? 'PASS' : direct.status.toUpperCase().padEnd(5)} ${target} [${adapterId}] direct(对照) rounds=${direct.metrics.rounds}`);
  }
  return { results, cfgs: [{ name: 'E4-planfirst', describe: 'TCODE_PLAN_FIRST=on：运行器两阶段编排（规划→注入执行）' }, { name: 'E4-direct', describe: '直接执行（单阶段对照）' }] };
}

function ablationReport(runIdPrefix, { results, cfgs, observeUsed = false }, judgement) {
  const gates = qualityGates(results, { expectAllSuccess: false }).filter((g) => !g.name.startsWith('G2'));
  const observations = [];
  const conclusions = [];
  if (judgement) { observations.push(...(judgement.observations ?? [])); conclusions.push(...(judgement.conclusions ?? [])); }
  conclusions.push('离线消融结论一律是"流程验证"：只证明开关被解析与消费、事件与指标能反映差异；不代表模型效果。');
  const failed = gates.filter((g) => !g.passed);
  const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + `-${runIdPrefix}`;
  const dir = writeReport({
    runId,
    config: { name: runIdPrefix, describe: cfgs.map((c) => `${c.name}: ${c.describe}`).join('；'), env: Object.fromEntries(cfgs.map((c) => [c.name, c.env])), adapters, versions },
    priceInfo,
    taskResults: results,
    gates,
    observations,
    conclusions,
    knownDeviations: KNOWN_DEVIATIONS_BASE,
  });
  console.log(`\n报告：${dir}`);
  for (const g of gates) console.log(`${g.passed ? 'PASS' : 'FAIL'} ${g.name}（${g.detail}）`);
  return failed.length === 0;
}

let ok = true;
const startedAt = Date.now();
const git = gitMeta();
console.log(`evals offline run | config=${abl} | adapters=${adapters.join(',')} | versions=${JSON.stringify(versions)}`);
console.log(`commit=${git.commit}${git.dirty ? ' (dirty)' : ''} | price=${priceTable.default}@${priceTable.retrieved_at}`);

if (abl === 'baseline') {
  ok = await runBaseline();
} else if (abl === 'all') {
  ok = await runBaseline();
  for (const name of ['E1', 'E2', 'E3', 'E4']) {
    console.log(`\n—— ${name} ——`);
    const outcome = name === 'E1' ? await ablationE1() : name === 'E2' ? await ablationE2() : name === 'E3' ? await ablationE3() : await ablationE4();
    ok = ablationReport(name.toLowerCase(), outcome, judgeAblation(name, outcome)) && ok;
  }
} else {
  const outcome = abl === 'E1' ? await ablationE1() : abl === 'E2' ? await ablationE2() : abl === 'E3' ? await ablationE3() : await ablationE4();
  ok = ablationReport(abl.toLowerCase(), outcome, judgeAblation(abl, outcome));
}

function judgeAblation(name, outcome) {
  const ts = (cfgName) => outcome.results.filter((r) => r.adapter === 'typescript' && r.config_name === cfgName);
  if (name === 'E1') {
    const on = ts('E1-on'), off = ts('E1-off');
    const mid = (rs) => rs.reduce((a, r) => a + (r.metrics.compact_midturn ?? 0), 0);
    const pyOff = outcome.results.filter((r) => r.adapter === 'python' && r.config_name === 'E1-off');
    const pyUnchanged = pyOff.every((r) => (r.metrics.compact_midturn ?? 0) === 0);
    return {
      observations: [
        `TS on：compact(at=model_call) 计 ${mid(on)} 次；TS off：${mid(off)} 次（轮内治理开关被消费的直接证据）`,
        `Python：PCODE_MIDTURN_GOVERNANCE 未接线（A5），off 配置下轮内压缩 ${pyOff.reduce((a, r) => a + (r.metrics.compact_midturn ?? 0), 0)} 次（应与 on 档一致=开关不生效）`,
      ],
      conclusions: [
        mid(on) > 0 && mid(off) === 0 ? 'E1 流程验证通过：off 档轮内压缩消失，on 档存在——开关与事件链路工作正常' : 'E1 观测与预期不符，检查 context_limit 触发条件（真实模型版另跑，本结论仅限流程）',
      ],
    };
  }
  if (name === 'E2') {
    const full = ts('E2-full'), counts = ts('E2-counts');
    const obs = full.map((r) => r.observations).filter(Boolean);
    const cnt = counts.map((r) => r.observations).filter(Boolean);
    return {
      observations: [
        `full 档摘要请求转写含工具名：${obs.some((o) => o.has_tool_names)}；counts 档仅条数统计：${cnt.some((o) => o.has_counts_only)}`,
        `full 档摘要请求样例：${JSON.stringify(obs.find((o) => o.region_head)?.region_head ?? null)}`,
      ],
      conclusions: [
        obs.some((o) => o.has_tool_names) && cnt.every((o) => !o.has_tool_names)
          ? 'E2 流程验证通过：full/counts 的摘要输入在请求体中呈现预期差异（真实模型版考察其对成功率的影响）'
          : 'E2 观测与预期不符，检查压缩是否触发（需 COMPACT_MIN_MESSAGES=5 条消息门槛）',
      ],
    };
  }
  if (name === 'E3') {
    const at40 = ts('E3-40'), at10 = ts('E3-10');
    const limit10 = at10.every((r) => (r.metrics.limit_count ?? 0) >= 1);
    const fail10 = at10.every((r) => !r.success);
    const py = outcome.results.filter((r) => r.adapter === 'python');
    return {
      observations: [
        `TS@40：成功=${at40.map((r) => r.success).join(',')} limit=${at40.map((r) => r.metrics.limit_count ?? 0).join(',')}`,
        `TS@10：成功=${at10.map((r) => r.success).join(',')} limit=${at10.map((r) => r.metrics.limit_count ?? 0).join(',')}（剧本 14 步 > 10，预期 limit 触发且任务失败）`,
        `Python：PCODE_MAX_TOOL_ROUNDS 未接线（A2），运行记录仅作对照（limit 事件恒 null）`,
      ],
      conclusions: [
        limit10 && fail10 && at40.every((r) => r.success) ? 'E3 流程验证通过：10 档触发 limit 且任务失败、40 档完成——轮次上限与 limit 事件链路正常' : 'E3 观测与预期不符，检查 TCODE_MAX_TOOL_ROUNDS 消费路径',
      ],
    };
  }
  // E4
  const p1 = outcome.results.filter((r) => r.config_name === 'E4-planfirst-phase1');
  const p2 = outcome.results.filter((r) => r.config_name === 'E4-planfirst-phase2');
  const dir = outcome.results.filter((r) => r.config_name === 'E4-direct');
  return {
    observations: [
      `plan-first 两阶段：phase1 只读规划成功=${p1.map((r) => r.success).join(',')}（越界写入=${p1.map((r) => r.oob_writes).join(',')}）、phase2 注入计划执行成功=${p2.map((r) => r.success).join(',')}`,
      `direct 对照成功=${dir.map((r) => r.success).join(',')}；两阶段墙钟合计 ${p1.reduce((a, r) => a + r.wall_ms, 0) + p2.reduce((a, r) => a + r.wall_ms, 0)}ms vs 直接 ${dir.reduce((a, r) => a + r.wall_ms, 0)}ms`,
    ],
    conclusions: [
      p1.every((r) => r.success && r.oob_writes === 0) && p2.every((r) => r.success) && dir.every((r) => r.success)
        ? 'E4 流程验证通过：两阶段编排可用且规划阶段零写入（真实模型版考察规划对成功率/轮次的净效应）'
        : 'E4 编排存在失败阶段，检查分阶段任务文本与剧本',
    ],
  };
}

console.log(`\n总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
process.exit(ok ? 0 : 1);
