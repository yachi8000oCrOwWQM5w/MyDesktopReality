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
    data = load()
    return {'records': data['records']}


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
