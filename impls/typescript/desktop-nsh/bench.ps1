param(
    [ValidateSet('build','pilot','full','screens','soak','stability','report','suite')][string]$Mode='pilot',
    [string]$Scenario='all',[string]$Layer='all',
    [string]$Output,[string]$OldSource,[string]$ResumeFrom
)
$ErrorActionPreference='Stop'
$root=Join-Path $PSScriptRoot '.nsh/phase3'
if (!$Output) { $Output=Join-Path $root ("$Mode-"+(Get-Date -Format 'yyyyMMdd-HHmmss')) }
$Output=[IO.Path]::GetFullPath($Output)
$previous=$env:PATH
Push-Location $PSScriptRoot
try {
    $node=Get-Command node.exe -All | Where-Object {$_.Version.Major -eq 24 -and $_.Version.Minor -ge 21} | Select-Object -First 1
    if(!$node){throw '需要 Node 24.21+ 的 24.x 版本'}
    $env:PATH="$(Split-Path $node.Source);$previous"
    if ($Mode -eq 'report') {
        node bench/report.mjs $Output
        if($LASTEXITCODE){throw '重算失败'}
        return
    }
    if ($Mode -eq 'build') {
        if($OldSource) {
            if(Test-Path -LiteralPath "$root/old-src"){throw '已有旧版快照，请保留'}
            Copy-Item -LiteralPath $OldSource -Destination "$root/old-src" -Recurse
        }
        if(!(Test-Path -LiteralPath "$root/old-src/Workbench.tsx")){throw '缺少改造前源码快照，不能以新版代替旧版'}
        ./package.ps1 -OldUI
        ./package.ps1
        return
    }
    if(Get-Process -Name Tcode -ErrorAction SilentlyContinue){throw '已有工作台在运行，保留该实例'}
    New-Item -ItemType Directory -Path $Output -ErrorAction Stop | Out-Null
    $os=Get-CimInstance Win32_OperatingSystem
    $proc=Get-CimInstance Win32_Processor
    $envInfo=[ordered]@{
        time=[DateTimeOffset]::Now; os=$os.Caption; build=$os.BuildNumber;arch=$os.OSArchitecture
        cpu=$proc.Name;logical=$proc.NumberOfLogicalProcessors;memoryKiB=$os.TotalVisibleMemorySize
        disks=@(Get-CimInstance Win32_DiskDrive|Select-Object Model,MediaType,Size)
        freeKiB=$os.FreePhysicalMemory; load=$proc.LoadPercentage;power=(powercfg /getactivescheme)
        monitors=@(Get-CimInstance Win32_VideoController|Select-Object Name,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate)
        node=(node -v); go=$(if(Get-Command go -ErrorAction SilentlyContinue){go version})
        nsh=$(if(Get-Command nsh -ErrorAction SilentlyContinue){nsh -V})
        head=(git rev-parse HEAD);branch=(git branch --show-current)
        mode=$Mode;scenario=$Scenario;layer=$Layer
    }
    $envInfo|ConvertTo-Json -Depth 5|Set-Content -LiteralPath "$Output/environment.json" -Encoding utf8
    $failed=$false
    $steps=if($Mode -eq 'suite'){'full','soak','stability'}else{$Mode}
    foreach($step in $steps){
        $dest=if($Mode -eq 'suite'){Join-Path $Output $step}else{$Output}
        if($step -eq 'soak'){
            [void][IO.Directory]::CreateDirectory($dest)
            foreach($b in 'ts','go'){
                node bench/http-soak.mjs "$root/new/Tcode" $b "$dest/soak-$b.jsonl"
                if($LASTEXITCODE){$failed=$true}
            }
        }else{
            node bench/run.mjs $dest $step $Scenario $Layer $ResumeFrom
            if($LASTEXITCODE){$failed=$true}
            node bench/report.mjs $dest
            if($LASTEXITCODE -or !(Test-Path -LiteralPath "$dest/end.json")){throw '中途停止，请核查原始记录与进程状态'}
        }
    }
    if($Mode -eq 'suite'){node bench/series.mjs $Output}
    Write-Output $Output
    if($failed){throw '含失败样本，保留数据，不通过默认项门禁'}
}finally{
    $env:PATH=$previous
    Pop-Location
}
