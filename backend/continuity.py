# 跨天连续性：照 Amadeus BrainContinuity 的设计原则重写。
# 核心纪律：慢变、有上限、被拒即停——"记性好不是拿来自证的"。
from __future__ import annotations

import json
import time
from pathlib import Path
from paths import DATA_DIR
from role_data import RolePath, ensure_migrated
ensure_migrated()
from typing import Any

STATE_PATH = RolePath('continuity.json')


def _num(value: Any, default: float = 0.0) -> float:
    """脏数据防护：continuity.json 里 null/字符串会让 float() 抛错，
    导致 /api/continuity 500 且跨天上下文静默丢失。"""
    try:
        out = float(value)
        return out if out == out and abs(out) != float('inf') else default
    except (TypeError, ValueError, OverflowError):
        return default


HALF_LIFE_H = 12.0
STEP = 0.03
DAY_CAP = 0.08
ALPHA = 0.05
ANCHOR_CHARS = 40
ANCHORS = 3
UNFINISHED_TTL_S = 6 * 3600
INITIATIVE_PER_DAY = 2

WARM = ['谢谢', '开心', '哈哈', '喜欢', '抱', '亲', '好耶', '嘿嘿', '爱你']
COOL = ['滚', '闭嘴', '烦', '别烦', '生气', '讨厌', '不想理', '走开']
OPEN = ['待会', '等下', '下次', '明天', '回头', '之后', '还没', '一会儿']
REFUSAL = ['不用', '别提了', '不想说', '没那回事', '少来']


def _day(now: float) -> str:
    return time.strftime('%Y-%m-%d', time.localtime(now))


def _clip(text: str, cap: int) -> str:
    line = ' '.join(str(text or '').split())
    return line if len(line) <= cap else line[:cap - 1] + '…'


def _load() -> dict[str, Any]:
    try:
        return json.loads(STATE_PATH.read_text(encoding='utf-8'))
    except Exception:
        return {'tone': 0.5, 'mood': 0.0, 'anchors': [], 'unfinished': '', 'unfinishedAt': 0, 'initiative': {}}


def _save(state: dict[str, Any]) -> None:
    # B-P2-9: daymoved_<日期> 是"当天情绪变化额度"的累计器，只有今天的有意义
    # （initiative 也是按天重置的口径）。旧日期的键只写不删会让 JSON 一年攒 365 个死键，
    # 落盘前剔除掉，保留当天的额度继续生效。
    today_key = 'daymoved_' + _day(time.time())
    for key in [k for k in state if k.startswith('daymoved_') and k != today_key]:
        del state[key]
    try:
        STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
        STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def _decay(state: dict[str, Any], now: float) -> dict[str, Any]:
    at = state.get('at', 0)
    if at and now > at:
        keep = 0.5 ** ((now - _num(at, now)) / 3600 / HALF_LIFE_H)
        state['tone'] = 0.5 + (_num(state.get('tone'), 0.5) - 0.5) * keep
        state['mood'] = _num(state.get('mood')) * keep
    state['at'] = now
    return state


def _move(state: dict[str, Any], field: str, delta: float, now: float) -> None:
    if not delta:
        return
    before = float(state.get(field, 0.5 if field == 'tone' else 0.0))
    used = float(state.get('daymoved_' + _day(now), 0))
    allowed = min(abs(delta), max(0.0, DAY_CAP - used))
    if allowed <= 0:
        return
    direction = 1 if delta >= 0 else -1
    next_value = before + direction * allowed
    if field == 'tone':
        state[field] = max(0.0, min(1.0, next_value))
    else:
        state[field] = max(-1.0, min(1.0, next_value))
    state['daymoved_' + _day(now)] = used + allowed


def observe(user_text: str, her_text: str, mood: str = '') -> dict[str, Any]:
    """每轮看一眼：温和词/冷淡词驱动慢变，只从她的话里取未完事项。"""
    now = time.time()
    state = _decay(_load(), now)

    step = 0.0
    for word in WARM:
        if word in user_text:
            step += 0.5
    for word in COOL:
        if word in user_text:
            step -= 1.0
    if step:
        _move(state, 'tone', (1 if step >= 0 else -1) * min(STEP, ALPHA * abs(step)), now)

    feel = 0.0
    mood_values = {'happy': 0.8, 'warm': 0.6, 'soft': 0.3, 'calm': 0,
                   'sad': -0.5, 'angry': -0.9, 'sleepy': -0.2}
    feel = mood_values.get(mood, 0.0)
    if not feel:
        for word in WARM:
            if word in user_text:
                feel += 0.4
        for word in COOL:
            if word in user_text:
                feel -= 0.8
    if feel:
        _move(state, 'mood', (1 if feel >= 0 else -1) * min(STEP, ALPHA * abs(feel)), now)

    # 未完成只从她自己的话取：用户提问不是心事
    if any(word in her_text for word in OPEN):
        state['unfinished'] = _clip(her_text, ANCHOR_CHARS)
        state['unfinishedAt'] = now
    elif state.get('unfinishedAt'):
        if now - float(state['unfinishedAt']) > UNFINISHED_TTL_S:
            state['unfinished'] = ''
            state.pop('unfinishedAt', None)

    anchor = _clip(user_text, ANCHOR_CHARS)
    if len(anchor) >= 6:
        kept = [anchor]
        for old in state.get('anchors', []):
            if len(kept) >= ANCHORS:
                break
            if old and old != anchor and old not in kept:
                kept.append(old)
        state['anchors'] = kept

    _save(state)
    return state


def block() -> str:
    """进提示词的跨天段落。"""
    state = _decay(_load(), time.time())
    parts = []
    unfinished = state.get('unfinished', '')
    if unfinished:
        parts.append('[她之前没说完的事：' + unfinished + ']')
    anchors = state.get('anchors', [])[:3]
    if anchors:
        parts.append('[她记得的最近的几句话：' + '；'.join(anchors) + ']')
    if not parts:
        return ''
    return '【她这些天一直带着的（不是对方刚说的）：\n' + '\n'.join(parts) + '\n】'


def initiative_ok() -> bool:
    """一天两次主动提旧事，被拒即停。"""
    now = time.time()
    state = _load()
    box = state.get('initiative', {})
    if box.get('day') != _day(now):
        return True
    if box.get('refused'):
        return False
    return int(box.get('count', 0)) < INITIATIVE_PER_DAY


def initiative_used() -> None:
    now = time.time()
    state = _load()
    box = state.get('initiative', {})
    if box.get('day') != _day(now):
        box = {'day': _day(now), 'count': 0, 'refused': False}
    box['count'] = int(box.get('count', 0)) + 1
    state['initiative'] = box
    _save(state)


def note_refusal(user_text: str) -> bool:
    """被拒即停；返回是否真的拒绝了。"""
    if not any(word in user_text for word in REFUSAL):
        return False
    now = time.time()
    state = _load()
    state['initiative'] = {'day': _day(now), 'count': INITIATIVE_PER_DAY, 'refused': True}
    _save(state)
    return True


def status() -> dict[str, Any]:
    state = _decay(_load(), time.time())
    return {
        'tone': round(_num(state.get('tone'), 0.5), 3),
        'mood': round(_num(state.get('mood')), 3),
        'anchors': state.get('anchors', [])[:3],
        'unfinished': state.get('unfinished', ''),
        'initiative_ok': initiative_ok()
    }
