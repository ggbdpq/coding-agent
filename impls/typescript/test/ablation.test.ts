// 消融开关单测（v0.6 Z7 契约，specs/README.md 附录）：
// ① 缺省（无环境变量）= 全默认 = 现行为；② 环境变量逐项解析；③ 非法值报错不静默；
// ④ E1 off 真的关闭轮内治理（轮前治理与默认路径不受影响）；
// ⑤ E2 counts 摘要转写降为条数统计（不含工具名/参数/原文）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/kernel/config.ts';
import { planCompact } from '../src/core/compact.ts';
import { runUserTurn } from '../src/core/turn.ts';
import { SessionStore } from '../src/core/session.ts';
import { Registry } from '../src/kernel/registry.ts';
import { definePlugin } from '../src/kernel/plugin.ts';
import type { AgentEvent, ChatClient, ChatMessage, CompletionResult } from '../src/kernel/types.ts';
import type { App } from '../src/kernel/app.ts';

const SWITCHES = ['TCODE_MIDTURN_GOVERNANCE', 'TCODE_COMPACT_SUMMARY', 'TCODE_PLAN_FIRST', 'TCODE_SUBAGENT'] as const;

/** 临时数据目录 + 受控环境变量：与真实 ~/.tcode 完全隔离 */
function isolatedEnv(values: Partial<Record<typeof SWITCHES[number], string | undefined>>, fn: () => void): void {
  const dataDir = process.env.TCODE_DATA_DIR;
  const saved = SWITCHES.map((name) => [name, process.env[name]] as const);
  process.env.TCODE_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'tcode-ablation-'));
  for (const [name, value] of saved) {
    const v = values[name];
    if (v === undefined) delete process.env[name];
    else process.env[name] = v;
  }
  try {
    fn();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (dataDir === undefined) delete process.env.TCODE_DATA_DIR;
    else process.env.TCODE_DATA_DIR = dataDir;
  }
}

test('缺省（无环境变量）：ablation 全默认，与 v0.5 行为一致', () => {
  isolatedEnv({}, () => {
    const config = loadConfig({ allowIncomplete: true });
    assert.deepEqual(config.ablation, {
      midturnGovernance: true,
      compactSummary: 'full',
      planFirst: false,
      subagent: false,
    });
  });
});

test('环境变量逐项解析（on/off/full/counts）', () => {
  isolatedEnv(
    {
      TCODE_MIDTURN_GOVERNANCE: 'off',
      TCODE_COMPACT_SUMMARY: 'counts',
      TCODE_PLAN_FIRST: 'on',
      TCODE_SUBAGENT: 'on',
    },
    () => {
      const config = loadConfig({ allowIncomplete: true });
      assert.deepEqual(config.ablation, {
        midturnGovernance: false,
        compactSummary: 'counts',
        planFirst: true,
        subagent: true,
      });
    }
  );
});

test('非法值报错不静默：严格模式抛出，allowIncomplete 进 configError', () => {
  isolatedEnv({ TCODE_MIDTURN_GOVERNANCE: 'yes' }, () => {
    assert.throws(() => loadConfig(), /TCODE_MIDTURN_GOVERNANCE 只能是 on 或 off/);
    const config = loadConfig({ allowIncomplete: true });
    assert.match(config.configError ?? '', /TCODE_MIDTURN_GOVERNANCE 只能是 on 或 off/);
    // 无效值回退默认（现行为），不半生效
    assert.equal(config.ablation?.midturnGovernance, true);
  });
});

