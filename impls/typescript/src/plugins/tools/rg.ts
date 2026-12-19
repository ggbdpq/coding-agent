// rg 是 glob 和 grep 共用的文件筛选器。-g 会覆盖 .gitignore，不能直接拿来搜正文。
import { spawn } from 'node:child_process';

async function capture(args: string[], cap: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('rg', args, { cwd: process.cwd(), windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', data => {
      if (out.length <= cap) out += data;
    });
    child.stderr.setEncoding('utf8').on('data', data => { err += data; });
    child.on('error', e => reject(new Error('无法启动 rg（' + e.message + '）。本工具依赖 ripgrep，请先安装。')));
    child.on('close', code => {
      if (code === 0 || (code === 1 && !err.trim())) resolve(out);
      else reject(new Error('rg 退出码 ' + code + '：' + err.trim().slice(0, 500)));
    });
  });
}

export async function runRg(args: string[], cap = 8000): Promise<string> {
  const finish = (out: string) => out.length > cap ? out.slice(0, cap) + '\n…（结果超长已截断）' : out.trimEnd() || '无匹配';
  try {
    const options = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
    const g = options.indexOf('-g');
    if (g < 0) return finish(await capture(args, cap));
    const pattern = args[g + 1];
    // 文件类型匹配只认文件名。带目录的 glob 需保留 rg 的路径语义。
    if (!pattern.includes('/') && !pattern.includes('\\') && !pattern.startsWith('!')) {
      const typed = [...args.slice(0, g), '--type-add', 'agentfilter:' + pattern, '-t', 'agentfilter', ...args.slice(g + 2)];
      return finish(await capture(typed, cap));
    }
    const list = args[0] === '--files';
    const root = list ? [] : ['--', args.at(-1)!];
    const files = async (filter: string[]) =>
      (await capture(['--files', '-0', ...filter, ...root], Infinity)).split('\0').filter(Boolean);
    const allowed = new Set(await files([]));
    const paths = (await files(['-g', pattern])).filter(file => allowed.has(file));
    if (list) return finish(paths.join('\n'));
    // Windows 命令行有长度上限。只把交集内的路径交给正文搜索。
    let out = '';
    for (let i = 0; i < paths.length && out.length <= cap;) {
      const batch: string[] = [];
      let size = 0;
      while (i < paths.length && size < 12000) {
        size += paths[i].length + 3;
        batch.push(paths[i++]);
      }
      out += await capture(['-n', '-S', '-H', '--', args.at(-2)!, ...batch], cap - out.length);
    }
    return finish(out);
  } catch (error) {
    return '错误：' + (error as Error).message;
  }
}
