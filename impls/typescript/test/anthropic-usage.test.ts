// Anthropic 真实流形状的 usage 单测（对抗审查 E·Q5 发现的回归锁）：
// 真实 Anthropic 流的 message_start（input_tokens+output_tokens）与 message_delta
// （output_tokens）都带 usage——每次模型调用必须恰发一次合并后的 usage 事件，
// 不能逐事件触发（否则 prompt 双计、子智能体 Token 预算加速烧尽）。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AnthropicProvider } from '../src/providers/anthropic.ts';

function startServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    // 真实形状：message_start 与 message_delta 都携带 usage
    res.write('data: {"type":"message_start","message":{"usage":{"input_tokens":25,"output_tokens":1}}}\n\n');
    res.write('data: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}\n\n');
    res.write('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"你好"}}\n\n');
    res.write('data: {"type":"content_block_stop","index":0}\n\n');
    res.write('data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":57}}\n\n');
    res.write('data: {"type":"message_stop"}\n\n');
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${(server.address() as { port: number }).port}/anthropic`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      })
    );
  });
}

test('真实 Anthropic 流形状：usage 每次模型调用恰发一次、输入不双计', async () => {
  const s = await startServer();
  try {
    const provider = new AnthropicProvider(s.url, 'k', 'm');
    const calls: Array<{ prompt_tokens: number; completion_tokens: number }> = [];
    const result = await provider.chat([{ role: 'user', content: 'hi' }], {
      onUsage: (u) => calls.push(u),
    });
    assert.deepEqual(calls, [{ prompt_tokens: 25, completion_tokens: 57 }]);
    assert.equal(result.finishReason, 'stop');
  } finally {
    await s.close();
  }
});
