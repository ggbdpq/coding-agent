// 事件（specs/subagent.md §7 + event.md R10–R13）：子 Agent 事件是既有 AgentEvent
// 词汇（不新增类型），子流自带 turn_start/user/turn_end 完整顺序；JSONL 导出按
// depth=1、parent_call_id=task 调用 call_id 追加（复用 core/eventsjsonl 既有实现）；
// 父流只增 task 的 tool_call/tool_result，summary 首行 = SubagentResult.summary。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runSubagent } from '../src/core/subagent.ts';
import { fakeApp, fakeTool, scriptedProvider } from './subagent-helpers.ts';
import type { AgentEvent } from '../src/kernel/types.ts';
import type { ExportedAgentEvent } from '../src/core/eventsjsonl.ts';

const KNOWN_TYPES = new Set([
  'turn_start',
  'user',
  'text_delta',
  'tool_call',
  'tool_result',
  'permission',
  'trimmed',
  'compact',
  'context_edit',
  'tool_error',
  'limit',
  'usage',
  'turn_end',
]);

const ECHO_CALL = { id: 's1', name: 'echo', arguments: '{}' };

test('B8 R1/R2：子流事件顺序 = turn_start → user → (usage|tool_call|tool_result)* → turn_end', async () => {
  const { client } = scriptedProvider([{ tool_calls: [ECHO_CALL] }, { text: '完成' }]);
  const sub: AgentEvent[] = [];
  const result = await runSubagent({ description: 'd', prompt: 'PROMPT-B8', tools: ['echo'] }, {
    provider: client,
    availableTools: [fakeTool('echo')],
    onSubEvent: (ev) => sub.push(ev),
  });
  assert.equal(result.status, 'ok');
  assert.deepEqual(
    sub.map((e) => e.type),
    ['turn_start', 'user', 'usage', 'tool_call', 'tool_result', 'usage', 'turn_end']
  );
  // 既有词汇、无新类型（§7 R1 反例）
  for (const ev of sub) assert.ok(KNOWN_TYPES.has(ev.type), `未知事件类型 ${ev.type}`);
  // user 事件承载子任务指令；tool_result.summary 恒取结果首行（event.md R4）
  const userEv = sub.find((e) => e.type === 'user') as { text: string };
  assert.equal(userEv.text, 'PROMPT-B8');
  const toolResult = sub.find((e) => e.type === 'tool_result') as { summary: string; ms: number };
  assert.equal(toolResult.summary, 'echo-ok');
  assert.ok(toolResult.ms >= 0);
  // turn_end 终态 completed
  const end = sub.at(-1)!;
  assert.equal(end.type === 'turn_end' && end.reason, 'completed');
});

test('B8 JSONL：子事件逐行落盘 depth=1、parent_call_id=task 调用 call_id（R11/R12）', async () => {
  const { client } = scriptedProvider([{ tool_calls: [ECHO_CALL] }, { text: '完成' }]);
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'tcode-sub-')), 'events.jsonl');
  await runSubagent({ description: 'd', prompt: 'p', tools: ['echo'] }, {
    provider: client,
    availableTools: [fakeTool('echo')],
    parentCallId: 'call-9',
    eventsJsonl: { path: file, sessionId: '2026-10-25T00-00-00-000Z-ab12.jsonl' },
  });
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as ExportedAgentEvent);
  assert.ok(lines.length >= 6);
  for (const line of lines) {
    assert.equal(line.depth, 1);
    assert.equal(line.parent_call_id, 'call-9');
    assert.equal(line.session_id, '2026-10-25T00-00-00-000Z-ab12.jsonl');
    assert.ok(!Number.isNaN(Date.parse(line.ts)));
  }
  // usage 行在子流落盘（评测成本口径以 provider usage 为准，R12/R13）
  assert.ok(lines.some((l) => l.type === 'usage' && l.prompt_tokens === 10));
});

test('B8 终态：取消 → turn_end aborted；provider 异常 → turn_end error 带错误', async () => {
  const controller = new AbortController();
  const { client } = scriptedProvider([{ hang: true }]);
  const sub: AgentEvent[] = [];
  const pending = runSubagent({ description: 'd', prompt: 'p' }, {
    provider: client,
    availableTools: [],
    signal: controller.signal,
    onSubEvent: (ev) => sub.push(ev),
  });
  setTimeout(() => controller.abort(), 20);
  await pending;
  const end = sub.at(-1)!;
  assert.equal(end.type === 'turn_end' && end.reason, 'aborted', '取消终态为既有三值 aborted（不发明新值）');

  const { client: c2 } = scriptedProvider([{ throw: new Error('boom') }]);
  const sub2: AgentEvent[] = [];
  await runSubagent({ description: 'd', prompt: 'p' }, {
    provider: c2,
    availableTools: [],
    onSubEvent: (ev) => sub2.push(ev),
  });
  const end2 = sub2.at(-1)!;
  assert.equal(end2.type === 'turn_end' && end2.reason, 'error');
  assert.equal(end2.type === 'turn_end' && end2.error, 'boom');
});

test('B8 父流：task 的 tool_result.summary = SubagentResult.summary 首行；子事件不进父流', async () => {
  const { runUserTurn } = await import('../src/core/turn.ts');
  const { createTaskTool } = await import('../src/plugins/tools/task.ts');
  const { client, calls } = scriptedProvider([
    { tool_calls: [{ id: 'p1', name: 'task', arguments: '{"description":"d","prompt":"PROMPT-SUB","tools":["echo"]}' }] },
    { text: 'SUB-OK 总结' },
    { text: '父收尾' },
  ]);
  const app = fakeApp(client, [fakeTool('echo')]);
  const task = createTaskTool({ app, availableTools: () => app.registry.tools() });
  app.registry.register(task);
  const parentEvents: AgentEvent[] = [];
  await runUserTurn(app, '父任务', { emit: (e) => parentEvents.push(e) });
  void calls;
  // 父流只有父自己的一个 turn_start；子 Agent 的 tool_call(echo) 不得进父流（§2 R2/§7）
  assert.equal(parentEvents.filter((e) => e.type === 'turn_start').length, 1, '子 turn_start 不得进父流');
  assert.ok(!parentEvents.some((e) => e.type === 'tool_call' && (e as { name: string }).name === 'echo'), '子工具事件不得进父流');
  // task 的 tool_result：summary 首行 = SUB-OK 总结（R2）
  const tr = parentEvents.find((e) => e.type === 'tool_result' && (e as { name: string }).name === 'task') as {
    summary: string;
    output?: string;
  };
  assert.equal(tr.summary, 'SUB-OK 总结');
  // output 承载完整 JSON（B-REQ-1 §7 R2：有效工具集等对审计可见）——JSON 在第二行
  const parsed = JSON.parse((tr.output ?? '').split('\n')[1] ?? '{}') as { effective_tools?: string[] };
  assert.deepEqual(parsed.effective_tools, ['echo']);
});
