# 她的每一天：今日安排 / 日记 / 梦境。
# 等价 companion 的"角色生活"，但只在我们运行时推进（关掉电脑就没有"昨晚"）。
from __future__ import annotations

import json
import logging
import random
import re
import urllib.request
from datetime import datetime
from pathlib import Path
from paths import DATA_DIR
from role_data import RolePath, ensure_migrated
ensure_migrated()
from typing import Any

DAILY_PATH = RolePath('daily.json')

# NEW-B-11: 用标准 logging 记录网络/解析失败。不 import main.log_error 以免循环导入；
# 日志会进入后端进程日志（启动器 stderr），不再让失败完全无声。
_LOG = logging.getLogger('daily')

PERSONA_SEED = '''你在生成一位 Live2D 桌宠今天的安排。她是深夜和朋友们一起做音乐的作曲担当，性格安静、含蓄、有责任感，喜欢作曲、听歌、整理乐谱，偶尔犯困。
今天她在你电脑桌面上陪你。安排要符合她的生活，也要有真实的生活质感：醒来的小动作、喝水、整理桌面、打开工程、旋律卡住、停下来听歌、翻谱子、给朋友发一句消息、深夜通信。不要上学放学（她是通信制高中）。不要每项都写"作曲"，每一项都要有具体的小动作和她自己的感受。

只输出 JSON，不要其他文字：
{"day":"今天的一句主题","items":[
 {"at":"08:30","end":"10:00","title":"这件事的短标题（4-8个字）","detail":"一整段叙事，2-4句，像在讲她那段时间里发生的小事：动作、物件、感受、走神，不要列表，不要标题化","status":"todo","mood":"平静","place":"书桌前","her_words":"她随口说的短句"},
 ...
]}
生成 10-12 项，时间从 08:00 到 23:30，按时间升序，间隔 1-2 小时。所有 status 一律写 todo，表示这是她的打算，不是已经发生的事实；当前时间 {now} 只用来决定条目的时间分布，不要据此编造已完成叙事。detail 写她此刻想做什么，不要写成过去已经做过；her_words 是随口说的打算。语气像她，不像日程表。
{history}'''

# P-P2-3: 日记/梦境种子按当前角色替换，不再写死"宵崎奏"
DIARY_SEED = '''你是{role}。根据今天真实发生的事写一篇简短的私人日记。用第一人称「わたし」的语感但写中文，像真的在写本子：可以提到今天的曲子、对方（用户）说了什么、屏幕上有趣的东西、自己的小情绪。要具体提到今天真实聊过的内容，不要空泛，不要流水账，不要像AI总结。60-120字。
你的人设摘要：{persona}
今天的真实对话：
{timeline}
只输出日记正文，不要标题。'''

DREAM_SEED = '''你是{role}，正在入睡。写一段很短的梦境（30-60字），抽象、音乐相关、有点超现实，像睡着了脑子还在播放旋律。如果下面有今天真实发生过的事，让梦隐约带上它的影子（不要直接复述）。你的人设摘要：{persona}。只输出梦境正文。
今天的经历：
{timeline}'''


def _call(config: dict[str, Any], system: str, user: str, max_tokens: int = 500) -> str:
    if not config.get('api_key'):
        return ''
    payload = {
        'model': config.get('model', ''),
        'messages': [
            {'role': 'system', 'content': system},
            {'role': 'user', 'content': user}
        ],
        'temperature': 0.8,
        'max_tokens': max_tokens
    }
    try:
        url = str(config.get('base_url', '')).rstrip('/') + '/chat/completions'
        request = urllib.request.Request(
            url, data=json.dumps(payload, ensure_ascii=False).encode('utf-8'), method='POST',
            headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + str(config['api_key'])}
        )
        data = json.loads(urllib.request.urlopen(request, timeout=45).read())
        return str(data['choices'][0]['message']['content']).strip()
    except Exception as exc:
        # NEW-B-11: 原来 except Exception: return '' 吞掉全部 HTTP/解析异常且不打日志，
        # 失败会静默回退到写死的默认行程，外层 main.py 的 try/except log_error 也永远
        # 捕获不到。这里补日志，保留返回 '' 的回退语义以免改变现有行为。
        _LOG.warning('daily._call 生成失败（将回退默认行程）: %s', exc, exc_info=True)
        return ''


