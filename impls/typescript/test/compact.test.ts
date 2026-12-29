// compact 单测：摘要替换历史、失败永不破坏会话、配对问题随摘要消失。
import test from 'node:test';
import assert from 'node:assert/strict';
import { compactContext } from '../src/core/compact.ts';
import type { App, SessionStoreLike } from '../src/kernel/app.ts';
import type { ChatClient, ChatMessage } from '../src/kernel/types.ts';
import { Registry } from '../src/kernel/registry.ts';

function fakeStore(): SessionStoreLike & { appended: unknown[] } {
  const appended: unknown[] = [];
  return {
    appended,
    start() {},
    append(m) {
      appended.push(m);
    },
    listRecent() {
      return [];
    },
    load() {
      return [];
    },
  };
}

function fakeApp(
  provider: ChatClient,
  store: SessionStoreLike,
  messages: ChatMessage[]
): App {
  return {
    config: {
      apiKey: 'k',
      baseUrl: 'http://127.0.0.1',
      model: 'fake',
      contextLimit: 1_000_000,
      tcodeDir: '/tmp',
    },
    registry: new Registry(),
    provider,
    store,
    yolo: { value: true },
    planMode: { value: false },
    messages,
    startSession() {},
    resetMessages() {},
  };
}

const summarizer: ChatClient = {
  async chat(_messages, opts) {
    opts?.onText?.('这是摘要');
    return { message: { role: 'assistant', content: '这是摘要' } };
  },
};

function historyMessages(): ChatMessage[] {
  const msgs: ChatMessage[] = [{ role: 'system', content: '系统提示' }];
  for (let i = 0; i < 10; i++) {
    msgs.push({ role: 'user', content: `问题 ${i}` });
    msgs.push({ role: 'assistant', content: `回答 ${i}` });
  }
  return msgs;
}

test('compact：摘要 + 保留最近 4 条原文，返回节省 token 数', async () => {
  const store = fakeStore();
  const messages = historyMessages();
  const app = fakeApp(summarizer, store, messages);
  const before = app.messages.length;

  const { savedTokens } = await compactContext(app, {});

  assert.ok(savedTokens > 0);
  assert.equal(app.messages.length, 6, 'system + 摘要 + 最近 4 条原文');
  assert.equal(app.messages[0].role, 'system');
  assert.equal(app.messages[0].content, '系统提示');
  assert.ok((app.messages[1].content as string).includes('这是摘要'));
  // 最近 4 条原文保留：tail 从 user 边界开始，内容与原末尾一致
  assert.equal(app.messages[2].role, 'user');
  assert.deepEqual(app.messages.slice(2), messages.slice(messages.length - 4));
  assert.ok(before > app.messages.length);
});

test('compact：配对安全切片——理想切点落在 tool 消息上时向前扫描到 user', async () => {
  // 构造 ideal 切点（len-4）恰为 tool 消息的历史：
  // 0 system,1 user,2 assistant(tc),3 tool,4 user,5 assistant(tc),6 tool,7 user,8 assistant,9 user
  const messages: ChatMessage[] = [
    { role: 'system', content: '系统提示' },
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'r1' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'bash', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c2', content: 'r2' },
    { role: 'user', content: 'u3' },
    { role: 'assistant', content: 'a3' },
    { role: 'user', content: 'u4' },
  ];
  const app = fakeApp(summarizer, fakeStore(), messages);

  await compactContext(app, {});

  // tail 从 idx7（user）开始，len-4=6 的 tool 不作切点
  assert.equal(app.messages.length, 5, 'system + 摘要 + 3 条尾部');
  assert.equal(app.messages[2].content, 'u3');
  // 摘要区已展平，无悬空 tool_calls
  assert.ok(!app.messages.some((m) => m.role === 'tool'));
});

test('compact：历史太短（≤4 条）时拒绝并保持原状', async () => {
  const messages: ChatMessage[] = [
    { role: 'system', content: 's' },
    { role: 'user', content: 'a' },
    { role: 'assistant', content: 'b' },
  ];
  const app = fakeApp(summarizer, fakeStore(), messages);
  await assert.rejects(compactContext(app, {}), /没什么可压缩/);
  assert.equal(app.messages.length, 3);
});

test('compact：摘要失败（网络错）时原历史原封不动', async () => {
  const messages = historyMessages();
  const snapshot = JSON.parse(JSON.stringify(messages));
  const app = fakeApp(
    {
      async chat() {
        throw new Error('网络炸了');
      },
    },
    fakeStore(),
    messages,
  );
  await assert.rejects(compactContext(app, {}), /网络炸了/);
  assert.deepEqual(app.messages, snapshot);
});

test('compact：用户中止时原历史原封不动', async () => {
  const messages = historyMessages();
  const app = fakeApp(
    {
      async chat() {
        const e = new Error('x');
        e.name = 'AbortError';
        throw e;
      },
    },
    fakeStore(),
    messages,
  );
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(compactContext(app, { signal: ac.signal }), (e: Error) => e.name === 'AbortError');
  assert.equal(app.messages.length, 21);
});

