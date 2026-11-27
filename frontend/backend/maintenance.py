# M6：睡眠维护 + JSONL 导出（不做审计，按沟通结论）。
from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from pathlib import Path
from paths import DATA_DIR
from typing import Any

import decay as memory_decay
import memory as memory_store
from role_data import RolePath  # P1-4: 导出时读取当前角色的文件

# 审计 P1：导出内容含当前角色数据，路径必须按角色隔离，
# 否则切角色后再次导出会覆盖前一个角色的备份。
EXPORT_PATH = RolePath('export.jsonl')
LAST_RUN_PATH = DATA_DIR / 'maintenance.json'


def run() -> dict[str, Any]:
    result: dict[str, Any] = {'at': datetime.now().isoformat(timespec='seconds')}

    result['classification'] = memory_decay.decay_classification()
    result['decay'] = memory_decay.run_decay()

    with memory_store.connect() as connection:
        # 归档已总结的旧时间线（>30天），未总结的永不清理
        cutoff = (datetime.now() - __import__('datetime').timedelta(days=30)).isoformat(timespec='seconds')
        cursor = connection.execute(
            "DELETE FROM timeline WHERE summarized = 1 AND at < ?", (cutoff,)
        )
        result['old_events_removed'] = cursor.rowcount
        # WAL checkpoint
        try:
            connection.execute('PRAGMA wal_checkpoint(PASSIVE)')
        except Exception:
            pass

    LAST_RUN_PATH.parent.mkdir(parents=True, exist_ok=True)
    LAST_RUN_PATH.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    return result


def export() -> dict[str, Any]:
    """导出 JSONL：断言、时间线、核心档案、反馈、日程。不含 API key 和向量。"""
    lines: list[str] = []
    with memory_store.connect() as connection:
        for row in connection.execute('SELECT * FROM assertions'):
            data = dict(row)
            data.pop('vector', None)
            lines.append(json.dumps({'type': 'assertion', 'data': data}, ensure_ascii=False))
        for row in connection.execute('SELECT * FROM timeline'):
            lines.append(json.dumps({'type': 'timeline', 'data': dict(row)}, ensure_ascii=False))
        for row in connection.execute('SELECT * FROM core_facts'):
            lines.append(json.dumps({'type': 'core_fact', 'data': dict(row)}, ensure_ascii=False))
        for row in connection.execute('SELECT * FROM feedback_events'):
            lines.append(json.dumps({'type': 'feedback', 'data': dict(row)}, ensure_ascii=False))

    try:
        # P1-4: 导出当前角色的日记/安排，不能读 data/ 根目录的旧全局文件
        daily_path = RolePath('daily.json')
        if daily_path.exists():
            lines.append(json.dumps({'type': 'daily', 'data': json.loads(daily_path.read_text(encoding='utf-8'))}, ensure_ascii=False))
    except Exception:
        pass

    EXPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    EXPORT_PATH.write_text('\n'.join(lines), encoding='utf-8')
    return {'path': str(EXPORT_PATH), 'lines': len(lines), 'bytes': EXPORT_PATH.stat().st_size}
