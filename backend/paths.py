# 用户数据路径：密钥与记忆统一放在 userData，和程序文件分离。
# 这样更新时只需覆盖程序目录，用户数据原样保留。
from __future__ import annotations

import os
import shutil
from pathlib import Path

# 后端自身所在目录（程序目录），用于定位程序自带资源
APP_DIR = Path(__file__).resolve().parent.parent

# 用户数据目录：由前端启动时通过 PET_USER_DATA 注入（Electron 的 app.getPath('userData')）。
# 独立启动后端（开发/测试）时回退到程序目录，保持旧行为。
_user_data_env = os.environ.get('PET_USER_DATA', '').strip()
USER_DATA = Path(_user_data_env) if _user_data_env else APP_DIR
DATA_DIR = USER_DATA / 'data'
CONFIG_PATH = USER_DATA / 'config.json'


def migrate_from_app_dir() -> None:
    """首次启动把旧版本放在程序目录里的 config.json / data/ 搬到 userData。

    只在 userData 里还没有对应文件时才搬，绝不覆盖已有数据；搬运用 shutil.move，
    成功后旧位置不再保留，避免下次更新误把旧数据又带一遍。
    """
    if USER_DATA == APP_DIR:
        return  # 没走外置（独立启动），无需迁移
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
    except Exception:
        return

    # 配置文件
    old_cfg = APP_DIR / 'config.json'
    if old_cfg.exists() and not CONFIG_PATH.exists():
        try:
            shutil.move(str(old_cfg), str(CONFIG_PATH))
        except Exception:
            pass

    # 数据文件：逐个搬，目标已存在的不覆盖。
    # 跳过 tts_cache：语音缓存是可再生的，且文件数量多，没必要迁移。
    old_data = APP_DIR / 'data'
    if old_data.exists():
        for item in old_data.iterdir():
            if item.name == 'tts_cache':
                continue
            dst = DATA_DIR / item.name
            if dst.exists():
                continue
            try:
                shutil.move(str(item), str(dst))
            except Exception:
                pass


migrate_from_app_dir()
