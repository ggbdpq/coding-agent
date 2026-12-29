param([string]$Prototype="$HOME\Downloads\tcode-studio-preview.html", [switch]$Build)
$ErrorActionPreference='Stop'
$prev=@{}
foreach($k in 'PATH','GCODE_EXE','NSH_TSC','GIT_CEILING_DIRECTORIES','TCODE_BENCH_DIR'){$prev[$k]=[Environment]::GetEnvironmentVariable($k)}
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $node=Get-Command node.exe -All | Where-Object {$_.Version.Major -eq 24 -and $_.Version.Minor -ge 21} | Select-Object -First 1
    if(!$node){throw '需要 Node 24.21+ 的 24.x 版本'}
    $env:PATH="$(Split-Path $node.Source);$env:PATH"
    $cli=Join-Path $env:TEMP 'tcode-nsh-0111\cli\nsh\bin'
    if(Test-Path -LiteralPath "$cli/nsh.exe"){$env:PATH="$cli;$env:PATH"}
    $tsc='../node_modules/.pnpm/@typescript+typescript-win32-x64@7.0.2/node_modules/@typescript/typescript-win32-x64/lib/tsc.exe'
    if(!$env:NSH_TSC -and (Test-Path -LiteralPath $tsc)){$env:NSH_TSC=(Resolve-Path -LiteralPath $tsc).Path}
    $env:GIT_CEILING_DIRECTORIES=$env:TEMP
    if(!(Test-Path -LiteralPath $Prototype)){throw "未验证，缺少原型 $Prototype"}
    if(Get-Process -Name Tcode -ErrorAction SilentlyContinue | Where-Object { $_.Path -notlike '*\.nsh\phase3\*' }){ throw '请先关闭已打开的独立验收实例' }
    if(!('StudioDpi' -as [type])){
        Add-Type 'using System.Runtime.InteropServices; public class StudioDpi { [DllImport("user32.dll")] public static extern uint GetDpiForSystem(); [DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr x); }'
    }
    $old=[StudioDpi]::SetThreadDpiAwarenessContext(-4)
    try { $dpi=[StudioDpi]::GetDpiForSystem() } finally { [void][StudioDpi]::SetThreadDpiAwarenessContext($old) }
    $out=".nsh/visual/$(Get-Date -Format 'yyyyMMdd-HHmmss-fff')"
    New-Item -ItemType Directory -Path $out | Out-Null
    function Wait-VisualWindow {
        while ($true) {
            $other=Get-Process -Name Tcode -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*\.nsh\phase3\*' } | Select-Object -First 1
            if(!$other){return}
            $log='.nsh/phase3/resumed/full/rounds.jsonl'
            if(!(Test-Path -LiteralPath $log) -or (Get-Content -LiteralPath $log -Encoding UTF8 -Tail 1 | ConvertFrom-Json).scenario -ne 'idle') { throw '第三阶段压测不在空闲采样期，本轮未验证' }
            $seconds=((Get-Date)-$other.StartTime).TotalSeconds
            if($seconds -ge 4 -and $seconds -lt 14){return}
            Start-Sleep -Seconds 2
        }
    }
    if($Build) {
        Wait-VisualWindow
        .\package.ps1 -Isolated
    }
    # 避免打包失败后，目录残留的新散件与旧 ZIP 混用。
    $release=(Resolve-Path -LiteralPath .nsh/studio-isolated).Path
    $zip=[IO.Compression.ZipFile]::OpenRead("$release/Tcode.zip")
    try {
        foreach($entry in $zip.Entries){
            if(!$entry.Name){continue}
            $stream=$entry.Open()
            try {
                $file=Join-Path $release $entry.FullName
                if((Get-FileHash -InputStream $stream).Hash -ne (Get-FileHash -LiteralPath $file).Hash){throw "ZIP 内容不匹配 $entry"}
            } finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }
    $env:TCODE_BENCH_DIR=(Resolve-Path -LiteralPath .nsh/studio-isolated/Tcode).Path
    $env:GCODE_EXE=Join-Path $env:TCODE_BENCH_DIR 'nsh/assets/backend/gcode.exe'
    $failed=$false
    foreach($round in 1,2) {
        Wait-VisualWindow
        node test/visual/run.mjs $Prototype $dpi $out $round 2>&1 | Tee-Object -FilePath "$out/round-$round.log"
        if($LASTEXITCODE){$failed=$true}
    }
    Write-Output "验收结果 $((Resolve-Path -LiteralPath $out).Path)"
    if($dpi -ne 120){Write-Warning 'Windows 125% 未完成验证，未修改系统显示设置。';$failed=$true}
    if($failed){throw '未通过完整验收，详见每轮 report.md 和 JSON'}
} finally {
    Pop-Location
    foreach($k in $prev.Keys){[Environment]::SetEnvironmentVariable($k,$prev[$k])}
}
