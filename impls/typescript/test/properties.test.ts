// 历史缺陷属性测试（零依赖确定性 PRNG）：将两个历史提交中的 8 类缺陷
// （15d0e86 ①–⑦ + 72833db ⑧）逐条固化为随机化不变量属性测试，外加 SSE 分片等价性。
// ponytail: 15 行 Mulberry32 PRNG 替代 fast-check——零外部依赖、种子固定可复现。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { estimateTokens, trimContext, TRIM_PLACEHOLDER } from '../src/core/trim.ts';
import { compactContext } from '../src/core/compact.ts';
import { runTurn } from '../src/core/agentloop.ts';
import { createPermissionGate } from '../src/core/permission.ts';
import { runUserTurn } from '../src/core/turn.ts';
import writeTool from '../src/plugins/tools/write.ts';
import { SessionStore } from '../src/core/session.ts';
import { skillIndex } from '../src/core/systemprompt.ts';
import { loadConfig, saveModelProfile } from '../src/kernel/config.ts';
import { Registry } from '../src/kernel/registry.ts';
import { AnthropicProvider } from '../src/providers/anthropic.ts';
import { Provider as OpenAIProvider } from '../src/providers/openai.ts';
import { sseData } from '../src/providers/sse.ts';
import type { App } from '../src/kernel/app.ts';
import type { AgentEvent, ChatClient, ChatMessage } from '../src/kernel/types.ts';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function randStr(rng: () => number, maxLen: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789中文测试_-/: ';
  const len = randInt(rng, 0, maxLen);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[randInt(rng, 0, alphabet.length - 1)];
  return out;
}

// 缺陷 ①（15d0e86）：compact 私有估算漂移 → savedTokens 必须与全局唯一 estimateTokens 恒等
test('属性 ①：compact savedTokens 恒等于 max(0, before - after)（100 组随机历史）', async () => {
  const rng = mulberry32(101);
  for (let trial = 0; trial < 100; trial++) {
    const messages: ChatMessage[] = [{ role: 'system', content: randStr(rng, 80) }];
    const turns = randInt(rng, 4, 15);
    for (let i = 0; i < turns; i++) {
      messages.push({ role: 'user', content: randStr(rng, 100) });
      if (rng() < 0.6) {
        const id = `c_${trial}_${i}`;
        messages.push({
          role: 'assistant',
          content: rng() < 0.5 ? null : randStr(rng, 40),
          tool_calls: [
            {
              id,
              type: 'function',
              function: {
                name: `tool_${randStr(rng, 40)}`,
                arguments: JSON.stringify({ k: randStr(rng, 80) }),
              },
            },
          ],
        });
        messages.push({ role: 'tool', tool_call_id: id, content: randStr(rng, 120) });
      }
      messages.push({ role: 'assistant', content: randStr(rng, 80) });
    }
    const summaryText = randStr(rng, 120).trim() || '摘要';
    const before = estimateTokens(messages);
    const app = {
      messages, config: {}, store: {},
      provider: {
        async chat() {
          return { message: { role: 'assistant' as const, content: summaryText } };
        },
      },
    } as unknown as App;

    const { savedTokens } = await compactContext(app);
    const after = estimateTokens(app.messages);
    assert.equal(savedTokens, Math.max(0, before - after), `trial ${trial}`);
    assert.ok(savedTokens >= 0);
    // 配对安全：首条仍是 system，摘要在索引 1，若保留尾部则起点必是 user
    assert.equal(app.messages[0].role, 'system');
    assert.equal(app.messages[1].role, 'user');
    if (app.messages.length > 2) assert.equal(app.messages[2].role, 'user');
  }
});