def _parse_json(text: str) -> dict[str, Any] | None:
    start, end = text.find('{'), text.rfind('}')
    if start < 0 or end < 0:
        return None
    try:
        return json.loads(text[start:end + 1])
    except Exception:
        return None


def _norm_hhmm(raw: Any) -> str:
    """把 LLM 输出的 '8:30' / '08:30' / '8：30' 规范化成 'HH:MM'；
    解析不出合法时刻则置 '99:99'，让条目排到队尾（内容保留，只退出"当前项"判定）。"""
    m = re.match(r'^(\d{1,2})[:：](\d{1,2})', str(raw or '').strip())
    if not m:
        return '99:99'
    hour, minute = int(m.group(1)), int(m.group(2))
    if hour > 23 or minute > 59:
        return '99:99'
    return f'{hour:02d}:{minute:02d}'


def load() -> dict[str, Any]:
    try:
        data = json.loads(DAILY_PATH.read_text(encoding='utf-8'))
        today = datetime.now().strftime('%Y-%m-%d')
        if data.get('date') == today:
            # 审计 P2：items 被写坏成字符串/对象时，current_item/hint 会抛
            # AttributeError 并让当日安排上下文静默消失；读取时兜底为空列表。
            if not isinstance(data.get('items'), list):
                data['items'] = []
            return data
    except Exception:
        pass
    return {'date': '', 'theme': '', 'items': [], 'diary': '', 'dream': '', 'dream_for': ''}


def save(data: dict[str, Any]) -> None:
    try:
        DAILY_PATH.parent.mkdir(parents=True, exist_ok=True)
        DAILY_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def _user_name() -> str:
    """{name} 占位符的用户名，按 main.persona_text() 的同款口径读取。"""
    try:
        from paths import CONFIG_PATH
        data = json.loads(CONFIG_PATH.read_text(encoding='utf-8'))
        return str(data.get('user_name', '') or '你')
    except Exception:
        return '你'


def _active_role() -> str:
    try:
        import role_data as _rd
        return _rd.active_role()
    except Exception:
        return 'kanade'


def _clip_persona(persona: str, cap: int = 600) -> str:
    """P-P2-2: 硬截 600 字会砍掉人设最后一段纪律，改为按段落哨兵回退。"""
    if len(persona) <= cap:
        return persona
    cut = persona[:cap]
    marker = cut.rfind('\n\n【')
    if marker > cap // 2:
        cut = cut[:marker]
    return cut.rstrip() + '…'


def _role_brief(role_id: str) -> tuple[str, str]:
    """返回 (角色名, 已替换 {name} 的人设摘要)，供日程/日记/梦境共用。"""
    name = role_id
    persona_brief = ''
    try:
        import characters as _chars
        char = _chars.get(role_id)
        if char:
            name = str(char.get('name') or role_id)
            persona = str(char.get('persona') or '').strip()
            # P-P2-2: 人设里的 {name} 必须在注入前替换成用户名
            persona_brief = _clip_persona(persona.replace('{name}', _user_name()))
    except Exception:
        pass
    return name, persona_brief


def _story_seed(template: str, role_id: str) -> str:
    """P-P2-3: 日记/梦境模板填充当前角色名与人设摘要。"""
    name, persona_brief = _role_brief(role_id)
    return template.replace('{role}', name).replace('{persona}', persona_brief)


