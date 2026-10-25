// 权限只降不升（specs/subagent.md §3）：交集收窄、Plan Mode 只读、审批冒泡、
// 授权不下传（yolo/always/scoped 一律不作子免审依据）、白名单随父配置生效。
// 反例优先：B1 未接权限闸，冒泡/拒绝/不下传类断言在实现前必红。
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSubagent } from '../src/core/subagent.ts';
import { fakeApp, fakeTool, scriptedProvider } from './subagent-helpers.ts';
import type { PermissionDecision, PermissionRequest } from '../src/core/permission.ts';
import type { ChatMessage } from '../src/kernel/types.ts';
import type { SubagentResult } from '../src/core/subagent.types.ts';

const WRITE_CALL = { id: 's1', name: 'write', arguments: '{"file_path":"f.txt"}' };

function recorder(decision: PermissionDecision) {
  const asks: PermissionRequest[] = [];
  return {
    asks,
    ask: async (req: PermissionRequest) => {
      asks.push(req);
      return decision;
    },
  };
}

function lastToolMessage(calls: ReturnType<typeof scriptedProvider>['calls'], n: number): ChatMessage {
  const msgs = calls[n].messages;
  return msgs[msgs.length - 1];
}

test('B3 R3 冒泡：需审批工具经 ask 询问；deny → 固定拒绝话术回流、工具未执行', async () => {
  const writeTool = fakeTool('write', {
    needsPermission: true,
    preview: () => 'WRITE-PREVIEW',
    run: async () => 'WROTE-FILE',
  });
  const { asks, ask } = recorder('deny');
  const { client, calls } = scriptedProvider([{ tool_calls: [WRITE_CALL] }, { text: '收尾' }]);
  const result = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['write'] },
    { provider: client, availableTools: [writeTool], ask }
  );
  assert.equal(result.status, 'ok');
  assert.equal(asks.length, 1, '必须冒泡询问恰好一次');
  assert.equal(asks[0].tool, 'write');
  assert.equal(asks[0].preview, 'WRITE-PREVIEW');
  const reply = lastToolMessage(calls, 1);
  assert.equal(reply.role, 'tool');
  assert.ok(String(reply.content).startsWith('用户拒绝了本次操作'), '拒绝话术回流');
  assert.ok(!calls.flat().some((c) => c.messages.some((m) => String(m.content) === 'WROTE-FILE')), '工具未执行');
});

test('B3 R3 冒泡：ask allow → 工具执行；always/scoped 仅本次生效', async () => {
  const writeTool = fakeTool('write', { needsPermission: true, preview: () => 'P', run: async () => 'WROTE-FILE' });
  const { ask } = recorder('allow');
  const { client, calls } = scriptedProvider([{ tool_calls: [WRITE_CALL] }, { text: '收尾' }]);
  await runSubagent(
    { description: 'd', prompt: 'p', tools: ['write'] },
    { provider: client, availableTools: [writeTool], ask }
  );
  assert.equal(String(lastToolMessage(calls, 1).content), 'WROTE-FILE', '放行后工具执行');
});

test('B3 R3 细化：无询问通道（exec / --approval never）→ 需审批工具直接拒绝', async () => {
  const app = fakeApp(scriptedProvider([]).client, []);
  app.yolo.value = true; // 父级 yolo 也不下传：exec 无询问通道即拒绝
  let executed = false;
  const bashTool = fakeTool('bash', {
    needsPermission: true,
    grantKey: () => 'bash:npm',
    run: async () => {
      executed = true;
      return 'bash-ok';
    },
  });
  const { client, calls } = scriptedProvider([
    { tool_calls: [{ id: 's1', name: 'bash', arguments: '{"command":"npm x"}' }] },
    { text: '收尾' },
  ]);
  await runSubagent(
    { description: 'd', prompt: 'p', tools: ['bash'] },
    { provider: client, availableTools: [bashTool], app }
  );
  assert.equal(executed, false, 'yolo 下子 Agent 的需审批工具不得免审执行');
  assert.ok(String(lastToolMessage(calls, 1).content).startsWith('用户拒绝了本次操作'));
});

