// 长期记忆加固（B10，P2）：每条记忆附来源标记 [写入方式|ISO 时间|会话 id]；
// /memory forget <id> 删除单条；遗忘后不再注入系统提示词（经主线程 memorySection 验证）。
// 条目格式：`- [m<序号>] <内容> [tool|<ISO>|<sid>]`；旧行（无标记）兼容，只读不删。
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { memorySection } from '../src/core/systemprompt.ts';
import { Registry } from '../src/kernel/registry.ts';
import { builtinPlugins } from '../src/plugins/index.ts';
import type { App } from '../src/kernel/app.ts';

function setup(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'tcode-memsrc-'));
  process.env.TCODE_DATA_DIR = dir;
  t.after(() => { delete process.env.TCODE_DATA_DIR; });
  const registry = new Registry().registerAll(builtinPlugins);
  const app = { config: { tcodeDir: dir }, registry } as unknown as App;
  const memoryFile = path.join(dir, 'memory.md');
  t.after(() => { try { if (existsSync(memoryFile)) unlinkSync(memoryFile); } catch {} });
  return { dir, registry, app, memoryFile };
}

async function runCommand(app: App, args: string[]): Promise<string[]> {
  const cmd = app.registry.commands().find((c) => c.name === 'memory')!;
  const logs: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => logs.push(a.map((x) => String(x)).join(' '));
  try {
    await cmd.run(app, args);
  } finally {
    console.log = orig;
  }
  return logs;
}

test('B10 memory_append：写入带 [m1] 序号与 [tool|时间|-] 来源标记', async (t) => {
  const { app, memoryFile } = setup(t);
  const tool = app.registry.tools().find((x) => x.name === 'memory_append')!;
  const out = await tool.run({ content: '项目用 pnpm' });
  assert.match(out, /已记录/);
  const text = readFileSync(memoryFile, 'utf8');
  assert.match(text, /^- \[m1\] 项目用 pnpm \[tool\|\d{4}-\d{2}-\d{2}T[^\]]*\|-\]$/m);
});

test('B10 序号递增：旧行无标记时从 m1 起编，新行接着最大序号', async (t) => {
  const { app, memoryFile } = setup(t);
  writeFileSync(memoryFile, '# 长期记忆\n- 旧格式条目（无标记）\n');
  const tool = app.registry.tools().find((x) => x.name === 'memory_append')!;
  await tool.run({ content: '第一条新格式' });
  await tool.run({ content: '第二条新格式' });
  const text = readFileSync(memoryFile, 'utf8');
  assert.match(text, /\[m1\] 第一条新格式/);
  assert.match(text, /\[m2\] 第二条新格式/);
  assert.ok(text.includes('- 旧格式条目（无标记）'), '旧条目保留不动');
});

test('B10 /memory 手动追加：来源标记写入方式为 manual、会话 id 落盘', async (t) => {
  const { app, memoryFile } = setup(t);
  (app as { store: { currentId?: string } }).store = { currentId: '2026-10-25T00-00-00-000Z-ab12.jsonl' };
  await runCommand(app, ['记住:构建前先跑 lint']);
  const text = readFileSync(memoryFile, 'utf8');
  assert.match(text, /^- \[m1\] 记住:构建前先跑 lint \[manual\|\d{4}-[^\]]*\|2026-10-25T00-00-00-000Z-ab12\.jsonl\]$/m);
});

test('B10 /memory forget <id>：删除对应行，其余保留；未知 id 友好提示', async (t) => {
  const { app, memoryFile } = setup(t);
  const tool = app.registry.tools().find((x) => x.name === 'memory_append')!;
  await tool.run({ content: '甲' });
  await tool.run({ content: '乙' });
  const logs = await runCommand(app, ['forget', 'm1']);
  const text = readFileSync(memoryFile, 'utf8');
  assert.ok(!text.includes('] 甲 '), 'm1 已删除');
  assert.match(text, /\[m2\] 乙/, 'm2 保留');
  assert.ok(logs.some((l) => l.includes('已删除')), '输出删除确认');
  const logs2 = await runCommand(app, ['forget', 'm99']);
  assert.ok(logs2.some((l) => l.includes('未找到')), '未知 id 友好提示');
  // 非法参数
  const logs3 = await runCommand(app, ['forget']);
  assert.ok(logs3.some((l) => l.includes('用法')), '缺参数给用法');
});

test('B10 遗忘后不再注入系统提示词（经 memorySection 验证）', async (t) => {
  const { app, memoryFile } = setup(t);
  const tool = app.registry.tools().find((x) => x.name === 'memory_append')!;
  await tool.run({ content: '要被遗忘的偏好' });
  await tool.run({ content: '要保留的偏好' });
  assert.match(memorySection(readFileSync(memoryFile, 'utf8')) ?? '', /要被遗忘的偏好/);
  await runCommand(app, ['forget', 'm1']);
  const after = memorySection(readFileSync(memoryFile, 'utf8')) ?? '';
  assert.ok(!after.includes('要被遗忘的偏好'), '遗忘条目不得再注入');
  assert.match(after, /要保留的偏好/);
});
