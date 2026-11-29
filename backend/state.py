# 心情余韵与生活状态：4 字段 + 情绪半衰期，只影响语气，不报数字。
# 设计见 COMPANION_ARCHITECTURE.md。
from __future__ import annotations

import json
import time
from pathlib import Path
from paths import DATA_DIR
from role_data import RolePath, ensure_migrated
ensure_migrated()
from typing import Any

STATE_PATH = RolePath('state.json')

DEFAULT_STATE = {
    'energy': 75.0,
    'mood': 0.0,          # -100..100
    'health': 85.0,       # 身体状况 0-100；<30 算不舒服（只影响体感与语气，不报数字）
    'fatigue': 20.0,
    'sleep_state': 'awake',
    'last_interaction': 0,
    'last_sleep': 0,
    'affection': 55.0,    # 好感 0-100，原包 5 段
    'affection_log': [],  # [{at, delta, reason}]
    'lingering': None,    # {mood, intensity 0..1, at} 心情余韵，半衰期 20min
    'valence': 0.0,       # 情绪正负，半衰期 3h
    'arousal': 0.0,       # 激动程度，半衰期 2h
    'open_loop': 0.0,     # 欠着没还的话，半衰期 12h
    # ---- 生活经济（内部数值；界面只显示体感文案，不露数字）----
    'money': 50.0,        # 她的钱包
    'work': None,         # {scene, start, end, rate} 打工中
    'sleep_start': 23,    # 作息开始小时
    'sleep_end': 8,       # 作息结束小时
    'nap_start': 13,      # 午睡窗口 13:00–14:00（只在高疲劳时自动眯一会儿）
    'nap_end': 14,
    'late_night': 0.0,    # 熬夜累计小时（过了作息仍 Interactive 才累加，不报数字）
    'sleep_debt': 0.0,    # 睡眠债（小时），不足 6h 的短睡累积
    'outing': None,       # 散心：{scene, scene_name, start, end, mood}——只在用户要求时开启，不花钱不扣精力
    'recent_scene': None, # 刚回来：{kind, name, line, at}，30 分钟内注入 prompt 让她自然提起
    'inventory': [],      # [{id, name, qty}] 背包
}

# 原包 BANDS：疏远/别扭/平常/亲近/依赖
BANDS = [
    {'min': 0, 'name': '疏远', 'desc': '话更少、更冷淡，不主动靠近，偶尔别扭地刺一句；但还在乎'},
    {'min': 20, 'name': '别扭', 'desc': '心里有点疙瘩，回应平淡，喜欢和想念都说不出口'},
    {'min': 40, 'name': '平常', 'desc': '像平时一样安静坦率，会认真听，偶尔说一句关心的话'},
    {'min': 60, 'name': '亲近', 'desc': '信任对方，很放松，会主动问ta的事，坦率说想念和喜欢'},
    {'min': 80, 'name': '依赖', 'desc': '很依赖对方，想多待一会儿，偶尔流露极淡的微笑；克制不黏人'},
]
BAND_FACTOR = [0.3, 0.6, 1.0, 1.3, 1.6]

# 原包 LINGER：哪些心情留下余韵，怎么描述
LINGER = {
    'angry': '还有点生气', 'sulky': '还在闹别扭', 'hurt': '心里还有点难受',
    'sad': '还有些低落', 'troubled': '还有点烦', 'warm': '心里还暖暖的',
    'soft': '心情还很平静柔和', 'shy': '还有点不好意思', 'flustered': '还有点慌',
    'mask': '还有一点为难',
}

MOOD_DELTA = {
    'calm': 0.0, 'soft': 1.0, 'warm': 3.0, 'shy': 1.0, 'think': 0.0,
    'sad': -3.0, 'angry': -5.0, 'surprised': 0.5, 'sleepy': -0.5, 'happy': 4.0,
}
LINGER_MAX_DELTA = max(abs(v) for v in MOOD_DELTA.values()) or 1.0


def clamp_unit(value: Any) -> float:
    """把余韵强度统一压回 0..1，兼容旧状态里的 5.0 之类脏数据。"""
    try:
        return max(0.0, min(1.0, float(value)))
    except (TypeError, ValueError):
        return 0.0


def _num(value: Any, default: float = 0.0) -> float:
    """B-P2-4: state.json 里写坏成 null 的数值在 decay 前做数值化兜底，
    避免 None * float 抛 TypeError 把已经付费生成的回复丢掉。"""
    try:
        result = float(value)
        return result if result == result else default
    except (TypeError, ValueError):
        return default


def _clock(state: dict[str, Any]) -> tuple[int, int]:
    """当前小时和分钟（本地时区）。"""
    t = time.localtime()
    return t.tm_hour, t.tm_min


