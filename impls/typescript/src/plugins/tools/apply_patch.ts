// apply_patch 工具：多文件预验后批量编辑——先对全部编辑做预验（每条 old_string 必须在其
// 文件中唯一存在），任一失败则整体不应用并逐条报告；全部通过后才写入。
// 预验失败保证零写入；通过后逐文件写入，写入阶段失败不保证回滚。
// 安全边界：逐次确认，preview 列出全部目标文件。
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { definePlugin } from '../../kernel/plugin.ts';
import { preSnapshot, recordWrite } from './filejournal.ts';
import { countMatches, readEditText } from './edit.ts';
import { resolvePath } from './pathguard.ts';

export interface PatchEdit {
  file_path: string;
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

interface PreparedEdit {
  abs: string;
  display: string;
  next: string;
}

export const applyPatchToolName = 'apply_patch';

export default definePlugin({
  name: 'apply_patch',
  kind: 'tool',
  description:
    '对多个文件一次应用多处精确替换（每个规范路径只允许一条编辑；预验失败零写入；写入失败不保证回滚）。' +
    '适合跨文件的重命名/批量调整；单文件小改动仍优先用 edit。',
  parameters: {
    type: 'object',
    properties: {
      edits: {
        type: 'array',
        description: '编辑列表，每项 {file_path, old_string, new_string, replace_all?}',
        items: {
          type: 'object',
          properties: {
            file_path: { type: 'string' },
            old_string: { type: 'string' },
            new_string: { type: 'string' },
            replace_all: { type: 'boolean' },
          },
          required: ['file_path', 'old_string', 'new_string'],
        },
      },
    },
    required: ['edits'],
  },
  needsPermission: true,
  preview: (a) => {
    const edits = Array.isArray(a.edits) ? (a.edits as PatchEdit[]) : [];
    const files = edits.map(e => typeof e?.file_path === 'string' ? e.file_path : '（无效的 file_path）');
    const rows = files.map((file, i) => `  · ${file}${edits[i]?.replace_all === true ? '（全部替换）' : ''}`);
    return `批量补丁：${edits.length} 项编辑，涉及 ${new Set(files).size} 个文件\n${rows.join('\n')}`;
  },
  async run(args) {
    const raw = Array.isArray(args.edits) ? (args.edits as unknown[]) : [];
    if (raw.length === 0) return '错误：edits 不能为空';

    // 第一阶段：全量预验（读文件 + 唯一性检查），不改任何磁盘内容
    const cache = new Map<string, string>();
    const prepared: PreparedEdit[] = [];
    let replacements = 0;
    const errors: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      const e = (raw[i] ?? {}) as Partial<PatchEdit>;
      const file = e.file_path;
      const oldString = e.old_string;
      if (typeof file !== 'string' || typeof oldString !== 'string') {
        errors.push(`#${i}：file_path 和 old_string 必须是字符串`);
        continue;
      }
      if (e.replace_all !== undefined && typeof e.replace_all !== 'boolean') {
        errors.push(`#${i}：replace_all 必须是布尔值`);
        continue;
      }
      const newString = e.new_string;
      if (typeof newString !== 'string') {
        errors.push(`#${i}：new_string 必须是字符串`);
        continue;
      }
      if (!file || !oldString) {
        errors.push(`#${i}：缺少 file_path 或 old_string`);
        continue;
      }
      const abs = resolvePath(file).abs;
      if (cache.has(abs)) {
        errors.push(`#${i}：同一文件不能包含多条编辑：${file}`);
        continue;
      }
      let original = cache.get(abs);
      if (original === undefined) {
        try {
          original = await readEditText(abs);
        } catch {
          errors.push(`#${i}：无法读取 ${file}（请检查路径、权限和 UTF-8 编码）`);
          continue;
        }
        cache.set(abs, original);
      }
      const count = e.replace_all === true ? original.split(oldString).length - 1 : countMatches(original, oldString);
      if (count === 0) {
        errors.push(`#${i}：${file} 中未找到 old_string`);
      } else if (count > 1 && e.replace_all !== true) {
        errors.push(`#${i}：${file} 中 old_string 出现 ${count} 次（需 replace_all 或更多上下文）`);
        continue;
      }
      replacements += count;
      const next = original.split(oldString).join(newString);
      prepared.push({ abs, display: file, next });
    }
    if (errors.length > 0) {
      return `错误：预验未通过，未写入任何文件。\n${errors.map((s) => `- ${s}`).join('\n')}`;
    }

    // 第二阶段：全部通过，逐文件写入（快照以预验读到的原文为准）
    for (const p of prepared) {
      await writeFile(p.abs, p.next, 'utf8');
      recordWrite(p.abs, preSnapshot(true, cache.get(p.abs) ?? null), p.next);
    }
    return `已应用补丁：${replacements} 处编辑，涉及 ${new Set(prepared.map((p) => p.display)).size} 个文件`;
  },
});
