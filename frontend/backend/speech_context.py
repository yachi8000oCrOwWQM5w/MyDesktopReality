# 记录她实际说过的话（回复、主动、通话、被点到的反应），被问起时接得上。
# 参考原包 speech-context.js，重写精简版。
from __future__ import annotations

import json
import time
from pathlib import Path
from paths import DATA_DIR
from role_data import RolePath, role_path, ensure_migrated
ensure_migrated()
from typing import Any

SPEECH_PATH = RolePath('speech.jsonl')
MAX_ITEMS = 100
MAX_CHARS = 4000

SOURCE_LABELS = {
    'reply': '回复', 'proactive': '自言自语', 'reaction': '被点到',
    'call': '通话', 'reminder': '提醒',
}


def _tail_lines(count: int, max_bytes: int = 16384, path=None) -> list[str]:
    """只从文件尾部读若干行，避免长期挂机后每次全量 read_text（B-P1-7）。"""
    try:
        with (path or SPEECH_PATH).open('rb') as handle:
            handle.seek(0, 2)
            handle.seek(max(0, handle.tell() - max_bytes))
            chunk = handle.read()
        return chunk.decode('utf-8', errors='replace').splitlines()[-count:]
    except Exception:
        return []


def record(text: str, source: str = 'reply', japanese: str = '', role_id: str | None = None) -> None:
    """记录台词。role_id 指定时写进该角色的库（群聊各说各的），否则写当前角色。"""
    text = str(text).strip()
    if not text or source not in SOURCE_LABELS:
        return
    target = role_path('speech.jsonl', role_id) if role_id else SPEECH_PATH
    # 去重：同一句话短时间内不要重复记（前端展示台词 + 后端回复可能各自上报一次）
    # B-P1-7: 只读尾部，不再随 speech.jsonl 增长而线性变慢
    recent = _tail_lines(12, path=target)
    try:
        for line in reversed(recent):
            try:
                old = json.loads(line)
            except Exception:
                continue
            if str(old.get('text', '')).strip() == text and time.time() - float(old.get('at', 0)) < 20:
                return
    except Exception:
        pass
    entry = {
        'id': str(int(time.time() * 1000)) + '-' + str(hash(text) % 10000),
        'at': time.time(),
        'text': text[:2000],
        'ja': str(japanese)[:2000],
        'source': source
    }
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('a', encoding='utf-8') as handle:
            handle.write(json.dumps(entry, ensure_ascii=False) + '\n')
    except Exception:
        pass


def context(exclude: list[str] | None = None) -> str:
    """生成注入提示词：她最近自己说过的话。exclude 里已有的不再重复注入。"""
    excluded = set()
    for text in (exclude or []):
        normalized = ' '.join(str(text).split())
        if normalized:
            excluded.add(normalized)
    # B-P1-7: context() 也只读尾部，按 MAX_ITEMS 行估算所需字节
    lines = _tail_lines(MAX_ITEMS, max_bytes=max(16384, MAX_ITEMS * 512))

    entries: list[dict[str, Any]] = []
    for line in lines:
        try:
            item = json.loads(line)
            if isinstance(item, dict) and item.get('text'):
                entries.append(item)
        except Exception:
            continue

    out: list[str] = []
    size = 0
    for item in reversed(entries):
        from datetime import datetime
        # 审计 P1：单条脏 at（字符串/null/越界）不能让整个聊天端点 500
        try:
            _at = item.get('at', time.time())
            moment = datetime.fromtimestamp(float(_at) if _at is not None else time.time())
        except (TypeError, ValueError, OverflowError, OSError):
            moment = datetime.fromtimestamp(time.time())
        prefix = '[' + moment.strftime('%m月%d日 %H:%M') + '｜' + SOURCE_LABELS.get(item.get('source', 'reply'), '回复') + '] '
        text = ' '.join(str(item['text']).split())
        if text in excluded or any(text and (text in e or e in text) for e in excluded if len(e) > 6):
            continue
        line = prefix + text
        remaining = MAX_CHARS - size - (1 if out else 0)
        if remaining <= len(prefix) + 2:
            break
        if len(line) > remaining:
            line = prefix + '……' + text[-(remaining - len(prefix) - 2):]
        out.append(line)
        size += len(line) + (1 if out else 0)

    if not out:
        return ''
    return '【最近你自己说出口的话（都是你说的，不是对方说的；被问起时接得上）：\n' + '\n'.join(reversed(out)) + '\n】'
