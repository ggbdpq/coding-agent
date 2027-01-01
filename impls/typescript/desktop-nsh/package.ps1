param([switch]$OldUI, [switch]$Isolated)
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
$oldPath = $env:PATH
$ui = if ($OldUI) { Join-Path $PSScriptRoot '.nsh/phase3/old-src' } else { $PSScriptRoot }
$dest = if ($OldUI) { 'phase3/old' } elseif ($Isolated) { 'studio-isolated' } else { 'studio' }
$output = Join-Path $PSScriptRoot ".nsh/$dest"
$stage = Join-Path $PSScriptRoot ('.nsh/build-' + [guid]::NewGuid())
try {
    # 独立暂存目录避免把旧版资源、开发入口或测试一起打包。
    $backend = New-Item -ItemType Directory -Path "$stage/backend" -Force
    go build -C "$PSScriptRoot/../../go" -trimpath -o "$backend/gcode.exe" ./cmd/gcode
    if ($LASTEXITCODE) { throw "go build failed ($LASTEXITCODE)" }
    if (-not $OldUI) {
        $python = & "$PSScriptRoot/python313.ps1"
        & $python -I -B -S "$PSScriptRoot/build_native.py" $backend.FullName
        if ($LASTEXITCODE) { throw "Native backend build failed ($LASTEXITCODE)" }
        & $python -I -B -S "$PSScriptRoot/bundle_python.py" $backend.FullName
        if ($LASTEXITCODE) { throw "Python bundle failed ($LASTEXITCODE)" }
    }
    Copy-Item -LiteralPath ../bin,../src,../package.json -Destination $backend.FullName -Recurse
    Get-ChildItem -File -Path "$ui/*.ts","$ui/*.tsx" -Exclude Dev.tsx | Copy-Item -Destination $stage
    $manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath "$ui/nsh.json" | ConvertFrom-Json
    # 另用实例 ID 验收，避免 Windows 把启动请求转交给第三阶段压测进程。
    if ($Isolated) { $manifest.id += '.studio' }
    $manifest.capabilities.process.env = @('TCODE_DATA_DIR','TCODE_KEYSTORE','GCODE_DATA_DIR','GCODE_KEYSTORE')
    if (-not $OldUI) { $manifest.capabilities.process.env += @('PCODE_DATA_DIR','RCODE_DATA_DIR','CCODE_DATA_DIR') }
    $manifest | Add-Member -NotePropertyName assets -NotePropertyValue @('backend')
    [IO.File]::WriteAllText("$stage/nsh.json", ($manifest | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
    # TSX 使用发行版预编译运行时，避免本机 Cargo 触发整套 Rust 重编译。
    $env:PATH = ($oldPath -split ';' | Where-Object { $_ -and !(Test-Path -LiteralPath "$_/cargo.exe") }) -join ';'
    nsh package $stage --target windows --out $output
    if ($LASTEXITCODE) { throw "nsh package failed ($LASTEXITCODE)" }
    Write-Output "$output/Tcode.zip"
} finally {
    $env:PATH = $oldPath
    Pop-Location
    if ((Test-Path -LiteralPath $stage) -and (Resolve-Path -LiteralPath $stage).Path -eq [IO.Path]::GetFullPath($stage) -and
        (Split-Path $stage) -eq (Join-Path $PSScriptRoot '.nsh')) {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
