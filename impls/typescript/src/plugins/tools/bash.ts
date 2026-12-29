// bash 工具：子进程执行命令，输出封顶、超时强杀。
// win32 优先用 Git Bash（模型常发 unix 命令），只认显式路径，避免误中 System32 的 WSL bash；
// 都没有就退回 cmd。安全边界：执行前经权限确认，确认界面展示完整命令。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { baseCwd } from './pathguard.ts';
import { existsSync } from 'node:fs';
import { definePlugin } from '../../kernel/plugin.ts';

const MAX_OUTPUT = 64 * 1024;
const DEFAULT_TIMEOUT_SEC = 120;
const MAX_TIMEOUT_SEC = 600;

// 首词属于这些解释器/包装器 → 命令内容不可由首词代表，不给 scoped（WP4 表格 / 05-风险 R3）
const UNSCOPED_FIRST_WORDS = new Set([
  'bash', 'sh', 'zsh', 'fish', 'env', 'xargs', 'sudo', 'eval', 'exec', 'nohup', 'time',
  'cmd', 'powershell', 'pwsh', 'wsl', 'dash', 'source', '.', 'command',
]);

interface ShellCmd {
  file: string;
  args: string[];
}

const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');

function resolveShell(): ShellCmd {
  if (process.platform === 'win32') {
    const candidates = [process.env.TCODE_BASH, 'C:\\Program Files\\Git\\bin\\bash.exe'].filter(
      Boolean
    ) as string[];
    for (const b of candidates) {
      if (path.isAbsolute(b) && existsSync(b)) return { file: b, args: ['-c'] };
    }
    return { file: process.env.COMSPEC ?? 'cmd.exe', args: ['/d', '/s', '/c'] };
  }
  return { file: '/bin/bash', args: ['-c'] };
}

export default definePlugin({
  name: 'bash',
  kind: 'tool',
  description:
    '在当前目录执行 shell 命令并返回退出码与输出。用于跑测试、构建、git 等验证操作；输出超长会被截断。',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的命令' },
      timeout_sec: {
        type: 'number',
        description: `超时秒数，默认 ${DEFAULT_TIMEOUT_SEC}，上限 ${MAX_TIMEOUT_SEC}`,
      },
    },
    required: ['command'],
  },
  needsPermission: true,
  preview: (a) => `执行命令（cwd=${baseCwd()}）\n$ ${String(a.command ?? '')}`,
  // scoped 授权键（WP4）：`bash:<首词>`；首词是解释器/包装器，或命令含复合结构
  // （; && || | $( 反引号 > < 换行）时返回 undefined = 不可 scoped，防"本会话允许 npm"被夹带（05 R3）
  grantKey(a) {
    const command = String(a.command ?? '');
    const first = command.trim().split(/\s+/)[0] ?? '';
    if (!first || UNSCOPED_FIRST_WORDS.has(first.toLowerCase().replace(/\.exe$/, ''))) return undefined;
    if (process.platform === 'win32' && (/['"\\/:=*?]/.test(first) || /[%^!()]/.test(command))) return undefined;
    if (/[;|`><&\r\n]|\$\(/.test(command)) return undefined;
    return `bash:${first}`;
  },
  async run(args, signal) {
    if (signal?.aborted) return 'exit=aborted（用户中止）';
    const command = String(args.command ?? '');
    if (!command.trim()) return '错误：缺少 command';
    const timeoutSec = Math.max(
      1,
      Math.min(Number(args.timeout_sec ?? DEFAULT_TIMEOUT_SEC), MAX_TIMEOUT_SEC)
    );
    const { file, args: shellArgs } = resolveShell();

    return await new Promise<string>((resolve) => {
      const child = spawn(file, [...shellArgs, command], {
        cwd: baseCwd(),
        windowsHide: true,
        // 独立进程组，超时才能连同后台孙进程一起杀；否则孙进程占着管道，close 迟迟不来
        detached: process.platform !== 'win32',
      });
      let out = '';
      let err = '';
      let killed = false; // 超时终止
      let aborted = false; // 用户中止终止
      const terminate = () => {
        if (!child.pid) return;
        if (process.platform === 'win32') {
          if (child.exitCode !== null || child.signalCode !== null) return;
          const stop = spawn(path.join(system32, 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'],
            { windowsHide: true, stdio: 'ignore' });
          stop.on('error', () => child.kill('SIGKILL'));
          stop.on('exit', code => { if (code) child.kill('SIGKILL'); });
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }
      };
      const timer = setTimeout(() => {
        killed = true;
        terminate();
      }, timeoutSec * 1000);
      const abortKill = () => {
        clearTimeout(timer);
        aborted = true;
        terminate();
      };
      signal?.addEventListener('abort', abortKill, { once: true });

      child.stdout.on('data', (d: Buffer) => {
        if (out.length < MAX_OUTPUT) out += d.toString();
      });
      child.stderr.on('data', (d: Buffer) => {
        if (err.length < MAX_OUTPUT) err += d.toString();
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve(`错误：无法启动 shell（${e.message}）`);
      });
      child.on('close', (code, exitSignal) => {
        signal?.removeEventListener('abort', abortKill);
        clearTimeout(timer);
        const cap = (s: string) =>
          s.length >= MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n…（输出超长已截断）` : s;
        const exitText = aborted
          ? 'aborted（用户中止）'
          : killed
            ? `timeout（${timeoutSec}s 超时强制终止）`
            : (code ?? `signal:${exitSignal}`);
        const parts = [`exit=${exitText}`];
        if (out.trim()) parts.push(`--- stdout ---\n${cap(out).trimEnd()}`);
        if (err.trim()) parts.push(`--- stderr ---\n${cap(err).trimEnd()}`);
        resolve(parts.join('\n'));
      });
    });
  },
});