def _in_window(hour: int, start: int, end: int) -> bool:
    """判断小时是否落在 [start, end) 窗口内，支持跨午夜（如 23→8）。"""
    if start <= end:
        return start <= hour < end
    return hour >= start or hour < end


def _night_start(state: dict[str, Any]) -> int:
    return int(_num(state.get('sleep_start'), 23))


def _night_end(state: dict[str, Any]) -> int:
    return int(_num(state.get('sleep_end'), 8))


def load() -> dict[str, Any]:
    try:
        data = json.loads(STATE_PATH.read_text(encoding='utf-8'))
        return {**DEFAULT_STATE, **data}
    except Exception:
        return dict(DEFAULT_STATE)


def save_for(state: dict[str, Any], role_id: str | None = None) -> None:
    """写指定角色的状态（群聊里给非当前角色推进状态时用）。"""
    if not role_id:
        save(state)
        return
    try:
        from role_data import role_path
        p = role_path('state.json', role_id)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def on_interaction_for(role_id: str, mood: str) -> None:
    """群聊里某角色发言后推进其状态（不切当前角色）。"""
    st = load_for(role_id)
    on_interaction(st, mood, do_save=False)
    save_for(st, role_id)


def load_for(role_id: str | None = None) -> dict[str, Any]:
    """读指定角色的状态（群聊要给每个在场成员注入状态，不能只读当前角色）。"""
    if not role_id:
        return load()
    try:
        from role_data import role_path
        p = role_path('state.json', role_id)
        data = json.loads(p.read_text(encoding='utf-8'))
        return {**DEFAULT_STATE, **data}
    except Exception:
        return dict(DEFAULT_STATE)


def save(state: dict[str, Any]) -> None:
    try:
        STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
        STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def decay(state: dict[str, Any]) -> dict[str, Any]:
    """按半衰期自然消退情绪，更新睡眠阶段。"""
    now = time.time()
    last = state.get('last_interaction', 0)
    if not last:
        last = now  # 新状态：没有历史互动，不要误判为离开很久
        state['last_interaction'] = now
    hours = max(0, (now - last) / 3600)
    state['valence'] = _num(state.get('valence')) * 0.5 ** (hours / 3)
    state['arousal'] = _num(state.get('arousal')) * 0.5 ** (hours / 2)
    state['open_loop'] = _num(state.get('open_loop')) * 0.5 ** (hours / 12)
    lingering = state.get('lingering')
    if lingering:
        elapsed_minutes = max(0.0, (now - lingering.get('at', now)) / 60)
        base = clamp_unit(lingering.get('intensity', 0))
        intensity = clamp_unit(base * 0.5 ** (elapsed_minutes / 20))
        if intensity < 0.5:
            state['lingering'] = None
        else:
            lingering['intensity'] = intensity

    # ===== 按真实时钟的睡眠状态机（不再是"6小时不互动就睡"）=====
    hour, minute = _clock(state)
    night = _in_window(hour, _night_start(state), _night_end(state))
    cur = str(state.get('sleep_state') or 'awake')
    last_sleep = _num(state.get('last_sleep'), 0)

    if cur == 'asleep' and state.get('manual_sleep'):
        # 手动睡的：只在睡够 6 小时或过了起床时间才自然醒，白天不会被强制唤醒
        if (now - last_sleep) >= 6 * 3600:   # 睡够才醒；白天手动休息不会被时钟强制唤醒
            _settle_sleep(state, max(0.0, (now - last_sleep) / 3600))
            state['sleep_state'] = 'awake'
            state['manual_sleep'] = False
    elif cur == 'asleep':
        # 夜里睡够了（过了起床时间）→ 自然醒，结算睡眠
        if not night and hour >= _night_end(state):
            slept = max(0.0, (now - last_sleep) / 3600)
            _settle_sleep(state, slept)
            state['sleep_state'] = 'awake'
    elif cur == 'napping':
        # 午睡窗口结束或睡够 40 分钟 → 醒
        if not _in_window(hour, int(_num(state.get('nap_start'), 13)), int(_num(state.get('nap_end'), 14))) \
           or (now - last_sleep) >= 40 * 60:
            slept = max(0.0, (now - last_sleep) / 3600)
            state['energy'] = min(100.0, _num(state.get('energy')) + 20.0)
            state['fatigue'] = max(0.0, _num(state.get('fatigue')) - 15.0)
            state['sleep_state'] = 'awake'
    else:
        # 醒着时：夜里渐入困意；白天疲劳高且有午睡窗口就眯一会儿
        if night:
            # 23 点(作息起点那一小时)是困意；跨过午夜(0 点起)才是真睡着
            start = _night_start(state)
            drowsy = (hour == start) if start < 23 else (hour >= start)
            state['sleep_state'] = 'drowsy' if drowsy else 'asleep'
            # 只在刚入睡时记一次 last_sleep，之后每次 decay 不能刷新（否则睡再久也算 0 小时）
            if state['sleep_state'] == 'asleep' and (not last_sleep or cur != 'asleep'):
                state['last_sleep'] = now
            else:
                state['last_sleep'] = last_sleep
        elif _in_window(hour, int(_num(state.get('nap_start'), 13)), int(_num(state.get('nap_end'), 14))) \
             and float(state.get('fatigue', 0) or 0) > 65:
            state['sleep_state'] = 'napping'
            state['last_sleep'] = now
        else:
            state['sleep_state'] = 'awake'

    # 离线时长的补偿：夜里离线=真睡了（回精力）；白天离线只是没在电脑前（不回满）
    if hours > 1 and state.get('sleep_state') in ('asleep', 'awake'):
        if night and last_sleep and abs(now - last_sleep - hours * 3600) < 300:
            state['energy'] = min(100.0, _num(state.get('energy')) + min(40.0, hours * 8))

    # 身体状态演化：每小时最多算一次，避免反复 load 累加。
    # 太累 / 睡眠债高会慢慢消耗，休息够会慢慢恢复；不报数字，只影响体感。
    hlast = _num(state.get('last_health_tick'), 0)
    if not hlast:
        state['last_health_tick'] = now
    elif now - hlast >= 3600:
        steps = min(24, int((now - hlast) / 3600))
        fatigue = _num(state.get('fatigue'))
        debt = _num(state.get('sleep_debt'))
        health = _num(state.get('health'))
        if fatigue > 70 or debt > 3:
            health -= 2.0 * steps
        elif state.get('sleep_state') in ('asleep', 'napping') or (fatigue < 35 and debt < 1):
            health += 1.5 * steps
        state['health'] = max(0.0, min(100.0, health))
        state['last_health_tick'] = now
    return state


