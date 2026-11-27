# 今日天气（内置功能，源自 SEKAI 桌宠插件 weather-brief v1.0.1）
# 只用标准库 urllib，不需要 API 密钥；数据来自 Open-Meteo。
from __future__ import annotations

import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path
from role_data import RolePath, active_role
from typing import Any

PLACE_PATH = RolePath('weather_place.json')

GEOCODE_API = 'https://geocoding-api.open-meteo.com/v1/search'
FORECAST_API = 'https://api.open-meteo.com/v1/forecast'
HTTP_TIMEOUT = 8
CACHE_MS = 10 * 60 * 1000

FAIL_TEXT = '我没有办法看到你所在地的天气。'
ASK_CITY = '你所在的城市是哪里？告诉我城市名就好，比如「杭州」。'
CONFIRM_CITY = lambda name: f'记住了，你在{name}。以后问我「今天天气怎么样」就好。'

WMO = {
    0: '晴', 1: '晴间多云', 2: '多云', 3: '阴', 45: '有雾', 48: '有雾凇',
    51: '有毛毛雨', 53: '有毛毛雨', 55: '毛毛雨下个不停',
    56: '有冻毛毛雨', 57: '冻毛毛雨下个不停',
    61: '有小雨', 63: '有中雨', 65: '有大雨', 66: '有冻雨', 67: '有较强的冻雨',
    71: '有小雪', 73: '有中雪', 75: '有大雪', 77: '有雪粒',
    80: '有阵雨', 81: '有较强阵雨', 82: '有暴雨', 85: '有阵雪', 86: '有较强阵雪',
    95: '有雷阵雨', 96: '有雷阵雨和冰雹', 99: '有强雷暴和冰雹',
}
RAIN_CODES = {51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99}
SNOW_CODES = {71, 73, 75, 77, 85, 86}
FEATURE_RANK = {'PPLC': 6, 'PPLA': 5, 'PPLA2': 4, 'PPLG': 4, 'PPLA3': 3, 'PPLA4': 2, 'PPL': 1}

_cache: dict[str, Any] = {}
# NEW-B-12: 「等待用户输入城市名」原来是进程级 bool，角色 A 等城市名时切到角色 B，
# B 里的短消息会被当成城市名吞掉。改为按角色 id 隔离的字典，各角色互不干扰。
_awaiting_city: dict[str, bool] = {}


def _role_key() -> str:
    """当前等待状态的 key；异常时退回默认角色，不影响原有流程。"""
    try:
        return active_role()
    except Exception:
        return 'kanade'


def _clear_awaiting(role: str) -> None:
    _awaiting_city.pop(role, None)


def reset_awaiting(role: str | None = None) -> None:
    """NEW-B-12: 供角色切换端点显式重置等待状态；role=None 表示清空全部。"""
    if role is None:
        _awaiting_city.clear()
    else:
        _awaiting_city.pop(role, None)


def is_weather_ask(text: str) -> bool:
    t = re.sub(r'\s+', '', str(text or ''))
    if not t or t.startswith('/'):
        return False
    if re.search(r'明天|后天|大后天|下周|周末|未来', t) and not re.search(r'今天|今日|现在|目前|外面', t):
        return False
    if not re.search(r'天气|气温|下雨|下雪|带伞|冷不冷|热不热|晒不晒|潮不潮|几度|多少度', t):
        return False
    if re.search(r'[？?]|怎么样|如何|咋样|好吗|好不好|冷不冷|热不热|晒不晒|潮不潮|要不要|用不用|需不需要|需要带|吗|呢|下不下|会不会|多少|几度', t):
        return True
    # 兜底短句：允许前面带城市名（如「北京天气」「杭州天气如何」）
    return bool(re.fullmatch(
        r'(今天|今日|现在|目前|外面|这边|当地)?[\u3400-\u9fff]{0,8}?(的)?(天气|气温)'
        r'(怎么样|如何|咋样|好吗|好不好)?[？?]?', t
    ))


def load_place() -> dict[str, Any] | None:
    try:
        data = json.loads(PLACE_PATH.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) and data.get('latitude') is not None else None
    except Exception:
        return None