// 缺陷 ②（15d0e86）：trim 空串不替换 + 严格幂等 + 保护最近 12 条与消息结构
test('属性 ②：trim 跳过空串、严格幂等、保留最近 12 条且估算不增加（150 组）', () => {
  const rng = mulberry32(202);
  for (let trial = 0; trial < 150; trial++) {
    const messages: ChatMessage[] = [{ role: 'system', content: 'sys' }];
    const count = randInt(rng, 1, 45);
    const emptyIndices = new Set<number>();
    for (let i = 0; i < count; i++) {
      const r = rng();
      if (r < 0.55) {
        const isEmpty = rng() < 0.25;
        const idx = messages.length;
        if (isEmpty) emptyIndices.add(idx);
        messages.push({
          role: 'tool',
          tool_call_id: `t${i}`,
          content: isEmpty ? '' : randStr(rng, 200) || 'x',
        });
      } else if (r < 0.8) {
        messages.push({ role: 'user', content: randStr(rng, 80) });
      } else {
        messages.push({ role: 'assistant', content: randStr(rng, 80) });
      }
    }

    const limit = randInt(rng, 1, 800);
    const snapshotRoles = messages.map((m) => m.role);
    const snapshotIds = messages.map((m) => m.tool_call_id);
    const toolIndices = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
    const protectedIndices = new Set(toolIndices.slice(-12));
    const protectedBefore = new Map(
      [...protectedIndices].map((i) => [i, messages[i].content])
    );

    const before = estimateTokens(messages);
    const first = trimContext(messages, limit);
    assert.ok(estimateTokens(messages) <= before);
    // 空串绝不被替换
    for (const idx of emptyIndices) {
      assert.equal(messages[idx].content, '', `trial ${trial}: 空串不应被裁`);
    }
    // 最近 12 条 tool 消息原封不动
    for (const [idx, val] of protectedBefore) {
      assert.equal(messages[idx].content, val, `trial ${trial}: 最近 12 条被误改`);
    }
    // 角色与 tool_call_id 结构不变
    assert.deepEqual(messages.map((m) => m.role), snapshotRoles);
    assert.deepEqual(messages.map((m) => m.tool_call_id), snapshotIds);
    // 幂等性：再次同 limit 裁剪必返回 0
    const second = trimContext(messages, limit);
    assert.equal(second.trimmed, 0, `trial ${trial}: 重复裁剪应幂等`);
  }
});

// 缺陷 ③ & ④（15d0e86）：每轮恰发一个 turn_end（含异常/中止）+ 断尾补契约占位文案
test('属性 ③④：任意终态恰发 1 个 turn_end 且断尾补统一占位（60 组随机轮）', async () => {
  const rng = mulberry32(303);
  for (let trial = 0; trial < 60; trial++) {
    const mode = trial % 3; // 0=completed, 1=error, 2=aborted
    const danglingCount = randInt(rng, 1, 4);
    const registry = new Registry();
    const calls = Array.from({ length: danglingCount }, (_, i) => ({
      id: `call_${trial}_${i}`,
      type: 'function' as const,
      function: { name: 'noop', arguments: '{}' },
    }));
    registry.register({
      kind: 'tool',
      name: 'noop',
      description: 'noop',
      parameters: { type: 'object', properties: {} },
      needsPermission: true,
      preview: () => 'noop',
      async run() {
        return 'ok';
      },
    });

    let round = 0;
    const provider: ChatClient = {
      async chat() {
        round++;
        if (mode === 0) {
          return { message: { role: 'assistant', content: 'done' } };
        }
        if (round === 1) {
          return { message: { role: 'assistant', content: null, tool_calls: calls } };
        }
        return { message: { role: 'assistant', content: 'unreachable' } };
      },
    };
    const app = {
      config: { contextLimit: 100_000, allowWriteDirs: [] },
      yolo: { value: false },
      planMode: { value: false },
      registry,
      messages: [{ role: 'system', content: 'sys' }],
      store: { append() {} },
      provider,
    } as unknown as App;

    const events: AgentEvent[] = [];
    const completed = trial % danglingCount;
    let checked = 0;
    const check =
      mode === 0
        ? undefined
        : async () => {
            if (checked++ < completed) return true;
            if (mode === 2) {
              throw Object.assign(new Error('user cancel'), { name: 'AbortError' });
            }
            throw new Error(`boom_${trial}`);
          };

    let threw = false;
    try {
      await runUserTurn(app, `msg_${trial}`, { emit: (e) => events.push(e), check });
    } catch {
      threw = true;
    }

    const ends = events.filter((e) => e.type === 'turn_end');
    assert.equal(ends.length, 1, `trial ${trial}: 必须恰发 1 个 turn_end`);
    assert.equal(events[events.length - 1].type, 'turn_end');
    const end = ends[0];
    assert.equal(end.type, 'turn_end');
    if (mode === 0) {
      assert.equal(threw, false);
      assert.equal(end.reason, 'completed');
    } else if (mode === 1) {
      assert.equal(threw, true);
      assert.equal(end.reason, 'error');
      assert.ok(end.error && end.error.length > 0);
    } else {
      assert.equal(threw, true);
      assert.equal(end.reason, 'aborted');
    }

    // 缺陷 ④：任意工具确认时异常时，全部悬空调用都须补「（本轮中断，未取得执行结果；请先检查实际状态）」
    if (mode !== 0) {
      const toolMsgs = app.messages.filter((m) => m.role === 'tool');
      assert.equal(toolMsgs.length, danglingCount);
      for (const [i, m] of toolMsgs.entries()) {
        assert.equal(m.tool_call_id, calls[i].id);
        assert.equal(m.content, i < completed ? 'ok' : '（本轮中断，未取得执行结果；请先检查实际状态）');
      }
    }
  }
});

