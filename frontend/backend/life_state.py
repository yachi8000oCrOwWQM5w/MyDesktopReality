# 角色化生存状态：她像真的活着一样，有自己的身体感受、饥饿、忙碌、位置。
# 这是角色模拟，不是真实身体数据，也不是医学诊断；只影响语气，不报数字。
from __future__ import annotations

import json
import random
import time
from pathlib import Path
from paths import DATA_DIR
from role_data import RolePath, ensure_migrated
ensure_migrated()
from typing import Any

STATE_PATH = RolePath('life_state.json')

DEFAULT = {
    'health': '还好，没什么不舒服',
    'hunger': '不饿',
    'busy': '不忙，能听你说话',
    'location': '书桌前',
    'sleep_feel': '醒着，脑子还清楚',
    'at': 0,
    'history': [],
}

# 主观体感池：诗性、克制，不做诊断，不推断已经进食。
HEALTH = ['还好，没什么不舒服', '头有点沉沉的', '胃里有点空落落的', '肩膀有点紧', '今天状态还算稳']
HUNGER = ['不饿', '有点想吃东西了', '有点饿，不过还能等一会儿', '胃里在小声抗议']
BUSY = ['不忙，能听你说话', '手里有一段旋律没理完', '正卡在一句歌词上', '现在空着，可以陪你']
LOCATION = ['书桌前', '耳机里', '谱子旁', '窗边', '通信界面']
SLEEP = ['醒着，脑子还清楚', '有点困，但还能撑', '眼睛有点酸', '刚醒，还有点迷糊']

# 只有“特殊”状态才默认显示，和 companion 的 home_only_special_* 一致。
# 关键：必须先做否定解析，否则“没什么不舒服”“不饿”会被误判成异常。
SIGNALS = {
    'health': ('不舒服', '沉沉', '紧', '抗议', '疼', '难受'),
    'hunger': ('饿', '抗议', '想吃'),
    'busy': ('没理完', '卡在', '忙着', '没空'),
    'sleep_feel': ('困', '酸', '迷糊'),
}
NEGATORS = ('没什么', '没有', '并不', '不算', '不', '没', '无', '未', '暂无', '谈不上')


def is_special(key: str, value: str) -> bool:
    """否定词修饰过的信号不算特殊；这是 companion 状态板最值钱的一条纪律。"""
    text = str(value or '')
    for signal in SIGNALS.get(key, ()):
        start = 0
        while True:
            index = text.find(signal, start)
            if index < 0:
                break
            prefix = text[max(0, index - 10):index]
            if not any(word in prefix for word in NEGATORS):
                return True
            start = index + len(signal)
    return False


SPECIAL = {key: (lambda v, k=key: is_special(k, v)) for key in SIGNALS}


def load() -> dict[str, Any]:
    try:
        data = json.loads(STATE_PATH.read_text(encoding='utf-8'))
        merged = dict(DEFAULT)
        merged.update(data)
        if not merged.get('at'):
            merged['at'] = time.time()
        return merged
    except Exception:
        now = time.time()
        return {**DEFAULT, 'at': now}


def save(data: dict[str, Any]) -> None:
    try:
        STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
        STATE_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def decay(data: dict[str, Any]) -> dict[str, Any]:
    """随真实时间缓慢漂移，让状态像活着，而不是固定文案。"""
    now = time.time()
    hours = max(0.0, (now - float(data.get('at') or now)) / 3600)
    if hours < 0.5:
        return data
    steps = min(6, int(hours))
    pools = {
        'health': HEALTH, 'hunger': HUNGER, 'busy': BUSY,
        'location': LOCATION, 'sleep_feel': SLEEP
    }
    history = list(data.get('history') or [])
    for key, pool in pools.items():
        current = str(data.get(key) or '')
        # 只在状态“普通”时才漂移；特殊感受保留，避免饿着饿着突然忘了。
        if key in SPECIAL and SPECIAL[key](current):
            continue
        for _ in range(steps):
            candidate = random.choice(pool)
            if candidate != current:
                current = candidate
        if current != data.get(key):
            history.append({'at': now, 'field': key, 'from': data.get(key), 'to': current})
            data[key] = current
    data['history'] = history[-40:]
    data['at'] = now
    save(data)
    return data


def on_interaction(data: dict[str, Any], mood: str = '', user_text: str = '') -> dict[str, Any]:
    """每轮对话轻微推进她的身体状态。"""
    data = decay(data)
    now = time.time()
    changed = []
    # 用户提到吃饭/饿，她会跟着有感觉
    if any(word in user_text for word in ['吃', '饭', '饿', '夜宵']):
        if data['hunger'] in ('不饿',):
            data['hunger'] = '有点想吃东西了'
            changed.append(('hunger', data['hunger']))
    # 用户说忙/赶，她会被带动
    if any(word in user_text for word in ['忙', '赶', '作业', '代码', '题']):
        if '不忙' in str(data['busy']):
            data['busy'] = '手里有一段旋律没理完'
            changed.append(('busy', data['busy']))
    # 深夜自然困
    hour = time.localtime(now).tm_hour
    if hour >= 23 or hour < 5:
        if '困' not in str(data['sleep_feel']):
            data['sleep_feel'] = '有点困，但还能撑'
            changed.append(('sleep_feel', data['sleep_feel']))
    if changed:
        history = list(data.get('history') or [])
        for field, value in changed:
            history.append({'at': now, 'field': field, 'to': value})
        data['history'] = history[-40:]
    save(data)
    return data


def hint(data: dict[str, Any]) -> str:
    """注入提示词：让她自然地像一个有身体的人，但禁止报数字、禁止诊断。"""
    data = decay(dict(data))
    parts = []
    if SPECIAL['health'](str(data.get('health', ''))):
        parts.append('身体感受：' + str(data['health']))
    if SPECIAL['hunger'](str(data.get('hunger', ''))):
        parts.append('饥饿感：' + str(data['hunger']))
    if SPECIAL['busy'](str(data.get('busy', ''))):
        parts.append('手上的事：' + str(data['busy']))
    if SPECIAL['sleep_feel'](str(data.get('sleep_feel', ''))):
        parts.append('困倦感：' + str(data['sleep_feel']))
    parts.append('她在' + str(data.get('location', '书桌前')))
    if not parts:
        return ''
    return ('【她的生活状态（这是她自己的主观体感，不是对方的事；'
            '只在很自然时带一句，不要报数字，不要推断疾病，不要说自己已经吃了东西）：'
            + '；'.join(parts) + '。】')


def status() -> dict[str, Any]:
    data = decay(load())
    fields = ['health', 'hunger', 'busy', 'location', 'sleep_feel']
    out = {}
    for key in fields:
        value = str(data.get(key) or '')
        special = bool(SPECIAL.get(key, lambda _: False)(value))
        out[key] = {'text': value, 'special': special}
    out['history'] = (data.get('history') or [])[-12:]
    return out