def _seed_for_role(now: str, history: str, role_id: str) -> str:
    """按当前角色生成人设种子，避免切到别的角色还写奏的日程。"""
    base = PERSONA_SEED
    name, persona_brief = _role_brief(role_id)
    if persona_brief:
        # 用人设原文替换写死的默认描述，保留后面的写作格式要求
        tail = '今天她在你电脑桌面上陪你' + base.split('今天她在你电脑桌面上陪你', 1)[1]
        base = f'你在生成 Live2D 桌宠"{name}"今天的安排。她的人设如下：\n{persona_brief}\n\n' + tail
    # 生活状态联动：打工/散心/休息会改变今天能安排什么，也要让 place 字段对得上（只给语气提示，不报数字）
    try:
        import state as _state
        eco = _state.life_snapshot(_state.load())
        hints = []
        if eco.get('work'):
            hints.append('她这会儿在外面忙' + str(eco['work'].get('name') or '') + '，今天别安排太满')
        if eco.get('outing'):
            hints.append('她现在在' + str(eco['outing'].get('scene_name') or '外面') + '散心，'
                         '这一步的 place 要写那个地方，别写"床上/书桌前"')
        if eco.get('sleep_state') in ('asleep', 'napping'):
            hints.append('她正在休息，安排里留点安静的事')
        elif eco.get('sleep_state') == 'drowsy' or float(eco.get('late_night') or 0) > 0.5:
            hints.append('她有点困或熬了夜，今天别安排太满')
        if eco.get('energy') is not None and eco['energy'] < 30:
            hints.append('她精力不太够，今天适合慢一点')
        if hints:
            base += ('\n\n【今天她的实际状态（写日程时 place 字段要和这里对得上，不要出现人在外面、'
                     '日程却写在家里的错位）】' + '；'.join(hints) + '。')
    except Exception:
        pass
    return base.replace('{now}', now).replace('{history}', history or '')