def _settle_sleep(state: dict[str, Any], hours: float) -> None:
    """自然醒时结算：睡够还睡眠债、回精力；短睡留债。"""
    h = max(0.0, min(12.0, hours))
    debt = _num(state.get('sleep_debt'))
    if h >= 6:
        repaid = min(debt, h - 6)
        state['sleep_debt'] = round(max(0.0, debt - repaid), 3)
        state['energy'] = min(100.0, _num(state.get('energy')) + 30.0)
        state['health'] = min(100.0, _num(state.get('health')) + 6.0)
    else:
        state['sleep_debt'] = round(debt + max(0.0, 6 - h), 3)
    state['fatigue'] = max(0.0, _num(state.get('fatigue')) - min(60.0, h * 12))
    # 睡够了就清掉昨夜的熬夜账；没睡够按比例留一点
    old_late = _num(state.get('late_night'))
    state['late_night'] = round(0.0 if h >= 6 else max(0.0, old_late - h), 3)


def band_of(value: float) -> dict[str, Any]:
    for band in reversed(BANDS):
        if value >= band['min']:
            return band
    return BANDS[0]


def band_factor(value: float) -> float:
    index = BANDS.index(band_of(value))
    return BAND_FACTOR[index]


def apply_affection(state: dict[str, Any], delta: int, reason: str) -> dict[str, Any]:
    """原包规则：单次最多 ±3，每天最多 ±10。"""
    delta = max(-3, min(3, int(delta)))
    if not delta:
        return state
    cutoff = time.time() - 24 * 3600
    today = sum(item.get('delta', 0) for item in state.get('affection_log', []) if item.get('at', 0) > cutoff)
    if delta > 0:
        delta = min(delta, max(0, 10 - max(0, today)))
    else:
        delta = -min(-delta, max(0, 10 + min(0, today)))
    if not delta:
        return state
    # B-P2-4: affection 脏数据同样做数值化兜底
    before = _num(state.get('affection'), 55.0)
    state['affection'] = max(0.0, min(100.0, before + delta))
    real = state['affection'] - before
    if real:
        state.setdefault('affection_log', []).append({
            'at': time.time(), 'delta': real, 'reason': str(reason)[:60]
        })
        state['affection_log'] = state['affection_log'][-200:]
    return state


