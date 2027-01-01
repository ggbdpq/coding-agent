"""构建桌面专用入口。只在临时目录装配源码，冻结目录不产生 bin/obj/target。"""
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

ui = Path(__file__).resolve().parent
impls = ui.parents[1]
dest = Path(sys.argv[1]).resolve()
dest.mkdir(exist_ok=True, parents=True)
system = {'win32': 'win', 'darwin': 'osx', 'linux': 'linux'}[sys.platform]
arch = {'aarch64': 'arm64', 'arm64': 'arm64', 'amd64': 'x64', 'x86_64': 'x64'}[platform.machine().lower()]
rid = system + '-' + arch
suffix = '.exe' if system == 'win' else ''
cache = ui / '.nsh' / ('cargo-' + rid)

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    rust = root / 'rust'
    shutil.copytree(impls / 'rust/src', rust / 'src')
    for name in ('Cargo.toml', 'Cargo.lock'):
        shutil.copyfile(impls / 'rust' / name, rust / name)
    shutil.copyfile(ui / 'rcode.rs', rust / 'src/main.rs')
    subprocess.run(['cargo', 'build', '--locked', '--release', '--target-dir', str(cache)], cwd=rust, check=True)
    shutil.copy2(cache / 'release' / ('rcode' + suffix), dest)

    cs = root / 'csharp'
    for directory in ('core', 'kernel', 'plugins', 'providers', 'shell'):
        shutil.copytree(impls / 'csharp' / directory, cs / directory)
    # 冻结版 ccode 在读取 usage 后仍直接索引空 choices。仅在 NSH 临时副本防越界；
    # 上游修复后原行不再匹配，不覆盖新版解析器。
    provider = cs / 'providers/OpenAi.cs'
    source = provider.read_text(encoding='utf8')
    old = 'var delta = chunk?["choices"]?[0]?["delta"];'
    if old in source:
        provider.write_text(source.replace(old,
            'if (chunk?["choices"] is not JsonArray { Count: > 0 } choices) continue;\n'
            '            var delta = choices[0]?["delta"];'), encoding='utf8')
    shutil.copyfile(impls / 'csharp/ccode.csproj', cs / 'ccode.csproj')
    shutil.copyfile(ui / 'ccode.cs', cs / 'Program.cs')
    subprocess.run(['dotnet', 'publish', 'ccode.csproj', '-c', 'Release', '-r', rid,
                    '--self-contained', 'true', '-o', str(dest / 'ccode'), '-p:DebugType=None',
                    '--disable-build-servers'], cwd=cs, check=True)

# 开发与发行使用相同相对布局。桌面壳只从自身相邻目录启动固定名称的程序。
shutil.copy2(ui / 'pcode_nsh.py', dest)
package = impls / 'python/pcode'
for src in package.rglob('*.py'):
    rel = src.relative_to(package)
    if src.is_symlink() or any(part.startswith('.') or part in ('test', 'tests') for part in rel.parts):
        continue
    out = dest / 'pcode' / rel
    out.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, out)
