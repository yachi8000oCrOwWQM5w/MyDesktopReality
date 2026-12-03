# 只读探针：当前前台窗口标题 + 进程名。不截图、不写盘。
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$title = ''
$proc = ''
try {
    # 优先用 user32 拿真正的前台窗口（更准）
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class ObsWin {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
'@
    $h = [ObsWin]::GetForegroundWindow()
    $sb = New-Object System.Text.StringBuilder 512
    [void][ObsWin]::GetWindowTextW($h, $sb, $sb.Capacity)
    $title = [string]$sb.ToString()
    [uint32]$pid = 0
    [void][ObsWin]::GetWindowThreadProcessId($h, [ref]$pid)
    if ($pid -gt 0) { $proc = [string](Get-Process -Id $pid -ErrorAction SilentlyContinue).ProcessName }
} catch { }
# process 没拿到时按标题反查（前台窗口属于系统宿主时 pid 查不到进程名）
if (-not [string]::IsNullOrWhiteSpace($title) -and [string]::IsNullOrWhiteSpace($proc)) {
    try {
        $p = Get-Process | Where-Object { $_.MainWindowTitle -eq $title } | Select-Object -First 1
        if ($p) { $proc = [string]$p.ProcessName }
    } catch { }
}
# 回退：Add-Type 失败时用 Get-Process 的可见窗口（EncodedCommand 环境下 Add-Type 有时不可用）
if ([string]::IsNullOrWhiteSpace($title)) {
    try {
        $p = Get-Process | Where-Object {
            $_.MainWindowHandle -ne 0 -and -not [string]::IsNullOrWhiteSpace($_.MainWindowTitle)
        } | Select-Object -First 1
        if ($p) { $title = [string]$p.MainWindowTitle; $proc = [string]$p.ProcessName }
    } catch { }
}
[Console]::Out.WriteLine('{"title":' + (ConvertTo-Json ([string]$title) -Compress) + ',"process":' + (ConvertTo-Json ([string]$proc) -Compress) + '}')
