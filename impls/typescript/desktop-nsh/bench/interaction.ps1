param([ValidateSet('old','new')][string]$UI,[ValidateSet('ts','go')][string]$Backend)
$ErrorActionPreference='Stop'
# 由 Node 用关闭的标准输入加载同一组 Win32 探针。
. "$PSScriptRoot/probe.ps1"
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class Wheel {
 [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr w,ref long pt);
 [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr w,uint m,IntPtr a,IntPtr b);
 public static bool Scroll(IntPtr w){
   long point=(330L<<32)|590L;
   if(!ClientToScreen(w,ref point))return false;
   return PostMessageW(w,522,120<<16,(int)((point&65535)|((point>>16)&0xffff0000)));
 }
}
"@
if(Get-Process -Name Tcode -ErrorAction SilentlyContinue){throw '已有工作台，不能启动补测'}
$exe=(Resolve-Path -LiteralPath "$PSScriptRoot/../.nsh/phase3/$UI/Tcode/Tcode.exe").Path
$app=Start-Process -FilePath $exe -WindowStyle Normal -PassThru
$watch=[Diagnostics.Stopwatch]::StartNew()
function Get-FrameSignal($kind) {
    $bmp=[WinProbe]::Capture($hwnd)
    try {
        if ($kind -eq 'input') {return [WinProbe]::Count($bmp,270,650,390,23,0x18181b,130)}
        # 只取正文内固定纵带，避开输入光标、时间和悬停按钮。
        $sum=0
        foreach($y in 180,227,284,345,405,461){
            $sum=$sum*31L+[WinProbe]::Count($bmp,260,$y,175,12,0x18181b,150)
        }
        return $sum
    }finally{$bmp.Dispose()}
}
try {
    [void](Get-ProbeResult @{op='own';id=$app.Id})
    do {
        Start-Sleep -Milliseconds 100
        $frame=Get-ProbeResult @{op='shot'}
    }until($frame -or $watch.Elapsed.TotalSeconds -gt 15)
    if(!$frame -or $frame.w -ne 1100 -or $frame.h -ne 780 -or $frame.dpi -ne 96){throw '窗口或 DPI 不匹配'}
    Start-Sleep -Milliseconds 1600
    $expected=if($Backend -eq 'ts'){'node'}else{'gcode'}
    $children=(Get-ProbeResult @{op='sample'}).rows
    $child=$children | Where-Object name -eq $expected
    if(!$child){throw '测试后端不匹配'}
    $xy=if($UI -eq 'old'){@{x=105;y=80}}else{@{x=210;y=177}}
    $at=$watch.Elapsed.TotalMilliseconds
    [void](Get-ProbeResult @{op='click';x=$xy.x;y=$xy.y})
    do {
        Start-Sleep -Milliseconds 80
        $dialog=foreach($id in [WinProbe]::Children(@($child.id))){
            $p=Get-Process -Id $id -ErrorAction SilentlyContinue
            if($p -and $p.ProcessName -eq 'powershell' -and $p.MainWindowHandle -ne 0 -and $p.StartTime -ge $app.StartTime){$p}
        }
    }until($dialog -or $watch.Elapsed.TotalMilliseconds-$at -gt 15000)
    $openMs=$watch.Elapsed.TotalMilliseconds-$at
    if(@($dialog).Count -ne 1 -or !$dialog.CloseMainWindow() -or !$dialog.WaitForExit(6000)){throw '未能验证目录选择器取消'}
    Start-Sleep -Milliseconds 500
    $result=@{cancelled=$true;pickerMs=$openMs;input=@();scroll=@();dpi=$frame.dpi}
    [void](Get-ProbeResult @{op='click';x=500;y=658})
    foreach($kind in 'input','scroll'){
        if($kind -eq 'scroll'){[void][WinProbe]::SendMessageW($hwnd,512,0,((330 -shl 16)+590))}
        $n=if($kind -eq 'input'){18}else{60}
        $previous=Get-FrameSignal $kind
        for($i=0;$i -lt $n;$i++){
            $at=$watch.Elapsed.TotalMilliseconds
            if($kind -eq 'input'){[void][WinProbe]::SendMessageW($hwnd,258,[int][char]'测',1)}
            elseif(![Wheel]::Scroll($hwnd)){throw '未投递滚动消息'}
            do{
                $current=Get-FrameSignal $kind
                $elapsed=$watch.Elapsed.TotalMilliseconds-$at
            }until($current -ne $previous -or $elapsed -gt 1500)
            if($current -eq $previous){throw "$kind $i 无可见变化"}
            $result[$kind]+=$elapsed
            $previous=$current
        }
    }
} finally {
    if(!$app.HasExited){[void]$app.CloseMainWindow()}
    if(!$app.WaitForExit(6000)){throw '工作台未正常退出'}
}
Start-Sleep -Milliseconds 300
$result.exit=$app.ExitCode
$result.orphans=@((Get-ProbeResult @{op='end'}).rows|Where-Object {!$_.dead}).Count
$result|ConvertTo-Json -Compress
