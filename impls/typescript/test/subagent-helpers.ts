// 子智能体测试共享件（test/subagent*）：脚本化假 provider + 最小工具/App 构造。
// 只服务测试组装（AGENTS.md：开发期在测试里直接装配，不动接线点）。
import type { ChatClient, ChatMessage } from '../src/kernel/types.ts';
import { definePlugin, type ToolDef } from '../src/kernel/plugin.ts';
import { Registry } from '../src/kernel/registry.ts';
import type { App } from '../src/kernel/app.ts';

/** 一步剧本：模型回复要么带工具调用、要么是文本收尾；usage 走 provider 口径 */
export interface ScriptStep {
  tool_calls?: Array<{ id: string; name: string; arguments: string }>;
  text?: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
  /** 抛错模拟 provider 故障（不重试语义的反例用） */
  throw?: Error;
  /** 挂起请求直到调用方传入的 signal 中止（取消/超时反例用） */
  hang?: boolean;
}

export interface RecordedCall {
  /** 请求体快照（浅拷贝消息，避免活引用被后续轮次改写） */
  messages: ChatMessage[];
  /** 该请求携带的工具名（schema 顺序） */
  toolNames: string[];
}

/** 脚本化 provider：第 n 次请求回放 steps[n-1]，越界即抛（失控证据） */
export function scriptedProvider(steps: ScriptStep[]) {
  const calls: RecordedCall[] = [];
  let n = 0;
  const client: ChatClient = {
    async chat(messages, opts) {
      calls.push({
        messages: messages.map((m) => ({ ...m })),
        toolNames: (opts?.tools ?? []).map((t) => t.function.name),
      });
      const step = steps[n];
      n++;
      if (!step) throw new Error(`剧本步数不足：第 ${n} 次请求无剧本`);
      if (step.throw) throw step.throw;
      if (step.hang) {
        const signal = opts?.signal;
        if (!signal || signal.aborted) {
          throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
        }
        await new Promise<never>((_, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })),
            { once: true }
          );
        });
      }
      const message: ChatMessage = step.tool_calls
        ? {
            role: 'assistant',
            content: null,
            tool_calls: step.tool_calls.map((c) => ({
              id: c.id,
              type: 'function' as const,
              function: { name: c.name, arguments: c.arguments },
            })),
          }
        : { role: 'assistant', content: step.text ?? '' };
      opts?.onUsage?.(step.usage ?? { prompt_tokens: 10, completion_tokens: 2 });
      return { message, finishReason: step.tool_calls ? ('tool_calls' as const) : ('stop' as const) };
    },
  };
  return { client, calls, count: () => n };
}

/** 最小工具构造：needsPermission 缺省 false（只读）；可覆写任意字段 */
export function fakeTool(name: string, opts: Partial<ToolDef> = {}): ToolDef {
  return definePlugin({
    name,
    kind: 'tool',
    description: '',
    parameters: { type: 'object', properties: {} },
    needsPermission: false,
    preview: () => '',
    run: async () => `${name}-ok`,
    ...opts,
  });
}

/** 最小 App：registry 装入给定工具；provider 注入（loop.test.ts 同款形态） */
export function fakeApp(client: ChatClient, tools: ToolDef[]): App {
  const registry = new Registry();
  for (const t of tools) registry.register(t);
  return {
    config: {
      apiKey: 'k',
      baseUrl: 'http://127.0.0.1',
      model: 'fake',
      contextLimit: 1_000_000,
      tcodeDir: '/tmp',
    },
    registry,
    provider: client,
    store: { start() {}, append() {}, listRecent: () => [], load: () => [] },
    yolo: { value: true },
    planMode: { value: false },
    messages: [],
    startSession() {},
    resetMessages() {},
  };
}
