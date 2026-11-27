# 模型档位：自有网关 / 官方 API / 自定义，一次切换，全链路生效。
# 设计原则：不砍内容；档位只换 base_url/api_key/model，不改 prompt、max_tokens、记忆等逻辑。
from __future__ import annotations

from copy import deepcopy
from typing import Any

# 每个档位可为不同用途指定不同 provider；缺省项回落到 llm。
SLOTS = ('llm', 'embedding', 'rerank', 'summarizer', 'asr', 'vision')

DEFAULT_PROFILES: dict[str, dict[str, Any]] = {
    'campus': {'label': '自有网关（自建/学校/公司内部，可能限流）'},
    'official': {'label': '官方 API（不限量，需付费）'},
    'custom': {'label': '自定义'},
}


def profiles(cfg: dict[str, Any]) -> dict[str, Any]:
    return cfg.get('profiles') or {}


def active(cfg: dict[str, Any]) -> str:
    name = str(cfg.get('active_profile') or 'campus')
    return name if name in profiles(cfg) else 'campus'


def get(cfg: dict[str, Any], slot: str) -> dict[str, Any]:
    """取当前档位下某个用途的实际 provider 配置。"""
    name = active(cfg)
    entry = profiles(cfg).get(name) or {}
    # 档位内可以写 {"llm": {...}, "summarizer": {...}}，也可以只写 {"llm": {...}} 让其它槽回落。
    selected = entry.get(slot)
    if selected is None:
        # 档位没定义这个用途：回落到顶层原配置（不是档位 llm），避免 official 档位把翻译/总结一起切空。
        return deepcopy(cfg.get(slot) or cfg.get('llm') or {})
    merged = deepcopy(cfg.get(slot) or {})
    merged.update(deepcopy(selected))
    return merged


def list_profiles(cfg: dict[str, Any]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for name, entry in profiles(cfg).items():
        result[name] = {
            'label': entry.get('label', DEFAULT_PROFILES.get(name, {}).get('label', name)),
            'slots': [s for s in SLOTS if s in entry],
        }
    result.setdefault('campus', {'label': DEFAULT_PROFILES['campus']['label'], 'slots': []})
    result.setdefault('official', {'label': DEFAULT_PROFILES['official']['label'], 'slots': []})
    return {'active': active(cfg), 'profiles': result}


def effective_config(cfg: dict[str, Any]) -> dict[str, Any]:
    """返回把当前档位合并进顶层字段后的配置副本，供按 config dict 取 provider 的模块使用。"""
    merged = deepcopy(cfg)
    for slot in SLOTS:
        merged[slot] = get(cfg, slot)
    return merged


def switch(cfg: dict[str, Any], name: str) -> str:
    if name not in profiles(cfg):
        raise ValueError('未配置的档位：' + str(name))
    cfg['active_profile'] = name
    return name
