# 轻量屏幕感知：前台窗口活动记录 + 简报 + 关键事件检测。
# 借鉴 Agentic Complex 的 observation/，但砍掉时间线/AFK/空间几何那 8000 行——
# 我们只做"她知道你在干嘛"这一件事。
#
# 设计原则（对齐对方 privacy.py）：
# - 默认关闭：不显式开启就不采集
# - fail closed：配置读不到/进程启动失败就全关
# - 只存窗口标题与进程名，不截图、不落盘图片
# - 敏感窗口（密码管理/银行/私密聊天）按关键词跳过
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from paths import DATA_DIR

SCRIPT = Path(__file__).with_name('observation.ps1')
DB_PATH = DATA_DIR / 'observation.db'
STATE_PATH = DATA_DIR / 'observation_state.json'

# 敏感窗口关键词：命中就不记录（对方用黑名单 + 仅允许名单，我们取简化的黑名单）
SENSITIVE = ('密码', 'password', 'vault', '1password', 'bitwarden', '银行', 'bank',
             '支付', 'payment', 'alipay', 'wechat pay', '隐私', 'private', 'incognito')
# 关键事件关键词：命中就生成一个待触发的观察事件
SIGNALS = (
    ('error', ('error', 'exception', 'failed', '报错', '异常', '失败')),
    ('waiting', ('waiting', 'approval', 'pending', '等待', '审批', '确认')),
    ('building', ('building', 'compiling', 'building project', '编译', '构建')),
)


def _connect() -> Any:
    import sqlite3
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    conn.execute('''CREATE TABLE IF NOT EXISTS activity (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL, app TEXT NOT NULL, title TEXT NOT NULL,
        kind TEXT DEFAULT ''
    )''')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_activity_at ON activity(at DESC)')
    return conn


def load_config() -> dict[str, Any]:
    """从主 config.json 读观察配置。读不到返回全关（fail closed）。"""
    try:
        cfg_path = DATA_DIR.parent / 'config.json'
        cfg = json.loads(cfg_path.read_text(encoding='utf-8'))
        obs = cfg.get('observation') or {}
        return {
            'enabled': obs.get('enabled') is True,
            'interval_s': max(30, min(600, int(obs.get('interval_s', 60) or 60))),
            'retention_h': max(1, min(168, int(obs.get('retention_h', 48) or 48))),
        }
    except Exception:
        return {'enabled': False, 'interval_s': 60, 'retention_h': 48}


class ObservationService:
    def __init__(self) -> None:
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._proc: subprocess.Popen | None = None
        self._lock = threading.Lock()

    def _probe(self) -> dict[str, str]:
        """调 PowerShell 探针拿前台窗口。失败返回空（fail closed）。
        60 秒一次，每次起一个短命进程即可——不常驻，避免策略/管道状态的坑。"""
        try:
            import base64
            flags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
            script = SCRIPT.read_text(encoding='utf-8-sig')
            encoded = base64.b64encode(script.encode('utf-16le')).decode('ascii')
            out = subprocess.run(
                ['powershell', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
                capture_output=True, timeout=15, creationflags=flags
            )
            # PowerShell 在中文 Windows 上可能按 GBK 输出，UTF-8 会解码失败；
            # 先试 utf-8，失败回退 cp936，再不行就带 replace 容错。
            raw = out.stdout or b''
            text = ''
            for enc in ('utf-8', 'cp936'):
                try:
                    text = raw.decode(enc)
                    break
                except UnicodeDecodeError:
                    continue
            if not text:
                text = raw.decode('utf-8', errors='replace')
            line = text.strip().splitlines()
            if not line:
                raise RuntimeError('empty probe')
            data = json.loads(line[0])
            return {'title': str(data.get('title') or '')[:200], 'process': str(data.get('process') or '')[:80]}
        except Exception:
            return {'title': '', 'process': ''}

    def _classify(self, title: str) -> str:
        low = title.lower()
        if any(k in low for k in SENSITIVE):
            return 'sensitive'
        for kind, words in SIGNALS:
            if any(w in low for w in words):
                return kind
        return 'normal'

    def _record(self, info: dict[str, str]) -> None:
        title = info.get('title') or ''
        app = info.get('process') or ''
        # 标题是主信号；process 有时拿不到（前台窗口属于系统宿主），不因此丢弃整条
        if not title:
            return
        if not app:
            app = '(未知)'
        kind = self._classify(title)
        if kind == 'sensitive':
            return
        now = datetime.now().isoformat(timespec='seconds')
        try:
            with _connect() as conn:
                # 同一窗口同一分钟只记一次，省空间
                last = conn.execute(
                    'SELECT title FROM activity ORDER BY id DESC LIMIT 1'
                ).fetchone()
                if not last or last['title'] != title:
                    conn.execute(
                        'INSERT INTO activity (at, app, title, kind) VALUES (?,?,?,?)',
                        (now, app, title, kind)
                    )
                    conn.commit()
        except Exception:
            pass

    def _prune(self, retention_h: int) -> None:
        cutoff = datetime.fromtimestamp(time.time() - retention_h * 3600).isoformat(timespec='seconds')
        try:
            with _connect() as conn:
                conn.execute('DELETE FROM activity WHERE at < ?', (cutoff,))
                conn.commit()
        except Exception:
            pass

    def _loop(self) -> None:
        cfg = load_config()
        interval = cfg['interval_s']
        while not self._stop.is_set():
            # 每轮重新读配置：用户关掉后立刻停，不用重启
            cfg = load_config()
            if not cfg['enabled']:
                self._stop.wait(10)
                continue
            info = self._probe()
            self._record(info)
            self._prune(cfg['retention_h'])
            self._stop.wait(interval)

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, daemon=True, name='pet-observation')
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._proc:
            try: self._proc.kill()
            except Exception: pass
            self._proc = None


