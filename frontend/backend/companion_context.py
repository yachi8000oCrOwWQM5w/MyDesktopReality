# 陪伴内容的真实经历素材：从 timeline 提取最近双方对话，让日记/今日安排基于真事。
# 面板不是凭空编人设日常，而是记得你们实际说过什么。
from __future__ import annotations

import re
from datetime import datetime
from typing import Any

import memory as memory_store


def _clean(text: str) -> str:
    """剥掉自动附上的【此刻：…】【系统：…】等提示，只留本人真说的话。"""
    s = ' '.join(str(text or '').split())
    s = re.sub(r'【(此刻|系统|记忆|环境|状态)[：:][^】]*】', '', s)
    s = re.sub(r'\[(此刻|系统|她想|用户|画面|截图)[^\]]*\]', '', s)
    # 句首方括号提示（如 [她想看一眼屏幕，但没能读到画面…]）是给模型的注入，不是本人说的话
    s = re.sub(r'^\[[^\]]{6,}\]\s*', '', s)
    return s.strip()[:220]


def recent_dialogue(limit: int = 24, max_chars: int = 2600) -> str:
    """最近若干轮真实对话（含用户和她），按时间正序，带日期时间。"""
    try:
        with memory_store.connect() as connection:
            rows = connection.execute(
                "SELECT at, speaker, text FROM timeline WHERE source='chat' ORDER BY id DESC LIMIT ?",
                (limit,)
            ).fetchall()
    except Exception:
        return ''
    if not rows:
        return ''
    lines: list[str] = []
    size = 0
    for row in reversed(rows):
        moment = str(row['at'])[:16].replace('T', ' ')
        who = '你' if row['speaker'] == 'user' else '她'
        text = _clean(row['text'])
        if not text:
            continue
        line = f'[{moment}] {who}：{text}'
        if size + len(line) > max_chars:
            break
        lines.append(line)
        size += len(line) + 1
    if not lines:
        return ''
    return '【最近你们真实说过的话（这是发生过的事，不是设定）：\n' + '\n'.join(lines) + '\n】'


def today_moments() -> str:
    """今天说过的原话，给日记用。"""
    today = datetime.now().strftime('%Y-%m-%d')
    try:
        with memory_store.connect() as connection:
            rows = connection.execute(
                "SELECT speaker, text FROM timeline WHERE source='chat' AND at LIKE ? ORDER BY id ASC LIMIT 40",
                (today + '%',)
            ).fetchall()
    except Exception:
        return ''
    out = []
    for row in rows:
        who = '你' if row['speaker'] == 'user' else '她'
        text = _clean(row['text'])[:180]
        if text:
            out.append(f'{who}：{text}')
    return '\n'.join(out[:30])
