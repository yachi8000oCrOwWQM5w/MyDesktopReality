# 小游戏：猜拳 / 抽签（内置功能，源自 SEKAI 桌宠插件 games v1.5.1）
# 纯本地逻辑，不走大模型；战绩和每日抽签存在 data/games.json。
from __future__ import annotations

import json
import random
import re
import time
from datetime import date
from pathlib import Path
from role_data import RolePath
from typing import Any

DATA_PATH = RolePath('games.json')

MOVES = ['石头', '剪刀', '布']
BEATS = {'石头': '剪刀', '剪刀': '布', '布': '石头'}
JA = {'石头': 'いし', '剪刀': 'はさみ', '布': 'かみ'}
REASON = {'布|石头': '布包石头', '石头|剪刀': '石头砸剪刀', '剪刀|布': '剪刀剪布'}

LINES = {
    'ask': ('……好。你先说。石头、剪刀、布？', '……いいよ。さきに どうぞ。'),
    'win': [('……我输了。', '……わたしの まけ。'), ('嗯，你赢。', '……あなたの かち。')],
    'lose': [('……我赢了。', '……わたしの かち。'), ('这次是我。', '……こんどは わたし。')],
    'draw': [('……一样。', '……あいこ。')],
    'streak': ('……你今天很厉害。', '……きょうは、つよいね。'),
}

OMIKUJI = [
    ('大吉', 1, '……大吉。今天大概会顺利。', '……だいきち。きょうは、たぶん うまくいく。'),
    ('中吉', 2, '中吉。……不错。', 'ちゅうきち。……わるくない。'),
    ('小吉', 3, '小吉。慢慢来就好。', 'しょうきち。ゆっくりで いい。'),
    ('吉', 3, '吉。……普通的一天。', 'きち。……ふつうの いちにち。'),
    ('末吉', 2, '末吉。后面会好起来。', 'すえきち。あとから よくなる。'),
    ('凶', 1, '……凶。今天就别做危险的事。', '……きょう。きょうは あぶないこと、しないで。'),
]

_pending: str | None = None    # 等用户出的拳（存她的出拳）
_waiting: bool = False          # 是否处于"等用户出拳"状态


def _load() -> dict[str, Any]:
    try:
        data = json.loads(DATA_PATH.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save(data: dict[str, Any]) -> None:
    try:
        DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        DATA_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def _stats() -> dict[str, int]:
    data = _load()
    s = data.get('stats') or {}
    return {
        'win': int(s.get('win') or 0), 'lose': int(s.get('lose') or 0),
        'draw': int(s.get('draw') or 0), 'streak': int(s.get('streak') or 0),
        'best': int(s.get('best') or 0),
    }


def _move_in(text: str) -> str | None:
    # 按长度从长到短匹配，避免「我出石头」被短前缀截断
    for prefix in ('我出的是', '我出的', '我出', '出的是', '出的', '出', ''):
        for move in MOVES:
            if re.search(re.escape(prefix) + r'\s*' + move, text):
                return move
    return None


def _judge(player: str, her: str) -> dict[str, Any]:
    global _pending, _waiting
    _pending = None
    _waiting = False
    if player == her:
        result = 'draw'
    elif BEATS[player] == her:
        result = 'win'
    else:
        result = 'lose'

    stats = _stats()
    if result == 'win':
        stats['win'] += 1
        stats['streak'] += 1
        stats['best'] = max(stats['best'], stats['streak'])
    elif result == 'lose':
        stats['lose'] += 1
        stats['streak'] = 0
    else:
        stats['draw'] += 1
    data = _load()
    data['stats'] = stats
    _save(data)

    why = REASON.get(f'{her}|{player}') or REASON.get(f'{player}|{her}') or ''
    verdict = {'draw': '平局', 'win': '你赢了', 'lose': '我赢了'}[result]
    head = f'我出{her}，你出{player} —— {verdict}' + (f'（{why}）' if why else '')
    cn, ja = random.choice(LINES[result])
    reply = f'{head}。{cn}'
    japanese = f'わたしは {JA[her]}、あなたは {JA[player]}。' + ja
    if result == 'win' and stats['streak'] >= 3:
        reply += '\n' + LINES['streak'][0]
        japanese += LINES['streak'][1]
    return {'reply': reply, 'ja': japanese, 'mood': 'calm' if result in ('win', 'draw') else 'soft', 'builtin': 'games'}


def _omikuji() -> dict[str, Any]:
    data = _load()
    today = date.today().isoformat()
    saved = data.get('daily')
    if isinstance(saved, dict) and saved.get('day') == today and saved.get('name'):
        item = next((x for x in OMIKUJI if x[0] == saved['name']), OMIKUJI[0])
    else:
        weights = [x[1] for x in OMIKUJI]
        item = random.choices(OMIKUJI, weights=weights, k=1)[0]
        data['daily'] = {'day': today, 'name': item[0], 'at': time.time()}
        data['omikujiCount'] = int(data.get('omikujiCount') or 0) + 1
        _save(data)
    return {'reply': item[2], 'ja': item[3], 'mood': 'calm', 'builtin': 'games'}


def handle(text: str) -> dict[str, Any] | None:
    """游戏指令返回 {'reply','ja','mood','builtin'}；其余返回 None。"""
    global _pending, _waiting
    t = str(text or '').strip()
    if not t:
        return None

    if _waiting:
        move = _move_in(t)
        if move:
            return _judge(move, _pending or random.choice(MOVES))
        # 用户说了别的（比如"抽签"），取消猜拳等待，把这句话交回正常流程
        _waiting = False
        _pending = None

    if re.search(r'战绩|猜拳记录|赢了几|胜率', t):
        s = _stats()
        return {
            'reply': f'猜拳战绩：赢 {s["win"]}、输 {s["lose"]}、平 {s["draw"]}；最长连胜 {s["best"]}。',
            'ja': '', 'mood': 'calm', 'builtin': 'games'
        }

    if re.search(r'抽签|抽个签|求签|求个签|今天的?运势', t):
        return _omikuji()

    if re.fullmatch(r'(猜拳|石头剪刀布|剪刀石头布)', t):
        _waiting = True
        _pending = random.choice(MOVES)  # 她先出，藏着等用户出
        return {
            'reply': LINES['ask'][0], 'ja': LINES['ask'][1],
            'mood': 'calm', 'builtin': 'games'
        }

    if re.search(r'猜拳', t):
        move = _move_in(t)
        if move:
            return _judge(move, random.choice(MOVES))
        _pending = None
        return {
            'reply': LINES['ask'][0], 'ja': LINES['ask'][1],
            'mood': 'calm', 'builtin': 'games'
        }

    move = _move_in(t)
    if move and re.fullmatch(r'(出)?\s*(石头|剪刀|布)', t):
        return _judge(move, random.choice(MOVES))

    return None