/** E2：counts 转写不含工具名/参数/原文，full 保留 */
test('planCompact counts 模式：工具信息降为条数统计（E2）', () => {
  const args = JSON.stringify({ path: '/secrets/keys.txt' }).repeat(20);
  const result = '机密文件内容'.repeat(200);
  const messages: ChatMessage[] = [
    { role: 'system', content: '系统提示' },
    { role: 'user', content: '读取密钥文件' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: args } }] },
    { role: 'tool', tool_call_id: 'c1', content: result },
    { role: 'user', content: '第一步完成' },
    { role: 'assistant', content: '好的' },
    { role: 'user', content: '继续' },
    { role: 'assistant', content: '继续推进' },
    { role: 'user', content: '收尾' },
  ];
  const full = planCompact(messages).transcript;
  const counts = planCompact(messages, -1, 'counts').transcript;
  // full：带工具名、参数片段与结果片段（既有行为不变）
  assert.match(full, /\[assistant 调用\] read /);
  assert.match(full, /\[tool 结果 read\]/);
  assert.match(full, /机密文件内容/);
  // counts：只剩条数与规模，工具名/参数/原文都不出现
  assert.match(counts, /assistant: \(tool_calls: 1 个\)/);
  assert.match(counts, /tool: \(输出 \d+ 字符\)/);
  assert.ok(!counts.includes('read'), 'counts 不得泄漏工具名');
  assert.ok(!counts.includes('/secrets/keys.txt'), 'counts 不得泄漏参数');
  assert.ok(!counts.includes('机密文件内容'), 'counts 不得泄漏结果原文');
});

/** E1：TCODE_MIDTURN_GOVERNANCE=off（config.ablation.midturnGovernance=false）时，
 * 轮内每次模型调用前的治理不执行；默认（ablation 缺省）行为不变。 */
test('轮内治理开关：off 不产生 model_call 治理事件，默认照常（E1）', async () => {
  // 14 轮大体积工具输出：越过清理阈值（KEEP_RECENT_TOOLS=3）与压缩准入（>5 条），
  // 第二次模型调用前估算必超限（contextLimit=1000，阈值 0.8）
  const bigOutput = 'x'.repeat(6000);
  const ROUNDS = 14;
  const scriptedClient = (): ChatClient => ({
    async chat(messages, opts): Promise<CompletionResult> {
      const done = messages.filter((m) => m.role === 'assistant' && m.tool_calls?.length).length;
      if (done < ROUNDS) {
        return {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: `c${done + 1}`, type: 'function', function: { name: 'fake', arguments: '{}' } }],
          },
        };
      }
      opts?.onText?.('完成');
      return { message: { role: 'assistant', content: '完成' } };
    },
  });
  const turn = (midturnGovernance: boolean): Promise<AgentEvent[]> => {
    const tool = definePlugin({
      name: 'fake',
      kind: 'tool',
      description: '',
      parameters: { type: 'object', properties: {} },
      needsPermission: false,
      preview: () => '',
      run: async () => bigOutput,
    });
    const app: App = {
      config: {
        apiKey: 'k',
        baseUrl: 'http://127.0.0.1',
        model: 'fake',
        contextLimit: 1000,
        tcodeDir: '/tmp',
        ...(midturnGovernance ? {} : { ablation: { midturnGovernance: false, compactSummary: 'full', planFirst: false, subagent: false } }),
      },
      registry: new Registry().register(tool),
      provider: scriptedClient(),
      store: new SessionStore(mkdtempSync(path.join(tmpdir(), 'tcode-ablation-run-'))),
      yolo: { value: true },
      planMode: { value: false },
      messages: [{ role: 'system', content: '系统提示'.repeat(20) }],
      startSession() {},
      resetMessages() {},
    };
    app.store.start({});
    const events: AgentEvent[] = [];
    return runUserTurn(app, '跑一轮', { emit: (ev) => events.push(ev) }).then(() => events);
  };

  const eventsOn = await turn(true);
  assert.ok(
    eventsOn.some((ev) => (ev.type === 'trimmed' || ev.type === 'context_edit' || ev.type === 'compact') && 'at' in ev && ev.at === 'model_call'),
    '默认（on）应在 model_call 触发治理事件'
  );
  const eventsOff = await turn(false);
  assert.ok(
    !eventsOff.some((ev) => (ev.type === 'trimmed' || ev.type === 'context_edit' || ev.type === 'compact')),
    'off 不得出现任何治理事件（轮前与轮内都不触发：轮前未超限）'
  );
  assert.equal(eventsOff.filter((ev) => ev.type === 'turn_end').length, 1);
});