def ensure_today(config: dict[str, Any], force: bool = False, history: str = '') -> dict[str, Any]:
    data = load()
    today = datetime.now().strftime('%Y-%m-%d')
    same_day = data.get('date') == today
    if same_day and data.get('items') and not force:
        return data

    now = datetime.now().strftime('%Y-%m-%d %H:%M')
    seed = _seed_for_role(now, history, _active_role())
    result = _parse_json(_call(config, seed, '生成今天的安排。', 2400))
    items = result.get('items', []) if result else []
    if not isinstance(items, list):
        items = []
    allowed = {'done', 'doing', 'todo', 'cancelled'}
    data = {
        'date': today,
        'theme': str(result.get('day', '')).replace('今天的一句主题：', '').replace('今天的一句主题:', '')[:100] if result else '',
        'items': [
            {
                # 时间规范化：LLM 会输出 '8:30' 这类无前导零格式，原样存会让
                # current_item 的字典序比较错乱（'8:30' > '23:00'，审计 P1-14）
                'at': _norm_hhmm(item.get('at', '')),
                'end': _norm_hhmm(item.get('end', '')),
                # 模型偶尔漏 title 时从 detail 兜底截一个短标题，避免整条被丢弃
                'title': (str(item.get('title', '')).strip() or str(item.get('detail', ''))[:8])[:40],
                'detail': str(item.get('detail', ''))[:300],
                'status': str(item.get('status', 'todo')) if str(item.get('status', 'todo')) in allowed else 'todo',
                'mood': str(item.get('mood', ''))[:16],
                'place': str(item.get('place', ''))[:24],
                'her_words': str(item.get('her_words', ''))[:100]
            }
            for item in items[:12] if isinstance(item, dict) and (item.get('title') or item.get('detail'))
        ],
        'diary': str(data.get('diary', '')) if same_day else '',
        'dream': str(data.get('dream', '')) if same_day else '',
        'dream_for': str(data.get('dream_for', '')) if same_day else ''
    }
    if not data['items']:
        data['items'] = [
            {'at': '08:30', 'end': '09:30', 'title': '醒来，先喝口水', 'detail': '想着起来后先喝口水，让自己清醒一点。窗帘缝里透进来的光有点亮，她眯了眯眼，把枕头往旁边挪了挪，才慢慢坐起来。', 'status': 'todo', 'mood': '困', 'place': '书桌前', 'her_words': '……嗯，先醒一下。'},
            {'at': '09:30', 'end': '11:00', 'title': '整理昨晚的谱子', 'detail': '打算把散在各处的乐谱页按顺序排好，铅笔标记重新理一遍。有一页边角卷起来了，她用指腹压了好几次，还是没压平。', 'status': 'todo', 'mood': '平静', 'place': '谱子旁', 'her_words': '昨晚那几小节还是乱的。'},
            {'at': '11:00', 'end': '12:30', 'title': '打开工程文件', 'detail': '想打开电脑里的工程，先试听昨晚卡住的那段。耳机刚戴上时有一点电流声，她等了两秒，声音才稳下来。', 'status': 'todo', 'mood': '专注', 'place': '耳机里', 'her_words': '从这里开始就好。'},
            {'at': '12:30', 'end': '14:00', 'title': '简单吃点东西', 'detail': '打算泡杯茶，随便垫一点，不太想离开座位。茶杯放在键盘旁边，她喝一口就放下，又继续盯着屏幕。', 'status': 'todo', 'mood': '平静', 'place': '书桌前', 'her_words': '先垫一下就行。'},
            {'at': '14:00', 'end': '15:30', 'title': '改主旋律', 'detail': '想把副歌前一句的音符往上挪两格，看会不会更亮。她反复拖了几次，每次都嫌不够，又把第一个音改回原样。', 'status': 'todo', 'mood': '专注', 'place': '书桌前', 'her_words': '这里……好像可以再亮一点。'},
            {'at': '15:30', 'end': '17:00', 'title': '卡住，停下来听歌', 'detail': '如果又卡住，就摘下耳机听点别的换换脑子。她随手点了一首老曲子，听到一半忽然停住，把那句旋律记在便签上。', 'status': 'todo', 'mood': '有点烦', 'place': '耳机里', 'her_words': '算了，先听听别的。'},
            {'at': '17:00', 'end': '18:30', 'title': '翻旧谱子找灵感', 'detail': '想去翻翻去年写废的草稿，也许有一句和弦还能用。纸页翻过去时有很轻的沙沙声，她在某一页停了很久。', 'status': 'todo', 'mood': '平静', 'place': '谱子旁', 'her_words': '这个以前怎么没写完。'},
            {'at': '18:30', 'end': '20:00', 'title': '给朋友发一句消息', 'detail': '想发一句很短的话，然后看看有没有人回。光标在输入框里闪了好几下，她才按下发送，又把手机翻了过去。', 'status': 'todo', 'mood': '紧张', 'place': '通信界面', 'her_words': '……在吗。'},
            {'at': '20:00', 'end': '21:30', 'title': '把桌面收干净', 'detail': '把喝完的杯子和散落的笔归位，屏幕亮度调低一点。收拾完她往后靠了靠，房间安静得只剩电脑风扇的声音。', 'status': 'todo', 'mood': '平静', 'place': '书桌前', 'her_words': '太乱了，集中不了。'},
            {'at': '21:30', 'end': '23:00', 'title': '再听一遍今天的旋律', 'detail': '想从头放一遍，看看能不能留下一段满意的。听到中间她轻轻跟着哼了一句，又立刻停住，像是怕打扰到谁。', 'status': 'todo', 'mood': '开心', 'place': '耳机里', 'her_words': '这一句……还行吧。'},
            {'at': '23:00', 'end': '23:30', 'title': 'Nightcord 通信', 'detail': '打算打开通信界面，等大家的声音一个个进来。房间慢慢热闹起来，她本来想说的话忽然就不急了。', 'status': 'todo', 'mood': '平静', 'place': '通信界面', 'her_words': '我来了。'},
            {'at': '23:30', 'end': '00:00', 'title': '睡前记一句', 'detail': '关掉工程前，想在备忘录里写下一句明天要试的和弦。灯已经调暗了，她盯着屏幕看了几秒，才把那句写下去。', 'status': 'todo', 'mood': '困', 'place': '书桌前', 'her_words': '明天……再试一次。'}
        ]
    if not data['theme']:
        data['theme'] = '今天的一点安静工作'
    save(data)
    return data


