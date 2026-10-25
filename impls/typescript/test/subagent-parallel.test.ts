// 并行调度（specs/subagent.md §1 R3）：只读子 Agent 批内最多 3 个并发；
// 含写类工具的子 Agent 互斥串行（不与任何其他子 Agent 重叠）；结果按声明顺序回传。
// 调度器是批执行入口：接线后 agentloop 顺序执行工具时实际并发=1，上限语义仍满足；
// 真并行由主线程第 4 阶段决定是否接批执行（B-REQ-2 口径）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduleSubagents, MAX_READONLY_CONCURRENCY, isWriteLikeSpec } from '../src/core/subagent.ts';
import { fakeTool, scriptedProvider } from './subagent-helpers.ts';
import type { ChatClient, ChatMessage } from '../src/kernel/types.ts';
import type { ToolDef } from '../src/kernel/plugin.ts';
import type { SubagentSpec } from '../src/core/subagent.types.ts';

/** 可重入假 provider：记录并发峰值（每次请求挂 20ms），直接文本收尾 */
function overlapTracker() {
  let active = 0;
  let maxActive = 0;
  let total = 0;
  const client: ChatClient = {
    async chat(_messages, opts) {
      void opts;
      active++;
      maxActive = Math.max(maxActive, active);
      const n = ++total; // 入口处捕获序号：并发下完成顺序不影响标识
      await new Promise((r) => setTimeout(r, 20));
      active--;
      const message: ChatMessage = { role: 'assistant', content: `done-${n}` };
      return { message, finishReason: 'stop' };
    },
  };
  return { client, max: () => maxActive, total: () => total };
}

const READ_SPEC = (n: number): SubagentSpec => ({ description: `d${n}`, prompt: `PROMPT-${n}` });
const WRITE_SPEC = (n: number): SubagentSpec => ({ description: `d${n}`, prompt: `PROMPT-${n}`, tools: ['write'] });

test('B6 R3：5 个只读子 Agent 并发峰值 ≤ 3 且真并发（>1），全部完成', async () => {
  const track = overlapTracker();
  const results = await scheduleSubagents(
    [1, 2, 3, 4, 5].map(READ_SPEC),
    { provider: track.client, availableTools: [fakeTool('read')] }
  );
  assert.equal(results.length, 5);
  assert.ok(results.every((r) => r.status === 'ok'));
  assert.ok(track.max() <= MAX_READONLY_CONCURRENCY, `并发峰值 ${track.max()} 超上限 3`);
  assert.ok(track.max() > 1, `调度器未并发（峰值 ${track.max()}）`);
  assert.equal(track.total(), 5);
});

test('B6 R3：写类子 Agent 互斥串行——并发峰值恰为 1', async () => {
  const track = overlapTracker();
  const writeTool: ToolDef = fakeTool('write', { needsPermission: true });
  const results = await scheduleSubagents(
    [1, 2, 3, 4].map(WRITE_SPEC),
    { provider: track.client, availableTools: [writeTool], ask: async () => 'allow' }
  );
  assert.equal(results.length, 4);
  assert.ok(results.every((r) => r.status === 'ok'));
  assert.equal(track.max(), 1, `写类不得并发（峰值 ${track.max()}）`);
});

test('B6 R3：混合批次——出现任一写类即全批互斥串行', async () => {
  const track = overlapTracker();
  const writeTool: ToolDef = fakeTool('write', { needsPermission: true });
  const specs: SubagentSpec[] = [READ_SPEC(1), WRITE_SPEC(2), READ_SPEC(3)];
  const results = await scheduleSubagents(specs, {
    provider: track.client,
    availableTools: [fakeTool('read'), writeTool],
    ask: async () => 'allow',
  });
  assert.equal(track.max(), 1, '含写类的批次整体串行（共享工作区不重叠）');
  assert.ok(results.every((r) => r.status === 'ok'));
});

test('B6 结果按声明顺序回传，与 spec 一一对应', async () => {
  const { client } = scriptedProvider([]);
  const results = await scheduleSubagents([READ_SPEC(1), READ_SPEC(2)], {
    // 每个子 Agent 复用同一 provider：用可重入 tracker 避免剧本顺序耦合
    provider: overlapTracker().client,
    availableTools: [],
  });
  void client;
  assert.deepEqual(
    results.map((r) => r.summary),
    ['done-1', 'done-2']
  );
});

test('B6 写类判定以父侧工具声明为准（§0）：未知名字不算写类', () => {
  const writeTool: ToolDef = fakeTool('write', { needsPermission: true });
  assert.equal(isWriteLikeSpec(WRITE_SPEC(1), [writeTool]), true);
  assert.equal(isWriteLikeSpec(READ_SPEC(1), [writeTool]), false);
  assert.equal(isWriteLikeSpec({ description: 'd', prompt: 'p', tools: ['mcp__x__y'] }, [writeTool]), false);
});
