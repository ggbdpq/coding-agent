param([switch]$OldUI, [switch]$Isolated)
$package = if ($OldUI) { 'phase3/old' } elseif ($Isolated) { 'studio-isolated' } else { 'studio' }
$ErrorActionPreference = 'Stop'
$archive = (Resolve-Path -LiteralPath "$PSScriptRoot/../.nsh/$package/Tcode.zip").Path
$dir = Join-Path ([IO.Path]::GetTempPath()) ("Tcode " + [char]0x6D4B + [char]0x8BD5 + " " + [guid]::NewGuid())
if (Get-Process -Name Tcode -ErrorAction SilentlyContinue | Where-Object { !$Isolated -or $_.Path -notlike '*\.nsh\phase3\*' }) { throw 'Close the existing Tcode window before this isolated test' }
$oldEnv = @{}
foreach ($name in 'PATH','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TCODE_DATA_DIR','GCODE_DATA_DIR','TCODE_KEYSTORE','GCODE_KEYSTORE') {
    $oldEnv[$name] = [Environment]::GetEnvironmentVariable($name)
}
if (!('NshTestWindow' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NshTestWindow {
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr hwnd, uint message, IntPtr key, IntPtr point);
  public static void Click(IntPtr hwnd, int x, int y) {
    double scale = GetDpiForWindow(hwnd) / 96.0;
    IntPtr point = (IntPtr)(((int)(y*scale) << 16) | (int)(x*scale));
    SendMessageW(hwnd, 0x200, IntPtr.Zero, point);
    SendMessageW(hwnd, 0x201, (IntPtr)1, point);
    SendMessageW(hwnd, 0x202, IntPtr.Zero, point);
  }
}
'@
}
function Wait-NshBackend($app, $name) {
    $deadline = (Get-Date).AddSeconds(18)
    do {
        Start-Sleep -Milliseconds 200
        $app.Refresh()
        $backend = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id) AND Name='$name'" |
            Where-Object { $_.CommandLine -match 'web --desktop' }
    } until (($backend -and $app.MainWindowHandle -ne 0) -or $app.HasExited -or (Get-Date) -gt $deadline)
    if (!$backend -or !$backend.CommandLine.Contains($dir) -or $app.MainWindowHandle -eq 0) { throw "Missing packaged $name or native window" }
    # Wait for the handshake after process creation, including a cold launch.
    Start-Sleep -Milliseconds 3500
    if (!(Get-Process -Id $backend.ProcessId -ErrorAction SilentlyContinue)) { throw "$name exited" }
    return $backend.ProcessId
}
try {
    Expand-Archive -LiteralPath $archive -DestinationPath $dir
    $exe = (Get-ChildItem -LiteralPath $dir -Recurse -Filter Tcode.exe)[0]
    $assets = Join-Path $exe.DirectoryName 'nsh/assets/backend'
    $ts = (Resolve-Path -LiteralPath "$PSScriptRoot/../..").Path
    $files = @(Get-ChildItem -File -Recurse -LiteralPath "$ts/bin","$ts/src") + @(Get-Item -LiteralPath "$ts/package.json")
    foreach ($file in $files) {
        $copy = Join-Path $assets ($file.FullName.Substring($ts.Length + 1))
        if ((Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) { throw "Package mismatch $copy" }
    }
    Write-Output "PASS $($files.Count) TypeScript asset hashes"
    $env:APPDATA = $env:LOCALAPPDATA = $env:HOME = $env:USERPROFILE = $dir
    $env:TCODE_DATA_DIR = Join-Path $dir 'ts'
    $env:GCODE_DATA_DIR = Join-Path $dir 'go'
    $env:TCODE_KEYSTORE = 'off'
    $env:GCODE_KEYSTORE = 'off'
    foreach ($iteration in 1..3) {
        $env:PATH = if ($iteration -eq 2) { "$env:SystemRoot\System32" } else { $oldEnv.PATH }
        if ($iteration -eq 2 -and (Get-Command node.exe -ErrorAction SilentlyContinue)) { throw 'Node still in PATH' }
        $app = Start-Process -FilePath $exe.FullName -WorkingDirectory $dir -PassThru -WindowStyle Normal
        try {
            $name = if ($iteration -eq 1) { 'node.exe' } else { 'gcode.exe' }
            $child = Wait-NshBackend $app $name
            if ($iteration -ne 2) {
                # Only address this process's window. Never move the user's pointer.
                if ($OldUI) {
                    $x = if ($iteration -eq 1) {389} else {310}
                    [NshTestWindow]::Click($app.MainWindowHandle,$x,28)
                } else {
                    [NshTestWindow]::Click($app.MainWindowHandle,950,28)
                    Start-Sleep -Milliseconds 350
                    $y = if ($iteration -eq 1) {103} else {70}
                    [NshTestWindow]::Click($app.MainWindowHandle,900,$y)
                }
                $next = if ($iteration -eq 1) { 'gcode.exe' } else { 'node.exe' }
                $nextChild = Wait-NshBackend $app $next
                if (Get-Process -Id $child -ErrorAction SilentlyContinue) { throw 'Old backend still running' }
                $child = $nextChild
            }
            if (!$app.CloseMainWindow()) { throw "Close request failed" }
            if (!$app.WaitForExit(6000)) { throw "Window did not close" }
            Start-Sleep -Milliseconds 300
            if (Get-Process -Id $child -ErrorAction SilentlyContinue) { throw "Backend still running" }
            Write-Output "PASS $iteration (native window, relocated $name, close)"
        } finally {
            if (!$app.HasExited) {
                [void]$app.CloseMainWindow()
                if (!$app.WaitForExit(6000)) { throw 'Window still open, preserve test directory for diagnosis' }
            }
        }
    }
} finally {
    foreach ($name in $oldEnv.Keys) { [Environment]::SetEnvironmentVariable($name,$oldEnv[$name]) }
    if ((!$app -or $app.HasExited) -and (Test-Path -LiteralPath $dir) -and (Resolve-Path -LiteralPath $dir).Path -eq $dir -and (Split-Path $dir) -eq [IO.Path]::GetTempPath().TrimEnd('\')) {
        Remove-Item -LiteralPath $dir -Force -Recurse
    }
}
