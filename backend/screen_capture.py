# Windows 原生单帧截图：复用常驻 PowerShell 进程，屏幕像素只在内存里处理，不落盘。
# 协议照原包 screen-win.ps1：每行一个 JSON 请求，返回一行 JSON。
import atexit
import base64
import json
import os
import queue
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

SCRIPT = Path(__file__).with_name('screen-win.ps1')


class ScreenCapture:
    def __init__(self) -> None:
        self.process = None
        self.lock = threading.Lock()
        self.seq = 0
        self.starting = None

    def _readline_with_timeout(self, process, timeout: float) -> str:
        """带超时的 readline。Windows 管道不支持 select，用读线程 + 队列实现（B-P2-3）。"""
        stdout = process.stdout
        result: 'queue.Queue[str]' = queue.Queue(maxsize=1)

        def reader() -> None:
            try:
                line = stdout.readline() if stdout else ''
            except Exception:
                line = ''
            try:
                result.put_nowait(line)
            except Exception:
                pass

        threading.Thread(target=reader, daemon=True).start()
        try:
            return result.get(timeout=max(0.1, timeout))
        except queue.Empty:
            raise RuntimeError('截图服务响应超时')

    def _start(self) -> None:
        if self.process and self.process.poll() is None:
            return
        system_root = os.environ.get('SystemRoot', 'C:\\Windows')
        exe = os.path.join(system_root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        self.process = subprocess.Popen(
            [exe, '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', str(SCRIPT)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding='utf-8',
            errors='replace',
            bufsize=1,
            creationflags=subprocess.CREATE_NO_WINDOW
        )
        # B-P2-3: 启动握手同样加超时，避免 PS 假死时永久阻塞
        line = self._readline_with_timeout(self.process, 10)
        if not line:
            raise RuntimeError('截图服务启动失败')
        info = json.loads(line)
        if not info.get('ready'):
            raise RuntimeError('截图服务初始化失败：' + str(info.get('error')))

    def capture(self, rect: dict[str, int], max_side: int = 1280) -> dict[str, Any]:
        with self.lock:
            try:
                self._start()
                self.seq += 1
                request = {
                    'id': self.seq,
                    'op': 'capture',
                    'rect': {
                        'x': int(rect['x']),
                        'y': int(rect['y']),
                        'width': int(rect['width']),
                        'height': int(rect['height'])
                    },
                    'maxSide': max_side
                }
                self.process.stdin.write(json.dumps(request, ensure_ascii=False) + '\n')
                self.process.stdin.flush()

                deadline = time.monotonic() + 20  # B-P2-3: 整体 wall-clock 上限
                while True:
                    line = self._readline_with_timeout(self.process, deadline - time.monotonic())
                    if not line:
                        raise RuntimeError('截图服务没有响应')
                    data = json.loads(line)
                    if data.get('id') != self.seq:
                        continue
                    if data.get('error'):
                        raise RuntimeError(data['error'])
                    return {
                        'b64': data['b64'],
                        'mime': 'image/jpeg',
                        'timings': data.get('timings', {})
                    }
            except Exception:
                self.stop()
                raise

    def stop(self) -> None:
        process = self.process
        self.process = None
        if process:
            try:
                if process.stdin:
                    process.stdin.close()
            except Exception:
                pass
            try:
                process.terminate()
                try: process.wait(timeout=2)
                except Exception:
                    try: process.kill()
                    except Exception: pass
            except Exception:
                pass


capture_service = ScreenCapture()


def _shutdown_capture() -> None:
    # 退出时关掉常驻 PowerShell 截图进程，避免打包版退出后残留
    try:
        capture_service.stop()
    except Exception:
        pass


atexit.register(_shutdown_capture)