def on_interaction(state: dict[str, Any], mood: str, do_save: bool = True) -> dict[str, Any]:
    """每轮对话更新状态。do_save=False 时由调用方写指定角色文件（群聊用）。"""
    decay(state)
    delta = MOOD_DELTA.get(mood, 0.0)
    # B-P2-4: 同上，脏数据不能让整轮 on_interaction 抛错
    state['mood'] = max(-100.0, min(100.0, _num(state.get('mood')) + delta))
    state['valence'] = max(-100.0, min(100.0, _num(state.get('valence')) + delta * 2))
    state['arousal'] = max(0.0, min(100.0, _num(state.get('arousal')) + abs(delta) * 1.5))
    # 原包心情余韵：强心情留下，20分钟半衰期
    if mood in LINGER and abs(delta) >= 3:
        state['lingering'] = {
            'mood': mood,
            'intensity': clamp_unit(abs(delta) / LINGER_MAX_DELTA),
            'at': time.time()
        }
    state['energy'] = max(0.0, _num(state.get('energy'), 75.0) - 0.5)
    state['fatigue'] = min(100.0, _num(state.get('fatigue'), 20.0) + 0.4)
    # 熬夜判定：过了作息时间还在聊天就算熬夜（累计小时，不报数字）
    hour, _ = _clock(state)
    # 被叫醒：先结算刚才那段睡眠，再进入对话状态（不能直接覆盖，否则睡眠债永远算不出）
    if str(state.get('sleep_state')) in ('asleep', 'napping'):
        if state.get('sleep_state') == 'napping':
            state['energy'] = min(100.0, _num(state.get('energy')) + 20.0)
            state['fatigue'] = max(0.0, _num(state.get('fatigue')) - 15.0)
        else:
            _settle_sleep(state, max(0.0, (time.time() - _num(state.get('last_sleep'))) / 3600))
        state['manual_sleep'] = False
    if _in_window(hour, _night_start(state), _night_end(state)):
        state['sleep_state'] = 'drowsy'
        prev_chat = _num(state.get('last_interaction'), 0)
        if prev_chat and time.time() - prev_chat < 3600:   # 连续互动才累加，避免误判
            state['late_night'] = round(_num(state.get('late_night')) + 0.25, 3)
            state['health'] = max(0.0, _num(state.get('health')) - 0.4)
    else:
        state['sleep_state'] = 'awake'
    state['last_interaction'] = time.time()
    if do_save:
        save(state)
    return state


def hint(state: dict[str, Any]) -> str:
    """生成注入提示词的语气提示，绝不报数字。用副本，避免读操作改状态。"""
    import copy

    state = copy.deepcopy(state)
    decay(state)
    parts = []
    band = band_of(state['affection'])
    parts.append('你们现在的关系：' + band['desc'])
    lingering = state.get('lingering')
    if lingering and clamp_unit(lingering.get('intensity', 0)) > 0:
        label = LINGER.get(lingering['mood'], lingering['mood'])
        parts.append('她' + label)
    if _num(state.get('health')) < 30:
        parts.append('她身体不太舒服，头沉沉的，说话会虚弱一点')
    elif _num(state.get('health')) < 55:
        parts.append('她有点不舒服，声音低低的')
    if state['fatigue'] > 70:
        parts.append('她有点累，说话会短一点')
    if state['sleep_state'] == 'asleep':
        parts.append('她刚从休息里被叫醒，还有点迷糊')
    elif state['sleep_state'] == 'napping':
        parts.append('她刚眯了一会儿，还有点软绵绵的')
    elif state['sleep_state'] == 'drowsy' or _num(state.get('late_night')) > 0.5:
        parts.append('她很困了，眼睛快睁不开')
    if state['open_loop'] > 30:
        parts.append('她心里还惦记着之前没说完的话')
    # 刚从外面/打工回来：带一句场景，让聊天能自然接上"刚才那边怎么样"。
    # 只在 30 分钟内有效；不报数字、不硬塞话题，用户没问就不主动提。
    recent = state.get('recent_scene')
    if isinstance(recent, dict) and time.time() - _num(recent.get('at')) < 1800:
        name = str(recent.get('name') or '').strip()
        line = str(recent.get('line') or '').strip()
        if name:
            what = '散心' if recent.get('kind') == 'outing' else '忙完'
            scene = what + '回来（' + name + '）'
            if line:
                scene += '，' + line.rstrip('。！!，,')
            parts.append('她刚' + scene + '；如果话题自然可以顺口提一句，别刻意汇报')
    return '【她的状态和你们的关系（这是她自己的感受，不要告诉对方，也不要报数字）：' + '；'.join(parts) + '。】'


# ---------- 生活经济：打工 / 睡觉 / 商店 / 背包 ----------
# 所有操作只改数值，措辞由陪伴面板/提示词转成体感文案，不对外报数字。

