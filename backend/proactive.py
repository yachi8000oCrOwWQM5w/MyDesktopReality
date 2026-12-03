# 主动说话候选：生活节点 / 未完成 / 纪念日 / 看屏观察 → 闸口 → 生成。
# 设计见 COMPANION_ARCHITECTURE.md。
from __future__ import annotations

import json
import random
import time
from typing import Any

from paths import DATA_DIR
from role_data import RolePath, ensure_migrated
ensure_migrated()

PROACTIVE_PATH = RolePath('proactive.json')

import memory as memory_store
import state as companion_state

# 原包 RATE：rare 0.5 / normal 1 / often 2 次每小时
RATE = {'rare': 0.5, 'normal': 1.0, 'often': 2.0}
IDLE_REASONS = [
    '你忽然想和{name}说句话',
    '你在想{name}现在在做什么，但不一定要问出来',
    '你想起了之前和{name}聊过的某件事',
    '你刚才在想一件自己的事（新曲、最近听的音乐、电影），想说给{name}听',
    '你只是想确认{name}还在',
    '你脑子里忽然冒出一小段旋律，想哼出来',
    '你想到一段写废的谱子，觉得也许还能改',
]


class Proactive:
    def __init__(self) -> None:
        self.last_spoken = 0.0
        self.last_user_chat = 0.0
        self.last_kind = ''
        self.count_today = 0
        self.day = ''
        self.fired_today: set[str] = set()
        self.cooldown = 25 * 60  # 原包：刚主动说过 25 分钟内不插话
        self._load()

    def _load(self) -> None:
        try:
            data = json.loads(PROACTIVE_PATH.read_text(encoding='utf-8'))
            self.day = str(data.get('day', ''))
            self.count_today = int(data.get('count', 0))
            self.fired_today = set(data.get('fired', []))
            self.last_spoken = float(data.get('last_spoken', 0))
            # 提醒计时器持久化：否则每次重启都从头等 45 分钟，
            # 用户不长期开机就永远收不到喝水/休息提醒。
            reminders = data.get('reminders') or {}
            self._reminder_state = {
                'water': float(reminders.get('water', 0)),
                'rest': float(reminders.get('rest', 0)),
                'sleep': float(reminders.get('sleep', 0)),
            }
        except Exception:
            pass

    def _save(self) -> None:
        try:
            PROACTIVE_PATH.parent.mkdir(parents=True, exist_ok=True)
            PROACTIVE_PATH.write_text(json.dumps({
                'day': self.day,
                'count': self.count_today,
                'fired': sorted(self.fired_today),
                'last_spoken': self.last_spoken,
                'reminders': getattr(self, '_reminder_state', {})
            }, ensure_ascii=False, indent=2), encoding='utf-8')
        except Exception:
            pass

    def __init_reminders(self) -> None:
        if hasattr(self, '_reminder_state'):
            return
        now = time.time()
        # _load() 已读过持久化时间戳；没读到（全新用户）才从现在开始计时
        self._reminder_state = {'water': now, 'rest': now, 'sleep': 0}

    def mark_reminder(self, kind: str) -> None:
        """真正说出口后才重置对应计时器（探测 candidates() 只判断不重置，
        否则前端忙被 skipped 时这次提醒就永久丢了 45 分钟）。"""
        self.__init_reminders()
        now = time.time()
        if kind == 'water':
            self._reminder_state['water'] = now
        elif kind == 'rest':
            self._reminder_state['rest'] = now
        elif kind == 'sleep':
            self._reminder_state['sleep'] = now
        self._save()

    def candidates(self) -> list[dict[str, Any]]:
        self.__init_reminders()
        candidates: list[dict[str, Any]] = []
        state = companion_state.load()  # 只读判断，不做衰减
        now = time.time()

        # 原包固定提醒：喝水 45min / 休息 60min / 熬夜 23:30
        # 只判断、不重置：真正说出口后由 mark_reminder() 重置，
        # 否则被前端 busy/skipped 吞掉后要再等 45 分钟。
        if now - self._reminder_state['water'] >= 45 * 60:
            candidates.append({'kind': 'reminder', 'key': 'water',
                               'text': '该喝水了，顺手提醒一下对方也喝一口', 'weight': 4.0})
        if now - self._reminder_state['rest'] >= 60 * 60:
            candidates.append({'kind': 'reminder', 'key': 'rest',
                               'text': '坐了一会儿了，想提醒对方起来活动一下', 'weight': 3.0})
        hour = time.localtime(now).tm_hour
        minute = time.localtime(now).tm_min
        if hour == 23 and minute >= 30 and self._reminder_state['sleep'] < now - 24 * 3600:
            candidates.append({'kind': 'reminder', 'key': 'sleep',
                               'text': '很晚了，想催对方早点休息', 'weight': 5.0})

        # 到点提醒：今天/明天的安排，作为高权重候选
        import datetime
        now_dt = datetime.datetime.now()  # B-P2-11: 避免与上面的 float now 遮蔽
        today_words = ['今天', '今日', now_dt.strftime('%m月%d日')]
        tomorrow = now_dt + datetime.timedelta(days=1)
        tomorrow_words = ['明天', '明日', tomorrow.strftime('%m月%d日')]
        try:
            with memory_store.connect() as connection:
                schedules = connection.execute(
                    "SELECT text FROM assertions WHERE kind='schedule' AND visibility='normal' ORDER BY created_at DESC LIMIT 20"
                ).fetchall()
            for row in schedules:
                text = row['text']
                reminder_key = 'schedule:' + text[:40]
                if reminder_key in self.fired_today:
                    continue
                if any(word in text for word in today_words):
                    candidates.append({'kind': 'reminder', 'key': reminder_key, 'text': '今天的安排，该提醒了：' + text, 'weight': 3.0})
                elif any(word in text for word in tomorrow_words):
                    candidates.append({'kind': 'reminder', 'key': reminder_key, 'text': '明天的安排，可以提一句：' + text, 'weight': 1.5})
        except Exception:
            pass

        # 生活节点：她困了、累了
        if state['sleep_state'] == 'asleep':
            candidates.append({'kind': 'sleepy', 'text': '她刚醒，想说一句关于休息的事', 'weight': 0.7})
        elif state['fatigue'] > 70:
            candidates.append({'kind': 'tired', 'text': '她有点累，想提醒你一起歇一会儿', 'weight': 0.6})

        # 未完成 / 日程：从断言里取 schedule 类
        try:
            with memory_store.connect() as connection:
                schedules = connection.execute(
                    "SELECT text, last_mentioned_at FROM assertions WHERE kind='schedule' AND visibility='normal' ORDER BY created_at DESC LIMIT 5"
                ).fetchall()
            for row in schedules:
                candidates.append({'kind': 'schedule', 'text': '她想起一件事：' + row['text'], 'weight': 0.8})
        except Exception:
            pass

        # 纪念日 / 重要事实：高重要度断言
        try:
            with memory_store.connect() as connection:
                facts = connection.execute(
                    "SELECT text FROM assertions WHERE importance >= 0.7 AND visibility='normal' ORDER BY salience DESC LIMIT 3"
                ).fetchall()
            for row in facts:
                candidates.append({'kind': 'memory', 'text': '她想起：' + row['text'], 'weight': 0.5})
        except Exception:
            pass

        # 屏幕感知信号：只在开启时取，取到就消费一次。
        # 借鉴 Agentic Complex 的"观察到报错/等待/构建时主动说一句"。
        try:
            import observation as observation_store
            if observation_store.load_config()['enabled']:
                sig = observation_store.pending_signal()
                if sig:
                    kind = sig.get('kind', '')
                    title = str(sig.get('title', ''))[:80]
                    hints = {
                        'error': '你屏幕上好像有个报错，想提醒你看看',
                        'waiting': '你那边好像在等什么，想问一句',
                        'building': '你在忙编译/构建，想陪你等一会儿',
                    }
                    if kind in hints:
                        candidates.append({
                            'kind': 'observation',
                            'text': hints[kind] + ('（窗口：' + title + '）' if title else ''),
                            'weight': 3.5
                        })
        except Exception:
            pass

        return candidates

    def should_speak(self, dnd_busy: bool = False, chat_open: bool = False,
                     user_idle_sec: int = 0, rate: str = 'normal') -> dict[str, Any] | None:
        now = time.time()
        today = time.strftime('%Y-%m-%d', time.localtime(now))
        if today != self.day:
            self.day = today
            self.count_today = 0
            self.fired_today = set()
            self._save()

        if dnd_busy or chat_open:
            return None
        if user_idle_sec > 120:          # 原包：人不在电脑前
            return None
        # 起床宽限期：会话开始后30分钟内不主动打扰
        if 0 < user_idle_sec < 30:
            return None

        hour = time.localtime(now).tm_hour
        # B-P2-12: 深夜静默放进公共闸口，到点/喝水提醒也不再绕过（原先只在 else 分支）
        if (hour == 1 and time.localtime(now).tm_min >= 30) or 2 <= hour < 7:
            return None
        candidates = self.candidates()
        reminders = [item for item in candidates if item['kind'] == 'reminder']
        if reminders:
            candidates = reminders
        else:
            if now - self.last_spoken < self.cooldown:
                return None
            if now - self.last_user_chat < 10 * 60:   # 刚聊过不插话
                return None
            if self.count_today >= 10:                 # 每天上限
                return None
            # 原包：按频率 × 好感系数，每分钟判断一次
            factor = companion_state.band_factor(companion_state.load()['affection'])
            per_hour = RATE.get(rate, 1.0) * factor
            if random.random() > per_hour / 60:
                return None
            # 挑一个随机的"为什么想说话"理由
            # P-P2-1: {name} 指用户，替换成"你"会和主语"你"指代塌缩；改成"对方"
            reason = random.choice(IDLE_REASONS).replace('{name}', '对方')
            candidates = [{'kind': 'idle', 'text': reason, 'weight': 1.0}]

        if not candidates:
            return None
        candidates = [item for item in candidates if item['kind'] != self.last_kind] or candidates
        total = sum(item['weight'] for item in candidates)
        point = random.random() * total
        chosen = candidates[0]
        for item in candidates:
            point -= item['weight']
            if point <= 0:
                chosen = item
                break
        # 原包 inflight：选中即占住，避免 busy 跳过时每分钟重复问同一个
        if chosen.get('key'):
            self.fired_today.add(chosen['key'])
            self._save()
        return chosen

    def note_user_chat(self) -> None:
        self.last_user_chat = time.time()

    def mark_spoken(self, kind: str, key: str = '') -> None:
        self.last_spoken = time.time()
        self.last_kind = kind
        self.count_today += 1
        self.fired_today.add(key or kind)
        self._save()


proactive = Proactive()
