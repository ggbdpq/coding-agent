// task 工具与子智能体运行器（specs/subagent.md §0/§1/§2）：
// B1 派生与深度上限 1——反例优先：子 Agent 回复中请求 task 必须走未知工具路径，
// 不产生孙代请求；声明集中父没有的名字静默收窄；缺省声明集 = 只读缺省集 ∩ 父可用。
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSubagent, effectiveToolSet } from '../src/core/subagent.ts';
import { createTaskTool } from '../src/plugins/tools/task.ts';
import { fakeApp, fakeTool, scriptedProvider } from './subagent-helpers.ts';
import type { SubagentResult } from '../src/core/subagent.types.ts';

test('B1 基本派生：task.run 返回结构化 SubagentResult，子上下文恰为 system+prompt', async () => {
  const { client, calls } = scriptedProvider([{ text: '任务完成 FINAL-LINE' }]);
  const readTool = fakeTool('read');
  const task = createTaskTool({ app: fakeApp(client, [readTool]), availableTools: () => [readTool] });
  const out = await task.run({ description: '找线索', prompt: 'PROMPT-B1' });
  const lines = out.split('\n');
  const result = JSON.parse(lines[1]) as SubagentResult;
  assert.equal(result.status, 'ok');
  assert.equal(result.summary, '任务完成 FINAL-LINE');
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.files_touched, []);
  // 首行必须是 summary（父流 tool_result.summary 取 content 首行，§7 R2）
  assert.equal(lines[0], '任务完成 FINAL-LINE');
  // §2 R1：子 Agent 首个请求 = system + user(prompt)，不含父会话任何消息
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].messages.map((m) => m.role), ['system', 'user']);
  assert.equal(calls[0].messages[1].content, 'PROMPT-B1');
});

test('B1 深度上限：子 Agent 请求 task 走未知工具路径，不产生孙代请求（§1 R2 反例）', async () => {
  const readTool = fakeTool('read');
  const taskTool = createTaskTool({
    app: fakeApp(scriptedProvider([]).client, [readTool]),
    availableTools: () => [readTool],
  });
  const { client, calls } = scriptedProvider([
    { tool_calls: [{ id: 's1', name: 'task', arguments: '{"description":"再派生","prompt":"grandchild"}' }] },
    { text: '子收尾' },
  ]);
  const result = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['read', 'task'] },
    { provider: client, availableTools: [readTool, taskTool] }
  );
  assert.equal(result.status, 'ok');
  assert.equal(calls.length, 2, '孙代请求出现 = 深度失控');
  assert.deepEqual(calls[0].toolNames, ['read'], 'task 不得出现在子 Agent 工具 schema 中');
  const toolReply = calls[1].messages.at(-1)!;
  assert.equal(toolReply.role, 'tool');
  assert.match(String(toolReply.content), /^错误：未知工具 task/);
});

test('B1 有效工具集：声明集中父没有的名字与 task 被静默剔除（§0）', () => {
  const readTool = fakeTool('read');
  const tools = effectiveToolSet(
    { description: 'd', prompt: 'p', tools: ['read', 'mcp__x__y', 'task'] },
    [readTool]
  );
  assert.deepEqual(
    tools.map((t) => t.name),
    ['read']
  );
});

test('B1 缺省声明集 = 只读缺省集 ∩ 父当前可用集（§0）', () => {
  const readTool = fakeTool('read');
  const bashTool = fakeTool('bash');
  const tools = effectiveToolSet({ description: 'd', prompt: 'p' }, [readTool, bashTool]);
  assert.deepEqual(
    tools.map((t) => t.name),
    ['read']
  );
});

test('B1 参数校验：缺 prompt / tools 非字符串数组 / budget 非法 → 错误文本不派生', async () => {
  const { client } = scriptedProvider([{ text: '不该被调到' }]);
  const task = createTaskTool({ app: fakeApp(client, []), availableTools: () => [] });
  assert.match(await task.run({ description: 'd' }), /^错误：/);
  assert.match(await task.run({ description: 'd', prompt: 'p', tools: 'read' }), /^错误：/);
  assert.match(await task.run({ description: '', prompt: 'p' }), /^错误：/);
  assert.match(await task.run({ description: 'd', prompt: 'p', budget: { maxRounds: 'x' } }), /^错误：/);
});
