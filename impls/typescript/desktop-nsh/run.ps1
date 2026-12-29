$ErrorActionPreference = 'Stop'
$oldCli = $env:TCODE_NSH_CLI
$oldGo = $env:GCODE_NSH_CLI
$oldNode = $env:TCODE_NSH_NODE
$stage = Join-Path $PSScriptRoot ('.nsh/dev-' + [guid]::NewGuid())
try {
    $env:TCODE_NSH_CLI = (Resolve-Path -LiteralPath "$PSScriptRoot/../bin/tcode.js").Path
    $dev = New-Item -ItemType Directory -Path $stage -Force
    $env:GCODE_NSH_CLI = Join-Path $dev.FullName 'gcode.exe'
    go build -C "$PSScriptRoot/../../go" -o $env:GCODE_NSH_CLI ./cmd/gcode
    if ($LASTEXITCODE) { throw "go build failed ($LASTEXITCODE)" }
    # 开发宿主不支持 asset:/，为本次构建的绝对路径生成精确授权。
    Get-ChildItem -LiteralPath $PSScriptRoot -File | Where-Object { $_.Extension -in '.ts','.tsx' } | Copy-Item -Destination $stage
    $manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath "$PSScriptRoot/nsh.json" | ConvertFrom-Json
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $env:TCODE_NSH_NODE = if ($node) { $node.Source } else { 'node.exe' }
    $manifest.capabilities.process.execute = @($env:TCODE_NSH_NODE,$env:GCODE_NSH_CLI)
    [IO.File]::WriteAllText("$stage/nsh.json", ($manifest | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
    nsh run "$stage/Dev.tsx" --target windows --release
    exit $LASTEXITCODE
} finally {
    $env:TCODE_NSH_CLI = $oldCli
    $env:GCODE_NSH_CLI = $oldGo
    $env:TCODE_NSH_NODE = $oldNode
    if ((Test-Path -LiteralPath $stage) -and (Resolve-Path -LiteralPath $stage).Path -eq [IO.Path]::GetFullPath($stage) -and
        (Split-Path $stage) -eq (Join-Path $PSScriptRoot '.nsh')) {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
