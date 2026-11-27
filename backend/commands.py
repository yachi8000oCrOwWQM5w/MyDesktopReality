# 聊天里叫她做事：本地确定性指令识别。
# 作为 LLM "do" 字段的补充——明确的指令本地直接认，不依赖模型、不花钱、零延迟。
# 只认不太可能误伤正常闲聊的说法；模糊说法交给 LLM 判断。
from __future__ import annotations

import re
from typing import Any


def _role_alias_map() -> dict[str, str]:
    """从角色 JSON 动态构建"中文名/日文名 → id"别名表，支持角色包新增的角色。
    内置别名兜底（用户习惯喊"奏"而不一定是全名）。"""
    aliases: dict[str, str] = {
        '绘名': 'ena', '奏': 'kanade', '真冬': 'mafuyu', '初音': 'miku', '未来': 'miku',
        '瑞希': 'mizuki', '一歌': 'ichika', '咲希': 'saki', '穗波': 'honami', '志步': 'shiho',
    }
    try:
        import characters as character_store
        for c in character_store.list_chars():
            cid = str(c.get('id', ''))
            if not cid:
                continue
            for key in ('name', 'jaName'):
                v = str(c.get(key, '') or '').strip()
                if v and v not in ('未知',):
                    aliases[v] = cid
    except Exception:
        pass
    return aliases


def detect(text: str) -> list[dict[str, Any]]:
    """从用户这句话里认出明确的控制指令；没有就返回空列表。"""
    t = str(text or '').strip()
    if not t:
        return []
    out: list[dict[str, Any]] = []

    def add(cmd: str, **kw: Any) -> None:
        if not any(a['cmd'] == cmd for a in out):
            out.append(dict(cmd=cmd, **kw))

    # 静音 / 恢复声音（先判"取消/恢复"，否则"取消静音"会被"静音"误命中）
    if re.search(r'取消静音|别静音|不要静音|不用静音|解除静音|恢复(声音|语音)|打开声音|开启声音|可以说(话|了)', t):
        add('mute', on=False)
    elif re.search(r'(先)?别(出声|说话|发声)|闭嘴|安静点|静音|不要发出声音', t):
        add('mute', on=True)

    # 大小
    if re.search(r'变小|小一点|小点|缩小', t):
        add('size', to='small')
    elif re.search(r'变大|大一点|大点|放大', t):
        add('size', to='large')
    elif re.search(r'正常大小|恢复(原来)?大小|中等大小', t):
        add('size', to='medium')

    # 打电话 / 打瞌睡 / 聊天
    if re.search(r'打个?电话|语音通话|通话吧|打电话', t):
        add('call')
    if re.search(r'打(个)?瞌睡|去睡(一)?会儿|困了就睡|休息一下吧', t):
        add('sleep')

    # 换角色：只在明确说"换成/让XX来/换XX说话"时触发，避免把提到名字当指令
    _roles = _role_alias_map()
    if re.search(r'换成|换为|切换到|让.{0,4}(来|说话|回答|陪)|叫.{0,4}(来|说话)', t):
        # 长名字优先，避免"宵崎奏"被"奏"抢先匹配到别的角色
        for _alias in sorted(_roles, key=len, reverse=True):
            _cid = _roles[_alias]
            if _alias in t:
                add('character', to=_cid)
                break

    # 换装：明确说"穿/换 XX 服"
    if re.search(r'穿|换|套上', t):
        if re.search(r'制服', t):
            add('outfit', to='uniform')
        elif re.search(r'校服', t):
            add('outfit', to='school')
        elif re.search(r'乐队服|团服', t):
            add('outfit', to='unit')
        elif re.search(r'常服|便服|日常服', t):
            add('outfit', to='default')

    return out[:4]