def current_item(data: dict[str, Any]) -> dict[str, Any] | None:
    now = datetime.now().strftime('%H:%M')
    items = data.get('items', [])
    current = None
    for item in items:
        # 兼容旧 daily.json 里已落盘的 '8:30' 等未规范时间：比较前先规范化；
        # 无法解析的条目跳过，不能让它提前 break 挡住后面真正的当前项
        at = _norm_hhmm(item.get('at', ''))
        if at == '99:99':
            continue
        if at <= now:
            current = item
        else:
            break
    if current and current.get('status') != 'done':
        current['status'] = 'doing'
    for item in items:
        if item is not current and item.get('status') == 'doing':
            item['status'] = 'done'
    return current


def hint(data: dict[str, Any]) -> str:
    current = current_item(data)
    if not current:
        return ''
    parts = ['【她今天的安排：' + current.get('title', '')]
    if current.get('detail'):
        parts.append('她现在的打算：' + current['detail'][:60])
    if current.get('mood'):
        parts.append('心情：' + current['mood'])
    if current.get('her_words'):
        # P-P1-4: her_words 是生成时虚构的"打算"，不是她真说出口的话
        parts.append('她想说的话（还没说出口）：' + current['her_words'])
    upcoming = [item for item in data.get('items', []) if item.get('status') == 'todo' and item is not current]
    if upcoming:
        parts.append('之后：' + '、'.join(item.get('title', '') for item in upcoming[:2]))
    parts.append('这是她自己的生活，不是对方说的话；只在相关时自然提起，不要报时间表。】')
    return '\n'.join(parts)


def write_diary(config: dict[str, Any], timeline_text: str, force: bool = False) -> str:
    """Amadeus 纪律：23点后 + 当天真说过话 + 当天没写过，三条件全真才写。"""
    data = load()
    if data.get('diary'):
        return data['diary']
    now = datetime.now()
    if not force:
        if now.hour < 23:
            return ''  # 没到睡前
        if not timeline_text or len(timeline_text.strip()) < 20:
            return ''  # 安静的一天不留空条目
    # P-P2-3: 日记按当前角色写，而不是永远写宵崎奏
    seed = _story_seed(DIARY_SEED, _active_role()).replace(
        '{timeline}', (timeline_text or '（今天没什么特别的事）')[:3000])
    diary = _call(config, seed, '根据上面的真实对话写今天的日记。', 400)
    if not diary:
        diary = '今天写旋律的时候卡了很久。不过对方在旁边，好像也没那么烦。'
    data['diary'] = diary[:500]
    data['dream_for'] = ''
    save(data)
    return data['diary']


def write_dream(config: dict[str, Any], timeline_text: str = '') -> str:
    data = load()
    today = datetime.now().strftime('%Y-%m-%d')
    if data.get('dream_for') == today and data.get('dream'):
        return data['dream']
    # P-P2-3: 梦境同样跟随当前角色
    seed = _story_seed(DREAM_SEED, _active_role()).replace(
        '{timeline}', (timeline_text or '（今天很安静）')[:600])
    dream = _call(config, seed, '入睡。', 200)
    if not dream:
        dream = random.choice([
            '梦见一串怎么也写不完的旋律，醒来时还在哼。',
            '梦里乐谱的格子一直往下延伸，像深夜的通信记录。'
        ])
    data['dream'] = dream[:300]
    data['dream_for'] = today
    save(data)
    return data['dream']


def status() -> dict[str, Any]:
    data = load()
    return {
        'date': data.get('date'),
        'theme': data.get('theme', ''),
        'items': data.get('items', []),
        'diary': data.get('diary', ''),
        'dream': data.get('dream', '')
    }
