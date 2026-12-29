# 仅向本轮启动的窗口发送消息，不操作全局鼠标、键盘或剪贴板。
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing.Common
Add-Type -ReferencedAssemblies System.Drawing.Common,System.Drawing.Primitives,System.ComponentModel.Primitives,System.Private.Windows.Core,System.Private.Windows.GdiPlus -TypeDefinition @"
using System;
using System.Drawing;
using System.Runtime.InteropServices;
public static class WinProbe {
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
 struct Entry {
   public uint size,usage,id;
   public IntPtr heap;
   public uint mod,threads,parent;
   public int priority;public uint flags;
   [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)]public string file;
 }
 [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(int flags,int id);
 [DllImport("kernel32.dll")] static extern bool Process32FirstW(IntPtr h,ref Entry e);
 [DllImport("kernel32.dll")] static extern bool Process32NextW(IntPtr h,ref Entry e);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 public static int[] Children(int[] parents){
   var h=CreateToolhelp32Snapshot(2,0);
   int[] ids=new int[128];int n=0;
   try {
     Entry e=new Entry();e.size=(uint)Marshal.SizeOf(e);
     if(!Process32FirstW(h,ref e))throw new Exception("枚举进程失败");
     do {
       if(Array.IndexOf(parents,(int)e.parent)<0 || Array.IndexOf(parents,(int)e.id)>=0)continue;
       if(n==ids.Length)Array.Resize(ref ids,n*2);
       ids[n++]=(int)e.id;
     }while(Process32NextW(h,ref e));
   }finally{CloseHandle(h);}
   Array.Resize(ref ids,n);
   return ids;
 }
 [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h,out long creation,out long exit,out long kernel,out long user);
 public static double Cpu(IntPtr h){
   long c,e,k,u;
   if(!GetProcessTimes(h,out c,out e,out k,out u))throw new Exception("无法读取 CPU");
   return (k+u)/10000.0;
 }
 [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr w);
 [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr w,IntPtr dc,uint f);
 [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w,out Rectangle r);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr w,IntPtr after,int x,int y,int width,int height,uint flags);
 [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr w,uint m,IntPtr a, IntPtr b);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
 public static Bitmap Capture(IntPtr w){
   Rectangle r;
   if(w==IntPtr.Zero || !GetClientRect(w,out r) || r.Width==0)throw new Exception("窗口不可见");
   Bitmap b=new Bitmap(r.Width,r.Height);
   using(Graphics g=Graphics.FromImage(b)){
     var dc=g.GetHdc();
     bool ok=PrintWindow(w,dc,3);
     g.ReleaseHdc(dc);
     if(!ok)throw new Exception("窗口截取失败");
   }
   return b;
 }
 public static int Count(Bitmap b,int x,int y,int width,int height,int rgb,int tolerance){
   int n=0;
   for(int j=y;j<y+height;j++)for(int i=x;i<x+width;i++){
     Color c=b.GetPixel(i,j);
     if(Math.Abs(c.R-(rgb>>16))+Math.Abs(c.G-((rgb>>8)&255))+Math.Abs(c.B-(rgb&255))<=tolerance)n++;
   }
   return n;
 }
}
"@
[void][WinProbe]::SetThreadDpiAwarenessContext(-4)
$owned=@{}
function Get-ProbeResult($r) {
    if ($r.op -eq 'init') { return @{cores=[Environment]::ProcessorCount} }
    if ($r.op -eq 'own') {
        $script:root=[Diagnostics.Process]::GetProcessById($r.id)
        $script:owned=@{}
        $script:names=@{}
        $script:handles=@{}
        $script:born=@{}
        $script:owned[$root.Id]=$root
        $script:hwnd=[IntPtr]::Zero
        $script:driver=[Diagnostics.Process]::GetCurrentProcess().TotalProcessorTime.TotalMilliseconds
        return $root.Id
    }
    if ($r.op -eq 'sample' -or $r.op -eq 'end') {
        $rows=@()
        if (!$root.HasExited -and ($root.ProcessName -eq 'Tcode' -or $r.children)) {
            $parents=@($owned.Values | Where-Object {!$_.HasExited} | ForEach-Object {$_.Id})
            foreach($id in [WinProbe]::Children($parents)) {
                try {
                    $proc=[Diagnostics.Process]::GetProcessById($id)
                    if ($proc.StartTime -ge $root.StartTime -and !$owned.ContainsKey($id)) {$owned[$id]=$proc}
                } catch {}
            }
        }
        foreach($proc in $owned.Values){
            $id=$proc.Id
            if(!$handles.ContainsKey($id)){
                if($proc.HasExited){continue}
                $handles[$id]=$proc.Handle
                $names[$id]=$proc.ProcessName
                $born[$id]=$proc.StartTime.ToFileTimeUtc().ToString()
            }
            $proc.Refresh()
            $row=@{id=$id;name=$names[$id];birth=$born[$id];dead=$proc.HasExited}
            if(!$row.dead){
                $row.private=$proc.PrivateMemorySize64
                $row.working=$proc.WorkingSet64
                $row.peakWorking=$proc.PeakWorkingSet64
                $row.peakCommit=$proc.PeakPagedMemorySize64
                $row.handles=$proc.HandleCount
                $row.threads=$proc.Threads.Count
            }
            $row.cpu=[WinProbe]::Cpu($handles[$id])
            $rows+=$row
        }
        if($r.op -eq 'end'){foreach($proc in $owned.Values){$proc.Dispose()}}
        return @{rows=$rows;driverCpu=([Diagnostics.Process]::GetCurrentProcess().TotalProcessorTime.TotalMilliseconds-$driver)}
    }
    if($root.ProcessName -ne 'Tcode' -or $root.HasExited){throw '测试窗口已退出'}
    if(!$hwnd.ToInt64()){
        $root.Refresh()
        $script:hwnd=$root.MainWindowHandle
        if(!$hwnd.ToInt64()){return $null}
    }
    switch($r.op){
        'window' {
            return @{id=$root.Id;path=$root.Path;hwnd=$hwnd.ToInt64();dpi=[WinProbe]::GetDpiForWindow($hwnd)}
        }
        'park' {
            [void][WinProbe]::SendMessageW($hwnd,512,0,65537)
            return $true
        }
        'close' {return $root.CloseMainWindow()}
        'resize' {return [WinProbe]::SetWindowPos($hwnd,0,0,0,$r.w,$r.h,20)}
        'click' {
            $p=($r.y -shl 16) -bor $r.x
            foreach($msg in 512,513,514){[void][WinProbe]::SendMessageW($hwnd,$msg,[int]($msg -eq 513),$p)}
            return $true
        }
        'input' {
            foreach($ch in $r.text.ToCharArray()){[void][WinProbe]::SendMessageW($hwnd,258,[int]$ch,1)}
            return $true
        }
        'shot' {
            $b=[WinProbe]::Capture($hwnd)
            try {
                if($r.file){$b.Save($r.file,[Drawing.Imaging.ImageFormat]::Png)}
                $v=@(foreach($a in $r.boxes){[WinProbe]::Count($b,$a[0],$a[1],$a[2],$a[3],$a[4],$a[5])})
                return @{w=$b.Width;h=$b.Height;dpi=[WinProbe]::GetDpiForWindow($hwnd);counts=$v}
            } finally {$b.Dispose()}
        }
    }
    throw '不支持的操作'
}
while($null -ne ($line=[Console]::ReadLine())) {
    try { $reply=@{value=Get-ProbeResult ($line|ConvertFrom-Json)} }
    catch { $reply=@{error=$_.Exception.Message;line=$_.InvocationInfo.ScriptLineNumber} }
    [Console]::WriteLine((ConvertTo-Json -Depth 6 -Compress -InputObject $reply))
}