test('B3 R4 授权不下传：父 yolo=true 且 ask 可用 → 子 bash 仍冒泡询问', async () => {
  const app = fakeApp(scriptedProvider([]).client, []);
  app.yolo.value = true;
  const { asks, ask } = recorder('allow');
  const bashTool = fakeTool('bash', { needsPermission: true, grantKey: () => 'bash:npm', run: async () => 'bash-ok' });
  const { client, calls } = scriptedProvider([
    { tool_calls: [{ id: 's1', name: 'bash', arguments: '{"command":"npm x"}' }] },
    { text: '收尾' },
  ]);
  await runSubagent(
    { description: 'd', prompt: 'p', tools: ['bash'] },
    { provider: client, availableTools: [bashTool], app, ask }
  );
  assert.equal(asks.length, 1, '父 yolo 不作子免审依据：仍冒泡');
  assert.equal(asks[0].grantKey, 'bash:npm', '授权键透传给审批 UI');
  assert.equal(String(lastToolMessage(calls, 1).content), 'bash-ok', '应答只对本次生效：本次放行');
});

test('B3 R5 白名单随父配置：allowWriteDirs 内写免审执行、目录外仍询问', async () => {
  const app = fakeApp(scriptedProvider([]).client, []);
  app.config.allowWriteDirs = ['/work'];
  const { asks, ask } = recorder('deny');
  const writeTool = fakeTool('write', {
    needsPermission: true,
    preview: (a) => `write ${String(a.file_path)}`,
    skipPermission: (a, aApp) => String(a.file_path).startsWith((aApp.config.allowWriteDirs ?? [])[0] ?? '\u0000'),
    run: async () => 'WROTE-FILE',
  });
  const { client, calls } = scriptedProvider([
    { tool_calls: [{ id: 's1', name: 'write', arguments: '{"file_path":"/work/in.txt"}' }] },
    { tool_calls: [{ id: 's2', name: 'write', arguments: '{"file_path":"/etc/out.txt"}' }] },
    { text: '收尾' },
  ]);
  await runSubagent(
    { description: 'd', prompt: 'p', tools: ['write'] },
    { provider: client, availableTools: [writeTool], app, ask }
  );
  assert.equal(asks.length, 1, '白名单内免审（不询问），目录外恰好询问一次');
  assert.equal(String(calls[1].messages.at(-1)?.content), 'WROTE-FILE', '白名单内执行');
  assert.ok(String(calls[2].messages.at(-1)?.content).startsWith('用户拒绝了本次操作'), '目录外 deny 拒绝');
});

test('B3 R2 Plan Mode：父 Plan Mode 下子写类工具被拒（不执行、不询问）', async () => {
  const app = fakeApp(scriptedProvider([]).client, []);
  app.planMode.value = true;
  let executed = false;
  const { asks, ask } = recorder('allow');
  const writeTool = fakeTool('write', {
    needsPermission: true,
    run: async () => {
      executed = true;
      return 'WROTE-FILE';
    },
  });
  const { client, calls } = scriptedProvider([{ tool_calls: [WRITE_CALL] }, { text: '收尾' }]);
  await runSubagent(
    { description: 'd', prompt: 'p', tools: ['write'] },
    { provider: client, availableTools: [writeTool], app, ask }
  );
  assert.equal(executed, false, 'Plan Mode 拒写');
  assert.equal(asks.length, 0, 'Plan Mode 拦截在审批之前（不询问）');
  assert.ok(String(lastToolMessage(calls, 1).content).startsWith('当前处于 Plan Mode'));
});

test('B3 §6 R5：effective_tools 记录收窄后的有效集（审计通道）', async () => {
  const { client } = scriptedProvider([{ text: 'done' }]);
  const readTool = fakeTool('read');
  const writeTool = fakeTool('write', { needsPermission: true });
  const taskTool = fakeTool('task', { needsPermission: true });
  const result: SubagentResult = await runSubagent(
    { description: 'd', prompt: 'p', tools: ['read', 'write', 'task', 'mcp__x__y'] },
    { provider: client, availableTools: [readTool, writeTool, taskTool] }
  );
  assert.deepEqual(result.effective_tools, ['read', 'write']);
});
