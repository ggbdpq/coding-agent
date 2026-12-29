// apply_patch 原子补丁单测：全预验通过才写入；任一失败零写入并逐条报告。
import edit from '../src/plugins/tools/edit.ts';
import write from '../src/plugins/tools/write.ts';
import { resolvePath } from '../src/plugins/tools/pathguard.ts';
import type { App } from '../src/kernel/app.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import applyPatchTool from '../src/plugins/tools/apply_patch.ts';

function setup(): { dir: string; a: string; b: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'patch-'));
  const a = path.join(dir, 'a.txt');
  const b = path.join(dir, 'b.txt');
  writeFileSync(a, 'alpha\nbeta\n');
  writeFileSync(b, 'hello\n');
  return { dir, a, b };
}

test('全部预验通过：多文件一次应用', async () => {
  const { a, b } = setup();
  const result = await applyPatchTool.run({
    edits: [
      { file_path: a, old_string: 'alpha', new_string: 'ALPHA' },
      { file_path: b, old_string: 'hello', new_string: 'HELLO' },
    ],
  });
  assert.match(result, /已应用补丁：2 处编辑/);
  assert.equal(readFileSync(a, 'utf8'), 'ALPHA\nbeta\n');
  assert.equal(readFileSync(b, 'utf8'), 'HELLO\n');
});

test('任一失败：零写入并逐条报告', async () => {
  const { a, b } = setup();
  const result = await applyPatchTool.run({
    edits: [
      { file_path: a, old_string: 'alpha', new_string: 'ALPHA' },
      { file_path: b, old_string: '不存在的原文', new_string: 'X' },
    ],
  });
  assert.match(result, /预验未通过/);
  assert.match(result, /未找到 old_string/);
  assert.equal(readFileSync(a, 'utf8'), 'alpha\nbeta\n', '失败时 a 不应被改动');
  assert.equal(readFileSync(b, 'utf8'), 'hello\n');
});

test('多处出现未指定 replace_all：拒绝该条', async () => {
  const { a } = setup();
  const result = await applyPatchTool.run({
    edits: [{ file_path: a, old_string: 'a', new_string: 'A' }],
  });
  assert.match(result, /出现 3 次/);
  assert.equal(readFileSync(a, 'utf8'), 'alpha\nbeta\n');
});

test('补丁替换始终保持字面值', async () => {
  for (const new_string of ['$&', '$$', "$'", '$`', '$1']) {
    const { a } = setup();
    await applyPatchTool.run({ edits: [{ file_path: a, old_string: 'alpha', new_string }] });
    assert.equal(readFileSync(a, 'utf8'), new_string + '\nbeta\n');
  }
});

test('edit 单次替换保留美元符号', async () => {
  const { a } = setup();
  await edit.run({ file_path: a, old_string: 'alpha', new_string: '$& + $$' });
  assert.equal(readFileSync(a, 'utf8'), '$& + $$\nbeta\n');
});

test('路径边界按完整目录段判断，支持根目录白名单', () => {
  assert.equal(resolvePath('..foo').outside, false);
  assert.equal(resolvePath('../foo').outside, true);
  for (const tool of [edit, write]) {
    const app = { config: { allowWriteDirs: [path.parse(process.cwd()).root] } } as App;
    assert.equal(tool.skipPermission!({ file_path: 'foo' }, app), true);
    app.config.allowWriteDirs = ['foo'];
    assert.equal(tool.skipPermission!({ file_path: 'foobar/x' }, app), false);
  }
});

test('缺失或非法替换内容不得删除原文，显式空字符串允许删除', async () => {
  const { a } = setup();
  for (const tool of [edit, applyPatchTool]) {
    for (const new_string of [undefined, null, false, 0, [], {}]) {
      const change = { file_path: a, old_string: 'alpha', new_string };
      const result = await tool.run(tool === edit ? change : { edits: [change] });
      assert.match(result, /^错误/);
      assert.equal(readFileSync(a, 'utf8'), 'alpha\nbeta\n');
    }
  }
  assert.match(await applyPatchTool.run({ edits: [null] }), /^错误/);
  await edit.run({ file_path: a, old_string: 'alpha', new_string: '' });
  assert.equal(readFileSync(a, 'utf8'), '\nbeta\n');
});

test('重复目标的相对路径与顺序变体都拒绝整批，字符串 false 不启用全量替换', async () => {
  const { dir, a, b } = setup();
  const first = { file_path: a, old_string: 'alpha', new_string: 'A' };
  const other = { file_path: b, old_string: 'hello', new_string: 'B' };
  for (const alias of ['', './', 'folder/../', './folder/.././']) {
    const last = { file_path: dir + '/' + alias + 'a.txt', old_string: 'beta', new_string: 'C' };
    for (const edits of [[first, other, last], [last, first, other], [other, last, first]]) {
      assert.match(await applyPatchTool.run({ edits }), /同一文件/);
      assert.equal(readFileSync(a, 'utf8'), 'alpha\nbeta\n');
      assert.equal(readFileSync(b, 'utf8'), 'hello\n');
    }
  }
  assert.match(await applyPatchTool.run({ edits: [{ ...first, old_string: 'a', replace_all: 'false' }] }), /^错误/);
  assert.equal(readFileSync(a, 'utf8'), 'alpha\nbeta\n');
});
