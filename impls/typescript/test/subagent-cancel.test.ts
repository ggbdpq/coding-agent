// 取消与超时（specs/subagent.md §5）：父级 AbortSignal 级联（1 个工具调用内停止、
// status=cancelled）、timeoutMs 墙钟（status=timeout + 部分结论）、task 工具不吞
// 取消转 error、不自动重试。
// 反例优先：B4 实现把 AbortError 归入 error——cancelled/timeout 两条必红。
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSubagent } from '../src/core/subagent.ts';
import { createTaskTool } from '../src/plugins/tools/task.ts';
import { fakeApp, fakeTool, scriptedProvider } from './subagent-helpers.ts';
import type { SubagentResult } from '../src/core/subagent.types.ts';

const abortError = () => Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });

test('B5 R1 取消级联：父取消 → 挂起工具立即中止、无后续模型请求、status=cancelled', async () => {
  const controller = new AbortController();
  const { client, calls } = scriptedProvider([
    { tool_calls: [{ id: 's1', name: 'slow', arguments: '{}' }] },
    { text: '不该被执行' },
  ]);
  const slowTool = fakeTool('slow', {
    // 模拟长任务工具：挂起直到 signal 中止（1 个工具调用内停止的观测点）
    run: async (_args, signal) => {
      if (!signal || signal.aborted) throw abortError();
      await new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(abortError()), { once: true });
      });
      return 'never';
    },
  });
  const pending = runSubagent(
    { description: 'd', prompt: 'p', tools: ['slow'] },
    { provider: client, availableTools: [slowTool], signal: controller.signal }
  );
  setTimeout(() => controller.abort(), 20);
  const result = await pending;
  assert.equal(result.status, 'cancelled', `实际 status=${result.status}（吞取消转 error = 违反 §5 反例）`);
  assert.equal(calls.length, 1, '取消后不得再发模型请求');
});

test('B5 R2 超时：timeoutMs 到 → provider 请求被中止、status=timeout（非 error）', async () => {
  const { client, calls } = scriptedProvider([{ hang: true }, { text: '不该被执行' }]);
  const result = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['echo'], budget: { timeoutMs: 30 } },
    { provider: client, availableTools: [fakeTool('echo')] }
  );
  assert.equal(result.status, 'timeout', `实际 status=${result.status}（超时返回 error = 违反 §5 R2 反例）`);
  assert.equal(calls.length, 1, '超时后不得再发模型请求');
  assert.ok(result.summary.length > 0, '超时必须带已完成部分结论');
});

test('B5 R3 不重试：provider 抛错 → status=error、恰一次请求（不自动重试）', async () => {
  const { client, calls } = scriptedProvider([{ throw: new Error('provider 500') }]);
  const result = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['echo'] },
    { provider: client, availableTools: [fakeTool('echo')] }
  );
  assert.equal(result.status, 'error');
  assert.match(result.summary, /provider 500/);
  assert.equal(calls.length, 1, 'task 工具不自动重试（重试是父级显式再派生）');
});

test('B5 task 工具保留 cancelled 语义：父取消时工具回传结构化结果而非异常', async () => {
  const controller = new AbortController();
  const { client } = scriptedProvider([{ hang: true }]);
  const app = fakeApp(client, [fakeTool('echo')]);
  const task = createTaskTool({ app, availableTools: () => [] });
  const pending = task.run({ description: 'd', prompt: 'p', budget: { timeoutMs: 100000 } }, controller.signal);
  setTimeout(() => controller.abort(), 20);
  const out = (await pending) as string;
  const result = JSON.parse(out.split('\n')[1]) as SubagentResult;
  assert.equal(result.status, 'cancelled', '工具层不得把取消吞成 error');
});

test('08 父取消正在审批的子任务，释放监听，迟到同意无效且只结束一次', async () => {
  const parent = new AbortController();
  const waiting = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<'allow'>();
  const { client, calls } = scriptedProvider([{ tool_calls: [{ id: 'w', name: 'write', arguments: '{}' }] }]);
  let writes = 0;
  let released = false;
  const ends: string[] = [];
  const pending = runSubagent({ description: 'd', prompt: 'p', tools: ['write'] }, {
    provider: client, signal: parent.signal,
    availableTools: [fakeTool('write', { needsPermission: true, run: async () => { writes++; return 'ok'; } })],
    ask: req => {
      waiting.resolve();
      assert.ok(req.signal);
      req.signal.addEventListener('abort', () => { released = true; decision.reject(abortError()); }, { once: true });
      return decision.promise;
    },
    onSubEvent: ev => { if (ev.type === 'turn_end') ends.push(ev.reason); },
  });
  await waiting.promise;
  parent.abort();
  const result = await pending;
  decision.resolve('allow');
  assert.equal(result.status, 'cancelled');
  assert.deepEqual(ends, ['aborted']);
  assert.equal(released, true);
  assert.equal(calls.length, 1);
  assert.equal(writes, 0);
});