// 缺陷 ⑤（15d0e86 + specs/permission.md R5）：ALLOW_WRITE 平台分隔符 + 空段先滤除（不送出 cwd）
test('属性 ⑤：ALLOW_WRITE 按平台分隔符切分且空段/空白段绝不解析为 cwd（80 组）', () => {
  const rng = mulberry32(505);
  const envKeys = ['TCODE_API_KEY', 'TCODE_BASE_URL', 'TCODE_MODEL', 'TCODE_ALLOW_WRITE'] as const;
  const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  const fakeHome = mkdtempSync(path.join(tmpdir(), 'tcode-prop-cfg-'));
  const savedHome = process.env.HOME;
  const savedProfile = process.env.USERPROFILE;
  try {
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    process.env.TCODE_API_KEY = 'k';
    process.env.TCODE_BASE_URL = 'https://example.invalid/v1';
    process.env.TCODE_MODEL = 'm';

    for (let trial = 0; trial < 80; trial++) {
      const validDirs: string[] = [];
      const segments: string[] = [];
      const n = randInt(rng, 1, 6);
      for (let i = 0; i < n; i++) {
        if (rng() < 0.45) {
          segments.push(rng() < 0.5 ? '' : '   ');
        } else {
          const d = path.join(fakeHome, `dir_${trial}_${i}`);
          validDirs.push(path.resolve(d));
          segments.push(d);
        }
      }
      process.env.TCODE_ALLOW_WRITE = segments.join(path.delimiter);
      const cfg = loadConfig();
      assert.deepEqual(cfg.allowWriteDirs, validDirs, `trial ${trial}: raw=${JSON.stringify(segments)}`);
      assert.equal(
        cfg.allowWriteDirs?.includes(process.cwd()),
        false,
        `trial ${trial}: 空段不得静默送出 cwd`
      );
    }
  } finally {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedProfile;
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

// 缺陷 ⑥（15d0e86）：SessionStore.append 遇任意序列化/IO 异常均静默，绝不打断对话
test('属性 ⑥：SessionStore.append 遇循环引用/BigInt/缺失目录均不抛错', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tcode-prop-sess-'));
  try {
    const store = new SessionStore(dir);
    // 未 start 直接 append 静默返回
    store.append({ role: 'user', content: 'before start' });
    store.start({ model: 'm' });
    // 1. 循环引用触发 JSON.stringify TypeError（非 OSError）
    const circular: Record<string, unknown> = { role: 'user', content: 'x' };
    circular.self = circular;
    assert.doesNotThrow(() => store.append(circular as unknown as ChatMessage));
    // 2. BigInt 触发 TypeError
    assert.doesNotThrow(() =>
      store.append({ role: 'user', content: 1n as unknown as string })
    );
    // 3. 删除底层目录后追加触发 ENOENT
    rmSync(dir, { recursive: true, force: true });
    assert.doesNotThrow(() => store.append({ role: 'user', content: 'after rm' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 缺陷 ⑦（15d0e86）：非 429 的 4xx 与正文开始后的流中断绝不重试（连接计数恒为 1）
test('属性 ⑦：随机 4xx 状态与随机流中断位置连接计数恒为 1', async () => {
  const rng = mulberry32(707);
  const nonRetryable4xx = [400, 401, 403, 404, 409, 422, 451];
  let mode: '4xx' | 'drop' = '4xx';
  let statusCode = 400;
  let dropAfterChunks = 1;
  let hits = 0;

  const server = http.createServer((_req, res) => {
    hits++;
    if (mode === '4xx') {
      res.writeHead(statusCode, { 'content-type': 'text/plain' });
      res.end(`err_${statusCode}`);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (let k = 0; k < dropAfterChunks; k++) {
      res.write(`data: {"choices":[{"delta":{"content":"p${k}"}}]}\n\n`);
    }
    setTimeout(() => res.socket?.destroy(), 5);
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const provider = new OpenAIProvider(`http://127.0.0.1:${port}`, 'k', 'm');

  try {
    // 10 组随机 4xx
    mode = '4xx';
    for (let i = 0; i < 10; i++) {
      hits = 0;
      statusCode = nonRetryable4xx[randInt(rng, 0, nonRetryable4xx.length - 1)];
      await assert.rejects(() => provider.chat([{ role: 'user', content: 'hi' }]), /HTTP 4/);
      assert.equal(hits, 1, `status ${statusCode} 不应重试`);
    }
    // 8 组随机流中断（正文已开始后断连）
    mode = 'drop';
    for (let i = 0; i < 8; i++) {
      hits = 0;
      dropAfterChunks = randInt(rng, 1, 5);
      await assert.rejects(() => provider.chat([{ role: 'user', content: 'hi' }]), /流中断/);
      assert.equal(hits, 1, `dropAfter=${dropAfterChunks} 流中断不得重试`);
    }
  } finally {
    server.close();
  }
});

// 缺陷 ⑧（72833db）：skillIndex 对不存在目录静默跳过，对坏目录 stderr 警告且不崩溃并继续索引有效目录
test('属性 ⑧：skillIndex 对混合缺失/坏路径/有效目录永不抛错且有效项完整（20 组）', () => {
  const rng = mulberry32(808);
  const root = mkdtempSync(path.join(tmpdir(), 'tcode-prop-skill-'));
  const origWrite = process.stderr.write.bind(process.stderr);
  const warnings: string[] = [];
  process.stderr.write = ((chunk: string | Uint8Array) => {
    warnings.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;

  try {
    const fileAsDir = path.join(root, 'not-a-dir');
    writeFileSync(fileAsDir, 'x', 'utf8');
    for (let trial = 0; trial < 20; trial++) {
      warnings.length = 0;
      const goodDir = path.join(root, `skills_${trial}`);
      mkdirSync(goodDir, { recursive: true });
      const mdCount = randInt(rng, 1, 4);
      for (let k = 0; k < mdCount; k++) {
        writeFileSync(path.join(goodDir, `s${k}.md`), `# 技能 ${k}\n正文`, 'utf8');
      }
      const missingDir = path.join(root, `missing_${trial}`);
      const res = skillIndex([missingDir, fileAsDir, goodDir]);
      assert.ok(res !== null);
      for (let k = 0; k < mdCount; k++) {
        assert.ok(res.includes(`s${k}.md`), `trial ${trial}: 缺少 s${k}.md`);
      }
      assert.ok(warnings.some((w) => w.includes('跳过不可读目录')), '坏路径应输出 stderr 警告');
    }
  } finally {
    process.stderr.write = origWrite;
    rmSync(root, { recursive: true, force: true });
  }
});

// 附加属性：验证优化后的 sseData 在任意随机字节切分下与整块解析结果完全一致
test('属性（优化等价性）：sseData 对任意随机分片边界产出完全一致（100 组）', async () => {
  const rng = mulberry32(909);
  for (let trial = 0; trial < 100; trial++) {
    const eol = rng() < 0.5 ? '\r\n' : '\n';
    const eventsCount = randInt(rng, 1, 15);
    const expected: string[] = [];
    let raw = '';
    for (let i = 0; i < eventsCount; i++) {
      if (rng() < 0.2) raw += `: comment ${i}${eol}${eol}`;
      const lines = randInt(rng, 1, 3);
      const parts: string[] = [];
      for (let l = 0; l < lines; l++) {
        const payload = randStr(rng, 25).trim();
        parts.push(payload);
        raw += `data: ${payload}${eol}`;
      }
      raw += eol;
      const joined = parts.join('\n');
      if (joined) expected.push(joined);
    }

    const bytes = new TextEncoder().encode(raw);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let off = 0;
        while (off < bytes.length) {
          const step = randInt(rng, 1, Math.min(12, bytes.length - off));
          controller.enqueue(bytes.subarray(off, off + step));
          off += step;
        }
        controller.close();
      },
    });
    const actual: string[] = [];
    for await (const d of sseData(stream)) actual.push(d);
    assert.deepEqual(actual, expected, `trial ${trial}`);
  }
});

test('短工具输出不应被更长的占位符替换', () => {
  const messages = Array.from({ length: 15 }, () => ({ role: 'tool' as const, content: 'ok' }));
  assert.equal(trimContext(messages, 1).trimmed, 0);
});

test('会话列表与恢复共享坏行容错，首条标签跨块且按 Unicode 字符截断', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'session-label-'));
  try {
    const store = new SessionStore(dir);
    const file = path.join(dir, 'test.jsonl');
    mkdirSync(path.join(dir, 'folder.jsonl'));
    const content = '🐱'.repeat(65);
    const row = JSON.stringify({ type: 'message', message: { role: 'user', content } });
    for (const n of [0, 4040, 8139, 65536]) {
      writeFileSync(file, 'x'.repeat(n) + '\n{"type":"message","message":1}\n' + row);
      assert.deepEqual(store.listRecent(5).map(s => s.label), ['🐱'.repeat(60)]);
      assert.deepEqual(store.load(file), [{ role: 'user', content }]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('穷举权限决策：只读、规划、白名单、会话放行和四种答复', async () => {
  for (let mask = 0; mask < 16; mask++) {
    const plan = Boolean(mask & 1);
    const write = Boolean(mask & 2);
    const trusted = Boolean(mask & 4);
    const yolo = Boolean(mask & 8);
    for (const decision of ['allow', 'deny', 'always', 'scoped'] as const) {
      let asked = 0;
      let ran = 0;
      const grants = new Set<string>();
      const ref = { value: yolo };
      const messages: ChatMessage[] = [];
      await runTurn(messages, {
        app: { planMode: { value: plan } } as App,
        check: createPermissionGate({ ask: async () => { asked++; return decision; } }, ref, grants),
        tools: [{
          kind: 'tool', name: 'fake', description: '', parameters: {}, needsPermission: write,
          skipPermission: () => trusted, preview: () => '',
          async run() { ran++; return 'ok'; },
        }],
        provider: {
          async chat(history) {
            if (history.length) return { message: { role: 'assistant', content: 'done' } };
            return { message: { role: 'assistant', tool_calls: [
              { id: 'x', type: 'function', function: { name: 'fake', arguments: '{}' } },
            ] } };
          },
        },
      });
      const needsAsk = write && !plan && !trusted && !yolo;
      assert.equal(asked, Number(needsAsk));
      assert.equal(ran, Number(!write || (!plan && (trusted || yolo || decision !== 'deny'))));
      assert.deepEqual([...grants], needsAsk && decision === 'scoped' ? ['fake'] : []);
      assert.equal(ref.value, yolo || (needsAsk && decision === 'always'));
      assert.deepEqual(messages.map(m => m.role), ['assistant', 'tool', 'assistant']);
    }
  }
});

test('穷举裁剪边界，与每步重算估值的实现一致', () => {
  const size = TRIM_PLACEHOLDER.length;
  const lengths = [0, 1, size - 1, size, size + 1, 3 * size];
  for (let code = 0; code < lengths.length ** 3; code++) {
    const input: ChatMessage[] = Array.from({ length: 15 }, (_, i) => ({
      role: 'tool', tool_call_id: String(i),
      content: 'x'.repeat(i < 3 ? lengths[Math.floor(code / lengths.length ** i) % lengths.length] : 70),
    }));
    const budget = estimateTokens(input);
    for (let limit = budget - size * 2 - 1; limit <= budget + 1; limit++) {
      const expected = input.map(m => ({ ...m }));
      const actual = input.map(m => ({ ...m }));
      for (const m of expected.slice(0, 3)) {
        if (estimateTokens(expected) <= limit) break;
        if (m.content && m.content.length > size) m.content = TRIM_PLACEHOLDER;
      }
      trimContext(actual, limit);
      assert.deepEqual(actual, expected);
      assert.equal(trimContext(actual, limit).trimmed, 0);
    }
  }
});

test('Anthropic 累计 usage 按最后出现的字段合并，每次请求只报一次', async (t) => {
  const provider = new AnthropicProvider('http://localhost', 'test', 'fake');
  let response = '';
  t.mock.method(globalThis, 'fetch', async () => new Response(response));
  for (let n = 0; n < 10; n++) {
    const events = [{ type: 'message_start', message: { usage: { input_tokens: 9, output_tokens: 1 } } },
      ...Array.from({ length: n }, (_, i) => ({ type: 'message_delta', usage: { output_tokens: i } }))];
    response = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');
    const usage: unknown[] = [];
    await provider.chat([{ role: 'user', content: 'hi' }], { onUsage: u => usage.push(u) });
    assert.deepEqual(usage, [{ prompt_tokens: 9, completion_tokens: n ? n - 1 : 1 }]);
  }
});

test('白名单中的目录链接不授予外部目标写权限', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'approval-link-'));
  try {
    const root = path.join(dir, 'trusted');
    mkdirSync(root);
    symlinkSync(dir, path.join(root, 'back'), 'junction');
    const app = { config: { allowWriteDirs: [root] } } as App;
    for (const suffix of ['new', 'a/b/new']) {
      assert.equal(writeTool.skipPermission({ file_path: path.join(root, suffix) }, app), true);
      assert.equal(writeTool.skipPermission({ file_path: path.join(root, 'back', suffix) }, app), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('模型端点变更不得沿用配置中的旧凭证', () => {
  for (const credential of [{ apiKey: 'synthetic' }, { apiKey: '', keyRef: 'id' }]) {
    const profile = { id: 'id', name: 'test', baseUrl: 'https://example.org', model: 'm', contextLimit: 10000, ...credential };
    const config = { ...profile, tcodeDir: tmpdir(), modelProfiles: [profile] } as App['config'];
    for (const url of ['http://example.org', 'https://example.org/new', 'https://example.net']) {
      for (const apiKey of ['', ' ', undefined]) {
        assert.throws(() => saveModelProfile(config, { id: profile.id, name: profile.name, baseUrl: url, apiKey }), /更换模型端点/);
      }
    }
  }
});