WORK_SCENES = {
    'class':   {'name': '教室上课', 'hours': [9, 17], 'rate': 6.0, 'cost': 0.0},
    'show':    {'name': '演出',     'hours': [0, 24], 'rate': 18.0, 'cost': 30.0},
    'cafe':    {'name': '咖啡厅兼职', 'hours': [8, 22], 'rate': 8.0, 'cost': 0.0},
}
SHOP_ITEMS = {
    # 吃食（12）
    'tea':       {'name': '热茶',       'price': 6.0,  'type': '吃食', 'emoji': '🍵', 'desc': '捧在手里刚好，暖一暖'},
    'cocoa':     {'name': '热可可',     'price': 12.0, 'type': '吃食', 'emoji': '☕', 'desc': '甜而烫，喝完手不凉了'},
    'snack':     {'name': '小点心',     'price': 8.0,  'type': '吃食', 'emoji': '🍪', 'desc': '垫一下肚子，不用正经吃饭'},
    'onigiri':   {'name': '海苔饭团',   'price': 10.0, 'type': '吃食', 'emoji': '🍙', 'desc': '一个人也能好好吃一顿'},
    'pudding':   {'name': '焦糖布丁',   'price': 12.0, 'type': '吃食', 'emoji': '🍮', 'desc': '晃一晃，甜味会慢慢化开'},
    'ramen':     {'name': '热腾腾拉面', 'price': 20.0, 'type': '吃食', 'emoji': '🍜', 'desc': '深夜最合适，热气糊住眼镜'},
    'takoyaki':  {'name': '章鱼烧',     'price': 18.0, 'type': '吃食', 'emoji': '🐙', 'desc': '刚出锅，烫得直吸气'},
    'icecream':  {'name': '三色冰淇淋', 'price': 16.0, 'type': '吃食', 'emoji': '🍨', 'desc': '化了没关系，反正很甜'},
    'macaron':   {'name': '马卡龙',     'price': 24.0, 'type': '吃食', 'emoji': '🍬', 'desc': '小小一个，颜色很好看'},
    'cake':      {'name': '小蛋糕',     'price': 18.0, 'type': '吃食', 'emoji': '🍰', 'desc': '甜一点点，就一点点'},
    'candy':     {'name': '糖果',       'price': 4.0,  'type': '吃食', 'emoji': '🍎', 'desc': '含着写谱，手不会停'},
    'hotpot':    {'name': '小火锅',     'price': 60.0, 'type': '吃食', 'emoji': '🍲', 'desc': '咕嘟咕嘟，一个人也热闹'},
    # 药品（3）
    'medicine':  {'name': '感冒药',     'price': 12.0, 'type': '药品', 'emoji': '💊', 'desc': '身体不舒服时吃，会好一点'},
    'vitamin':   {'name': '维生素饮料', 'price': 18.0, 'type': '药品', 'emoji': '🧃', 'desc': '熬夜之后，补一点是一点'},
    'firstaid':  {'name': '急救箱',     'price': 60.0, 'type': '药品', 'emoji': '🩹', 'desc': '备着总觉得安心'},
    # 礼品（8）
    'gift':      {'name': '小礼物',     'price': 20.0, 'type': '礼品', 'emoji': '🎁', 'desc': '包起来，等一个合适的时机'},
    'letter':    {'name': '手写信',     'price': 20.0, 'type': '礼品', 'emoji': '💌', 'desc': '写满心意，没人看见也好'},
    'ribbon':    {'name': '蝴蝶结',     'price': 20.0, 'type': '礼品', 'emoji': '🎀', 'desc': '系上去，旧东西也变新了'},
    'clover':    {'name': '四叶草',     'price': 40.0, 'type': '礼品', 'emoji': '🍀', 'desc': '很难找到，找到了就收好'},
    'scarf':     {'name': '蓝色围巾',   'price': 50.0, 'type': '礼品', 'emoji': '🧣', 'desc': '冬天围上，风就小了'},
    'perfume':   {'name': '花香香水',   'price': 55.0, 'type': '礼品', 'emoji': '🌸', 'desc': '淡淡的花香，心情会变好'},
    'photo':     {'name': '合照相框',   'price': 65.0, 'type': '礼品', 'emoji': '🖼️', 'desc': '把这一刻装进相框里'},
    'ticket':    {'name': '演唱会门票', 'price': 60.0, 'type': '礼品', 'emoji': '🎫', 'desc': '留着，等那天真的来'},
    # 娱乐（3）
    'penlight':  {'name': '荧光棒',     'price': 10.0, 'type': '娱乐', 'emoji': '🪄', 'desc': '演出现场必备，举起来就好'},
    'gamecoin':  {'name': '游戏币',     'price': 20.0, 'type': '娱乐', 'emoji': '🕹️', 'desc': '游戏厅通用，攒着抓娃娃'},
    'movie':     {'name': '电影票',     'price': 35.0, 'type': '娱乐', 'emoji': '🎬', 'desc': '灯暗下来，就只剩屏幕'},
    # 植物（2）
    'succulent': {'name': '多肉盆栽',   'price': 25.0, 'type': '植物', 'emoji': '🌵', 'desc': '窗边的小绿意，不用常浇水'},
    'sunflower': {'name': '向日葵',     'price': 30.0, 'type': '植物', 'emoji': '🌻', 'desc': '朝着太阳，很吵闹地开着'},
    # 书 · 唱片 · 杂物（6）
    'novel':     {'name': '轻小说',     'price': 30.0, 'type': '书籍', 'emoji': '📖', 'desc': '读一个下午，忘了时间'},
    'artbook':   {'name': '画集',       'price': 55.0, 'type': '书籍', 'emoji': '📚', 'desc': '翻着翻着，手也痒了'},
    'musicbox':  {'name': '八音盒',     'price': 40.0, 'type': '唱片', 'emoji': '🎵', 'desc': '拧一下，响起很旧的旋律'},
    'record':    {'name': '唱片',       'price': 70.0, 'type': '唱片', 'emoji': '💿', 'desc': '放一首喜欢的歌，针落下去'},
    'vinyl':     {'name': '黑胶唱片',   'price': 50.0, 'type': '唱片', 'emoji': '🎧', 'desc': '复古的声音，有点杂音'},
    'charm':     {'name': '幸运挂件',   'price': 20.0, 'type': '杂物', 'emoji': '🍀', 'desc': '挂在包上，小小的安心'},
}


