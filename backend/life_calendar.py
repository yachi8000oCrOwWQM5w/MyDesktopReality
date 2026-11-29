# 生活日历：阶段、节律与安排放在一张表里；记录是背景，不代表已经发生。
from __future__ import annotations

import json
from pathlib import Path
from paths import DATA_DIR
from typing import Any

# P1-4: 日程按角色隔离；补迁移保证老用户放在 data/ 根的历史日程归到默认角色
from role_data import RolePath, ensure_role_file_migrated
ensure_role_file_migrated('calendar.json')
PATH = RolePath('calendar.json')


def load() -> dict[str, Any]:
    try:
        data = json.loads(PATH.read_text(encoding='utf-8'))
        if not isinstance(data.get('records'), list):
            data['records'] = []
        return data
    except Exception:
        return {'records': []}


def save(data: dict[str, Any]) -> None:
    try:
        PATH.parent.mkdir(parents=True, exist_ok=True)
        PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def list_records() -> dict[str, Any]:
    """列出日历记录；周期规则展开成未来 12 个月的实例（不写回磁盘）。

    修复（2026-11-29）：后端过去只存 frequency 字段、不展开，导致
    weekly/monthly 事件只在起始月可见。前端按月过滤 start_date/end_date，
    所以这里生成对应月份的实例即可，原始规则记录保留不重复。
    """
    from datetime import date, timedelta

    data = load()
    out: list[dict[str, Any]] = []
    today = date.today()
    for rec in data['records']:
        out.append(rec)
        freq = str(rec.get('frequency') or '').lower()
        if freq not in ('weekly', 'monthly') or not rec.get('start_date'):
            continue
        try:
            start = date.fromisoformat(str(rec['start_date']).replace('.', '-'))
        except ValueError:
            continue
        # 生成从今天起 12 个月内的实例；weekly 每周一次，monthly 同日每月一次
        cursor = max(start, today)
        end_limit = date(today.year + 1, today.month, min(today.day, 28))
        seen: set[str] = set()
        if freq == 'weekly':
            # 从起始日对齐到最近的同一个星期几
            cursor = start + timedelta(weeks=max(0, (today - start).days // 7))
            while cursor <= end_limit:
                key = cursor.isoformat()
                if key not in seen and cursor >= today:
                    seen.add(key)
                    inst = dict(rec)
                    inst['start_date'] = inst['end_date'] = key
                    inst['_generated'] = True
                    out.append(inst)
                cursor += timedelta(weeks=1)
        else:  # monthly
            y, m = max(start, today).year, max(start, today).month
            for _ in range(13):
                day = start.day
                # 月末兜底：31 号在 2 月取当月最后一天
                import calendar as _cal
                day = min(day, _cal.monthrange(y, m)[1])
                key = date(y, m, day).isoformat()
                if key not in seen and date(y, m, day) >= today:
                    seen.add(key)
                    inst = dict(rec)
                    inst['start_date'] = inst['end_date'] = key
                    inst['_generated'] = True
                    out.append(inst)
                m += 1
                if m > 12:
                    m = 1
                    y += 1
    return {'records': out}


def add_or_update(payload: dict[str, Any]) -> dict[str, Any]:
    data = load()
    record = {
        'calendar_id': str(payload.get('calendar_id') or 'cal_' + str(len(data['records']) + 1)),
        'kind': str(payload.get('kind') or 'event'),
        'title': str(payload.get('title') or '')[:120],
        'start_date': str(payload.get('start_date') or ''),
        'end_date': str(payload.get('end_date') or ''),
        'start_time': str(payload.get('start_time') or ''),
        'end_time': str(payload.get('end_time') or ''),
        'frequency': str(payload.get('frequency') or 'weekly'),
    }
    if not record['title'] or not record['start_date']:
        return {'error': '需要标题和开始日期'}
    replaced = False
    for index, item in enumerate(data['records']):
        if item.get('calendar_id') == record['calendar_id']:
            data['records'][index] = record
            replaced = True
            break
    if not replaced:
        data['records'].append(record)
    save(data)
    return {'ok': True, 'record': record}


def remove(calendar_id: str) -> dict[str, Any]:
    data = load()
    data['records'] = [item for item in data['records'] if item.get('calendar_id') != calendar_id]
    save(data)
    return {'ok': True}
