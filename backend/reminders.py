# 她答应的提醒：一次性，触发即删；只记她真的答应过的事。
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from pathlib import Path
from role_data import RolePath, role_path

# 复查 P2-7：reminders.json 是整文件读改写。fastapi 端点跑线程池 + 第四轮起的
# 后台翻译线程（patch_ja）会与 add/list/remove 并发，交错时整文件覆盖会丢条目。
# 模块级锁把所有 load-modify-save 串行化；进程内有效，单后端进程够用。
_LOCK = threading.Lock()
from typing import Any

PATH = RolePath('reminders.json')
MAX_ITEMS = 30


def load() -> dict[str, Any]:
    try:
        data = json.loads(PATH.read_text(encoding='utf-8'))
        if not isinstance(data.get('items'), list):
            data['items'] = []
        # 审计 P1：单条脏 at（字符串/null）会让 add/list 的比较抛 TypeError
        # 在读取时统一净化，比在使用点逐个加 try 更彻底。
        clean = []
        for item in data['items']:
            if not isinstance(item, dict):
                continue
            try:
                item['at'] = float(item.get('at', 0))
            except (TypeError, ValueError, OverflowError):
                continue  # 丢掉无法解析的脏提醒，不影响其它条目
            clean.append(item)
        data['items'] = clean
        return data
    except Exception:
        return {'items': []}


def save(data: dict[str, Any]) -> None:
    try:
        PATH.parent.mkdir(parents=True, exist_ok=True)
        PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def add(at: float, say: str, ja: str = '') -> dict[str, Any]:
    # 复查 P2-7：整文件读改写全部进锁（见文件头说明）
    with _LOCK:
        data = load()
        items = [item for item in data['items'] if item.get('at', 0) > time.time() - 3 * 3600]
        item = {
            # B-P2-6: 毫秒时间戳 + 条数在同一毫秒并发会重号，导致 remove 一次删两条
            'id': uuid.uuid4().hex[:8],
            'at': float(at),
            'say': str(say)[:60],
            'ja': str(ja)[:80]
        }
        items.append(item)
        items.sort(key=lambda x: x.get('at', 0))
        data['items'] = items[-MAX_ITEMS:]
        save(data)
        return item


def list_items() -> list[dict[str, Any]]:
    with _LOCK:
        data = load()
        now = time.time()
        fresh = [item for item in data['items'] if item.get('at', 0) > now - 3 * 3600]
        if len(fresh) != len(data['items']):
            data['items'] = fresh
            save(data)
        return fresh


def remove(reminder_id: str) -> None:
    with _LOCK:
        data = load()
        data['items'] = [item for item in data['items'] if item.get('id') != reminder_id]
        save(data)


def patch_ja(reminder_id: str, ja: str) -> None:
    """2026-11-28 第四轮：登记走立即落盘、日语后台补翻的路径后，
    翻译线程用它把结果补进已登记的条目（触发时 renderer 拿 item.ja 播字幕）。
    条目已被 remove/过期清理时静默跳过。
    复查 P2-7：① 进锁，与 add/remove/list 串行；② RolePath 每次读写都解析"当前角色"，
    翻译期间切角色会把旧角色数据整文件覆盖到新角色文件——这里入口先固定本次操作的
    物理路径，读写都只走它，杜绝跨角色错写。"""
    fixed = role_path('reminders.json')
    with _LOCK:
        try:
            data = json.loads(fixed.read_text(encoding='utf-8')) if fixed.exists() else {'items': []}
        except Exception:
            return
        items = data.get('items') if isinstance(data.get('items'), list) else []
        for item in items:
            if isinstance(item, dict) and item.get('id') == reminder_id:
                item['ja'] = str(ja)[:80]
                try:
                    fixed.parent.mkdir(parents=True, exist_ok=True)
                    fixed.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
                except Exception:
                    pass
                return


def parse_user_reminder(text: str) -> dict[str, Any] | None:
    """从用户话里轻量提取提醒约定，不要求模型输出 JSON。"""
    text = str(text or '')
    if not any(word in text for word in ['提醒', '叫我', '记得叫', '别忘了叫']):
        return None
    now = time.time()
    at = None
    cn = {'十': 10, '二十': 20, '三十': 30, '四十': 40, '五十': 50, '六十': 60, '半': 0.5}
    m = re.search(r'(\d+|十|二十|三十|四十|五十|六十|半)\s*(分钟|分)\s*后', text)
    if m:
        raw = m.group(1)
        minutes = cn.get(raw, None) if raw in cn else int(raw)
        if minutes == 0.5:
            # B-P2-13: "半分钟后"=30 秒，原先当成 30 分钟，差 60 倍
            at = now + 30
        else:
            at = now + min(7 * 24 * 60, minutes) * 60
    if at is None:
        m = re.search(r'(\d{1,2})\s*[:：]\s*(\d{2})', text)
        if m:
            hour, minute = int(m.group(1)), int(m.group(2))
            if 0 <= hour <= 23 and 0 <= minute <= 59:
                candidate = time.mktime(time.localtime()[:3] + (hour, minute, 0, 0, 0, -1))
                if candidate <= now + 30:
                    candidate += 24 * 3600
                at = candidate
    if at is None:
        m = re.search(r'(明天|今晚|早上|下午|晚上)\s*(\d{1,2})?\s*[点:：]?\s*(\d{2})?', text)
        if m and (m.group(2) or m.group(3)):
            word = m.group(1)
            hour = int(m.group(2) or {'明天': 9, '今晚': 22, '早上': 8, '下午': 15, '晚上': 21}[word])
            minute = int(m.group(3) or 0)
            base = time.localtime()
            candidate = time.mktime((base.tm_year, base.tm_mon, base.tm_mday, hour, minute, 0, 0, 0, -1))
            if word == '明天':
                candidate += 24 * 3600
            if candidate <= now + 30:
                candidate += 24 * 3600
            at = candidate
    if at is None:
        # 有提醒意图但时间模糊：不猜，交给模型追问。
        if re.search(r'(\d{1,2}\s*[点时]|明天|后天|下周|改天)', text):
            return {'needs_clarify': True}
        return None
    say = re.split(r'[，,。！？!?]', text)
    say = next((s for s in say if '提醒' in s or '叫' in s), text)
    # 取“提醒我/叫我”之后的内容作为提醒正文；没有就取整句去掉时间词。
    phrase = re.search(r'(提醒我|叫我|记得叫我|别忘了叫我|提醒|叫)', say)
    if phrase:
        say = say[phrase.end():].strip()
    else:
        say = re.sub(r'^(你|帮我|请)?\s*(\d+|十|二十|三十|四十|五十|六十|半)\s*(分钟|分)\s*后\s*', '', say).strip()
    say = re.sub(r'^(的|一下|一声)\s*', '', say).strip()
    if not say:
        say = '时间到了。'
    return {'at': at, 'say': say[:60]}
