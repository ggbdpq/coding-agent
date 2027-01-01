"""三端发行包共用：按白名单复制原生 CPython，不带用户包与配置。"""
from pathlib import Path
import shutil
import subprocess
import sys
import sysconfig

if sys.version_info[:2] != (3, 13) or sys.implementation.name != 'cpython':
    raise SystemExit('需要 CPython 3.13')
backend = Path(sys.argv[1]).resolve()
prefix = Path(sys.base_prefix)
dest = backend / 'python'
windows = sys.platform == 'win32'
exe = dest / ('python3.13.exe' if windows else 'bin/python3.13')


def copy(src, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, target)


def tree(src, out, extensions):
    for f in src.rglob('*'):
        path = f.relative_to(src)
        if any(p in ('__pycache__', 'site-packages', 'dist-packages', 'test', 'tests', 'ensurepip', 'idlelib')
               or p.startswith('.') for p in path.parts):
            continue
        if not f.is_symlink() and f.is_file() and f.suffix in extensions:
            copy(f, out / path)


copy(Path(sys.executable).resolve(), exe)
stdlib = Path(sysconfig.get_path('stdlib'))
lib = dest / ('Lib' if windows else 'lib/python3.13')
tree(stdlib, lib, {'.py', '.so'})
if windows:
    for name in ('python313.dll', 'python3.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'):
        if (prefix / name).is_file():
            copy(prefix / name, dest / name)
    tree(prefix / 'DLLs', dest / 'DLLs', {'.pyd', '.dll'})
else:
    for name in ('libpython3.13.dylib', 'libpython3.13.so.1.0'):
        if (prefix / 'lib' / name).is_file():
            copy(prefix / 'lib' / name, dest / 'lib' / name)
copy((prefix / 'LICENSE.txt') if windows else (stdlib / 'LICENSE.txt'), dest / 'LICENSE.txt')
# 只接受能从暂存目录解析标准库的解释器，避免误打包虚拟环境的启动器。
subprocess.run([str(exe), '-I', '-B', '-S', '-c',
    'import sys, ssl, pathlib; assert pathlib.Path(sys.prefix).resolve()==pathlib.Path(sys.argv[1])',
    str(dest)], check=True)
