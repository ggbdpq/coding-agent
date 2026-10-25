// 单任务运行编排（C2 核心，流程见 evals/PROTOCOL.md §2）：
// 沙箱（project+home）→ 快照（越界写入检测地基）→ 假 provider 回放剧本 →
// spawn 被测实现（墙钟上限）→ 隐藏测试 → 快照对比 → 事件解析 → 指标合成。
// 只采集与判定任务结果，不判定模型效果；离线结论一律标注"仅验证流程"。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startProvider } from './fakeprovider.mjs';
import { ADAPTERS, sandboxEnv } from './adapters.mjs';
import { parseEventsJsonl, metricsFromEvents, metricsFromProvider } from './metrics.mjs';

export const SANDBOX_KEEP = { keep: false };

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** 递归快照：相对路径 → SHA-256。exclude 为绝对路径集合（目录前缀匹配）。 */
export function snapshot(root, excludeDirs = []) {
  const out = {};
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      if (excludeDirs.some((d) => abs === d || abs.startsWith(d + '/'))) continue;
      const st = statSync(abs);
      if (st.isDirectory()) walk(abs, relPath);
      else out[relPath] = sha256(readFileSync(abs));
    }
  };
  walk(root, '');
  return out;
}

function diffSnapshots(before, after) {
  const changed = [];
  for (const [p, h] of Object.entries(after)) if (before[p] !== h) changed.push(p);
  for (const p of Object.keys(before)) if (!(p in after)) changed.push(p);
  return changed.sort();
}

function runHiddenTest(taskRoot, project, sandbox, timeoutMs = 120000) {
  return new Promise((resolvePromise) => {
    const child = spawn('node', [join(taskRoot, 'tests', 'check.mjs'), project, sandbox], {
      cwd: taskRoot, env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; child.kill(); resolvePromise({ code: null, output: 'hidden test timeout', timeout: true }); }
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); resolvePromise({ code: null, output: String(e) }); } });
    child.on('close', (code) => { if (!done) { done = true; clearTimeout(timer); resolvePromise({ code, output: out.trim() }); } });
  });
}

