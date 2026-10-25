// 上下文隔离（specs/subagent.md §2）：子 Agent 不继承父会话任何消息/工具结果/
// 记忆注入；父上下文只回流结构化结果；父级 usage 事件只含父自身（防双计）。
// 反例断言：任何"子请求带父消息 / 子中间消息进父上下文 / 子 usage 进父事件流"
// 的实现都会在此转红。
import test from 'node:test';
import assert from 'node:assert/strict';
import { runUserTurn } from '../src/core/turn.ts';
import { createTaskTool } from '../src/plugins/tools/task.ts';
import { runSubagent } from '../src/core/subagent.ts';
import { fakeApp, fakeTool, scriptedProvider } from './subagent-helpers.ts';
import type { AgentEvent } from '../src/kernel/types.ts';
import type { SubagentResult } from '../src/core/subagent.types.ts';

test('B2 隔离：子请求不含父会话消息；父上下文只回流结构化结果；父 usage 不含子调用', async () => {
  const { client, calls } = scriptedProvider([
    // 父请求 1：派生子 Agent（prompt 与父消息内容完全不同，泄漏即可辨认）
    {
      tool_calls: [
        {
          id: 'p1',
          name: 'task',
          arguments: JSON.stringify({ description: '子任务', prompt: 'PROMPT-SUB find SUB-MARKER' }),
        },
      ],
    },
    // 子请求 1：直接收尾
    { text: 'SUB-DONE sub-summary' },
    // 父请求 2：收尾
    { text: 'PARENT-FINAL' },
  ]);
  const app = fakeApp(client, [
    fakeTool('echo'),
    fakeTool('read'),
    fakeTool('glob'),
    fakeTool('grep'),
    fakeTool('web_fetch'),
  ]);
  const taskTool = createTaskTool({ app, availableTools: () => app.registry.tools() });
  app.registry.register(taskTool);

  const events: AgentEvent[] = [];
  await runUserTurn(app, '父任务：阅读 MARKER-PARENT-CONTEXT 后派生子任务', {
    emit: (e: AgentEvent) => events.push(e),
  });

  // 子 Agent 首个请求（calls[1]）：恰为 system+user(prompt)，父消息零泄漏（§2 R1）
  const subReq = calls[1];
  assert.deepEqual(subReq.messages.map((m) => m.role), ['system', 'user']);
  assert.equal(subReq.messages[1].content, 'PROMPT-SUB find SUB-MARKER');
  for (const m of subReq.messages) {
    assert.ok(!String(m.content).includes('MARKER-PARENT-CONTEXT'), '父用户消息泄漏进子请求');
    assert.ok(!String(m.content).includes('父任务'), '父用户消息泄漏进子请求');
    assert.ok(!String(m.content).includes('echo'), '父工具痕迹泄漏进子请求');
  }
  assert.deepEqual(subReq.toolNames, ['read', 'glob', 'grep', 'web_fetch'], '缺省只读集');

  // 父上下文（calls[2]）：user+assistant(task)+tool(result) 三条（fakeApp 无 system），
  // 子 Agent 的中间消息（框定提示词等）不得出现（§2 R2）
  const parentReq2 = calls[2];
  assert.equal(parentReq2.messages.length, 3);
  assert.equal(parentReq2.messages[2].role, 'tool');
  const lines = String(parentReq2.messages[2].content).split('\n');
  assert.equal(lines[0], 'SUB-DONE sub-summary', 'tool 内容首行 = 子 summary');
  const returned = JSON.parse(lines[1]) as SubagentResult;
  assert.equal(returned.status, 'ok');
  for (const m of parentReq2.messages) {
    assert.ok(!String(m.content).includes('深度 1 子智能体'), '子系统框定提示词泄漏进父上下文');
  }

  // 父 usage 事件只含父自身两次调用（子调用不触发父 emit，§2 R2 防双计）
  const usageEvents = events.filter((e) => e.type === 'usage');
  assert.equal(usageEvents.length, 2, `子 usage 泄漏进父事件流（共 ${usageEvents.length} 个）`);

  // 终态父消息：4 条（user、assistant(task)、tool(result)、assistant 收尾），无子中间消息
  assert.equal(app.messages.length, 4);
});

test('B2 记忆不注入：子 system 是固定框定，不含父级记忆内容（§2 R1 细化）', async () => {
  const { client, calls } = scriptedProvider([{ text: 'done' }]);
  const app = fakeApp(client, []);
  // 模拟父级 system 含记忆注入（真实注入在 buildSystemPrompt；这里验证子流不带走）
  app.messages = [{ role: 'system', content: 'PARENT-SYSTEM 长期记忆：MEMORY-INJECTION-MARKER' }];
  await runSubagent({ description: 'd', prompt: 'p' }, { provider: client, availableTools: [], app });
  const subReq = calls[0];
  assert.equal(subReq.messages[0].role, 'system');
  assert.ok(!String(subReq.messages[0].content).includes('MEMORY-INJECTION-MARKER'), '记忆注入泄漏进子 system');
  assert.ok(String(subReq.messages[0].content).includes('子智能体'), '子 system 应为固定框定提示词');
});