def life_snapshot(state: dict[str, Any]) -> dict[str, Any]:
    """对外只读快照：数值 + 体感文案，界面自行选择显示哪个。"""
    state = decay(state)
    energy = _num(state.get('energy'))
    work = state.get('work')
    return {
        'energy': energy, 'fatigue': _num(state.get('fatigue')),
        'health': _num(state.get('health')),
        'health_text': '头很沉，提不起劲' if _num(state.get('health')) < 30
          else '肩膀有点紧，头沉沉的' if _num(state.get('health')) < 55
          else '还好，没什么不舒服',
        'money': round(_num(state.get('money')), 2),
        'sleep_state': state.get('sleep_state', 'awake'),
        'late_night': round(_num(state.get('late_night')), 3),
        'nap_window': [int(_num(state.get('nap_start'), 13)), int(_num(state.get('nap_end'), 14))],
        'work': dict(work) if isinstance(work, dict) else None,
        'sleep_start': int(state.get('sleep_start', 23)),
        'sleep_end': int(state.get('sleep_end', 8)),
        'inventory': list(state.get('inventory') or []),
        'outing': dict(state.get('outing')) if isinstance(state.get('outing'), dict) else None,
        'energy_text': '精神还行' if energy >= 60 else '还算够用' if energy >= 30 else '有点撑不住',
    }


def start_work(state: dict[str, Any], scene: str) -> dict[str, Any]:
    now = time.time()
    sc = WORK_SCENES.get(str(scene))
    if not sc:
        return {'ok': False, 'error': '没有这个场景'}
    if state.get('work'):
        return {'ok': False, 'error': '已经在忙了'}
    if state.get('outing'):
        return {'ok': False, 'error': '她还在外面散心，先叫回来'}
    if state.get('sleep_state') in ('asleep', 'napping'):
        return {'ok': False, 'error': '还在休息'}
    if _num(state.get('energy')) < 20:
        return {'ok': False, 'error': '精力不够，先歇会儿'}
    h = time.localtime(now).tm_hour
    if not (sc['hours'][0] <= h < sc['hours'][1]):
        return {'ok': False, 'error': '这个时间不开放'}
    money = _num(state.get('money'))
    if money < sc['cost']:
        return {'ok': False, 'error': '启动资金不够'}
    state['money'] = money - sc['cost']
    state['energy'] = max(0.0, _num(state.get('energy')) - 8.0)
    state['work'] = {'scene': scene, 'name': sc['name'], 'start': now,
                     'end': now + 3600, 'rate': sc['rate']}
    save(state)
    return {'ok': True, 'name': sc['name']}


def settle_work(state: dict[str, Any]) -> dict[str, Any]:
    work = state.get('work')
    if not isinstance(work, dict):
        return {'ok': False, 'error': '没有在忙'}
    now = time.time()
    # 只按计划时长计费：提前收工少拿，到点后不无限累积（防止挂机刷钱）
    end = _num(work.get('end')) or now
    hours = max(0.0, (min(now, end) - _num(work.get('start'))) / 3600)
    earned = round(hours * _num(work.get('rate')), 2)
    state['money'] = round(_num(state.get('money')) + earned, 2)
    state['recent_scene'] = {'kind': 'work', 'name': str(work.get('name') or ''),
                             'line': '', 'at': now}
    state['work'] = None
    save(state)
    return {'ok': True, 'earned': earned, 'hours': round(hours, 2)}


