// /memory：跨会话长期记忆——追加到 <数据目录>/memory.md，该文件由系统提示词注入每轮对话。
// B10（P2）：查看（含来源标记）/ 手动追加（manual 标记 + 会话 id）/ forget <id>
// 删除单条 / clear 清空。删改走文件本身；forget 只删带 [m<序号>] 的条目行，
// 旧格式行（无标记）不受影响，须手工编辑。
import { existsSync, appendFileSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { definePlugin } from '../../kernel/plugin.ts';
import { c } from '../../kernel/ui.ts';
import { nextMemoryId, memoryMarker } from '../tools/memory_append.ts';
import type { SessionStore } from '../../core/session.ts';

export default definePlugin({
  name: 'memory',
  kind: 'command',
  usage: '/memory [内容 | forget <m序号> | clear]',
  summary: '查看/追加长期记忆（跨会话），forget 删除单条',
  async run(app, args) {
    const file = path.join(app.config.tcodeDir, 'memory.md');
    if (args[0] === 'clear') {
      if (existsSync(file)) unlinkSync(file);
      console.log(c.green('已清空长期记忆。'));
      return;
    }
    if (args[0] === 'forget') {
      const raw = (args[1] ?? '').trim().toLowerCase();
      const n = Number(raw.replace(/^m/, ''));
      if (!raw || !Number.isInteger(n) || n <= 0) {
        console.log(c.yellow('用法：/memory forget <m序号>（序号见 /memory 列表，如 m3）'));
        return;
      }
      if (!existsSync(file)) {
        console.log(c.yellow('长期记忆为空，没有可删除的条目。'));
        return;
      }
      const lines = readFileSync(file, 'utf8').split('\n');
      const needle = `[m${n}] `;
      const index = lines.findIndex((l) => l.startsWith(`- ${needle}`));
      if (index === -1) {
        console.log(c.yellow(`未找到条目 m${n}，用 /memory 查看现有序号。`));
        return;
      }
      const removed = lines.splice(index, 1)[0];
      writeFileSync(file, lines.join('\n'), { mode: 0o600 });
      console.log(c.green(`已删除 m${n}：`) + removed.replace(/^- /, '').slice(0, 200));
      return;
    }
    const text = args.join(' ').trim();
    if (text) {
      // 会话 id 供来源标记；测试替身可能没有 store，缺则记 '-'
      const sessionId = (app.store as SessionStore & { currentId?: string } | undefined)?.currentId ?? undefined;
      appendFileSync(
        file,
        (existsSync(file) ? '' : '# 长期记忆\n') + `- [m${nextMemoryId(file)}] ${text} ${memoryMarker('manual', sessionId)}\n`,
        { mode: 0o600 }
      );
      console.log(c.green('已追加到长期记忆（本轮对话已注入，新追加内容下轮生效）：') + text);
      return;
    }
    if (!existsSync(file)) {
      console.log('长期记忆为空。用 /memory <内容> 追加一条，跨会话生效；/memory forget <m序号> 删除单条。');
      return;
    }
    console.log(readFileSync(file, 'utf8').trimEnd());
  },
});