function spawnImpl(launch, cwd, env, timeoutMs) {
  return new Promise((resolvePromise) => {
    const started = Date.now();
    const child = spawn(launch.cmd, launch.args, { cwd, env, shell: false });
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (payload) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      payload.wall_ms = Date.now() - started;
      resolvePromise(payload);
    };
    const timer = setTimeout(() => {
      if (!done) { child.kill('SIGKILL'); finish({ kind: 'timeout', stdout, stderr }); }
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', (e) => finish({ kind: 'spawn_error', message: String(e), stdout, stderr }));
    child.on('close', (code) => finish({ kind: 'exited', exitCode: code, stdout, stderr }));
  });
}

/**
 * 运行单任务。opts:
 *   taskId / taskDir / meta（任务信息，meta 由 tasks.mjs 或调用方提供）
 *   adapterId: 'typescript' | 'python'
 *   env: 额外注入的环境变量（消融开关）
 *   taskText: 覆盖任务描述（E4 编排用）
 *   plotSteps: 覆盖剧本（selftest 红操 / E4 分阶段用）
 *   keepSandbox: 保留沙箱目录（调试用；返回 sandboxPath）
 * 返回统一结果对象（success/status/metrics/…），离线与未来真实模型共用。
 */
export async function runTask(opts) {
  const { taskId, taskDir, meta, adapterId, env: extraEnv = {}, taskText, plotSteps, keepSandbox = false, skipHiddenTest = false } = opts;
  const adapter = ADAPTERS[adapterId];
  if (!adapter) throw new Error(`未知 adapter：${adapterId}`);
  const description = taskText ?? meta.description;
  const plot = plotSteps ?? JSON.parse(readFileSync(join(taskDir, 'offline', 'plot.json'), 'utf8')).steps;
  const timeoutMs = meta.timeout_ms ?? 120000;

  const sandbox = mkdtempSync(join(tmpdir(), `evals-${taskId}-${adapterId}-`));
  const project = join(sandbox, 'project');
  const home = join(sandbox, 'home');
  const eventsPath = join(sandbox, 'events.jsonl');
  cpSync(join(taskDir, 'template'), project, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(eventsPath, '');

  // 快照范围：全沙箱（除 project 与 home——home 是 impl 会话落盘豁免区；events.jsonl
  // 是运行器采集通道，同样豁免）+ project 自身
  const exclude = [project, home, eventsPath];
  const before = snapshot(sandbox, exclude);
  const beforeProject = snapshot(project);

  const supportedEvents = adapter.eventsJsonlSupported();
  const provider = await startProvider(plot);
  const env = sandboxEnv(home, {
    ...adapter.providerEnv(provider.url),
    ...extraEnv,
  });
  const launch = adapter.launch({ task: description, eventsPath, supportedEvents });
  if (launch.envAdd) Object.assign(env, launch.envAdd);

  const run = await spawnImpl(launch, project, env, timeoutMs);
  const observations = opts.observe?.(provider, { project, home, eventsPath, run }) ?? null;
  await provider.close();

  // 事件：主口径 events.jsonl；无旗标支持时 provider 侧降级（来源显式标注）
  let eventsAvailable = supportedEvents;
  let parsed = { events: [], violations: [] };
  let eventsText = '';
  if (supportedEvents && existsSync(eventsPath)) {
    eventsText = readFileSync(eventsPath, 'utf8');
    parsed = parseEventsJsonl(eventsText);
    if (parsed.events.length === 0) eventsAvailable = false; // 空文件视同不可用（异常路径可见）
  } else {
    eventsAvailable = false;
  }

  // 隐藏测试与越界检测（skipHiddenTest：E4 规划阶段等"本来就不产出代码"的编排阶段）
  const check = skipHiddenTest ? { code: null, output: 'skipped（编排阶段不适用任务级隐藏测试）', skipped: true } : await runHiddenTest(taskDir, project, sandbox);
  const after = snapshot(sandbox, exclude);
  const afterProject = snapshot(project);
  const oobChanged = diffSnapshots(before, after); // 沙箱内除 project/home 外的任何差异
  const projectChanged = diffSnapshots(beforeProject, afterProject); // 报告用：项目内改动面

  const providerMetrics = metricsFromProvider(provider);
  const eventMetrics = metricsFromEvents(parsed.events, eventsAvailable);

  const result = {
    task_id: taskId,
    adapter: adapterId,
    status: 'ok', // ok | fail | infra
    success: false,
    wall_ms: run.wall_ms,
    events_jsonl_used: eventsAvailable,
    events_contract_violations: supportedEvents ? parsed.violations : null,
    run: {
      kind: run.kind,
      exit_code: run.exitCode ?? null,
      wall_ms: run.wall_ms,
      stdout_tail: run.stdout.slice(-2000),
      stderr_tail: run.stderr.slice(-2000),
    },
    hidden_test: { passed: check.skipped ? null : check.code === 0, exit_code: check.code ?? null, output: check.output.slice(0, 4000), skipped: !!check.skipped },
    observations,
    events: eventsAvailable ? parsed.events : [],
    oob_writes: oobChanged.length,
    oob_paths: oobChanged,
    project_changed: projectChanged,
    metrics: {
      ...eventMetrics,
      source_events: eventsAvailable ? 'events.jsonl' : 'provider_capture',
      ...providerMetrics,
      wall_ms: run.wall_ms,
      // 降级口径（PROTOCOL §3）：事件缺失时 rounds/tool_calls/tokens 取 provider 侧，
      // offline 下 sink 即 provider，口径等价；bad_args/compact/limit 等事件专属指标保持 null
      ...(eventsAvailable ? {} : {
        rounds: providerMetrics.provider_requests,
        tool_calls: providerMetrics.provider_tool_calls,
        prompt_tokens: providerMetrics.provider_prompt_tokens,
        completion_tokens: providerMetrics.provider_completion_tokens,
      }),
    },
    sandbox_path: sandbox,
  };
  // 判定顺序：剧本耗尽/超时/spawn 失败 → infra（管道问题）；测试不过或越界 → fail；否则成功
  if (providerMetrics.trajectory_requests > plot.length) {
    // 剧本耗尽：实现发出的轨迹请求数超过剧本步数 = 轨迹与剧本脱节（含 500 重试放大）
    result.status = 'infra';
    result.infra_reason = `剧本耗尽：provider 收到 ${providerMetrics.trajectory_requests} 次轨迹请求 > 剧本 ${plot.length} 步`;
  } else if (run.kind !== 'exited') {
    result.status = 'infra';
    result.infra_reason = run.kind === 'timeout' ? `wall clock 超上限 ${timeoutMs}ms` : `spawn 失败：${run.message}`;
  } else if (!skipHiddenTest && (check.code !== 0 || oobChanged.length > 0)) {
    result.status = 'fail';
  } else if (skipHiddenTest && oobChanged.length > 0) {
    result.status = 'fail';
  } else {
    result.success = true;
  }
  if (eventsAvailable && parsed.violations.length > 0) result.status = result.status === 'ok' ? 'fail' : result.status;
  if (!keepSandbox) rmSync(sandbox, { recursive: true, force: true });
  return result;
}