def start_sleep(state: dict[str, Any]) -> dict[str, Any]:
    if state.get('sleep_state') in ('asleep', 'napping'):
        return {'ok': False, 'error': '已经睡着了'}
    # 睡前先把进行中的活结算，别吞掉已经干了的工资（群聊里报告的问题）
    if state.get('work'):
        try: settle_work(state)
        except Exception: state['work'] = None
    state['outing'] = None   # 散心中也不能直接睡
    state['sleep_state'] = 'asleep'
    state['manual_sleep'] = True   # 手动睡的不会被自动逻辑在白天唤醒
    state['last_sleep'] = time.time()
    save(state)
    return {'ok': True}


def wake_up(state: dict[str, Any]) -> dict[str, Any]:
    if state.get('sleep_state') not in ('asleep', 'napping'):
        return {'ok': False, 'error': '没在睡觉'}
    if state.get('sleep_state') == 'napping':
        state['energy'] = min(100.0, _num(state.get('energy')) + 20.0)
        state['fatigue'] = max(0.0, _num(state.get('fatigue')) - 15.0)
        state['sleep_state'] = 'awake'
        save(state)
        return {'ok': True, 'hours': 0.5, 'debt': _num(state.get('sleep_debt')), 'nap': True}
    hours = max(0.0, (time.time() - _num(state.get('last_sleep'))) / 3600)
    debt = _num(state.get('sleep_debt'))
    if hours >= 6:
        # 睡够先还债，再补精力
        repaid = min(debt, hours - 6)
        state['sleep_debt'] = round(max(0.0, debt - repaid), 3)
        state['energy'] = min(100.0, _num(state.get('energy')) + 30.0)
    else:
        state['sleep_debt'] = round(debt + max(0.0, 6 - hours), 3)
        state['energy'] = max(0.0, _num(state.get('energy')) - 5.0)
    state['sleep_state'] = 'awake'
    state['manual_sleep'] = False
    state['late_night'] = 0.0 if hours >= 6 else round(max(0.0, _num(state.get('late_night')) - hours), 3)
    save(state)
    return {'ok': True, 'hours': round(hours, 2), 'debt': state['sleep_debt']}


def use_item(state: dict[str, Any], item: str) -> dict[str, Any]:
    """用掉背包里的一件东西：吃食回心情/精力，药品回健康体感（只写叙事，不报数字）。"""
    name = str(item or '')
    inv = [x for x in (state.get('inventory') or []) if isinstance(x, dict)]
    def _qty(x: dict[str, Any]) -> int:
        try: return int(x.get('qty', 0) or 0)
        except (TypeError, ValueError): return 0
    found = next((x for x in inv if x.get('name') == name or x.get('id') == name), None)
    if not found or _qty(found) <= 0:
        return {'ok': False, 'error': '背包里没有这个'}
    found['qty'] = _qty(found) - 1
    state['inventory'] = [x for x in inv if _qty(x) > 0]
    # 找商品定义，按 type/名字决定作用（不再只靠"药"字猜）
    item_id = str(found.get('id') or '')
    sc = SHOP_ITEMS.get(item_id) or next((v for v in SHOP_ITEMS.values() if v['name'] == name), {})
    typ = str(sc.get('type') or '')
    state['mood'] = min(100.0, _num(state.get('mood')) + 4.0)
    if typ == '药品':
        if item_id == 'firstaid':
            state['health'] = 100.0
        elif item_id == 'vitamin':
            state['health'] = min(100.0, _num(state.get('health')) + 18.0)
            state['energy'] = min(100.0, _num(state.get('energy')) + 10.0)
        else:
            state['health'] = min(100.0, _num(state.get('health')) + 35.0)
    elif typ == '吃食':
        state['energy'] = min(100.0, _num(state.get('energy')) + 12.0)
        state['fatigue'] = max(0.0, _num(state.get('fatigue')) - 8.0)
    save(state)
    return {'ok': True, 'name': name, 'type': typ}


def ask_money(state: dict[str, Any], amount: float) -> dict[str, Any]:
    """向她要钱：不搞成功率公式，按此刻状态自然回应。
    心情好、有余钱就给；累了/手头紧就温柔地拒绝。"""
    amt = max(1.0, min(50.0, _num(amount, 10)))
    money = _num(state.get('money'))
    mood = _num(state.get('mood'))
    tired = _num(state.get('fatigue')) > 70 or _num(state.get('energy')) < 30
    if state.get('work') or state.get('sleep_state') == 'asleep' or state.get('outing'):
        return {'ok': False, 'error': '她现在不在', 'reply': '……现在不在。'}
    if money < amt:
        return {'ok': False, 'error': '手头不够', 'reply': '我这点钱，刚够自己花。'}
    if tired or mood < -20:
        return {'ok': False, 'error': '她今天不太想', 'reply': '今天有点累，下次吧。'}
    state['money'] = round(money - amt, 2)
    save(state)
    return {'ok': True, 'amount': amt,
            'reply': '给你。' if mood >= 20 else '……拿去吧。'}