test('compact：savedTokens 按全局唯一估算口径计（计入 tool_call name）', async () => {
  // 早段放一条长 name 的 tool_call（在被摘要区），尾部 4 条为纯 user/assistant：
  // before = ceil(400/3) = 134，after = ceil(94/3) = 32 → 按规格公式 savedTokens = 102；
  // 若用不计 name 的私有估算，before = ceil(100/3) = 34 → saved = 2，测试即红。
  const messages: ChatMessage[] = [
    { role: 'system', content: '系统提示' },
    { role: 'user', content: 'q0' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x'.repeat(300), arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'r1' },
    { role: 'user', content: 'u1' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'u3' },
    { role: 'assistant', content: 'a3' },
  ];
  const app = fakeApp(summarizer, fakeStore(), messages);

  const { savedTokens } = await compactContext(app, {});

  assert.equal(savedTokens, 102, 'savedTokens 必须与 trim 的全局估算同口径');
});

// —— WP2：「消息序列 → 摘要输入」纯函数核心（planCompact / applyCompact）——
import { applyCompact, planCompact } from '../src/core/compact.ts';

test('planCompact：摘要输入保留工具名、参数片段（200）与结果开头（300）', () => {
  const args = JSON.stringify({ file_path: 'a'.repeat(260) });
  const messages: ChatMessage[] = [
    { role: 'system', content: '系统提示' },
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: args } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'z'.repeat(400) },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'u3' },
    { role: 'assistant', content: 'a3' },
  ];

  const plan = planCompact(messages);

  assert.ok(plan.transcript.includes(`[assistant 调用] read ${args.slice(0, 200)}`), '参数截断到 200 字符');
  assert.ok(!plan.transcript.includes(args), '参数不得超出 200 字符');
  assert.ok(plan.transcript.includes(`[tool 结果 read] ${'z'.repeat(300)}（共 400 字符）`), '结果开头截断到 300 字符并标注总长');
  assert.ok(!plan.transcript.includes('z'.repeat(301)), '结果不得超出 300 字符');
  assert.ok(plan.transcript.includes('user: u1'), '纯文本消息仍按 role: 内容 渲染');
  assert.ok(!plan.transcript.includes('assistant: a2'), '保留区原文不进摘要转写');

  const next = applyCompact(messages, plan, '摘要正文');
  assert.equal(next.length, 6, 'system + 摘要 + 尾部 4 条原文');
  assert.equal(next[0]!.role, 'system');
  assert.ok(String(next[1]!.content).includes('摘要正文'));
  assert.deepEqual(next.slice(2), messages.slice(plan.keepStart));
});

test('planCompact：治理路径保护本轮用户消息，尾部只从配对安全边界保留', () => {
  const turnUser: ChatMessage = { role: 'user', content: '本轮任务' };
  const messages: ChatMessage[] = [
    { role: 'system', content: '系统提示' },
    { role: 'user', content: '旧问题' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c0', type: 'function', function: { name: 'read', arguments: '{"file_path":"old.txt"}' } }] },
    { role: 'tool', tool_call_id: 'c0', content: '旧结果' },
    turnUser,
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{"file_path":"n1.txt"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'n1 结果' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'read', arguments: '{"file_path":"n2.txt"}' } }] },
    { role: 'tool', tool_call_id: 'c2', content: 'n2 结果' },
  ];

  const plan = planCompact(messages, 4);

  assert.ok(plan.transcript.includes('[assistant 调用] read {"file_path":"old.txt"}'), '被摘要的旧配对保留工具信息');
  assert.ok(plan.transcript.includes('[tool 结果 read] 旧结果（共 3 字符）'));
  assert.ok(!plan.transcript.includes('n1.txt'), '尾部保留的配对不进摘要转写');

  const next = applyCompact(messages, plan, '摘要');
  assert.equal(next[0]!.role, 'system');
  assert.ok(String(next[1]!.content).includes('摘要'));
  assert.equal(next[2], turnUser, '本轮用户消息原对象必须保留（I4）');
  assert.ok(next.slice(3).some((m) => m.tool_call_id === 'c1'), '尾部保留完整 assistant+tool 配对（I2）');
  assert.ok(next.slice(3).some((m) => m.tool_call_id === 'c2'));
  // I2：任何带 tool_calls 的 assistant 后面都有全部回应
  for (let i = 0; i < next.length; i++) {
    const m = next[i]!;
    if (m.role !== 'assistant' || !m.tool_calls?.length) continue;
    const pending = new Set(m.tool_calls.map((c) => c.id));
    for (let j = i + 1; j < next.length && next[j]!.role === 'tool'; j++) pending.delete(next[j]!.tool_call_id ?? '');
    assert.equal(pending.size, 0, `assistant(${i}) 的调用在改写后不得悬空`);
  }
});

test('空白摘要不得覆盖原历史', async () => {
  for (const content of [' ', '\t\r\n', '　']) {
    const messages = historyMessages();
    const before = structuredClone(messages);
    const app = fakeApp({ async chat() { return { message: { role: 'assistant', content } }; } }, fakeStore(), messages);
    await assert.rejects(compactContext(app), /空摘要/);
    assert.deepEqual(messages, before);
  }
});
