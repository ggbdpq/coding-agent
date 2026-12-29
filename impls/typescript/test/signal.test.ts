// 取消贯穿工具单测：AbortSignal 传入 tool.run 后必须能杀掉失控子进程（蓝图 R2/G2）。
import test from 'node:test';
import assert from 'node:assert/strict';
import bashTool from '../src/plugins/tools/bash.ts';
import webFetchTool from '../src/plugins/tools/webfetch.ts';

test('bash 工具：abort 后快速终止长命令', async () => {
  const controller = new AbortController();
  const t0 = Date.now();
  const run = bashTool.run({ command: 'sleep 30' }, controller.signal);
  setTimeout(() => controller.abort(), 300);
  const result = await run;
  const ms = Date.now() - t0;
  assert.ok(ms < 10_000, `应在数秒内被杀（实际 ${ms}ms）`);
  assert.match(result, /exit=/, '应返回 exit 报告');
});

test('web_fetch 工具：abort 中断挂起的抓取', async (t) => {
  const controller = new AbortController();
  const t0 = Date.now();
  t.mock.method(globalThis, 'fetch', (_url: URL, { signal }: RequestInit) =>
    new Promise((_resolve, reject) => {
      signal?.throwIfAborted();
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    })
  );
  const run = webFetchTool.run({ url: 'http://203.0.113.1/hang' }, controller.signal);
  setTimeout(() => controller.abort(), 300);
  const result = await run;
  const ms = Date.now() - t0;
  assert.match(result, /用户中止/);
  assert.ok(ms < 10_000, `应在数秒内返回（实际 ${ms}ms）：${result.slice(0, 80)}`);
});

test('web_fetch 达到 512 KiB 即停止读取并关闭响应', async (t) => {
  let cancelled = false;
  let reads = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (++reads > 5) throw new Error('超过读取上限');
      controller.enqueue(new Uint8Array(150000).fill(97));
    },
    cancel() { cancelled = true; },
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(stream));
  const result = await webFetchTool.run({ url: 'https://[2606:4700::1111]/', max_chars: 600000 }, undefined);
  assert.equal(cancelled, true);
  assert.equal(result.split('\n\n')[1].length, 512 * 1024);
});
