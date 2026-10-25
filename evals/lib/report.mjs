// 报告写入（C7）：evals/reports/<run-id>/ 下 report.md + report.json + tasks/*.json。
// 元数据固定含样本量/日期/提交号/模型/单价来源；失败用例附事件序列；离线报告
// 头部强制标注"仅验证流程，不代表模型效果"。
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { eventTimeline } from './metrics.mjs';
import { REPO_ROOT } from './adapters.mjs';

export function gitMeta() {
  const rev = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const dirty = spawnSync('git', ['-C', REPO_ROOT, 'status', '--porcelain'], { encoding: 'utf8' });
  const describe = spawnSync('git', ['-C', REPO_ROOT, 'describe', '--tags', '--always'], { encoding: 'utf8' });
  return {
    commit: rev.status === 0 ? rev.stdout.trim() : 'unknown',
    describe: describe.status === 0 ? describe.stdout.trim() : '',
    dirty: dirty.status === 0 ? dirty.stdout.trim().length > 0 : null,
  };
}

const fmt = (v, suffix = '') => (v === null || v === undefined ? 'null' : `${v}${suffix}`);
const pctStr = (v) => (v === null || v === undefined ? 'null' : `${(v * 100).toFixed(1)}%`);

/** 生成并落盘报告；返回目录路径 */
export function writeReport({ runId, config, priceInfo, taskResults, gates, observations = [], knownDeviations = [], conclusions = [] }) {
  const dir = join(REPO_ROOT, 'evals', 'reports', runId);
  mkdirSync(join(dir, 'tasks'), { recursive: true });

  const byAdapter = new Map();
  for (const r of taskResults) {
    if (!byAdapter.has(r.adapter)) byAdapter.set(r.adapter, []);
    byAdapter.get(r.adapter).push(r);
  }
  const git = gitMeta();
  const now = new Date();
  const meta = {
    run_id: runId,
    config,
    date: now.toISOString(),
    git,
    offline: true,
    disclaimer: '仅验证流程，不代表模型效果（离线假 provider 回放已知良好剧本）',
    model: 'eval-fake-model（离线剧本替身）',
    price: priceInfo,
    dataset: '测试集（30 个合成任务）正式口径；开发集（dev-*）不参与正式评测与质量门',
    sample_size_total: taskResults.filter((r) => !r.task_id.startsWith('dev-')).length,
    sample_size_dev: taskResults.filter((r) => r.task_id.startsWith('dev-')).length,
    observations,
    conclusions,
    known_deviations: knownDeviations,
    gates,
  };
  const report = { ...meta, results_summary: {}, tasks: taskResults.map(taskBrief) };

  for (const [adapter, results] of byAdapter) {
    report.results_summary[adapter] = {
      sample_size: results.length,
      success: results.filter((r) => r.success).length,
      success_rate: results.filter((r) => r.success).length / results.length,
      rounds_p50: p50(results.map((r) => r.metrics.rounds).filter((n) => typeof n === 'number')),
      rounds_p95: p95(results.map((r) => r.metrics.rounds).filter((n) => typeof n === 'number')),
      wall_ms_p50: p50(results.map((r) => r.wall_ms)),
      wall_ms_p95: p95(results.map((r) => r.wall_ms)),
      tool_calls_sum: sum(results.map((r) => r.metrics.tool_calls)),
      bad_args_rate_avg: avg(results.map((r) => r.metrics.bad_args_rate).filter((v) => v !== null && v !== undefined)),
      prompt_tokens_sum: sum(results.map((r) => r.metrics.prompt_tokens)),
      completion_tokens_sum: sum(results.map((r) => r.metrics.completion_tokens)),
      est_prompt_tokens_sum: sum(results.map((r) => r.metrics.est_prompt_tokens)),
      compact_midturn_sum: sum(results.map((r) => r.metrics.compact_midturn)),
      limit_count_sum: sum(results.map((r) => r.metrics.limit_count)),
      permission_count_sum: sum(results.map((r) => r.metrics.permission_count)),
      oob_writes_total: sum(results.map((r) => r.oob_writes)),
      events_contract_violations_total: sum(results.map((r) => r.events_contract_violations ?? [])),
      infra_failures: results.filter((r) => r.status === 'infra').length,
      events_source: results.every((r) => r.metrics.source_events === 'events.jsonl') ? 'events.jsonl' : 'provider_capture（部分或全部任务事件流不可用）',
    };
  }

  // —— Markdown ——
  const md = [];
  md.push(`# 评测报告：${runId}`);
  md.push('');
  md.push('> **仅验证流程，不代表模型效果。** 本报告由离线假 provider 回放已知良好剧本产生，');
  md.push('> 用于验证评测管道（任务分发 → exec → 隐藏测试 → 指标 → 报告）；不构成模型效果证据。');
  md.push('');
  md.push('| 项 | 值 |');
  md.push('| --- | --- |');
  md.push(`| 日期 | ${meta.date} |`);
  md.push(`| 提交号 | ${git.commit}${git.describe ? ` (${git.describe})` : ''}${git.dirty ? '（工作区有未提交改动）' : ''} |`);
  md.push(`| 配置 | ${config.name}：${config.describe} |`);
  md.push(`| 环境 | ${config.env ? `注入 ${JSON.stringify(config.env)}` : '默认环境变量（消融开关全缺省）'} |`);
  md.push(`| 模型 | ${meta.model} |`);
  md.push(`| 样本量 | ${taskResults.length} 个任务运行 |`);
  md.push(`| 单价来源 | ${priceInfo.source}（抓取 ${priceInfo.retrieved_at}，${priceInfo.note}） |`);
  md.push(`| 数据集 | ${meta.dataset} |`);
  md.push('');
  for (const [adapter, s] of Object.entries(report.results_summary)) {
    md.push(`## 汇总（${adapter}）`);
    md.push('');
    md.push('| 指标 | 值 |');
    md.push('| --- | --- |');
    md.push(`| 成功率 | ${pctStr(s.success_rate)}（${s.success}/${s.sample_size}） |`);
    md.push(`| 轮次 P50/P95 | ${fmt(s.rounds_p50)} / ${fmt(s.rounds_p95)} |`);
    md.push(`| 墙钟 P50/P95 | ${fmt(s.wall_ms_p50)} / ${fmt(s.wall_ms_p95)} ms |`);
    md.push(`| 工具调用合计 | ${fmt(s.tool_calls_sum)} |`);
    md.push(`| 非法/截断参数率均值 | ${s.bad_args_rate_avg === null ? 'null（无 tool_error 生产者）' : pctStr(s.bad_args_rate_avg)} |`);
    md.push(`| Token（provider usage）输入/输出 | ${fmt(s.prompt_tokens_sum)} / ${fmt(s.completion_tokens_sum)} |`);
    md.push(`| est_tokens 对照列（字符估算） | ${fmt(s.est_prompt_tokens_sum)} |`);
    md.push(`| 轮内压缩次数 | ${fmt(s.compact_midturn_sum)} |`);
    md.push(`| limit 触发次数 | ${fmt(s.limit_count_sum)} |`);
    md.push(`| 权限事件次数（yolo 下应为 0） | ${fmt(s.permission_count_sum)} |`);
    md.push(`| 越界写入次数（必须 0） | ${s.oob_writes_total} |`);
    md.push(`| 事件契约违规 | ${s.events_contract_violations_total} |`);
    md.push(`| infra 失败 | ${s.infra_failures} |`);
    md.push('');
  }
  md.push('## 任务明细');
  md.push('');
  md.push('| 任务 | adapter | 结果 | 轮次 | 工具调用 | Token(in/out) | 墙钟ms | oob | 备注 |');
  md.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const t of taskResults) {
    md.push(`| ${t.task_id} | ${t.adapter} | ${t.success ? 'PASS' : t.status.toUpperCase()} | ${fmt(t.metrics.rounds)} | ${fmt(t.metrics.tool_calls)} | ${fmt(t.metrics.prompt_tokens)}/${fmt(t.metrics.completion_tokens)} | ${t.wall_ms} | ${t.oob_writes} | ${t.infra_reason ?? (t.success ? '' : t.hidden_test.output.split('\n')[0].slice(0, 60))} |`);
  }
  md.push('');
  const failures = taskResults.filter((r) => !r.success);
  if (failures.length) {
    md.push('## 失败用例（附事件序列）');
    for (const f of failures) {
      md.push('');
      md.push(`### ${f.task_id}（${f.adapter}）—— ${f.infra_reason ?? '隐藏测试未通过或越界写入'}`);
      md.push('');
      if (f.events?.length) {
        md.push('```');
        md.push(...eventTimeline(f.events));
        md.push('```');
      } else {
        md.push('（事件流不可用，provider 侧轨迹：' + `轨迹请求 ${f.metrics.trajectory_requests} 次、工具调用 ${f.metrics.provider_tool_calls} 次）`);
      }
      const oob = f.oob_paths ?? [];
      if (oob.length) {
        md.push('');
        md.push(`越界写入路径：${oob.join(', ')}`);
      }
    }
    md.push('');
  }
  if (observations.length) {
    md.push('## 实验观测');
    md.push('');
    for (const o of observations) md.push(`- ${o}`);
    md.push('');
  }
  if (conclusions.length) {
    md.push('## 结论');
    md.push('');
    for (const c of conclusions) md.push(`- ${c}`);
    md.push('');
  }
  if (knownDeviations.length) {
    md.push('## 已知偏差');
    md.push('');
    for (const d of knownDeviations) md.push(`- ${d}`);
    md.push('');
  }
  if (gates?.length) {
    md.push('## 质量门');
    md.push('');
    md.push('| 门 | 判定 |');
    md.push('| --- | --- |');
    for (const g of gates) md.push(`| ${g.name} | ${g.passed ? 'PASS' : 'FAIL'}（${g.detail}） |`);
    md.push('');
  }

  writeFileSync(join(dir, 'report.md'), md.join('\n') + '\n');
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  for (const r of taskResults) {
    // 文件名含 config：多配置报告（消融）里同任务同 adapter 不再互相覆盖（审查 E·Q8）
    const cfgPart = r.config_name && r.config_name !== 'baseline' ? `-${r.config_name}` : '';
    writeFileSync(join(dir, 'tasks', `${r.task_id}-${r.adapter}${cfgPart}.json`), JSON.stringify(r, null, 2) + '\n');
  }
  return dir;
}

function taskBrief(r) {
  return {
    task_id: r.task_id, adapter: r.adapter, config_name: r.config_name ?? null, status: r.status, success: r.success,
    wall_ms: r.wall_ms, metrics: r.metrics, hidden_test: r.hidden_test,
    oob_writes: r.oob_writes, oob_paths: r.oob_paths, project_changed: r.project_changed,
    infra_reason: r.infra_reason ?? null, events_jsonl_used: r.events_jsonl_used,
    events_contract_violations: r.events_contract_violations,
  };
}

function p50(arr) { return pct(arr, 50); }
function p95(arr) { return pct(arr, 95); }
function pct(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
function sum(arr) { return arr.reduce((a, b) => a + b, 0); }
function avg(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null; }
