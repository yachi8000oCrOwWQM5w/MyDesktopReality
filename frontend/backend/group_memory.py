# 群聊共享记忆库：按群隔离，所有成员读写同一份上下文。
# 设计：每个群一个 JSONL 文件（data/group-chat/<群id>/chat.jsonl），
# 存完整群聊记录；群聊时所有角色读同一份，个人库只留轻量索引。
from __future__ import annotations

import json
import re
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from paths import DATA_DIR

ROOT = DATA_DIR / 'group-chat'
MAX_LINES = 300          # 每群最多保留的对话轮次
MAX_CHARS = 12000        # recent() 返回的最大字符数（防止 prompt 爆炸）
SAFE_GID = re.compile(r'^[A-Za-z0-9_-]{1,40}$')
DEFAULT_GID = 'g25'


def safe_gid(gid: str | None) -> str:
    """群 id 白名单：防路径穿越。非法 id 回退默认群。"""
    name = str(gid or '').strip()
    return name if SAFE_GID.fullmatch(name) else DEFAULT_GID


def group_dir(gid: str | None = None) -> Path:
    d = ROOT / safe_gid(gid)
    try:
        d.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass
    return d


def _path(gid: str | None) -> Path:
    return group_dir(gid) / 'chat.jsonl'


# 2026-11-28 第四轮优化（M-2）：单聊每轮 list_groups()+digest() 会把所有群的
# chat.jsonl 全量 JSON 解析两遍（每群最多 300 行），只为拼一份几百字的摘要；
# 加 (mtime, size) 键控解析缓存后，文件没变就不再重复解析，stat 一次即命中。
# 写侧（append/_trim/clear）会改变 mtime/size，缓存自动失效，无需手动满理。
_ENTRIES_CACHE: dict[str, dict[str, Any]] = {}
_APPENDS: dict[str, int] = {}


def _stat_key(p: Path) -> tuple[float, int] | None:
    try:
        st = p.stat()
        return (st.st_mtime, st.st_size)
    except OSError:
        return None


def now_text() -> str:
    return datetime.now().strftime('%Y-%m-%dT%H:%M:%S')


def append(gid: str | None, speaker: str, text: str, to: str = 'all') -> None:
    """追加一条群聊记录。speaker 为角色 id 或 'user'。"""
    content = str(text or '').strip()
    if not content:
        return
    entry = {
        'at': now_text(),
        'ts': time.time(),
        'gid': safe_gid(gid),
        'speaker': str(speaker or '')[:40],
        'to': str(to or 'all')[:40],
        'text': content[:600]
    }
    try:
        p = _path(gid)
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open('a', encoding='utf-8') as f:
            f.write(json.dumps(entry, ensure_ascii=False) + '\n')
        _trim(gid)
    except Exception:
        pass


def _trim(gid: str | None) -> None:
    """超过上限时保留最近 MAX_LINES 条，避免文件无限增长。
    2026-11-28 第四轮：改成每 50 次追加才全量读写一次（原来每次 append
    都重读整个文件再重写，高频群聊时是稳定的 IO 放大器）。文件最多临时多出
    50 行就会被压回 MAX_LINES，读侧无感（recent 只取尾部 limit 条）。"""
    gid = safe_gid(gid)
    n = _APPENDS.get(gid, 0) + 1
    _APPENDS[gid] = n
    if n < 50:
        return
    _APPENDS[gid] = 0
    try:
        p = _path(gid)
        lines = p.read_text(encoding='utf-8').splitlines()
        if len(lines) > MAX_LINES:
            p.write_text('\n'.join(lines[-MAX_LINES:]) + '\n', encoding='utf-8')
    except Exception:
        pass


def _entries(gid: str | None) -> list[dict[str, Any]]:
    """读某群全部记录（带 (mtime,size) 键控缓存：文件没变就不重复解析）。"""
    gid = safe_gid(gid)
    p = _path(gid)
    key = _stat_key(p)
    if key is None:
        _ENTRIES_CACHE.pop(gid, None)
        return []
    hit = _ENTRIES_CACHE.get(gid)
    if hit and hit.get('key') == key:
        return hit['items']
    items: list[dict[str, Any]] = []
    try:
        for line in p.read_text(encoding='utf-8').splitlines():
            if not line.strip():
                continue
            try:
                item = json.loads(line)
                if isinstance(item, dict):
                    items.append(item)
            except Exception:
                continue
    except Exception:
        pass
    _ENTRIES_CACHE[gid] = {'key': key, 'items': items}
    return items


def recent(gid: str | None, limit: int = 16, max_chars: int = MAX_CHARS) -> list[dict[str, Any]]:
    """取最近若干条群聊记录（按时间正序），供 prompt 注入。"""
    items = _entries(gid)[-max(1, min(100, int(limit))):]
    out: list[dict[str, Any]] = []
    size = 0
    for it in reversed(items):
        line = str(it.get('text', ''))
        if size + len(line) > max_chars:
            break
        out.insert(0, it)
        size += len(line)
    return out


def search(gid: str | None, keyword: str, limit: int = 8) -> list[dict[str, Any]]:
    """按关键词检索群聊记忆（单聊按需查询用）。"""
    kw = str(keyword or '').strip().lower()
    if not kw:
        return []
    hits = [it for it in _entries(gid) if kw in str(it.get('text', '')).lower()]
    return hits[-max(1, min(20, int(limit))):]


def digest(gid: str | None, limit: int = 12) -> str:
    """生成可放进单聊 system prompt 的轻量摘要（主题 + 参与人 + 时间）。
    模型觉得相关时再调用 search 取详细内容。"""
    items = recent(gid, limit=limit, max_chars=2400)
    if not items:
        return ''
    speakers = []
    for it in items:
        s = str(it.get('speaker', ''))
        if s and s not in speakers:
            speakers.append(s)
    lines = []
    for it in items[-6:]:
        who = str(it.get('speaker', ''))
        txt = str(it.get('text', ''))[:60]
        lines.append(f'{who}：{txt}')
    return ('【可用的群聊记忆】你和大家在群里聊过这些（如需细节可检索群聊记忆）：\n'
            + '参与：' + '、'.join(speakers[:8]) + '\n'
            + '\n'.join(lines))


def count(gid: str | None = None) -> int:
    if gid is not None:
        return len(_entries(gid))
    return sum(len(_entries(d.name)) for d in ROOT.iterdir() if d.is_dir()) if ROOT.exists() else 0


def list_groups() -> list[dict[str, Any]]:
    out = []
    if not ROOT.exists():
        return out
    for d in sorted(ROOT.iterdir()):
        if d.is_dir() and SAFE_GID.fullmatch(d.name):
            items = _entries(d.name)
            out.append({
                'gid': d.name,
                'count': len(items),
                'last': items[-1].get('at', '') if items else ''
            })
    return out


def clear(gid: str | None) -> int:
    p = _path(gid)
    n = len(_entries(gid))
    _APPENDS.pop(safe_gid(gid), None)
    try:
        if p.exists():
            p.unlink()
    except Exception:
        return 0
    return n
