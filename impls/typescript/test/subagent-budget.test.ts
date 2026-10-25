// 预算（specs/subagent.md §4）：独立 maxRounds（默认 8）/ maxTokens（0=不限）/
// timeoutMs（0=不限，行为在 B5）；轮次到限走既有强制总结 + status:'limit'；
// Token 到限当前轮完后不再发起下一轮（经子循环 beforeModel 跳总结，不发 limit 事件）。
// 反例优先：B1 未接预算——超轮次用例会跑穿剧本、超 Token 用例不会跳总结。
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSubagent, DEFAULT_SUBAGENT_BUDGET } from '../src/core/subagent.ts';
import { fakeTool, scriptedProvider } from './subagent-helpers.ts';
import type { SubagentBudget } from '../src/core/subagent.types.ts';

const ECHO_CALL = { id: 's1', name: 'echo', arguments: '{}' };

test('B4 R1/R2：轮次到限走强制总结收尾，status=limit（不继续请求模型）', async () => {
  // 3 步剧本：轮 0、轮 1 各一次带工具请求（maxRounds=2），第 3 次是不带工具的强制总结。
  // 未接预算的实现会在轮 2 继续要模型 → 剧本耗尽抛错 → status=error（红）。
  const { client, calls } = scriptedProvider([
    { tool_calls: [ECHO_CALL] },
    { tool_calls: [{ id: 's2', name: 'echo', arguments: '{}' }] },
    { text: 'FORCED-SUMMARY-TEXT' },
  ]);
  const budget: Partial<SubagentBudget> = { maxRounds: 2 };
  const result = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['echo'], budget },
    { provider: client, availableTools: [fakeTool('echo')] }
  );
  assert.equal(result.status, 'limit', `实际 status=${result.status}`);
  assert.equal(calls.length, 3, '恰 2 次带工具 + 1 次强制总结，无第 4 次请求');
  assert.equal(result.summary, 'FORCED-SUMMARY-TEXT', '超限必须带已完成部分结论');
  // 最后一次请求不带工具（强制总结形态）
  assert.deepEqual(calls[2].toolNames, []);
});

test('B4 R3：Token 到限当前轮完后不再发起下一轮，status=limit', async () => {
  // 每次 provider 调用 usage=10+2（helper 缺省）；maxTokens=5 → 轮 0 用量 12≥5，
  // 轮 1 beforeModel 跳强制总结（第 2 次请求即总结）。未接预算的实现走轮 1 正常
  // 模型调用并自然收尾 → status=ok（红）。
  const { client, calls } = scriptedProvider([
    { tool_calls: [ECHO_CALL] },
    { text: 'TOKEN-SUMMARY' },
  ]);
  const budget: Partial<SubagentBudget> = { maxTokens: 5 };
  const result = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['echo'], budget },
    { provider: client, availableTools: [fakeTool('echo')] }
  );
  assert.equal(result.status, 'limit', `实际 status=${result.status}`);
  assert.equal(calls.length, 2, '轮 0 一次 + 强制总结一次');
  assert.equal(result.summary, 'TOKEN-SUMMARY');
});

test('B4 R1：缺省预算 maxRounds=8 / maxTokens=0（不限）/ timeoutMs=0（不限）', async () => {
  assert.deepEqual(DEFAULT_SUBAGENT_BUDGET, { maxRounds: 8, maxTokens: 0, timeoutMs: 0 });
  // maxTokens=0 不限：用量累计超过任何正数也不触发跳总结（正常收尾 status=ok）
  const { client, calls } = scriptedProvider([{ tool_calls: [ECHO_CALL] }, { text: 'done' }]);
  const result = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['echo'] },
    { provider: client, availableTools: [fakeTool('echo')] }
  );
  assert.equal(result.status, 'ok');
  assert.equal(calls.length, 2);
  // 显式 maxTokens=0 同义
  const { client: c2 } = scriptedProvider([{ tool_calls: [ECHO_CALL] }, { text: 'done' }]);
  const r2 = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['echo'], budget: { maxTokens: 0 } },
    { provider: c2, availableTools: [fakeTool('echo')] }
  );
  assert.equal(r2.status, 'ok');
});

test('B4 R3：预算内正常完成不受影响（usage 累计含每次模型调用）', async () => {
  const { client, calls } = scriptedProvider([
    { tool_calls: [ECHO_CALL], usage: { prompt_tokens: 100, completion_tokens: 10 } },
    { text: 'done', usage: { prompt_tokens: 50, completion_tokens: 5 } },
  ]);
  const result = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['echo'], budget: { maxTokens: 1000 } },
    { provider: client, availableTools: [fakeTool('echo')] }
  );
  assert.equal(result.status, 'ok');
  assert.equal(calls.length, 2);
  assert.deepEqual(result.usage, { prompt_tokens: 150, completion_tokens: 15 }, '§6 R3：全部模型调用求和');
});
