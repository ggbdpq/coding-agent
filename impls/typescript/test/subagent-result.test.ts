// 结果成形（specs/subagent.md §6 R2/R5）：summary 截断 2000、findings 取最终回复
// 的 "- " 列表行（≤10 条）、files_touched 取写类工具参数的 file_path 去重；
// 子级异常归一为 error 结果、父轮不崩（§6 R4）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSubagent, MAX_SUMMARY_CHARS } from '../src/core/subagent.ts';
import { fakeTool, scriptedProvider } from './subagent-helpers.ts';
import type { SubagentResult } from '../src/core/subagent.types.ts';

test('B7 R2：summary 截断上限 2000 字符，只取最终回复首行', async () => {
  const longLine = '长'.repeat(3000);
  const { client } = scriptedProvider([{ text: `${longLine}\n- 不进 summary 的第二行` }]);
  const result = await runSubagent({ description: 'd', prompt: 'p' }, { provider: client, availableTools: [] });
  assert.equal(result.summary.length, MAX_SUMMARY_CHARS, `实际长度 ${result.summary.length}`);
  assert.ok(!result.summary.includes('不进 summary'), 'summary 只取首行');
});

test('B7 R5：findings = 最终回复中 "- " 开头的列表行，最多 10 条', async () => {
  const bullets = Array.from({ length: 12 }, (_, i) => `- finding-${i + 1}`).join('\n');
  const { client } = scriptedProvider([{ text: `总结行\n${bullets}\n普通行不算` }]);
  const result = await runSubagent({ description: 'd', prompt: 'p' }, { provider: client, availableTools: [] });
  assert.equal(result.findings.length, 10, `实际 ${result.findings.length} 条`);
  assert.equal(result.findings[0], 'finding-1');
  assert.equal(result.findings[9], 'finding-10');
});

test('B7 R5：files_touched = 写类工具参数 file_path 去重；只读工具不计入', async () => {
  const writeTool = fakeTool('write', { needsPermission: true, run: async () => 'w-ok' });
  const editTool = fakeTool('edit', { needsPermission: true, run: async () => 'e-ok' });
  const readTool = fakeTool('read');
  const { client, calls } = scriptedProvider([
    {
      tool_calls: [
        { id: 's1', name: 'write', arguments: '{"file_path":"/w/a.txt"}' },
        { id: 's2', name: 'edit', arguments: '{"file_path":"/w/b.txt"}' },
        { id: 's3', name: 'read', arguments: '{"file_path":"/w/c.txt"}' },
      ],
    },
    { tool_calls: [{ id: 's4', name: 'write', arguments: '{"file_path":"/w/a.txt"}' }] },
    { text: '完成' },
  ]);
  const result: SubagentResult = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['write', 'edit', 'read'] },
    { provider: client, availableTools: [writeTool, editTool, readTool], ask: async () => 'allow' }
  );
  assert.equal(result.status, 'ok');
  assert.equal(calls.length, 3);
  assert.deepEqual(result.files_touched, ['/w/a.txt', '/w/b.txt'], '写类去重；read 不计入');
});

test('B7 R4：子级 provider 异常归一为 error 结果（runner 层）', async () => {
  const { client, calls } = scriptedProvider([{ throw: new Error('子级故障') }]);
  const result = await runSubagent({ description: 'd', prompt: 'p' }, { provider: client, availableTools: [] });
  assert.equal(result.status, 'error');
  assert.match(result.summary, /子级故障/);
  assert.equal(calls.length, 1);
});

test('B7 R4：子 Agent 崩溃不导致父轮崩溃（task 工具归一 error，父轮正常收尾）', async () => {
  // 父循环级：provider 第 2 次（子的第 1 次）调用抛异常，task 工具归一后父轮继续
  const { runUserTurn } = await import('../src/core/turn.ts');
  const { createTaskTool } = await import('../src/plugins/tools/task.ts');
  const { fakeApp } = await import('./subagent-helpers.ts');
  let n = 0;
  const client = {
    async chat(_messages: unknown, opts: { onUsage?: (u: { prompt_tokens: number; completion_tokens: number }) => void }) {
      n++;
      opts?.onUsage?.({ prompt_tokens: 1, completion_tokens: 1 });
      if (n === 2) throw new Error('子级故障');
      return {
        message: {
          role: 'assistant' as const,
          content: null,
          ...(n === 1
            ? { tool_calls: [{ id: 'p1', type: 'function' as const, function: { name: 'task', arguments: '{"description":"d","prompt":"p"}' } }] }
            : {}),
        },
        finishReason: n === 1 ? ('tool_calls' as const) : ('stop' as const),
      };
    },
  };
  const app = fakeApp(client, []);
  const taskTool = createTaskTool({ app, availableTools: () => [] });
  app.registry.register(taskTool);
  const events: Array<{ type: string; reason?: string }> = [];
  await runUserTurn(app, '父任务', { emit: (e) => events.push(e as never) });
  const end = events.at(-1)!;
  assert.equal(end.type, 'turn_end');
  assert.equal(end.reason, 'completed', '子级崩溃不得中断父轮');
  const toolMsg = app.messages.find((m) => m.role === 'tool');
  assert.ok(String(toolMsg?.content).includes('子任务出错'), '归一为 error 结果回传');
});
