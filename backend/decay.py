# M4：分层衰减、三档 decay_class、措辞降级、反馈闭环。
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta
from typing import Any

import memory as memory_store

DECAY_DAYS = {
    'normal': 90,
    'slow': 365,
    'none': None,
}
FUZZY_DAYS = 180
VAGUE_DAYS = 540


def fingerprint(text: str) -> str:
    return hashlib.sha1(' '.join(str(text).split()).encode('utf-8')).hexdigest()[:16]


def classify(kind: str, text: str, importance: float) -> str:
    """按文档三档：承诺/关系/伤疤/创作 slow，明确记住 none，其余 normal。"""
    if '记住' in text or '永远' in text or importance >= 0.95:
        return 'none'
    if kind in ('schedule', 'open_loop', 'relation', 'creative') or any(
        word in text for word in ['约定', '答应', '承诺', '第一次', '难过', '生气', '伤']
    ):
        return 'slow'
    return 'normal'


def decay_classification() -> dict[str, int]:
    """给未分类的断言补 decay_class 和 fingerprint。"""
    updated = 0
    with memory_store.connect() as connection:
        rows = connection.execute(
            "SELECT id, kind, text, importance, decay_class FROM assertions"
        ).fetchall()
        for row in rows:
            need_class = not row['decay_class'] or row['decay_class'] == 'normal'
            new_class = classify(row['kind'], row['text'], row['importance'] or 0.5)
            fp = fingerprint(row['text'])
            if need_class and new_class != 'normal':
                connection.execute(
                    'UPDATE assertions SET decay_class = ?, fingerprint = ? WHERE id = ?',
                    (new_class, fp, row['id'])
                )
                updated += 1
            else:
                connection.execute('UPDATE assertions SET fingerprint = ? WHERE id = ?', (fp, row['id']))
    return {'reclassified': updated}


def run_decay() -> dict[str, int]:
    """salience 分档下降；降到底归档（不删除）。"""
    now = datetime.now()
    archived = 0
    reduced = 0
    with memory_store.connect() as connection:
        rows = connection.execute(
            "SELECT id, decay_class, salience, last_mentioned_at, visibility FROM assertions WHERE visibility != 'archived'"
        ).fetchall()
        for row in rows:
            decay_class = row['decay_class'] or 'normal'
            days = DECAY_DAYS.get(decay_class)
            if days is None:
                continue
            try:
                last = datetime.fromisoformat(row['last_mentioned_at'])
            except Exception:
                continue
            elapsed = (now - last).days
            if elapsed < days // 3:
                continue
            # 每过 1/3 周期降一档
            steps = elapsed // max(1, days // 3)
            new_salience = max(0.0, (row['salience'] or 1.0) * (0.7 ** steps))
            if new_salience < 0.12:
                connection.execute(
                    "UPDATE assertions SET salience = ?, visibility = 'archived' WHERE id = ?",
                    (new_salience, row['id'])
                )
                archived += 1
            elif abs(new_salience - (row['salience'] or 1.0)) > 0.01:
                connection.execute('UPDATE assertions SET salience = ? WHERE id = ?', (new_salience, row['id']))
                reduced += 1
    return {'archived': archived, 'reduced': reduced}


def wording_hint(text: str, created_at: str, decay_class: str) -> str:
    """措辞降级：只影响注入措辞，不改存储。"""
    if decay_class in ('none', 'slow'):
        return text
    try:
        age = (datetime.now() - datetime.fromisoformat(created_at)).days
    except Exception:
        return text
    if age >= VAGUE_DAYS:
        return '（模糊印象）好像有这么回事：' + text
    if age >= FUZZY_DAYS:
        return '（细节已模糊，只记得大意）' + text
    return text


def record_feedback(assertion_id: str, signal: str) -> dict[str, Any]:
    """文档：accept/comfort 提高显著性；deny/correct 降可提性并设 avoid_unless_asked。"""
    valid = {'accept', 'comfort', 'deny', 'correct'}
    if signal not in valid:
        return {'ok': False, 'error': '无效 signal'}
    with memory_store.connect() as connection:
        connection.execute(
            'INSERT INTO feedback_events (assertion_id, signal, at) VALUES (?, ?, ?)',
            (assertion_id, signal, datetime.now().isoformat(timespec='seconds'))
        )
        row = connection.execute('SELECT salience, importance, mention_policy FROM assertions WHERE id = ?', (assertion_id,)).fetchone()
        if not row:
            return {'ok': False, 'error': '断言不存在'}

        salience = row['salience'] or 1.0
        importance = row['importance'] or 0.5
        policy = row['mention_policy'] or 'soft_echo'
        if signal in ('accept', 'comfort'):
            salience = min(1.0, salience + 0.1)
            importance = min(1.0, importance + 0.05)
        else:
            salience = max(0.05, salience - 0.25)
            policy = 'avoid_unless_asked'
        connection.execute(
            'UPDATE assertions SET salience = ?, importance = ?, mention_policy = ?, last_reinforced_at = ? WHERE id = ?',
            (salience, importance, policy, datetime.now().isoformat(timespec='seconds'), assertion_id)
        )
    return {'ok': True, 'signal': signal, 'policy': policy}


def merge_or_supersede(kind: str, text: str, source_ids: list[int], importance: float) -> str:
    """同断言合并来源；单值属性（称呼/生日/住址）改口用 supersedes 指向旧值。"""
    fp = fingerprint(text)
    with memory_store.connect() as connection:
        existing = connection.execute('SELECT id, source_ids FROM assertions WHERE fingerprint = ?', (fp,)).fetchone()
        if existing:
            merged = sorted(set(json.loads(existing['source_ids'] or '[]') + source_ids))
            connection.execute(
                'UPDATE assertions SET source_ids = ?, last_mentioned_at = ? WHERE id = ?',
                (json.dumps(merged), datetime.now().isoformat(timespec='seconds'), existing['id'])
            )
            return 'merged'

        single_value = kind in ('user', 'preference') and any(
            key in text for key in ['叫', '生日', '住', '专业', '名字', '岁']
        )
        if single_value:
            previous = connection.execute(
                "SELECT id FROM assertions WHERE kind = ? AND mention_policy != 'avoid_unless_asked' ORDER BY created_at DESC LIMIT 1",
                (kind,)
            ).fetchone()
            if previous:
                new_id = 'a_' + fp
                connection.execute(
                    '''INSERT OR IGNORE INTO assertions
                       (id, kind, text, importance, salience, decay_class, visibility,
                        mention_policy, source_ids, fingerprint, created_at, last_mentioned_at)
                       VALUES (?, ?, ?, ?, 1.0, ?, 'normal', 'soft_echo', ?, ?, ?, ?)''',
                    (new_id, kind, text, importance, classify(kind, text, importance),
                     json.dumps(source_ids), fp, datetime.now().isoformat(timespec='seconds'),
                     datetime.now().isoformat(timespec='seconds'))
                )
                connection.execute('UPDATE assertions SET supersedes_id = ? WHERE id = ?', (previous['id'], new_id))
                return 'superseded'
    return 'new'
