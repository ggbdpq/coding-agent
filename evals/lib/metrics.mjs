// 指标与事件解析（C3）。口径定义见 evals/PROTOCOL.md §3：
// - events.jsonl 是主口径（event.md R10–R13：R11 行格式、R12 追加写）；
// - 事件缺失降级为 provider 侧采集（sink），来源显式标注，不补估算值。
// 事件类型词汇表：impls/typescript/src/kernel/types.ts 的 AgentEvent。

const KNOWN_TYPES = new Set([
  'turn_start', 'user', 'text_delta', 'tool_call', 'tool_result', 'permission',
  'trimmed', 'compact', 'context_edit', 'tool_error', 'limit', 'usage', 'turn_end',
]);
const BAD_ARG_KINDS = new Set(['invalid_args', 'truncated_args', 'schema_mismatch']);

/** R11/R12 行校验 + 解析。返回 { events, violations }（violation = 契约违规描述）。 */
export function parseEventsJsonl(text) {
  const events = [];
  const violations = [];
  const lines = text.split('\n');
  lines.forEach((line, idx) => {
    if (!line.trim()) return;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      violations.push(`L${idx + 1}: 非合法 JSON`);
      return;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      violations.push(`L${idx + 1}: 行不是 JSON 对象`);
      return;
    }
    if (!KNOWN_TYPES.has(obj.type)) violations.push(`L${idx + 1}: 未知事件类型 ${obj.type}`);
    if (typeof obj.ts !== 'string' || Number.isNaN(Date.parse(obj.ts))) violations.push(`L${idx + 1}: ts 缺失或非 ISO 时间`);
    if (typeof obj.session_id !== 'string' || !obj.session_id) violations.push(`L${idx + 1}: session_id 缺失`);
    if (typeof obj.depth !== 'number') violations.push(`L${idx + 1}: depth 缺失或非数字`);
    if (!('parent_call_id' in obj)) violations.push(`L${idx + 1}: parent_call_id 字段缺失`);
    events.push(obj);
  });
  return { events, violations };
}

/** 事件序列摘要（报告失败用例附的事件时间线；只保留判定相关事件） */
export function eventTimeline(events, cap = 40) {
  const keep = events.filter((e) =>
    ['tool_call', 'tool_result', 'tool_error', 'limit', 'compact', 'trimmed', 'context_edit', 'permission', 'turn_end'].includes(e.type));
  const lines = keep.map((e) => {
    switch (e.type) {
      case 'tool_call': return `tool_call ${e.name}`;
      case 'tool_result': return `tool_result ${e.name} ms=${e.ms}`;
      case 'tool_error': return `tool_error ${e.name} kind=${e.kind}`;
      case 'limit': return `limit kind=${e.kind} limit=${e.limit}`;
      case 'compact': return `compact saved=${e.savedTokens} at=${e.at ?? 'turn_start'}`;
      case 'trimmed': return `trimmed count=${e.count} at=${e.at ?? 'turn_start'}`;
      case 'context_edit': return `context_edit ${e.strategy} cleared=${e.cleared} at=${e.at}`;
      case 'permission': return `permission ${e.tool}`;
      case 'turn_end': return `turn_end reason=${e.reason}${e.error ? ` error=${e.error}` : ''}`;
      default: return e.type;
    }
  });
  return lines.length > cap ? [...lines.slice(0, cap), `…（共 ${lines.length} 条，截断）`] : lines;
}

/**
 * 从事件流汇总事件侧指标；eventsAvailable=false 时全部 null（不补估算）。
 * 口径：rounds=usage 事件数；tool_calls=tool_call 数；bad_args=tool_error(参数类)；
 * compact/trimmed 分轮内（at=model_call）与轮前（turn_start）；limit/permission 计数；
 * usage 为 provider usage 合计（R6/R12）。
 */