observation_service = ObservationService()


def recent(hours: int = 2, limit: int = 30) -> list[dict[str, Any]]:
    cutoff = datetime.fromtimestamp(time.time() - hours * 3600).isoformat(timespec='seconds')
    try:
        with _connect() as conn:
            rows = conn.execute(
                'SELECT at, app, title, kind FROM activity WHERE at >= ? ORDER BY at DESC LIMIT ?',
                (cutoff, limit)
            ).fetchall()
        return [dict(r) for r in rows]
    except Exception:
        return []


def brief(hours: int = 2) -> dict[str, Any]:
    """生成简报数据：这段时间用了哪些 app、有哪些关键信号。"""
    items = recent(hours, 200)
    apps: dict[str, int] = {}
    signals: list[dict[str, str]] = []
    for it in items:
        apps[it['app']] = apps.get(it['app'], 0) + 1
        if it['kind'] in ('error', 'waiting', 'building'):
            signals.append({'at': it['at'], 'kind': it['kind'], 'title': it['title']})
    top = sorted(apps.items(), key=lambda x: -x[1])[:6]
    return {
        'hours': hours,
        'records': len(items),
        'apps': [{'app': a, 'count': n} for a, n in top],
        'signals': signals[:10]
    }


_last_signal_at = 0.0


def search(query: str, limit: int = 5, hours: int = 24) -> list[dict[str, Any]]:
    """按查询词检索观察记录，供对话召回用。
    中文没有空格分词，用 2 字片段 + 整词匹配；匹配不到就返回空，不硬塞。"""
    import re
    q = str(query or '').strip().lower()
    if not q:
        return []
    # 中文按 2 字片段切，英文按整词
    tokens = set()
    for run in re.findall(r'[\u4e00-\u9fff]+|[a-z0-9_]+', q):
        if '\u4e00' <= run[0] <= '\u9fff':
            tokens.update(run[i:i + 2] for i in range(max(len(run) - 1, 1)))
        else:
            tokens.add(run)
    tokens = {t for t in tokens if len(t) >= 2}
    if not tokens:
        return []
    cutoff = datetime.fromtimestamp(time.time() - hours * 3600).isoformat(timespec='seconds')
    try:
        with _connect() as conn:
            rows = conn.execute(
                'SELECT at, app, title, kind FROM activity WHERE at >= ? ORDER BY at DESC LIMIT 200',
                (cutoff,)
            ).fetchall()
        scored: list[tuple[int, dict[str, Any]]] = []
        # 关键事件补中文标签，让"报错/等待/编译"这类中文问句能命中英文标题
        kind_cn = {'error': '报错 异常 失败', 'waiting': '等待 审批 确认',
                   'building': '编译 构建 building'}
        for r in rows:
            text = (r['app'] + ' ' + r['title'] + ' ' + kind_cn.get(r['kind'], '')).lower()
            hits = sum(1 for t in tokens if t in text)
            if hits:
                scored.append((hits, dict(r)))
        scored.sort(key=lambda x: -x[0])
        return [item for _, item in scored[:limit]]
    except Exception:
        return []


def hint() -> str:
    """给对话用的简短观察提示。只在开启时返回，且刻意写得轻——
    她是"顺便知道你在忙什么"，不是拿观察结果当话题中心。"""
    if not load_config()['enabled']:
        return ''
    data = brief(1)
    items = recent(1, 12)
    if not items:
        return ''
    apps = [a['app'] for a in data.get('apps', [])[:3]]
    # 同一标题的连续观察会重复出现，去重后再取前两条
    seen: set[str] = set()
    signals: list[dict[str, Any]] = []
    for s in data.get('signals', []):
        key = str(s.get('title', ''))[:60]
        if key in seen:
            continue
        seen.add(key)
        signals.append(s)
        if len(signals) >= 2:
            break
    parts = []
    if apps:
        parts.append('你最近在用：' + '、'.join(apps))
    for s in signals:
        label = {'error': '屏幕上有个报错', 'waiting': '好像在等什么', 'building': '在忙编译/构建'}.get(s['kind'], '')
        if label:
            parts.append(label + '（' + str(s['title'])[:50] + '）')
    if not parts:
        return ''
    return ('【她顺便看到的事（系统观察，不是对方说的话；只在自然相关时才提一句，'
            '别每次都汇报、别把窗口标题当事实复述）】\n' + '\n'.join(parts))


def clear_all() -> int:
    """清空所有观察记录（用户主动要求时）。"""
    try:
        with _connect() as conn:
            n = conn.execute('SELECT COUNT(*) AS n FROM activity').fetchone()['n']
            conn.execute('DELETE FROM activity')
            conn.commit()
        return n
    except Exception:
        return 0


def pending_signal() -> dict[str, str] | None:
    """取最近一条关键信号（用于触发主动说话）。
    5 分钟冷却：避免 check 多次轮询反复端出同一条，也不会因某轮没说话就永久丢失。"""
    global _last_signal_at
    now = time.time()
    if now - _last_signal_at < 300:
        return None
    try:
        with _connect() as conn:
            row = conn.execute(
                "SELECT kind, title, at FROM activity WHERE kind IN ('error','waiting','building') "
                "ORDER BY id DESC LIMIT 1"
            ).fetchone()
            if not row:
                return None
        _last_signal_at = now
        return {'kind': row['kind'], 'title': row['title'], 'at': row['at']}
    except Exception:
        return None