def save_place(place: dict[str, Any]) -> None:
    try:
        PLACE_PATH.parent.mkdir(parents=True, exist_ok=True)
        PLACE_PATH.write_text(json.dumps(place, ensure_ascii=False, indent=2), encoding='utf-8')
    except Exception:
        pass


def _get_json(url: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={'Accept': 'application/json', 'User-Agent': 'NightCord5/1.0'})
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as response:
        return json.loads(response.read().decode('utf-8'))


def _display_name(name: str) -> str:
    return name[:-1] if re.fullmatch(r'[\u3400-\u9fff]{2,}市', name) else name


def _geocode_once(name: str) -> list[dict[str, Any]]:
    language = 'zh' if re.search(r'[\u3400-\u9fff]', name) else 'en'
    url = GEOCODE_API + '?' + urllib.parse.urlencode({
        'name': name, 'count': 8, 'language': language, 'format': 'json'
    })
    data = _get_json(url)
    results = data.get('results') if isinstance(data, dict) else None
    return results if isinstance(results, list) else []


def resolve_city(name: str) -> dict[str, Any] | None:
    name = re.sub(r'^(?:的)?(?:城市|地方)(?:是|在|叫)?\s*', '', str(name or '').strip())
    if not name:
        return None
    queries = [name]
    if re.search(r'[\u3400-\u9fff]', name) and not re.search(r'(市|地区|自治州|盟|县)$', name):
        queries.append(name + '市')

    pool: list[dict[str, Any]] = []
    succeeded = 0
    last_error: Exception | None = None
    for q in queries:
        try:
            pool.extend(_geocode_once(q))
            succeeded += 1
        except Exception as exc:
            last_error = exc
    if not succeeded and last_error:
        raise last_error
    if not pool:
        return None

    seen: set[str] = set()
    unique: list[dict[str, Any]] = []
    for raw in pool:
        if not isinstance(raw, dict):
            continue
        try:
            lat, lon = float(raw['latitude']), float(raw['longitude'])
        except Exception:
            continue
        key = f'{lat:.3f},{lon:.3f}'
        if key in seen:
            continue
        seen.add(key)
        unique.append({'raw': raw, 'latitude': lat, 'longitude': lon})
    if not unique:
        return None

    def rank(item: dict[str, Any]) -> tuple[float, int]:
        raw = item['raw']
        try:
            pop = float(raw.get('population') or 0)
        except Exception:
            pop = 0
        return (pop, FEATURE_RANK.get(str(raw.get('feature_code') or ''), 0))

    unique.sort(key=rank, reverse=True)
    best = unique[0]
    return {
        'name': _display_name(str(best['raw'].get('name') or name)),
        'admin1': str(best['raw'].get('admin1') or ''),
        'country': str(best['raw'].get('country') or ''),
        'latitude': best['latitude'],
        'longitude': best['longitude'],
    }


def _num(value: Any) -> float:
    try:
        return float(value) if value not in (None, '') else float('nan')
    except Exception:
        return float('nan')


def _umbrella(code: int, probability: float, rain: float) -> str:
    wet = code in RAIN_CODES or code in SNOW_CODES
    if wet or probability >= 50 or rain >= 1:
        return '记得带伞'
    if probability >= 30:
        return '最好带把伞'
    return '不用带伞'


def _caution(code: int, tmax: float, tmin: float, uv: float, wind: float, rain: float) -> str:
    if code in (95, 96, 99):
        return '有雷雨，尽量别在户外久留'
    if code in (66, 67, 56, 57):
        return '有冻雨，路面会很滑'
    if code in SNOW_CODES:
        return '路面可能打滑，走路小心'
    if rain >= 10:
        return '雨势不小，尽量避开积水路段'
    if code in (45, 48):
        return '能见度低，出门慢一点'
    if uv >= 8:
        return '紫外线很强，记得防晒'
    if uv >= 6:
        return '紫外线偏强，防晒别忘'
    if tmax >= 35:
        return '天气炎热，注意补水防暑'
    if tmin <= 0:
        return '气温很低，注意保暖'
    if wind >= 39:
        return '风有点大，注意防风'
    if tmax - tmin >= 12:
        return '早晚温差大，记得添衣'
    return '没什么要特别注意的'


