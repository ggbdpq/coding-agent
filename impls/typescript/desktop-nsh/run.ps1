param([switch]$Test, [ValidateRange(1,65535)][int]$DialoguePort, [string]$Model)
if ($DialoguePort) {
    if (!$Test -or !$Model) { throw '模型验收需指定 -Test -DialoguePort <端口> -Model <模型名>' }
}
$ErrorActionPreference = 'Stop'
$oldPython = $env:PCODE_NSH_PYTHON
$oldEntry = $env:PCODE_NSH_CLI
$oldData = @($env:TCODE_DATA_DIR,$env:GCODE_DATA_DIR,$env:PCODE_DATA_DIR,$env:RCODE_DATA_DIR,$env:CCODE_DATA_DIR)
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
    $env:PCODE_NSH_PYTHON = & "$PSScriptRoot/python313.ps1"
    & $env:PCODE_NSH_PYTHON -I -B -S "$PSScriptRoot/build_native.py" $dev.FullName
    if ($LASTEXITCODE) { throw "Native backend build failed ($LASTEXITCODE)" }
    $env:PCODE_NSH_CLI = Join-Path $stage 'pcode_nsh.py'
    $manifest.capabilities.process.env += @('PCODE_NSH_PYTHON','PCODE_NSH_CLI','PCODE_DATA_DIR','RCODE_DATA_DIR','CCODE_DATA_DIR')
    $manifest.capabilities.process.execute = @($env:TCODE_NSH_NODE,$env:GCODE_NSH_CLI,$env:PCODE_NSH_PYTHON,(Join-Path $stage 'rcode.exe'),(Join-Path $stage 'ccode/ccode.exe'))
    if ($Test) {
        $manifest.id += '.test'
        $manifest | Add-Member -NotePropertyName entry -NotePropertyValue 'Dev.tsx'
        $env:TCODE_DATA_DIR = Join-Path $stage 'ts-data'
        $env:GCODE_DATA_DIR = Join-Path $stage 'go-data'
        $env:PCODE_DATA_DIR = Join-Path $stage 'py-data'
        $env:RCODE_DATA_DIR = Join-Path $stage 'rs-data'
        $env:CCODE_DATA_DIR = Join-Path $stage 'cs-data'
        $workspace = (Resolve-Path -LiteralPath "$PSScriptRoot/..").Path
        foreach ($data in @($env:TCODE_DATA_DIR,$env:GCODE_DATA_DIR,$env:PCODE_DATA_DIR,$env:RCODE_DATA_DIR,$env:CCODE_DATA_DIR)) {
            $null = New-Item -ItemType Directory -Path $data
            $path = if ($data -eq $env:PCODE_DATA_DIR) { (Resolve-Path -LiteralPath "$PSScriptRoot/../../python").Path } else { $workspace }
            [IO.File]::WriteAllText("$data/config.json", (@{workspace=$path} | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
        }
        Copy-Item -LiteralPath "$PSScriptRoot/test/unix.template" -Destination "$stage/Live.test.tsx"
    }
    [IO.File]::WriteAllText("$stage/nsh.json", ($manifest | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
    if ($Test) {
        Push-Location $stage
        try {
            $out = New-Item -ItemType Directory -Force -Path "$PSScriptRoot/.nsh/windows"
            if ($DialoguePort) {
                & $env:TCODE_NSH_NODE "$PSScriptRoot/test/dialogue.mjs" windows $DialoguePort $Model $out.FullName
            } else {
                nsh test Live.test.tsx --target windows --verbose
            }
            if ($LASTEXITCODE) { throw "nsh test failed ($LASTEXITCODE)" }
            if (!$DialoguePort) { Copy-Item -Path "$stage/*.png" -Destination $out.FullName }
        } finally { Pop-Location }
    } else {
        nsh run "$stage/Dev.tsx" --target windows --release
    }
    exit $LASTEXITCODE
} finally {
    $env:PCODE_NSH_PYTHON = $oldPython
    $env:PCODE_NSH_CLI = $oldEntry
    $env:TCODE_DATA_DIR,$env:GCODE_DATA_DIR,$env:PCODE_DATA_DIR,$env:RCODE_DATA_DIR,$env:CCODE_DATA_DIR = $oldData
    $env:TCODE_NSH_CLI = $oldCli
    $env:GCODE_NSH_CLI = $oldGo
    $env:TCODE_NSH_NODE = $oldNode
    if ((Test-Path -LiteralPath $stage) -and (Resolve-Path -LiteralPath $stage).Path -eq [IO.Path]::GetFullPath($stage) -and
        (Split-Path $stage) -eq (Join-Path $PSScriptRoot '.nsh')) {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
