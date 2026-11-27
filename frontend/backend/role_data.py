# 按角色隔离用户数据：每个角色有自己的记忆 / 日程 / 状态，切角色时互不干扰。
# 设计：共享数据留在 data/ 根；角色专属数据放到 data/roles/<角色id>/。
# 这样不改各模块内部的"文件名"，只把它们用的路径常量指向角色目录即可。
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path
from typing import Iterable

from paths import DATA_DIR

ROLES_DIR = DATA_DIR / 'roles'
POINTER = DATA_DIR / 'active_role.json'
DEFAULT_ROLE = 'kanade'

# 需要按角色隔离的文件 / 目录（相对 data/ 或 data/roles/<角色>/）
ROLE_FILES = (
    'daily.json',        # 今日安排：切到新角色才生成，省 token
    'state.json',        # 生命状态（好感/精力/心情）
    'life_state.json',   # 生活状态
    'continuity.json',   # 称呼/锚点
    'proactive.json',    # 主动说话记录
    'speech.jsonl',      # 她说过的话（陪伴面板的 history）
    'reminders.json',    # 提醒（角色口吻）
    'weather_place.json',# 所在城市（角色各自记得）
    'games.json',        # 一起玩的记录
    'pet.db',            # 记忆库：timeline/assertions/core_facts/feedback_events
    'calendar.json',     # P1-4: 生活日程（按角色排）
)
# 明确共享：计费、素材库、配置、维护记录属于"用户"而非某个角色
SHARED = ('cost.json', 'maintenance.json', 'reactions.db', 'export.jsonl')


def active_role() -> str:
    """当前角色 id。读指针文件；没有就用默认。"""
    try:
        raw = json.loads(POINTER.read_text(encoding='utf-8'))
        rid = str(raw.get('role', '')).strip()
        if rid:
            return rid
    except Exception:
        pass
    return DEFAULT_ROLE


def safe_role_id(role_id: str | None) -> str | None:
    """校验角色 id：只允许 1-64 位字母数字/点/下划线/连字符，且不能是 . 或 ..。
    防止 /api/role/set 传入 '../../xxx' 造成数据目录穿越（审计 P0）。"""
    name = str(role_id or '').strip()
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,64}', name) or name in ('.', '..'):
        return None
    return name


def set_active_role(role_id: str) -> str:
    """切换角色：记录指针文件。数据文件本身不用搬——各模块通过 role_path() 自动读新目录。"""
    rid = safe_role_id(role_id) or DEFAULT_ROLE
    try:
        POINTER.parent.mkdir(parents=True, exist_ok=True)
        POINTER.write_text(json.dumps({'role': rid}, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass
    return rid


def role_dir(role_id: str | None = None) -> Path:
    """某角色的数据目录，确保存在。非法 id 回退到当前角色，杜绝目录穿越。"""
    rid = safe_role_id(role_id) or active_role()
    d = ROLES_DIR / rid
    try:
        d.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass
    return d


def role_path(filename: str, role_id: str | None = None) -> Path:
    """角色专属文件的实际路径。"""
    return role_dir(role_id) / filename


def shared_path(filename: str) -> Path:
    """共享文件的路径（不随角色变）。"""
    return DATA_DIR / filename


def migrate_legacy(role_id: str = DEFAULT_ROLE, names: Iterable[str] = ROLE_FILES) -> list[str]:
    """首次运行：把旧的全局文件搬到默认角色目录，避免丢数据。只搬目标不存在的文件。"""
    moved = []
    target = role_dir(role_id)
    for name in names:
        src = DATA_DIR / name
        dst = target / name
        if not src.exists() or dst.exists():
            continue
        try:
            shutil.move(str(src), str(dst))
            moved.append(name)
        except Exception:
            pass
    return moved


def ensure_migrated() -> None:
    """模块加载时调用一次：兼容老版本（数据还在 data/ 根目录）。"""
    try:
        if ROLES_DIR.exists() or POINTER.exists():
            return
        migrate_legacy(DEFAULT_ROLE)
    except Exception:
        pass


def ensure_role_file_migrated(name: str, role_id: str = DEFAULT_ROLE) -> None:
    """P1-4: 单个角色文件的补迁移。

    ensure_migrated() 只在首次（ROLES_DIR 不存在）全量搬迁 ROLE_FILES。
    后来新纳入隔离的文件，老用户已建过 roles 目录就不会再被搬。
    这里按文件补一次安全搬运：源在 data/ 根且目标不存在才动，绝不覆盖。
    """
    if name not in ROLE_FILES:
        return
    try:
        src = DATA_DIR / name
        dst = role_dir(role_id) / name
        if src.exists() and not dst.exists():
            shutil.move(str(src), str(dst))
    except Exception:
        pass


class RolePath:
    """动态路径代理：表现像 Path，但每次访问都解析到"当前角色"的实际文件。

    这样各模块里的 `PATH = DATA_DIR / 'daily.json'` 只要改成
    `PATH = RolePath('daily.json')`，其余 read_text / write_text / parent / exists
    全部不用动；切角色后自动读写新角色的文件。
    """
    def __init__(self, name: str, shared: bool = False):
        self._name = str(name)
        self._shared = bool(shared)

    def path(self) -> Path:
        return shared_path(self._name) if self._shared else role_path(self._name)

    @property
    def name(self) -> str:
        return self._name

    # —— 常用 Path 接口 ——
    def read_text(self, *a, **kw):
        return self.path().read_text(*a, **kw)

    def write_text(self, *a, **kw):
        p = self.path()
        p.parent.mkdir(parents=True, exist_ok=True)
        return p.write_text(*a, **kw)

    def read_bytes(self):
        return self.path().read_bytes()

    def write_bytes(self, data):
        p = self.path()
        p.parent.mkdir(parents=True, exist_ok=True)
        return p.write_bytes(data)

    def exists(self):
        return self.path().exists()

    def unlink(self, *a, **kw):
        p = self.path()
        if p.exists():
            return p.unlink(*a, **kw)

    def open(self, *a, **kw):
        p = self.path()
        p.parent.mkdir(parents=True, exist_ok=True)
        return p.open(*a, **kw)

    @property
    def parent(self) -> Path:
        return self.path().parent

    def __str__(self):
        return str(self.path())

    def __fspath__(self):
        return str(self.path())
