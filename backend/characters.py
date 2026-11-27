# 角色配置：每个角色一份 JSON（人设、模型、音色、称呼），支持热切换。
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from paths import DATA_DIR

ROOT = Path(__file__).resolve().parent
DIR = ROOT / 'characters'
# 审计 P1：用户对内置角色音色的改写不能写回程序目录（更新会覆盖、只读目录会失败）。
# 统一写到 userData 的覆盖目录，读取时优先用它。
OVERRIDE_DIR = DATA_DIR / 'characters'

# 角色包目录：与前端 character-packs.js 约定一致（用户数据根下的 character-packs/）。
# 后端启动时通过 PET_USER_DATA 注入用户数据根；独立启动时回退到程序目录。
try:
    import os as _os
    _ud = str(_os.environ.get('PET_USER_DATA', '') or '').strip()
    PACKS_DIR = (Path(_ud) if _ud else ROOT.parent) / 'character-packs'
except Exception:
    PACKS_DIR = ROOT.parent / 'character-packs'


def _safe_path(char_id: str) -> Path | None:
    """拒绝路径遍历：角色 id 只允许字母数字与 -_.，最长 64。"""
    name = str(char_id or '')
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,64}', name) or name in ('.', '..'):
        return None
    builtin = DIR / (name + '.json')
    if builtin.exists():
        return builtin
    pack = PACKS_DIR / name / 'character.json'
    if pack.exists():
        return pack
    return builtin


def list_chars() -> list[dict[str, Any]]:
    result = []
    seen = set()
    sources = list(DIR.glob('*.json')) if DIR.exists() else []
    # 角色包的配置文件名是 character.json，目录名才是 id
    if PACKS_DIR.exists():
        for d in PACKS_DIR.iterdir():
            if d.is_dir() and (d / 'character.json').exists():
                sources.append(d / 'character.json')
    # 内置优先：同名时包不覆盖内置列表项（前端会显示"角色包"标记区分）
    order = sorted(sources, key=lambda p: (0 if p.parent == DIR else 1, str(p)))
    for path in order:
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
            # 审计 P1：用户覆盖（音色等）优先，列表也要显示改过的值
            cid0 = data.get('id')
            ov = _override_path(cid0) if cid0 else None
            if ov and ov.exists():
                try:
                    data = json.loads(ov.read_text(encoding='utf-8'))
                except Exception:
                    pass
            cid = data.get('id')
            if cid and data.get('name') and cid not in seen:
                seen.add(cid)
                result.append({
                    'id': cid,
                    'name': data['name'],
                    'jaName': data.get('jaName', data['name']),
                    'theme': data.get('theme', ''),
                    'hasModel': bool(data.get('model')),
                    'hasVoice': bool(data.get('voice')),
                    'voice': data.get('voice', ''),
                    'personaLen': len(data.get('persona', '')),
                    'source': 'pack' if path.parent != DIR else 'builtin'
                })
        except Exception:
            continue
    return result


def get(char_id: str) -> dict[str, Any] | None:
    # 审计 P1：userData 里的用户覆盖优先于程序目录的内置文件
    ov = _override_path(char_id)
    if ov and ov.exists():
        try:
            return json.loads(ov.read_text(encoding='utf-8'))
        except Exception:
            pass
    path = _safe_path(char_id)
    if not path or not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except Exception:
        return None


def _override_path(char_id: str) -> Path | None:
    """用户改写存放路径（userData，可写）；非法 id 返回 None。"""
    name = str(char_id or '')
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,64}', name) or name in ('.', '..'):
        return None
    return OVERRIDE_DIR / (name + '.json')


def save(char_id: str, data: dict[str, Any]) -> None:
    # 审计 P1：一律写 userData 覆盖目录，不再改程序目录的内置角色文件
    path = _override_path(char_id)
    if not path:
        raise ValueError('角色 id 不合法')
    OVERRIDE_DIR.mkdir(parents=True, exist_ok=True)
    data['id'] = char_id
    try:
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception as exc:
        raise RuntimeError('保存角色设置失败：' + str(exc))


def apply_to_config(cfg: dict[str, Any], char_id: str) -> dict[str, Any]:
    """把角色配置写进主配置（persona / character / tts.voice），返回角色数据。"""
    char = get(char_id)
    if not char:
        raise ValueError('没有这个角色：' + str(char_id))
    if char.get('persona'):
        cfg['persona'] = char['persona']
    cfg['character'] = {
        'name': char.get('name', ''),
        'jaName': char.get('jaName', char.get('name', '')),
    }
    tts = dict(cfg.get('tts') or {})
    # 用户反馈 P1-6：角色未填 voice 时不能沿用上一个角色的克隆音色（speech: 开头），
    # 否则听起来像"A 用 B 的声音"。克隆音色由角色注入，普通音色（edge/openai）是全局默认。
    cur_voice = str(tts.get('voice') or '')
    if cur_voice and not cur_voice.startswith('speech:'):
        # 非克隆音色 = 用户配置的默认音色，记住它供后续无 voice 的角色恢复
        cfg['default_voice'] = cur_voice
    if char.get('voice'):
        tts['voice'] = char['voice']
    else:
        tts['voice'] = cfg.get('default_voice') or cur_voice
    cfg['tts'] = tts
    cfg['active_character'] = char_id
    return char
