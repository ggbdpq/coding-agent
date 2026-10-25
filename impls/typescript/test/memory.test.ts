// 长期记忆最小闭环：memory.md 注入系统提示词 + /memory 斜杠命令（查看/追加/清空）。
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildSystemPrompt } from '../src/core/systemprompt.ts';
import { Registry } from '../src/kernel/registry.ts';
import { builtinPlugins } from '../src/plugins/index.ts';
import type { App } from '../src/kernel/app.ts';

function setup(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'tcode-memory-'));
  // 工具经 resolveTcodeDir（TCODE_DATA_DIR）解析路径，测试必须隔离真实用户目录
  process.env.TCODE_DATA_DIR = dir;
  t.after(() => { delete process.env.TCODE_DATA_DIR; });
  const registry = new Registry().registerAll(builtinPlugins);
  const app = { config: { tcodeDir: dir }, registry } as unknown as App;
  const memoryFile = path.join(dir, 'memory.md');
  t.after(() => { try { if (existsSync(memoryFile)) unlinkSync(memoryFile); } catch {} });
  return { dir, registry, app, memoryFile };
}

test('数据目录 memory.md 注入系统提示词', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tcode-mem-'));
  writeFileSync(path.join(dir, 'memory.md'), '- 用户偏好简短回答\n- 项目用 pnpm');
  const prompt = buildSystemPrompt('/tmp/whatever', dir, dir);
  assert.match(prompt, /# 长期记忆/);
  assert.match(prompt, /- 用户偏好简短回答/);
  assert.match(prompt, /- 项目用 pnpm/);
});

test('memory.md 不存在时不注入记忆段', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tcode-mem-'));
  const prompt = buildSystemPrompt('/tmp/whatever', dir, dir);
  assert.equal(prompt.includes('# 长期记忆'), false);
});

test('/memory 查看为空提示，追加后文件真实写入并可见', async (t) => {
  const { registry, app, memoryFile } = setup(t);
  const memory = registry.commands().find((cmd) => cmd.name === 'memory');
  assert.ok(memory, '/memory 命令必须注册');
  const logs: string[] = [];
  const original = console.log;
  console.log = (...values: unknown[]) => { logs.push(values.map(String).join(' ')); };
  try {
    await memory.run(app, []);
    assert.match(logs.join('\n'), /长期记忆为空|为空/);
    await memory.run(app, ['用户偏好简短回答']);
    assert.equal(existsSync(memoryFile), true, '追加必须真实写文件');
    // B10：手动追加带 [m1] 序号与 manual 来源标记
    assert.match(readFileSync(memoryFile, 'utf8'), /^- \[m1\] 用户偏好简短回答 \[manual\|/m);
    logs.length = 0;
    await memory.run(app, []);
    assert.match(logs.join('\n'), /用户偏好简短回答/, '查看显示已追加内容');
  } finally {
    console.log = original;
  }
});

test('/memory clear 清空记忆', async (t) => {
  const { registry, app, memoryFile } = setup(t);
  writeFileSync(memoryFile, '- 旧记忆\n');
  const memory = registry.commands().find((cmd) => cmd.name === 'memory');
  await memory!.run(app, ['clear']);
  assert.equal(existsSync(memoryFile), false, 'clear 后文件删除');
});

test('memory_append 工具：追加真实写入、空与超长拒绝、不覆盖既有内容', async (t) => {
  const { dir, registry, memoryFile } = setup(t);
  writeFileSync(memoryFile, '- 既有记忆\n');
  const tool = registry.tools().find((plugin) => plugin.name === 'memory_append');
  assert.ok(tool, 'memory_append 工具必须注册');
  assert.equal(await tool.run({ content: '用户偏好 pnpm' }), '已记录到长期记忆（下轮对话注入）：用户偏好 pnpm');
  assert.match(readFileSync(memoryFile, 'utf8'), /- 既有记忆[\s\S]*\[m1\] 用户偏好 pnpm \[tool\|/, '追加不能覆盖既有内容（B10 新格式带序号与来源标记）');
  assert.equal(tool.needsPermission, true, '写入用户全局文件须走审批');
  assert.match(await tool.run({ content: '   ' }), /不能为空/);
  assert.match(await tool.run({ content: 'x'.repeat(501) }), /500/);
});

test('memory_append 工具的注入说明进入系统提示词', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tcode-mem-'));
  writeFileSync(path.join(dir, 'memory.md'), '- 既有\n');
  const prompt = buildSystemPrompt('/tmp/whatever', dir, dir);
  assert.match(prompt, /memory_append/, '模型须知如何沉淀记忆');
});

test('注入时自动整理：重复行折叠、超过 200 条保留最新并提示省略', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tcode-mem-'));
  const lines = Array.from({ length: 210 }, (_, i) => `- 记忆 ${i + 1}`);
  lines.push('- 记忆 5', '- 记忆 5', '', '- 记忆 5');
  writeFileSync(path.join(dir, 'memory.md'), ['# 长期记忆', ...lines].join('\n'));
  const prompt = buildSystemPrompt('/tmp/whatever', dir, dir);
  const memoryBlock = prompt.slice(prompt.indexOf('# 长期记忆'));
  const count = (memoryBlock.match(/^- 记忆 \d+$/gm) ?? []).length;
  assert.equal(count, 200, '注入恰好 200 条内容行');
  assert.match(memoryBlock, /已省略最早 10 条/, '截断提示可见（210 条唯一内容行保留最新 200 条）');
  assert.match(memoryBlock, /- 记忆 210/, '保留的是最新条目');
  const firstOccurrence = memoryBlock.indexOf('- 记忆 5\n');
  assert.equal(memoryBlock.indexOf('- 记忆 5\n', firstOccurrence + 1), -1, '重复行折叠为一次');
});

test('条数上限内不出现省略提示', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tcode-mem-'));
  writeFileSync(path.join(dir, 'memory.md'), '- 唯一一条\n');
  const prompt = buildSystemPrompt('/tmp/whatever', dir, dir);
  assert.doesNotMatch(prompt, /已省略最早/);
  assert.match(prompt, /- 唯一一条/);
});
