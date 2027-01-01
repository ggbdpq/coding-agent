# 只给开发清单写入已核对版本的绝对路径；发行包使用随包解释器。
$ErrorActionPreference = 'Stop'
$probe = 'import sys,os; assert sys.version_info[:2]==(3,13) and sys.implementation.name=="cpython"; print(os.path.realpath(sys.executable))'
if ($env:PCODE_NSH_PYTHON) {
    $resolved = & $env:PCODE_NSH_PYTHON -I -B -S -c $probe
} elseif (Get-Command python3.13.exe -CommandType Application -ErrorAction SilentlyContinue) {
    $resolved = & python3.13.exe -I -B -S -c $probe
} else {
    $resolved = & py.exe -3.13 -I -B -S -c $probe
}
if ($LASTEXITCODE -or -not $resolved) { throw '需要 CPython 3.13 完整安装版' }
(Resolve-Path -LiteralPath $resolved).Path
