"""glob 和 grep 的公共筛选器，-g 不能覆盖项目的忽略规则。"""
from __future__ import annotations

import subprocess


def _capture(args: list[str]) -> str:
    proc = subprocess.run(['rg', *args], capture_output=True,
                          creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    err = proc.stderr.decode('utf-8', errors='replace').strip()
    if proc.returncode != 0 and (proc.returncode != 1 or err):
        raise ValueError(f'rg 退出码 {proc.returncode}：{err[:500]}')
    return proc.stdout.decode('utf-8', errors='replace')


def _search(args: list[str], cap: int) -> str:
    options = args[:args.index('--')] if '--' in args else args
    if '-g' not in options:
        return _capture(args)
    g = options.index('-g')
    pattern = args[g + 1]
    if '/' not in pattern and '\\' not in pattern and not pattern.startswith('!'):
        return _capture([*args[:g], '--type-add', 'agentfilter:' + pattern, '-t', 'agentfilter', *args[g + 2:]])

    # 文件类型只认文件名。有目录的 glob 用两份清单的交集，保留 rg 的匹配语义。
    listing = args[0] == '--files'
    root = [] if listing else ['--', args[-1]]
    allowed = set(_capture(['--files', '-0', *root]).split('\0'))
    matches = _capture(['--files', '-0', '-g', pattern, *root]).split('\0')
    paths = [file for file in matches if file and file in allowed]
    if listing:
        return '\n'.join(paths)
    result = ''
    i = 0
    while i < len(paths) and len(result) <= cap:
        start, size = i, 0
        while i < len(paths) and size < 12000:
            size += len(paths[i]) + 3
            i += 1
        result += _capture(['-n', '-S', '-H', '--', args[-2], *paths[start:i]])
    return result


def run_rg(rg_args: list[str], cap: int = 8000) -> str:
    try:
        text = _search(rg_args, cap)
    except OSError as e:
        return f'错误：无法启动 rg（{e}）。本工具依赖 ripgrep，请先安装。'
    except ValueError as e:
        return f'错误：{e}'
    if len(text) > cap:
        return f'{text[:cap]}\n…（结果超长已截断）'
    return text.rstrip('\n') or '无匹配'
