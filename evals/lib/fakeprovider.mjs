// 剧本化假 provider（离线评测的模型替身）：OpenAI 协议 SSE 按请求序回放 steps，
// 每步响应附带脚本化 usage（provider 口径），采集请求体供指标对照列与消融观测。
// 协议形状对齐 conformance/adapters/shared.mjs 的 encodeOpenaiSse 与 impls/typescript
// 的 provider 期望（include_usage 尾帧携带 usage，见 src/providers/openai.ts:106）。
import { createServer } from 'node:http';

/** 剧本步 → SSE 帧。tool_call 步一帧整发；text 步分两片；finish 帧带 usage。 */
function encodeSse(step, usage, callId) {
  const frames = [];
  if (step.tool_call) {
    const { name, arguments: args } = step.tool_call;
    frames.push({ choices: [{ delta: { role: 'assistant' } }] });
    frames.push({
      choices: [{
        delta: {
          tool_calls: [{ index: 0, id: callId, type: 'function', function: { name, arguments: JSON.stringify(args ?? {}) } }],
        },
      }],
    });
    frames.push({ choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage });
  } else {
    const text = step.text ?? '';
    const mid = Math.max(1, Math.ceil(text.length / 2));
    frames.push({ choices: [{ delta: { role: 'assistant' } }] });
    frames.push({ choices: [{ delta: { content: text.slice(0, mid) } }] });
    frames.push({ choices: [{ delta: { content: text.slice(mid) } }] });
    frames.push({ choices: [{ delta: {}, finish_reason: 'stop' }], usage });
  }
  return frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n';
}

/** spec context R1 口径的字符估算（对照列，不进成本口径）：ceil(chars/3) */
export function estimateTokensOfBody(body) {
  let chars = 0;
  for (const m of Array.isArray(body?.messages) ? body.messages : []) {
    if (typeof m?.content === 'string') chars += m.content.length;
    for (const tc of Array.isArray(m?.tool_calls) ? m.tool_calls : []) {
      chars += String(tc?.function?.name ?? '').length + String(tc?.function?.arguments ?? '').length + 8;
    }
  }
  return Math.ceil(chars / 3);
}

const SUMMARY_MARKER = '你是会话摘要器';

/**
 * 启动假 provider。steps 来自任务离线剧本；第 N 次「轨迹请求」回放 steps[N-1]，
 * 耗尽即 500（评测运行器判 infra：剧本与轨迹脱节，不静默）。
 * 例外：压缩摘要请求（system 含「你是会话摘要器」，impls/.../compact.ts SUMMARY_SYSTEM）
 * 不消耗剧本步、回罐头摘要——治理的摘要调用是实现内部行为，不应挪用任务轨迹的下一响应。
 * usage：step.usage 可覆盖；缺省确定性生成（prompt=400+150*i，completion=24）。
 */
export function startProvider(steps) {
  let count = 0;
  let stepIndex = 0;
  let summaryCalls = 0;
  const bodies = [];
  const usageGiven = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      count += 1;
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
      if (body) bodies.push(body);
      const sysText = String(body?.messages?.[0]?.content ?? '');
      if (sysText.includes(SUMMARY_MARKER)) {
        summaryCalls += 1;
        const usage = { prompt_tokens: 60, completion_tokens: 12 };
        usageGiven.push(usage);
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.end(encodeSse({ text: '摘要：任务上下文已压缩（离线罐头摘要）。' }, usage, `summary_${summaryCalls}`));
        return;
      }
      const step = steps[stepIndex];
      stepIndex += 1;
      if (!step) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"evals provider: script exhausted"}}');
        return;
      }
      const usage = step.usage ?? { prompt_tokens: 400 + 150 * (count - 1), completion_tokens: 24 };
      usageGiven.push(usage);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.end(encodeSse(step, usage, `call_${stepIndex}`));
    });
  });
  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolvePromise({
        url: `http://127.0.0.1:${port}/v1`,
        requestCount: () => count,
        trajectoryRequests: () => stepIndex,
        summaryCalls: () => summaryCalls,
        bodies: () => bodies,
        scriptedUsage: () => usageGiven,
        estTokens: () => bodies.map(estimateTokensOfBody),
        summaryCalls: () => summaryCalls,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}
