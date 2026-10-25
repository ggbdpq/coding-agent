// memory_append：长期记忆的受控沉淀路径——只追加到 <数据目录>/memory.md，
// 不覆盖/删除既有内容；写入走逐次审批。memory.md 由系统提示词注入每轮对话。
// B10（P2）：每条记忆附来源标记 `[tool|<ISO 时间>|-]`（写入方式|时间|会话 id；
// 工具层拿不到会话 id 记 '-'，斜杠命令路径由 app.store 补齐），条目格式
// `- [m<序号>] <内容> <标记>`；删除走 /memory forget（commands/memory.ts）。
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { definePlugin } from '../../kernel/plugin.ts';
import { resolveTcodeDir } from '../../kernel/config.ts';

/** 下一序号：已有序目的最大 m 序号 +1，无序目（含旧格式文件）从 1 起 */
export function nextMemoryId(file: string): number {
  if (!existsSync(file)) return 1;
  let max = 0;
  for (const m of readFileSync(file, 'utf8').matchAll(/\[m(\d+)\]/g)) {
    const n = Number(m[1]);
    if (n > max) max = n;
  }
  return max + 1;
}

/** 来源标记（B10 口径）：[写入方式|ISO 时间|会话 id（缺则 -）] */
export function memoryMarker(source: 'tool' | 'manual', sessionId?: string): string {
  return `[${source}|${new Date().toISOString()}|${sessionId ?? '-'}]`;
}

export default definePlugin({
  name: 'memory_append',
  kind: 'tool',
  description: '把值得跨会话记住的信息（用户偏好、项目约定、重要结论）追加到长期记忆。只追加，不能修改或删除既有条目。',
  parameters: {
    type: 'object',
    properties: {
      content: { type: 'string', description: '要记住的一 条信息（不超过 500 字符）' },
    },
    required: ['content'],
  },
  needsPermission: true,
  preview: (args) => `追加到长期记忆：${String(args?.content ?? '').slice(0, 300)}`,
  async run(args) {
    const text = String(args?.content ?? '').trim();
    if (!text) return '错误：content 不能为空';
    if (text.length > 500) return '错误：单条记忆不超过 500 字符';
    const file = path.join(resolveTcodeDir(), 'memory.md');
    if (!existsSync(file)) {
      appendFileSync(file, '# 长期记忆\n', { mode: 0o600 });
    }
    const line = `- [m${nextMemoryId(file)}] ${text} ${memoryMarker('tool')}\n`;
    appendFileSync(file, line, { mode: 0o600 });
    return `已记录到长期记忆（下轮对话注入）：${text}`;
  },
});
