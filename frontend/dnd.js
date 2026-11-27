// Windows 前台状态检测：全屏/专注时让她自动安静。
// 结构参考现成桌宠的 dnd.js，脚本重写为精简版。
const { spawn } = require('child_process');

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class PetDnd {
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int s);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
  [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  public static void Init() {
    try { if (SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return; } catch { }
    try { SetProcessDPIAware(); } catch { }
  }
  public static string Check() {
    Init();
    int q = 0; try { SHQueryUserNotificationState(out q); } catch { }
    IntPtr h = GetForegroundWindow(); int full = 0; uint pid = 0;
    if (h != IntPtr.Zero && h != GetShellWindow() && h != GetDesktopWindow()) {
      GetWindowThreadProcessId(h, out pid);
      RECT r; MONITORINFO mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(mi);
      if (GetWindowRect(h, out r) && GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) {
        if (r.L <= mi.rcMonitor.L && r.T <= mi.rcMonitor.T && r.R >= mi.rcMonitor.R && r.B >= mi.rcMonitor.B) full = 1;
      }
    }
    return q + " " + full + " " + pid;
  }
}
"@
while ($true) { [Console]::Out.WriteLine([PetDnd]::Check()); [Console]::Out.Flush(); Start-Sleep -Seconds 5 }
`;

class Dnd {
  constructor() {
    this.state = { quns: 0, fullscreen: false, pid: 0, ok: false, at: 0, error: '' };
    this.proc = null;
    this.stopped = false;
    this.fails = 0;
    this.restartTimer = null;
    if (process.platform === 'win32') this.start();
  }

  retry(error) {
    this.state.ok = false;
    this.state.error = String(error || '检测进程退出').slice(0, 150);
    if (this.stopped || this.restartTimer || ++this.fails > 5) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.start();
    }, Math.min(60000, 15000 * this.fails));
  }

  start() {
    if (this.stopped || this.proc) return;
    try {
      const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
      const exe = process.env.SystemRoot
        ? process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
        : 'powershell.exe';
      const proc = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      this.proc = proc;
      let buffer = '';
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (data) => {
        if (this.proc !== proc) return;
        buffer += data;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          const match = /^(\d+) ([01]) (\d+)$/.exec(line);
          if (!match) continue;
          this.state = {
            quns: Number(match[1]),
            fullscreen: match[2] === '1',
            pid: Number(match[3]),
            ok: true,
            at: Date.now(),
            error: ''
          };
          this.fails = 0;
        }
      });
      proc.stderr.on('data', (data) => {
        if (this.proc === proc) this.state.error = String(data).slice(0, 150);
      });
      const ended = (error) => {
        if (this.proc !== proc) return;
        this.proc = null;
        this.retry(error);
      };
      proc.on('error', (error) => ended(error.message));
      proc.on('exit', () => ended('前台检测进程退出'));
    } catch (error) {
      this.proc = null;
      this.retry(error.message);
    }
  }

  busy() {
    const state = this.state;
    // 照原包：前台是自己（桌宠窗口透明置顶+WebGL，常被判成 D3D 全屏）时不算，避免自己把自己藏了。
    if (!state.ok || Date.now() - state.at > 20000 || (state.pid && state.pid === process.pid)) return false;
    // quns===4 是「演示模式」——QQ/微信录屏、直播推流都会让 Windows 进入这个状态，
    // 但那不是全屏。只看真正的全屏矩形判断（fullscreen），否则一录屏桌宠就消失。
    return state.fullscreen || state.quns === 2;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.restartTimer);
    if (this.proc) {
      try { this.proc.kill(); } catch (error) {}
      this.proc = null;
    }
  }
}

module.exports = { Dnd };