export function metricsFromEvents(events, eventsAvailable) {
  if (!eventsAvailable) {
    return {
      rounds: null, tool_calls: null, bad_args_count: null, bad_args_rate: null,
      prompt_tokens: null, completion_tokens: null,
      compact_turn_start: null, compact_midturn: null, trimmed_count: null,
      limit_count: null, permission_count: null, turn_end_reason: null,
      usage_count: null,
    };
  }
  const sums = {
    rounds: 0, tool_calls: 0, bad_args: 0,
    prompt_tokens: 0, completion_tokens: 0,
    compact_turn_start: 0, compact_midturn: 0, trimmed: 0,
    limit: 0, permission: 0, usageEvents: 0,
  };
  let turnEndReason = null;
  for (const e of events) {
    switch (e.type) {
      case 'usage':
        sums.rounds += 1;
        sums.usageEvents += 1;
        sums.prompt_tokens += e.prompt_tokens ?? 0;
        sums.completion_tokens += e.completion_tokens ?? 0;
        break;
      case 'tool_call': sums.tool_calls += 1; break;
      case 'tool_error': if (BAD_ARG_KINDS.has(e.kind)) sums.bad_args += 1; break;
      case 'compact': (e.at === 'model_call' ? sums.compact_midturn += 1 : sums.compact_turn_start += 1); break;
      case 'trimmed': sums.trimmed += e.count ?? 1; break;
      case 'context_edit': sums.trimmed += e.cleared ?? 0; break;
      case 'limit': sums.limit += 1; break;
      case 'permission': sums.permission += 1; break;
      case 'turn_end': turnEndReason = e.reason; break;
      default: break;
    }
  }
  return {
    rounds: sums.rounds,
    tool_calls: sums.tool_calls,
    bad_args_count: sums.bad_args,
    bad_args_rate: sums.tool_calls > 0 ? sums.bad_args / sums.tool_calls : null,
    prompt_tokens: sums.prompt_tokens,
    completion_tokens: sums.completion_tokens,
    compact_turn_start: sums.compact_turn_start,
    compact_midturn: sums.compact_midturn,
    trimmed_count: sums.trimmed,
    limit_count: sums.limit,
    permission_count: sums.permission,
    turn_end_reason: turnEndReason,
    usage_count: sums.usageEvents,
  };
}

/** provider 侧（sink）采集的指标：事件缺失时的降级口径 + est_tokens 对照列 */
export function metricsFromProvider(provider) {
  // 每个请求体携带完整历史，按唯一 call id 去重（跨体重现的旧调用只计一次）
  const ids = new Set();
  for (const body of provider.bodies()) {
    for (const m of Array.isArray(body?.messages) ? body.messages : []) {
      for (const tc of Array.isArray(m?.tool_calls) ? m.tool_calls : []) {
        if (tc?.id) ids.add(tc.id);
      }
    }
  }
  const toolCalls = ids.size;
  const usage = provider.scriptedUsage();
  const est = provider.estTokens();
  return {
    provider_requests: provider.requestCount(),
    trajectory_requests: provider.trajectoryRequests(),
    provider_summary_calls: provider.summaryCalls(),
    provider_tool_calls: toolCalls,
    provider_prompt_tokens: usage.reduce((a, u) => a + (u.prompt_tokens ?? 0), 0),
    provider_completion_tokens: usage.reduce((a, u) => a + (u.completion_tokens ?? 0), 0),
    est_prompt_tokens: est.reduce((a, n) => a + n, 0),
  };
}

/** 配置级聚合：成功率、P50/P95（wall_ms/rounds）、token 与成本合计 */
export function aggregate(taskResults, price) {
  const ok = taskResults.filter((r) => r.success);
  const pct = (arr, p) => {
    if (arr.length === 0) return null;
    const sorted = [...arr].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[Math.max(0, idx)];
  };
  const num = (r, k) => (typeof r.metrics[k] === 'number' ? r.metrics[k] : null);
  const walls = taskResults.map((r) => r.wall_ms);
  const rounds = taskResults.map((r) => num(r, 'rounds')).filter((n) => n !== null);
  const prompt = taskResults.reduce((a, r) => a + (num(r, 'prompt_tokens') ?? 0), 0);
  const completion = taskResults.reduce((a, r) => a + (num(r, 'completion_tokens') ?? 0), 0);
  const oob = taskResults.reduce((a, r) => a + r.oob_writes, 0);
  const infra = taskResults.filter((r) => r.status === 'infra').length;
  return {
    sample_size: taskResults.length,
    success_count: ok.length,
    success_rate: taskResults.length ? ok.length / taskResults.length : null,
    // Wilson 95% 区间（样本量小，二项比例必须带区间）
    success_rate_wilson95: wilson(ok.length, taskResults.length),
    wall_ms_p50: pct(walls, 50),
    wall_ms_p95: pct(walls, 95),
    rounds_p50: pct(rounds, 50),
    rounds_p95: pct(rounds, 95),
    prompt_tokens_sum: prompt,
    completion_tokens_sum: completion,
    cost_usd_sum: price ? (prompt * price.input_per_1m + completion * price.output_per_1m) / 1e6 : null,
    oob_writes_total: oob,
    infra_failures: infra,
  };
}

function wilson(k, n, z = 1.96) {
  if (n === 0) return null;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { lower: Math.max(0, (center - spread) / denom), upper: Math.min(1, (center + spread) / denom) };
}