def _build_sentence(place: dict[str, Any], data: dict[str, Any]) -> str:
    daily = data.get('daily') if isinstance(data, dict) else None
    if not isinstance(daily, dict) or not daily.get('time'):
        raise ValueError('天气数据不完整')
    # B-P2-10: 必须先拿到 float 并判 NaN 再 int；原先 int(NaN) 先抛 ValueError，
    # 202 行对 code 的校验和后续 tmax/tmin 检查都变成了死代码
    code_raw = _num((daily.get('weather_code') or [None])[0])
    tmax = _num((daily.get('temperature_2m_max') or [None])[0])
    tmin = _num((daily.get('temperature_2m_min') or [None])[0])
    if not (code_raw == code_raw and tmax == tmax and tmin == tmin):
        raise ValueError('天气数据不完整')
    code = int(code_raw)
    probability = _num((daily.get('precipitation_probability_max') or [0])[0])
    if probability != probability:
        probability = 0
    probability = max(0, min(100, probability))
    rain = _num((daily.get('precipitation_sum') or [0])[0])
    if rain != rain:
        rain = 0
    uv = _num((daily.get('uv_index_max') or [0])[0])
    if uv != uv:
        uv = 0
    wind = _num((daily.get('wind_speed_10m_max') or [0])[0])
    if wind != wind:
        wind = 0

    low, high = round(tmin), round(tmax)
    range_text = f'{high}℃' if low == high else f'{low}~{high}℃'
    name = place.get('name') or '你所在的城市'
    return (f"{name}今天{WMO.get(code, '天气变化')}，{range_text}，"
            f"{_umbrella(code, probability, rain)}；{_caution(code, tmax, tmin, uv, wind, rain)}。")


def query_weather(place: dict[str, Any]) -> str:
    key = f"{place.get('latitude')},{place.get('longitude')}"
    cached = _cache.get(key)
    if cached and time.time() * 1000 - cached['at'] < CACHE_MS:
        return cached['text']
    url = FORECAST_API + '?' + urllib.parse.urlencode({
        'latitude': place['latitude'],
        'longitude': place['longitude'],
        'daily': 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,uv_index_max,wind_speed_10m_max',
        'timezone': 'auto',
        'forecast_days': 1,
    })
    data = _get_json(url)
    text = _build_sentence(place, data)
    _cache[key] = {'at': time.time() * 1000, 'text': text}
    return text


def _handle_city_answer(text: str, role: str) -> dict[str, Any]:
    # NEW-B-12: 只清当前角色的等待状态，不再清全局（避免串到别的角色）
    _clear_awaiting(role)
    name = re.sub(r'^(?:的)?(?:城市|地方)(?:是|在|叫)?\s*', '', str(text or '').strip())
    name = re.sub(r'[。！？!?，,].*$', '', name).strip()
    if not name or len(name) > 30:
        return {'reply': '换个城市名再说一次吧，比如「杭州」。', 'ja': ''}
    try:
        place = resolve_city(name)
    except Exception:
        place = None
    if not place:
        return {'reply': '没找到这座城市，换个说法试试？比如「杭州」。', 'ja': ''}
    save_place(place)
    return {'reply': CONFIRM_CITY(place['name']), 'ja': ''}


def handle(text: str) -> dict[str, Any] | None:
    """统一入口。天气问句 / 等待城市名时返回 {'reply','ja'}，其余返回 None。"""
    # NEW-B-12: 等待状态按当前角色隔离，切换角色后不会吞掉新角色的短消息
    role = _role_key()
    t = str(text or '').strip()
    if not t:
        return None
    if _awaiting_city.get(role):
        # 等城市名时，如果用户说的是别的指令/完整句子，放弃等待，把消息交回正常流程
        if re.search(r'猜拳|抽签|战绩|天气|你好|谢谢|在吗|干嘛|/时间|/骰子', t):
            _clear_awaiting(role)
            return None
        if len(t) > 12 or re.search(r'[，,；;！!？?]', t):
            _clear_awaiting(role)
            return None
        return _handle_city_answer(t, role)
    if not is_weather_ask(t):
        return None
    place = load_place()
    if not place:
        _awaiting_city[role] = True
        return {'reply': ASK_CITY, 'ja': ''}
    try:
        return {'reply': query_weather(place), 'ja': ''}
    except Exception:
        return {'reply': FAIL_TEXT, 'ja': ''}