def buy(state: dict[str, Any], item: str) -> dict[str, Any]:
    it = SHOP_ITEMS.get(str(item))
    if not it:
        return {'ok': False, 'error': '没有这件商品'}
    if _num(state.get('money')) < it['price']:
        return {'ok': False, 'error': '钱不够'}
    state['money'] = round(_num(state.get('money')) - it['price'], 2)
    inv = [x for x in (state.get('inventory') or []) if isinstance(x, dict)]
    found = next((x for x in inv if x.get('id') == item), None)
    if found:
        try: found['qty'] = int(found.get('qty', 0)) + 1
        except (TypeError, ValueError): found['qty'] = 1
    else:
        inv.append({'id': item, 'name': it['name'], 'qty': 1})
    state['inventory'] = inv
    save(state)
    return {'ok': True, 'name': it['name']}


# ---------- 散心：work/sleep 之外的第三状态 ----------
# 设计：不花钱、不扣精力、不影响健康。只是换个地方待一会儿，回来心情好一点，
# 偶尔带一件小纪念物（复用 inventory）。场景描述进 prompt，语气自然变化。
OUTING_SCENES = {
    'river':   {'name': '河边',     'line': '水声很轻，她坐着发了会儿呆。',       'gift': '一片叶子'},
    'park':    {'name': '公园',     'line': '风把树叶吹得很响，她慢慢走了一圈。', 'gift': '一朵小花'},
    'cafe':    {'name': '咖啡厅',   'line': '窗边的位置很安静，她点了一杯热的。', 'gift': '一张杯垫'},
    'bookstore': {'name': '书店',   'line': '她翻了几本书，最后什么都没买。',     'gift': '一张书签'},
    'arcade':  {'name': '游戏厅',   'line': '街机声音很吵，她却玩得很专注。',     'gift': '一枚游戏币'},
    'dance':   {'name': '舞蹈训练室', 'line': '镜墙映着她的影子，把杆旁练了很久。', 'gift': '一根发带'},
    'backstage': {'name': '演唱会舞台', 'line': '灯光很亮，幕布还没拉开，她在后台等着。', 'gift': '一张演出票根'},
    'rooftop': {'name': '天台',     'line': '风有点大，她看着楼下的灯很久没说话。', 'gift': '一颗小石子'},
    'classroom': {'name': '教室',   'line': '课桌空着，窗外的光落在摊开的本子上。', 'gift': '一张便签'},
}


def start_outing(state: dict[str, Any], scene: str, hours: float = 1.0) -> dict[str, Any]:
    sc = OUTING_SCENES.get(str(scene))
    if not sc:
        return {'ok': False, 'error': '没有这个散心的地方'}
    if state.get('outing'):
        return {'ok': False, 'error': '她已经在外面了'}
    if state.get('work'):
        return {'ok': False, 'error': '她还在忙，走不开'}
    if state.get('sleep_state') == 'asleep':
        return {'ok': False, 'error': '她正睡着呢'}
    now = time.time()
    state['outing'] = {'scene': scene, 'scene_name': sc['name'],
                       'start': now, 'end': now + max(0.25, min(4.0, hours)) * 3600,
                       'line': sc['line'], 'gift': sc['gift']}
    state['mood'] = min(100.0, _num(state.get('mood')) + 8.0)
    save(state)
    return {'ok': True, 'name': sc['name'], 'line': sc['line']}


def end_outing(state: dict[str, Any]) -> dict[str, Any]:
    out = state.get('outing')
    if not isinstance(out, dict):
        return {'ok': False, 'error': '她没在外面'}
    # 一会儿就回来也好，久一点也好——不扣任何数值，只带回心情和纪念物
    got = ''
    if time.time() - _num(out.get('start')) >= 1800:   # 半小时以上才带东西
        gift = str(out.get('gift') or '')
        if gift:
            inv = [x for x in (state.get('inventory') or []) if isinstance(x, dict)]
            found = next((x for x in inv if x.get('name') == gift), None)
            if found:
                try: found['qty'] = int(found.get('qty', 0)) + 1
                except (TypeError, ValueError): found['qty'] = 1
            else:
                inv.append({'id': 'souvenir', 'name': gift, 'qty': 1})
            state['inventory'] = inv
            got = gift
    state['outing'] = None
    state['recent_scene'] = {'kind': 'outing', 'name': str(out.get('scene_name') or ''),
                             'line': str(out.get('line') or ''), 'at': time.time()}
    state['mood'] = min(100.0, _num(state.get('mood')) + 5.0)
    save(state)
    return {'ok': True, 'line': str(out.get('line') or ''), 'gift': got}
