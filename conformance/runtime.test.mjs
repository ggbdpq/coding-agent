// 真实入口的双端契约，独立于场景比对与 ALLOW_DIFF。node --test conformance/runtime.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalize } from './lib/normalize.mjs';
import { diffScenario, e9Allow, reportVerdict } from './lib/diff.mjs';
import limitScenario from './scenarios/SC-009-round-limit.mjs';
import ts from './adapters/typescript.mjs';
import py from './adapters/python.mjs';
import { sandboxEnv, startSink, runCapture, runScripted, runScenario } from './adapters/shared.mjs';

const plan = '当前处于 Plan Mode（只读规划）：禁止执行写类操作。请继续只读探索，并输出一份分步计划；完成后告知用户用 /plan 切回普通模式执行。';
const read = { name: 'read', arguments: { file_path: 'a.txt' } };
const write = { name: 'write', arguments: { file_path: 'a.txt', content: 'new' } };
const finish = { text: 'END-8721' };
const exit = [{ wait: finish.text }, { write: '/exit' }];

async function fixture(t, adapter, steps, input = {}) {
  const sink = await startSink({ kind: 'steps', steps });
  t.after(() => sink.close());
  const scenario = { input: { task: 'review', ...input } };
  const { home, env } = sandboxEnv({ ...adapter.providerEnv(sink), ...adapter.scenarioEnv(scenario) });
  const cwd = join(home, 'project');
  mkdirSync(cwd);
  const file = join(cwd, 'a.txt');
  writeFileSync(file, input.content ?? 'original\n');
  const launch = { ...adapter.launch(scenario, { home, env }), cwd, timeoutMs: 15000 };
  if (adapter === py) launch.cmd = 'python3.13';
  return { launch, file, sink, home };
}

for (const adapter of [ts, py]) {
  for (const tool of [null, write, read]) {
    test('01 ' + adapter.name + ' ' + (tool?.name ?? '缺少入口授权'), async t => {
      const { launch, file, sink } = await fixture(t, adapter, tool ? [{ tool_call: tool }, finish] : [],
        { entry: tool ? 'repl-script' : 'exec' });
      const r = tool ? await runScripted({ ...launch, steps: [{ write: '/plan' }, { write: 'review' }, ...exit] })
        : await runCapture(launch);
      t.diagnostic(JSON.stringify({ ...r, requests: sink.count(), files: readdirSync(launch.cwd) }));
      assert.equal(r.exitCode, tool ? 0 : 1);
      assert.equal(sink.count(), tool ? 2 : 0);
      assert.deepEqual(readdirSync(launch.cwd), ['a.txt']);
      assert.deepEqual(readFileSync(file), Buffer.from('original\n'));
      assert.doesNotMatch(r.stdout, /允许\?|⚙ write|\[tool\] write/);
      if (!tool) {
        assert.match(r.stderr, /--yolo/);
        assert.match(r.stderr, /交互模式.*逐次确认/);
        return;
      }
      const last = sink.bodies()[1].messages.at(-1);
      assert.equal(last.role, 'tool');
      if (tool === write) assert.equal(last.content, plan);
      else assert.match(last.content, /original/);
    });
  }
}

