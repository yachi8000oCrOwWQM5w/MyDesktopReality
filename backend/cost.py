# F14 成本与延迟观测：只记事实，未知不写 0。
# 上游没给 token 就写 None；价格只做估算且明确标注。
from __future__ import annotations

import json
import threading
import time
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from paths import DATA_DIR
from typing import Any

COST_PATH = DATA_DIR / 'cost.json'
# B-P2-5: note() 是 load→append→save 全文件重写，多线程并发会互相覆盖
_NOTE_LOCK = threading.Lock()

# 仅用于粗估； unverified 会明确标出来，用户可覆盖。
DEFAULT_PRICE_PER_M = {
    'llm': None,
    'asr': None,
    'vision': None,
    'tts': None,
    'embedding': None,
    'rerank': None,
}


def _today() -> str:
    return datetime.now().strftime('%Y-%m-%d')


def load() -> dict[str, Any]:
    try:
        data = json.loads(COST_PATH.read_text(encoding='utf-8'))
        if data.get('date') != _today():
            data = {'date': _today(), 'calls': []}
    except Exception:
        data = {'date': _today(), 'calls': []}
    return data


def save(data: dict[str, Any]) -> None:
    try:
        COST_PATH.parent.mkdir(parents=True, exist_ok=True)
        COST_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def note(kind: str, model: str = '', elapsed: float = 0.0,
         prompt_tokens: Any = None, completion_tokens: Any = None, ok: bool = True) -> None:
    # B-P2-5: 同一进程内串行化整段 load/modify/save，避免并发丢记录
    with _NOTE_LOCK:
        data = load()
        data['calls'].append({
            'at': datetime.now().isoformat(timespec='seconds'),
            'kind': str(kind),
            'model': str(model)[:80],
            'elapsed': round(max(0.0, float(elapsed)), 3),
            'prompt_tokens': int(prompt_tokens) if isinstance(prompt_tokens, (int, float)) else None,
            'completion_tokens': int(completion_tokens) if isinstance(completion_tokens, (int, float)) else None,
            'ok': bool(ok),
        })
        data['calls'] = data['calls'][-500:]
        save(data)


class Timer:
    def __init__(self, kind: str, model: str = ''):
        self.kind = kind
        self.model = model
        self.start = time.monotonic()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        note(self.kind, self.model, time.monotonic() - self.start, ok=exc_type is None)
        return False

    def done(self, prompt_tokens: Any = None, completion_tokens: Any = None, ok: bool = True) -> None:
        note(self.kind, self.model, time.monotonic() - self.start,
             prompt_tokens, completion_tokens, ok)


def stats() -> dict[str, Any]:
    data = load()
    grouped: dict[str, dict[str, Any]] = defaultdict(lambda: {
        'calls': 0, 'ok': 0, 'elapsed': 0.0,
        'prompt_tokens': 0, 'completion_tokens': 0,
        'token_known': False, 'models': {}
    })
    for call in data.get('calls', []):
        kind = str(call.get('kind', 'other'))
        row = grouped[kind]
        row['calls'] += 1
        row['ok'] += 1 if call.get('ok') else 0
        # 审计 P2：cost.json 里字符串脏值不能让 /api/cost 500
        try:
            row['elapsed'] += float(call.get('elapsed') or 0)
        except (TypeError, ValueError, OverflowError):
            pass
        p, c = call.get('prompt_tokens'), call.get('completion_tokens')
        if isinstance(p, int) and isinstance(c, int):
            row['token_known'] = True
            row['prompt_tokens'] += p
            row['completion_tokens'] += c
        model = str(call.get('model') or '未知')
        row['models'][model] = row['models'].get(model, 0) + 1
    out = {}
    for kind, row in grouped.items():
        out[kind] = {
            'calls': row['calls'],
            'ok': row['ok'],
            'elapsed': round(row['elapsed'], 2),
            'prompt_tokens': row['prompt_tokens'] if row['token_known'] else None,
            'completion_tokens': row['completion_tokens'] if row['token_known'] else None,
            'price': DEFAULT_PRICE_PER_M.get(kind),
            'models': row['models'],
        }
    return {
        'date': data.get('date'),
        'total_calls': len(data.get('calls', [])),
        'kinds': out,
        'note': '耗时来自本机计时；token 只有上游返回时才统计；费用未配置单价时显示未知，不写 0。'
    }