// 使用真实 web 壳和项目现有的浏览器测试环境；只访问隔离实例。
async function web(t, steps, subagent = true) {
  const h = await fixture(t, ts, steps, { subagent });
  const { cmd, args, env, cwd } = h.launch;
  const child = spawn(cmd, [...args, 'web'], { env, cwd });
  t.after(() => child.kill());
  let out = '';
  child.stdout.on('data', b => { out += b; });
  child.stderr.on('data', b => t.diagnostic(String(b)));
  const url = await until(() => out.match(/http:\/\/127\.0\.0\.1:\d+\/t\/[^/]+\//)?.[0]);
  const api = async (path, body, expected = 200) => {
    const res = await fetch(url + path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    assert.equal(res.status, expected, JSON.stringify(data.error));
    return data;
  };
  const state = predicate => until(async () => {
    const s = await api('state');
    return predicate(s) && s;
  });
  const page = async () => {
    const require = createRequire(new URL('../impls/typescript/package.json', import.meta.url));
    const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    t.after(() => browser.close());
    const p = await browser.newPage();
    p.setDefaultTimeout(10000);
    await p.goto(url);
    return p;
  };
  return { ...h, api, state, page };
}

async function until(check) {
  const end = Date.now() + 15000;
  do {
    const value = await check();
    if (value) return value;
    await delay(40);
  } while (Date.now() < end);
  assert.fail('等待超时 ' + check);
}

test('01 Web 无调用事件的 Plan 拒绝也应可见', async t => {
  const h = await web(t, [{ tool_call: write }, finish], false);
  await h.api('command', { line: '/plan' });
  await h.api('send', { text: 'review' });
  const s = await h.state(s => s.status === 'completed');
  assert.ok(!s.activity.some(e => ['permission', 'tool_call'].includes(e.type)));
  assert.equal(s.activity.find(e => e.type === 'tool_result').ms, 0);
  assert.equal(readFileSync(h.file, 'utf8'), 'original\n');
  const page = await h.page();
  await page.getByText(finish.text, { exact: true }).waitFor();
  assert.ok((await page.locator('body').innerText()).includes(plan));
});

const task = (tools, budget) => ({ name: 'task', arguments: { description: '检查', prompt: '子任务', tools, budget } });
const put = content => ({ tool_call: { name: 'write', arguments: { file_path: 'a.txt', content } } });
const denied = '用户拒绝了本次操作。请询问用户怎么办，或换一种方式；不要未经允许重试同样的操作。';

for (const decision of ['always', 'scoped']) {
  const steps = [put('parent-one'), put('parent-two'), { tool_call: task(['write']) },
    put('child-one'), put('child-two'), { text: 'child-end' }, finish];
  test('02 REPL ' + decision, async t => {
    const h = await fixture(t, ts, steps, { subagent: true });
    const r = await runScripted({ ...h.launch, steps: [{ write: 'review' },
      { wait: 'parent-one', answer: decision[0] }, { wait: 'child-one', answer: decision[0] },
      { wait: '请回答 y / n', answer: 'y' },
      { wait: 'child-two', answer: 'n' }, ...exit] });
    t.diagnostic(r.stdout);
    assert.equal(r.exitCode, 0);
    assert.equal(r.stdout.match(/write 请求执行/g)?.length, 3);
    assert.equal(r.stdout.match(/允许\?/g)?.length, 4); // 无效的 a/s 触发一次重问
    assert.equal(r.stdout.match(/请回答 y \/ n/g)?.length, 1);
    assert.equal(readFileSync(h.file, 'utf8'), 'child-one');
    assert.equal(h.sink.bodies()[5].messages.at(-1).content, denied);
    const child = r.stdout.slice(r.stdout.indexOf('child-one'));
    assert.doesNotMatch(child, /本会话|s=|a=/);
    assert.match(child, /子任务.*仅本次/);
    assert.match(child, /已拒绝/);
  });

  test('02 Web ' + decision, async t => {
    const h = await web(t, steps);
    const page = await h.page();
    await h.api('send', { text: 'review' });
    const card = page.locator('[data-permission-id]');
    const cards = [];
    for (const [name, answer] of [['parent-one', decision], ['child-one', decision], ['child-two', 'deny']]) {
      const s = await h.state(s => s.pending[0]?.preview.includes(name));
      const id = s.pending[0].id;
      await card.filter({ hasText: name }).waitFor();
      cards.push(await card.innerText());
      if (name === 'child-one') await h.api('permission', { id, decision: answer }); // 旧客户端
      else await card.getByRole('button', { name: { deny: '拒绝', always: '本会话全部允许', scoped: '本会话允许所有 write' }[answer], exact: true }).click();
    }
    await page.getByText('已拒绝子任务的本次 write 操作。', { exact: true }).waitFor();
    await h.state(s => !s.busy);
    t.diagnostic(JSON.stringify(cards));
    assert.equal(readFileSync(h.file, 'utf8'), 'child-one');
    assert.equal(h.sink.bodies()[5].messages.at(-1).content, denied);
    for (const text of cards.slice(1)) {
      assert.doesNotMatch(text, /本会话/);
      assert.match(text, /子任务.*仅本次/);
    }
    assert.match(cards[0], /本会话允许所有 write/);
    assert.match(cards[0], /本会话全部允许/);
  });
}

test('02 默认关闭时只显示父级审批', async t => {
  const h = await web(t, [put('x'), finish], false);
  await h.api('send', { text: 'review' });
  const s = await h.state(s => s.pending.length);
  assert.ok(!h.sink.bodies()[0].tools.some(x => x.function.name === 'task'));
  assert.equal(s.pending[0].grantKey, 'write');
  assert.ok(!s.pending[0].once);
  await h.api('permission', { id: s.pending[0].id, decision: 'deny' });
  await h.state(s => !s.busy);
  assert.equal(readFileSync(h.file, 'utf8'), 'original\n');
});

test('02 Web 新任务不继承上一会话的 scoped', async t => {
  const h = await web(t, [put('one'), finish, put('two'), finish], false);
  await h.api('send', { text: 'first' });
  const first = await h.state(s => s.pending.length);
  await h.api('permission', { id: first.pending[0].id, decision: 'scoped' });
  await h.state(s => !s.busy);
  await h.api('session/new', {});
  await h.api('send', { text: 'second' });
  const next = await h.state(s => s.pending.length || s.status === 'completed');
  assert.equal(next.pending.length, 1);
  await h.api('permission', { id: next.pending[0].id, decision: 'deny' });
  assert.equal(readFileSync(h.file, 'utf8'), 'one');
});

const tokens = (prompt_tokens, completion_tokens) => ({ prompt_tokens, completion_tokens });
const budgetScript = [
  { tool_call: task(['read'], { maxRounds: 1 }), usage: tokens(11, 3) },
  { tool_call: read, usage: tokens(7, 2) },
  { text: '子总结', usage: tokens(5, 1) },
  finish, // 无 usage，不能补造事件
];

async function execEvents(t, adapter, steps, input = {}) {
  const h = await fixture(t, adapter, steps, { entry: 'exec', approval: 'yolo', ...input });
  const path = join(h.home, 'events.jsonl');
  h.launch.args.push('--events-jsonl', path);
  const r = await runCapture(h.launch);
  assert.equal(r.exitCode, 0, JSON.stringify(r));
  const events = readFileSync(path, 'utf8').trim().split('\n').map(x => JSON.parse(x));
  assert.equal(h.sink.count(), steps.length);
  return { ...h, events, requests: h.sink.bodies(), stdout: r.stdout, stderr: r.stderr };
}

test('03 exec 从父子 JSONL 独立计费', async t => {
  const { events, requests } = await execEvents(t, ts, budgetScript, { subagent: true });
  assert.equal(requests[2].tools, undefined);
  const rows = events.filter(e => e.type === 'usage');
  assert.deepEqual(rows.map(e => [e.depth, e.prompt_tokens, e.completion_tokens]), [[0,11,3],[1,7,2],[1,5,1]]);
  assert.equal(rows.reduce((n,e) => n + e.prompt_tokens + e.completion_tokens, 0), 29);
  const result = events.find(e => e.type === 'tool_result' && e.name === 'task');
  assert.ok(rows.slice(1).every(e => e.parent_call_id === result.call_id));
  assert.deepEqual(JSON.parse(result.output.split('\n').at(-1)).usage, tokens(12, 3));
});

test('03 Web 实时、刷新、重新选择会话、/usage 一致', async t => {
  const h = await web(t, budgetScript);
  const page = await h.page();
  await h.api('send', { text: 'budget' });
  const live = await h.state(s => !s.busy && s.status === 'completed');
  const id = live.currentSessionId;
  assert.equal(live.activity.filter(e => e.type === 'usage').length, 1);
  assert.ok(!live.activity.some(e => e.depth === 1));
  const before = await h.api('usage');
  await page.getByText(finish.text, { exact: true }).waitFor();
  const screen = await page.locator('#usage').textContent();
  await h.api('session/new', {});
  const restored = (await h.api('session/select', { id })).state;
  await page.reload();
  await page.getByText(finish.text, { exact: true }).waitFor();
  const after = await h.api('usage');
  t.diagnostic(JSON.stringify({ screen, live: live.usage, before, restored: restored.usage, after }));
  for (const u of [live.usage, restored.usage]) assert.deepEqual(u, tokens(23, 6));
  for (const u of [before, after]) assert.deepEqual([u.inputTokens, u.outputTokens, u.totalTokens], [23, 6, 29]);
  for (const text of [screen, await page.locator('#usage').textContent()])
    assert.equal(text, '输入 23 · 输出 6 · 共 29 Tokens');
});

for (const mode of ['deny', 'invalid', 'allow', 'plan']) {
  test('04 子任务声明路径与字节 ' + mode, async t => {
    const op = mode === 'invalid'
      ? { name: 'edit', arguments: { file_path: 'a.txt', old_string: 'NOT_PRESENT', new_string: 'new' } }
      : write;
    const h = await web(t, [{ tool_call: task([op.name]) }, { tool_call: op }, { text: 'child-end' }, finish]);
    if (mode === 'plan') await h.api('command', { line: '/plan' });
    await h.api('send', { text: 'review' });
    if (mode !== 'plan') {
      const s = await h.state(s => s.pending.length);
      await h.api('permission', { id: s.pending[0].id, decision: mode === 'deny' ? 'deny' : 'allow' });
    }
    const s = await h.state(s => !s.busy);
    const feedback = h.sink.bodies()[2].messages.at(-1).content;
    const result = s.activity.find(e => e.type === 'tool_result' && e.name === 'task');
    assert.deepEqual(readFileSync(h.file), Buffer.from(mode === 'allow' ? 'new' : 'original\n'));
    assert.match(feedback, { deny: /^用户拒绝/, invalid: /^错误/, allow: /^已写入/, plan: /^当前处于 Plan Mode/ }[mode]);
    assert.deepEqual(JSON.parse(result.output.split('\n').at(-1)).files_touched, ['a.txt']);
    assert.equal(h.sink.bodies()[3].messages.at(-1).content, result.output);
    if (mode === 'deny') {
      const p = await h.page();
      await p.locator('details.tool summary').click();
      const receipt = await p.locator('details.tool').innerText();
      assert.match(receipt, /files_touched.*声明路径.*实际改动/);
      assert.doesNotMatch(receipt, /已修改文件/);
    }
  });
}

for (const adapter of [ts, py]) {
  test('04 ' + adapter.name + ' 多文件补丁第二项预验失败', async t => {
    const edits = ['a.txt', 'b.txt'].map(file_path => ({ file_path, old_string: 'original', new_string: 'new' }));
    const h = await fixture(t, adapter, [{ tool_call: { name: 'apply_patch', arguments: { edits } } }, finish],
      { entry: 'exec', approval: 'yolo' });
    const second = join(h.launch.cwd, 'b.txt');
    writeFileSync(second, 'other\n');
    const r = await runCapture(h.launch);
    assert.equal(r.exitCode, 0);
    assert.equal(h.sink.count(), 2);
    assert.match(h.sink.bodies()[1].messages.at(-1).content, /错误/);
    assert.deepEqual([readFileSync(h.file), readFileSync(second)], [Buffer.from('original\n'), Buffer.from('other\n')]);
  });
}

const fragment = (index, args, name = 'read') => ({
  index, ...(name ? { id: 'c' + index } : {}), function: { name, arguments: args },
});
const valid = '{"file_path":"a.txt"}';

for (const adapter of [ts, py]) {
  test('05 ' + adapter.name + ' SSE 混合参数、空对象和损坏 JSON', async t => {
    const raw = [valid, valid, '{"file_path":', '{}', '', '{"file_path":"a.txt","extra":NaN}', '  '];
    const first = raw.map((v, i) => fragment(i, i === 1 ? v.slice(0, 9) : v));
    const { events, requests } = await execEvents(t, adapter, [
      { deltas: [{ tool_calls: first }, { tool_calls: [fragment(1, valid.slice(9), '')] }] }, finish,
    ]);
    const calls = events.filter(e => e.type === 'tool_call').map(e => e.call_id);
    const errors = events.filter(e => e.type === 'tool_error').map(e => [e.call_id, e.kind]);
    t.diagnostic(JSON.stringify({ calls, errors }));
    assert.deepEqual(calls, ['c0', 'c1']);
    assert.deepEqual(events.filter(e => e.type === 'tool_result').map(e => e.call_id), calls);
    assert.deepEqual(errors, [['c2','invalid_args'],['c3','schema_mismatch'],['c4','schema_mismatch'],
      ['c5','invalid_args'],['c6','invalid_args']]);
    const replies = requests[1].messages.filter(m => m.role === 'tool');
    assert.deepEqual(replies.map(m => m.tool_call_id), raw.map((_,i) => 'c' + i));
    for (const m of replies.slice(0,2)) assert.match(m.content, /original/);
    for (const [id, kind] of errors) {
      const msg = replies.find(m => m.tool_call_id === id).content;
      assert.ok(msg.includes('工具 read 未执行') && msg.includes(kind));
      assert.ok(msg.includes(raw[Number(id.slice(1))] || '{}'));
      assert.match(msg, /必需字段：file_path。请重新生成完整、合法的参数后重试。/);
    }
  });
  test('05 ' + adapter.name + ' length 即使拼成完整 JSON 也不能执行', async t => {
    const { events, requests } = await execEvents(t, adapter, [{ tool_call: read, finish_reason: 'length' }, finish]);
    assert.ok(!events.some(e => ['tool_call', 'tool_result'].includes(e.type)));
    assert.deepEqual(events.filter(e => e.type === 'tool_error').map(e => e.kind), ['truncated_args']);
    assert.match(requests[1].messages.at(-1).content, /read 未执行.*truncated_args.*file_path.*重试/);
  });
}

const batch = n => ({ deltas: [{ tool_calls: Array.from({ length: n }, (_, i) => fragment(i, valid)) }] });
const governance = events => events.filter(e => ['context_edit','compact','trimmed'].includes(e.type));
const big = 'x'.repeat(1200);
const constraint = 'KEEP-CONSTRAINT';
function paired(messages) {
  const ids = messages.flatMap(m => (m.tool_calls || []).map(c => c.id));
  assert.deepEqual(messages.filter(m => m.role === 'tool').map(m => m.tool_call_id), ids);
  assert.equal(messages[0].role, 'system');
}

// context R1 只用出站消息重算，校准每个 CLI 自己的 system 提示词长度。
const chars = ms => ms.reduce((sum,m) => sum + 8 + (m.content?.length || 0) +
  (m.tool_calls || []).reduce((n,c) => n + 8 + c.function.name.length + c.function.arguments.length, 0), 0);
for (const adapter of [ts, py]) {
  test('06 ' + adapter.name + ' 恰好 80% 和超过一个 token', async t => {
    const run = (task, context_limit) => execEvents(t, adapter, [batch(4), finish], { content: big, task, context_limit });
    const probe = await run(constraint, 100000);
    const base = chars(probe.requests[1].messages);
    const limit = Math.ceil(base / 12) * 5;
    for (const extra of [0, 1]) {
      const task = constraint + 'z'.repeat(limit * 2.4 - base + extra);
      const { requests, events } = await run(task, limit);
      const ms = requests[1].messages;
      const original = [...requests[0].messages, ...probe.requests[1].messages.slice(2)];
      assert.equal(Math.ceil(chars(original)/3), limit * 0.8 + extra);
      t.diagnostic(JSON.stringify({ estimate: Math.ceil(chars(original)/3), limit, extra, events: governance(events) }));
      assert.deepEqual(governance(events).map(e => e.type), extra ? ['context_edit'] : []);
      paired(ms);
      assert.equal(ms[1].content, task);
      assert.equal(ms[3].content.startsWith('[已清理：read'), !!extra);
      assert.ok(ms.slice(-3).every(m => m.content.includes(big)));
    }
  });
  for (const [name, reply] of [['ok',{ text: 'COMPACTED' }], ['empty',{ text: '' }], ['error',{ httpError: 400 }]]) {
    test('06 ' + adapter.name + ' 摘要 ' + name, async t => {
      const { requests, events } = await execEvents(t, adapter, [batch(13), reply, finish],
        { task: constraint, content: big, context_limit: 1000 });
      const flow = governance(events);
      t.diagnostic(JSON.stringify(flow));
      assert.deepEqual(flow.map(e => e.type), ['context_edit', name === 'ok' ? 'compact' : 'trimmed']);
      assert.ok(flow.every(e => e.at === 'model_call'));
      assert.equal(flow[0].cleared, 10);
      assert.equal(requests[1].tools, undefined);
      const transcript = requests[1].messages.at(-1).content;
      assert.match(transcript, /\[assistant 调用\] read .*file_path/);
      assert.match(transcript, /\[tool 结果 read\] \[已清理：read/);
      assert.ok(!transcript.includes(constraint) && !transcript.includes('x'.repeat(301)));
      const ms = requests[2].messages;
      paired(ms);
      assert.ok(requests[2].tools.length);
      assert.equal(ms.filter(m => m.content === constraint).length, 1);
      if (name === 'ok') {
        assert.ok(ms[1].content.includes('COMPACTED'));
        assert.equal(ms.at(-1).content, constraint);
      } else {
        assert.equal(ms[2].tool_calls.length, 13);
        assert.equal(ms[3].content, '[早期工具输出已省略以释放上下文]');
        assert.ok(ms.slice(4,-3).every(m => m.content.startsWith('[已清理：read')));
        assert.ok(ms.slice(-3).every(m => m.content.includes(big)));
      }
    });
  }
}

const rowsOf = file => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
for (const adapter of [ts, py]) {
  for (const boundary of ['raw', 'before', 'after']) {
    test('07 ' + adapter.name + ' 断尾两次恢复 ' + boundary, async t => {
      const h = await fixture(t, adapter, [
        { deltas: [{ tool_calls: [fragment(0, valid), fragment(1, JSON.stringify(write.arguments), 'write')] }] },
        finish,
      ]);
      const { cmd, args, cwd, env } = h.launch;
      const dir = join(h.home, '.' + adapter.name, 'sessions');
      const child = spawn(cmd, args, { cwd, env });
      t.after(() => child.kill());
      const closed = new Promise(resolve => child.once('close', resolve));
      let out = '';
      child.stdout.setEncoding('utf8').on('data', data => { out += data; });
      await until(() => out.includes('❯'));
      child.stdin.write('inspect-then-write\n');
      await until(() => out.includes('允许?'));
      const path = join(dir, readdirSync(dir).find(n => n.endsWith('.jsonl')));
      const records = rowsOf(path);
      const messages = records.filter(r => r.type === 'message').map(r => r.message);
      assert.equal(messages.at(-1).tool_call_id, 'c0');
      assert.equal(messages.at(-2).tool_calls[1].id, 'c1');
      child.kill('SIGKILL');
      await closed;
      // 同一条真实轨迹，移动最后一个 checkpoint 到调用之前或首个结果之后。
      if (boundary !== 'raw') {
        const split = boundary === 'before' ? 1 : messages.length;
        const fixtureRows = [records[0], { type: 'message', message: { role: 'user', content: 'STALE' } },
          { type: 'context_checkpoint', messages: messages.slice(0, split) },
          ...messages.slice(split).map(message => ({ type: 'message', message }))];
        writeFileSync(path, fixtureRows.map(r => JSON.stringify(r)).join('\n') + '\n');
      }
      const saved = readFileSync(path);
      const resume = steps => runScripted({ ...h.launch, args: [...args, '--continue'], steps });
      const first = boundary === 'before'
        ? await runScripted({ ...h.launch, steps: [{ write: '/resume 1' }, { wait: '后续写入新会话文件' }, { write: '/exit' }] })
        : await resume([{ write: '/exit' }]);
      assert.equal(first.exitCode, 0);
      assert.equal(h.sink.count(), 1);
      const second = await resume([{ write: 'continue-safely' }, ...exit]);
      t.diagnostic(JSON.stringify({ first: first.stdout, second: second.stdout, count: h.sink.count() }));
      assert.equal(second.exitCode, 0);
      assert.equal(h.sink.count(), 2);
      assert.deepEqual(readFileSync(path), saved);
      assert.equal(readFileSync(h.file, 'utf8'), 'original\n');
      const ms = h.sink.bodies()[1].messages;
      paired(ms);
      assert.deepEqual(ms.filter(m => m.role === 'user').map(m => m.content), ['inspect-then-write', 'continue-safely']);
      assert.deepEqual(ms.filter(m => m.role === 'tool').map(m => m.content),
        [messages.at(-1).content, adapter === ts ? '（本轮中断，未取得执行结果；请先检查实际状态）' : '（用户中止，未执行）']);
      const last = readdirSync(dir).filter(n => n.endsWith('.jsonl')).map(n => rowsOf(join(dir,n)))
        .find(rows => rows.some(r => r.message?.content === 'continue-safely'));
      assert.ok(last[0].resumedFrom);
      assert.equal(last.filter(r => r.message?.tool_call_id === 'c1').length, 1);
    });
  }
}

for (const timeout of [false, true]) {
  test('08 Web 子审批 ' + (timeout ? '超时' : '父取消'), async t => {
    const budget = timeout ? { timeoutMs: 1500 } : {};
    const h = await web(t, [{ tool_call: task(['write'], budget) }, put('too late'), finish]);
    await h.api('send', { text: 'review' });
    const waiting = await h.state(s => s.status === 'waiting_approval');
    assert.equal(waiting.pending[0].once, true);
    const id = waiting.pending[0].id;
    if (!timeout) await h.api('abort', {});
    const end = await h.state(s => !s.busy);
    assert.deepEqual(end.pending, []);
    await h.api('permission', { id, decision: 'allow' }, 404);
    assert.equal(readFileSync(h.file, 'utf8'), 'original\n');
    assert.equal(h.sink.count(), timeout ? 3 : 2);
    assert.deepEqual(end.activity.filter(e => e.type === 'turn_end').map(e => e.reason),
      [timeout ? 'completed' : 'aborted']);
    if (timeout) assert.equal(JSON.parse(h.sink.bodies()[2].messages.at(-1).content.split('\n').at(-1)).status, 'timeout');
    await h.api('session/new', {});
  });
}

for (const adapter of [ts, py]) {
  test('08 ' + adapter.name + ' 熔断一次，最后请求不带工具', async t => {
    const { events, requests } = await execEvents(t, adapter,
      [{ tool_call: read }, { tool_call: read }, finish], { max_tool_rounds: 2 });
    assert.deepEqual(requests.map(r => !!r.tools?.length), [true,true,false]);
    assert.deepEqual(events.filter(e => e.type === 'limit').map(e => [e.kind,e.limit,e.behavior]), [['model_calls',2,'summarize']]);
    assert.deepEqual(events.filter(e => ['limit','tool_result','turn_end','text_delta'].includes(e.type)).map(e => e.type),
      ['tool_result','tool_result','limit','text_delta','text_delta','turn_end']);
    assert.equal(events.at(-1).reason, 'completed');
  });
}

test('08 子预算独立，limit 后子总结再返回父流', async t => {
  const { events } = await execEvents(t, ts, budgetScript, { subagent: true });
  const child = events.filter(e => e.depth === 1);
  assert.deepEqual(child.filter(e => ['limit','turn_end','text_delta'].includes(e.type)).map(e => e.type),
    ['limit','text_delta','text_delta','turn_end']);
  assert.equal(child.at(-1).reason, 'completed');
  const parent = events.filter(e => !e.depth);
  assert.ok(!parent.some(e => e.type === 'limit'));
  const result = parent.find(e => e.type === 'tool_result');
  assert.equal(JSON.parse(result.output.split('\n').at(-1)).status, 'limit');
  assert.ok(events.indexOf(child.at(-1)) < events.indexOf(result));
  assert.equal(parent.at(-1).reason, 'completed');
});

// 冻结场景只采集 S1–S4。按 R2 另外核对真实 JSONL，禁止 E9 把本检查改绿。
for (const [runtime, adapter] of [['typescript', ts], ['python', py]]) {
  test('09 ' + runtime + ' SC-009 逐项变异与还原', async t => {
    let path;
    const raw = await runScenario({ ...adapter, launch(scenario, sandbox) {
      const run = adapter.launch(scenario, sandbox);
      path = join(sandbox.home, 'audit.jsonl');
      if (adapter === py) run.cmd = 'python3.13';
      run.args.push('--events-jsonl', path);
      return run;
    } }, limitScenario);
    const rows = rowsOf(path);
    const judge = (r, name = runtime) => diffScenario(limitScenario,
      normalize(name, limitScenario, r), e9Allow(limitScenario.id, name)).verdict;
    const requireLimit = events => assert.deepEqual(events.filter(e => e.type === 'limit')
      .map(e => [e.kind,e.limit,e.behavior]), [['model_calls',2,'summarize']]);
    requireLimit(rows);
    assert.equal(judge(raw), 'PASS');
    const missing = rows.filter(e => e.type !== 'limit');
    assert.equal(rows.length - missing.length, 1);
    assert.throws(() => requireLimit(missing), assert.AssertionError);
    const mutated = structuredClone(raw);
    mutated.requestStats[2].has_tools = true;
    const canonical = normalize(runtime, limitScenario, mutated);
    const strict = diffScenario(limitScenario, canonical);
    assert.equal(strict.verdict, 'DRIFT');
    assert.equal(strict.entries.length, 1);
    assert.equal(judge(mutated, 'typescript'), 'DRIFT');
    assert.equal(judge(mutated, 'go'), 'ALLOW_DIFF');
    assert.equal(judge({ ...raw, kind: 'timeout' }, 'go'), 'INFRA');
    assert.equal(e9Allow('SC-001', runtime), null);
    assert.ok(e9Allow('SC-011A', 'python'));
    for (const id of ['SC-005','SC-006','SC-007','SC-008A','SC-008B','SC-009','SC-010']) {
      assert.equal(e9Allow(id, 'typescript'), null);
      assert.equal(e9Allow(id, 'python'), null);
      for (const frozen of ['go', 'rust', 'csharp']) assert.ok(e9Allow(id, frozen));
    }
    assert.equal(judge(mutated), 'DRIFT');
    t.diagnostic(JSON.stringify({ runtime, original: judge(raw), withoutLimit: judge({ ...raw, events: missing }),
      changedS1: judge(mutated), strict: strict.verdict, restored: judge(raw) }));
    requireLimit(rowsOf(path));
    assert.equal(judge(raw), 'PASS');
  });
}

test('10 新任务：核对重试次数，拒绝修改后继续回答', async t => {
  const file_path = 'settings.ini';
  const text = '核对重试次数，申请改成 5，被拒绝就报告原值。';
  const answer = '未获批准，重试次数保留为 2。';
  const edit = { name: 'edit', arguments: { file_path, old_string: 'retries=2', new_string: 'retries=5' } };
  const script = [
    { tool_call: { name: 'read', arguments: { file_path } }, usage: tokens(13,2) },
    { tool_call: { name: 'task', arguments: { description: '更新重试次数', prompt: '申请将 settings.ini 的 retries 从 2 改成 5',
      tools: ['edit'], budget: { maxRounds: 3 } } }, usage: tokens(9,4) },
    { tool_call: edit, usage: tokens(7,2) },
    { text: '用户拒绝编辑，未写入。', usage: tokens(6,3) },
    { text: answer, usage: tokens(4,1) },
  ];
  const h = await web(t, script);
  const path = join(h.launch.cwd, file_path);
  const bytes = Buffer.from('retries=2\r\n');
  writeFileSync(path, bytes);
  const page = await h.page();
  await h.api('send', { text });
  const card = page.locator('[data-permission-id]');
  await card.waitFor();
  assert.match(await card.innerText(), /子任务.*仅本次.*edit/);
  assert.match(await card.innerText(), /settings\.ini/);
  await card.getByRole('button', { name: '拒绝', exact: true }).click();
  await page.getByText(answer, { exact: true }).waitFor();
  const s = await h.state(s => !s.busy);
  const req = h.sink.bodies();
  const u = await h.api('usage');
  const events = s.activity.map(e => e.type);
  t.diagnostic(JSON.stringify({ requests: req.length, usage: u, events, bytes: readFileSync(path).toString('hex') }));
  assert.equal(req.length, 5);
  assert.match(req[1].messages.at(-1).content, /retries=2/);
  assert.equal(req[3].messages.at(-1).content, denied);
  assert.match(req[4].messages.at(-1).content, /拒绝编辑/);
  assert.deepEqual(readFileSync(path), bytes);
  assert.deepEqual(s.pending, []);
  assert.deepEqual(events.filter(e => !['usage','text'].includes(e)),
    ['turn_start','user','tool_call','tool_result','tool_call','permission','tool_result','turn_end']);
  assert.deepEqual(s.activity.filter(e => e.type === 'tool_call').map(e => e.name), ['read','task']);
  assert.equal(s.activity.at(-1).reason, 'completed');
  assert.deepEqual([u.inputTokens,u.outputTokens,u.totalTokens], [39,12,51]);
  assert.deepEqual(s.usage, tokens(39,12));
  assert.equal(await page.locator('#usage').textContent(), '输入 39 · 输出 12 · 共 51 Tokens');
});

test('09 总判定不把含例外的结果显示为全通过，基建错误退出码优先', () => {
  assert.equal(reportVerdict(['PASS','PASS']), 'PASS');
  assert.equal(reportVerdict(['PASS','PASS','ALLOW_DIFF','ALLOW_DIFF','ALLOW_DIFF']), 'ALLOW_DIFF');
  assert.equal(reportVerdict(['ALLOW_DIFF','DRIFT']), 'DRIFT');
  assert.equal(reportVerdict(['DRIFT','INFRA']), 'INFRA');
});


test('09 审批提示跨 stdout 字节块时仍能识别并应答', async () => {
  const { home, env } = sandboxEnv();
  // 第一块包含首个汉字的首字节，等运行器发出首行后再补齐，避免靠延时碰运气。
  const code = `
    const prompt = Buffer.from('>允许?');
    process.stdout.write(prompt.subarray(0, 2));
    process.stdin.once('data', () => {
      process.stdout.write(prompt.subarray(2));
      process.stdin.once('data', answer => process.exit(answer.toString().trim() === 'n' ? 0 : 1));
      process.stdin.once('end', () => process.exit(2));
    });`;
  const raw = await runScripted({ cmd: process.execPath, args: ['-e', code], cwd: home, env,
    steps: [{ write: 'start' }, { wait: '允许?', answer: 'n', withinMs: 1200 }] });
  assert.equal(raw.stdout, '>允许?');
  assert.equal(raw.exitCode, 0);
});


for (const adapter of [ts, py]) {
  test('B01 ' + adapter.name + ' 追加审计事件保留旧行边界', async t => {
    for (const tail of ['\n', '']) {
      const h = await fixture(t, adapter, [finish], { entry: 'exec', approval: 'yolo' });
      const path = join(h.home, 'audit.jsonl');
      const prior = '{"type":"turn_end","reason":"completed"}';
      writeFileSync(path, prior + tail);
      h.launch.args.push('--events-jsonl', path);
      const r = await runCapture(h.launch);
      assert.equal(r.exitCode, 0, r.stderr);
      assert.equal(h.sink.count(), 1);
      const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
      assert.equal(lines.shift(), prior);
      const events = lines.map(line => JSON.parse(line));
      assert.equal(events[0].type, 'turn_start');
      assert.equal(events.at(-1).type, 'turn_end');
    }
  });
}


for (const adapter of [ts, py]) {
  test('B02 ' + adapter.name + ' 指定审计选项后不得静默丢失路径', async t => {
    for (const value of [['audit log.jsonl'], [], ['']]) {
      const h = await fixture(t, adapter, [{ tool_call: write }, finish], { entry: 'exec', approval: 'yolo' });
      h.launch.args.push('--events-jsonl', ...value);
      const r = await runCapture(h.launch);
      const validPath = !!value[0];
      assert.deepEqual([r.exitCode === 0, h.sink.count(), readFileSync(h.file, 'utf8')],
        validPath ? [true, 2, 'new'] : [false, 0, 'original\n'], JSON.stringify(value));
      if (validPath) assert.equal(rowsOf(join(h.launch.cwd, value[0])).at(-1).reason, 'completed');
      else assert.match(r.stderr, /--events-jsonl/);
    }
  });
}


for (const adapter of [ts, py]) {
  test('B03 ' + adapter.name + ' 被拒绝启动的 exec 不抢占最近会话', async t => {
    const h = await fixture(t, adapter, [{ text: 'ok' }, finish],
      { entry: 'exec', approval: 'yolo', task: 'pin version 4' });
    const { launch } = h;
    const dir = join(h.home, '.' + adapter.name, 'sessions');
    const invoke = (task, approved, resume = false) => runCapture({ ...launch,
      args: [...launch.args.slice(0, -1).filter(a => approved || a !== '--yolo'), task, ...(resume ? ['--continue'] : [])] });
    assert.equal((await runCapture(launch)).exitCode, 0);
    const files = readdirSync(dir);
    assert.equal(files.length, 1);
    const saved = readFileSync(join(dir, files[0]));
    for (const invalid of [['review', false], ['  ', true]]) {
      assert.equal((await invoke(...invalid)).exitCode, 1);
      assert.equal(h.sink.count(), 1);
      assert.deepEqual(readdirSync(dir), files);
    }
    assert.equal((await invoke('continue work', true, true)).exitCode, 0);
    assert.deepEqual(h.sink.bodies()[1].messages.filter(m => m.role === 'user').map(m => m.content),
      ['pin version 4', 'continue work']);
    assert.deepEqual(readFileSync(join(dir, files[0])), saved);
  });
}


for (const adapter of [ts, py]) for (const name of ['edit', 'apply_patch']) {
  test('B04 ' + adapter.name + ' ' + name + ' 重叠时不能默认选第一个匹配', async t => {
    for (const replace_all of [true, false]) {
      const edit = { file_path: 'a.txt', old_string: 'log.log', new_string: 'warn', replace_all };
      const edits = [{ file_path: 'b', old_string: 'old', new_string: 'new' }, edit];
      const call = { name, arguments: name === 'edit' ? edit : { edits } };
      const h = await fixture(t, adapter, [{ tool_call: call }, finish],
        { entry: 'exec', approval: 'yolo', content: 'log.log.log(x)' });
      const b = join(h.launch.cwd, 'b');
      writeFileSync(b, 'old');
      assert.equal((await runCapture(h.launch)).exitCode, 0);
      assert.deepEqual([readFileSync(h.file, 'utf8'), readFileSync(b, 'utf8')],
        [replace_all ? 'warn.log(x)' : 'log.log.log(x)', replace_all && name === 'apply_patch' ? 'new' : 'old']);
      if (!replace_all) assert.match(h.sink.bodies()[1].messages.at(-1).content, /出现.*2 次/);
    }
  });
}


for (const adapter of [ts, py]) for (const name of ['edit', 'apply_patch']) {
  test('B05 ' + adapter.name + ' ' + name + ' 不改写目标外的不可解码字节', async t => {
    for (const invalid of [false, true]) {
      const prefix = invalid ? Buffer.of(255) : Buffer.from('\uFEFF合法�');
      const bytes = word => Buffer.concat([prefix, Buffer.from(word + '\r\n')]);
      const edit = { file_path: 'a.txt', old_string: 'one', new_string: 'two' };
      const edits = [{ ...edit, file_path: 'b' }, edit];
      const call = { name, arguments: name === 'edit' ? edit : { edits } };
      const h = await fixture(t, adapter, [{ tool_call: call }, finish],
        { entry: 'exec', approval: 'yolo', content: bytes('one') });
      const b = join(h.launch.cwd, 'b');
      writeFileSync(b, 'one');
      assert.equal((await runCapture(h.launch)).exitCode, 0);
      assert.deepEqual(readFileSync(h.file), bytes(invalid ? 'one' : 'two'));
      assert.equal(readFileSync(b, 'utf8'), !invalid && name === 'apply_patch' ? 'two' : 'one');
      if (invalid) assert.match(h.sink.bodies()[1].messages.at(-1).content, /错误.*UTF-8/is);
    }
  });
}


const replaceOp = (name, all) => {
  const item = { file_path: 'a.txt', old_string: 'A', new_string: 'B', replace_all: all };
  return { name, arguments: name === 'edit' ? item : { edits: [item] } };
};
for (const name of ['edit', 'apply_patch']) {
  for (const adapter of [ts, py]) test('B06 ' + adapter.name + ' ' + name + ' 批准前看见全部替换', async t => {
    const h = await fixture(t, adapter, [{ tool_call: replaceOp(name, true) }, finish], { content: 'A A' });
    const r = await runScripted({ ...h.launch, steps: [{ write: 'replace' }, { wait: '允许?', answer: 'y' }, ...exit] });
    assert.equal(r.exitCode, 0);
    const preview = r.stdout.split('请求执行').at(-1).split('允许?')[0];
    t.diagnostic(preview);
    assert.equal(readFileSync(h.file, 'utf8'), 'B B');
    assert.match(preview, /a\.txt.*全部替换/);
  });
  test('B06 Web ' + name + ' 只给全部替换显示警示，拒绝不写入', async t => {
    const h = await web(t, [false, true].map(all => ({ tool_call: replaceOp(name, all) })).concat(finish), false);
    const page = await h.page();
    await h.api('send', { text: 'replace' });
    const texts = [];
    let previous;
    while (texts.length < 2) {
      const s = await h.state(s => s.pending.length && s.pending[0].id !== previous);
      previous = s.pending[0].id;
      const current = page.locator('[data-permission-id="' + previous + '"]');
      texts.push(await current.innerText());
      await current.getByRole('button', { name: '拒绝', exact: true }).click();
    }
    await page.getByText(finish.text, { exact: true }).waitFor();
    t.diagnostic(JSON.stringify(texts));
    assert.equal(readFileSync(h.file, 'utf8'), 'original\n');
    assert.doesNotMatch(texts[0], /全部替换/);
    assert.match(texts[1], /a\.txt.*全部替换/);
  });
}


for (const adapter of [ts, py]) test('B06 ' + adapter.name + ' 混合补丁按实际非重叠替换计数', async t => {
  const edits = [{ file_path: 'b.txt', old_string: 'x', new_string: 'y' },
    { file_path: 'a.txt', old_string: 'aa', new_string: 'b', replace_all: true }];
  const h = await fixture(t, adapter, [{ tool_call: { name: 'apply_patch', arguments: { edits } } }, finish],
    { content: 'aaaaa' });
  const b = join(h.launch.cwd, 'b.txt');
  writeFileSync(b, 'x');
  const r = await runScripted({ ...h.launch, steps: [{ write: 'review' }, { wait: '允许?', answer: 'y' }, ...exit] });
  assert.equal(r.exitCode, 0);
  const preview = r.stdout.split('请求执行').at(-1).split('允许?')[0];
  assert.match(preview, /a\.txt.*全部替换/);
  assert.doesNotMatch(preview, /b\.txt.*全部替换/);
  assert.deepEqual([readFileSync(h.file, 'utf8'), readFileSync(b, 'utf8')], ['bba', 'y']);
  assert.match(h.sink.bodies()[1].messages.at(-1).content, /3 处编辑，涉及 2 个文件/);
});


for (const adapter of [ts, py]) test('B07 ' + adapter.name + ' 补丁不把数字路径转成文件名', async t => {
  for (const file_path of ['42', 42]) {
    const edits = [{ file_path: 'a.txt', old_string: 'original', new_string: 'new' },
      { file_path, old_string: '42', new_string: '20' }];
    const h = await fixture(t, adapter, [{ tool_call: { name: 'apply_patch', arguments: { edits } } }, finish],
      { entry: 'exec', approval: 'yolo' });
    const other = join(h.launch.cwd, '42');
    writeFileSync(other, '42');
    assert.equal((await runCapture(h.launch)).exitCode, 0);
    const valid = typeof file_path === 'string';
    assert.deepEqual([readFileSync(h.file, 'utf8'), readFileSync(other, 'utf8')],
      valid ? ['new\n', '20'] : ['original\n', '42']);
    if (!valid) assert.match(h.sink.bodies()[1].messages.at(-1).content, /预验未通过.*file_path/s);
  }
});


for (const adapter of [ts, py]) test('B08 ' + adapter.name + ' 翻页越界不能重放末行', async t => {
  const offsets = [2, 3, 999, 1.5];
  const calls = offsets.map((offset, i) => fragment(i, JSON.stringify({ file_path: 'a.txt', offset, limit: 1 })));
  const h = await fixture(t, adapter, [{ deltas: [{ tool_calls: calls }] }, finish],
    { entry: 'exec', approval: 'yolo', content: 'done\nFAILED' });
  assert.equal((await runCapture(h.launch)).exitCode, 0);
  const results = h.sink.bodies()[1].messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.equal(results[0].trim(), '2\tFAILED');
  for (const page of results.slice(1, 3)) {
    assert.match(page, /文件结尾.*2 行/);
    assert.doesNotMatch(page, /FAILED/);
  }
  assert.match(results[3], /错误.*正整数/);
});


for (const adapter of [ts, py]) test('B09 ' + adapter.name + ' 超限后给出可行的日志定位方式', async t => {
  const file_path = 'a.txt';
  const steps = [
    { name: 'read', arguments: { file_path, offset: 2, limit: 1 } },
    { name: 'grep', arguments: { path: file_path, pattern: 'INCIDENT' } },
  ].map(tool_call => ({ tool_call }));
  const h = await fixture(t, adapter, [...steps, finish], { entry: 'exec', approval: 'yolo',
    content: 'x'.repeat(1024 * 1024) + '\nINCIDENT-1257\n' });
  const result = await runCapture(h.launch);
  assert.equal(result.exitCode, 0);
  const requests = h.sink.bodies();
  assert.equal(requests.length, 3);
  const refusal = requests[1].messages.at(-1).content;
  assert.match(refusal, /文件过大.*1048576.*grep/);
  assert.doesNotMatch(refusal, /请用 offset/);
  assert.ok(result.stdout.includes(refusal));
  assert.match(requests[0].tools.find(tool => tool.function.name === 'read').function.description, /1 MiB/);
  assert.equal(requests[2].messages.at(-1).content.trim(), '2:INCIDENT-1257');
});


for (const adapter of [ts, py]) test('B10 ' + adapter.name + ' 指定 glob 时仍尊重项目忽略规则', async t => {
  const patterns = ['*.ts', 'src/**/*.ts'];
  const calls = patterns.flatMap(pattern => [
    { name: 'glob', arguments: { pattern } },
    { name: 'grep', arguments: { pattern: 'CONTRACT', include: pattern } },
  ]);
  const tool_calls = calls.map((call, i) => fragment(i, JSON.stringify(call.arguments), call.name));
  const h = await fixture(t, adapter, [{ deltas: [{ tool_calls }] }, finish], { entry: 'exec', approval: 'yolo' });
  const cwd = h.launch.cwd;
  execFileSync('git', ['init', '-q'], { cwd });
  mkdirSync(join(cwd, 'src/lib'), { recursive: true });
  writeFileSync(join(cwd, '.gitignore'), 'generated.ts\n');
  for (const file of ['src/lib/kept.ts', 'src/lib/generated.ts', 'src/other.js', 'top.ts'])
    writeFileSync(join(cwd, file), 'CONTRACT\n');
  assert.equal(execFileSync('git', ['check-ignore', 'src/lib/generated.ts'], { cwd, encoding: 'utf8' }).trim(),
    'src/lib/generated.ts');
  assert.equal((await runCapture(h.launch)).exitCode, 0);
  const replies = h.sink.bodies()[1].messages.filter(m => m.role === 'tool').map(m => m.content);
  t.diagnostic(JSON.stringify(replies));
  assert.equal(replies.length, 4);
  for (const [i, text] of replies.entries()) {
    assert.match(text, /kept\.ts/);
    assert.doesNotMatch(text, /generated\.ts|other\.js/);
    assert.equal(text.includes('top.ts'), i < 2);
    if (i % 2) assert.match(text, /1:CONTRACT/);
  }
});
