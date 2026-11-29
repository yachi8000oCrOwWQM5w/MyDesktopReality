"""和她一起做 FX —— 多货币对、回合/实时双模式、陪伴向模拟（纯本地、无联网）。

设计原则（参考「和久留美一起 FX」v5）：
* 6 个通用货币对，注意力仍放在"和她一起经历涨跌"而非交易策略。
* 两种节奏：回合模式（点按钮推进，每条波动配一条新闻）/ 实时模式（每 30 秒跳一次）。
* 心态而非收益率：输赢影响她的情绪，筹码独立于生活 money。
* 纯娱乐，不构成投资建议，不接任何外部 API。

state['market'] 字段：
  mode             'turn'（默认）或 'realtime'
  symbols          {code: {name, base, vol, rate, prev, history[], last_tick}}
  round            回合数（实时模式下按真实时间补算的跳数）
  cash             游戏内筹码（独立于生活 money）
  positions        {code: {side, lots, entry, lever, margin, round}}
  realized/mood/streak/done
"""

from __future__ import annotations

import random
import time
from typing import Any

# 6 个通用货币对（日元交叉盘为主，契合原作氛围）
PAIRS: dict[str, dict[str, Any]] = {
    'USDJPY': {'name': '美元 / 日元', 'base': 148.20, 'vol': 0.0035},
    'EURJPY': {'name': '欧元 / 日元', 'base': 162.40, 'vol': 0.0030},
    'GBPJPY': {'name': '英镑 / 日元', 'base': 195.80, 'vol': 0.0045},
    'AUDJPY': {'name': '澳元 / 日元', 'base': 97.60, 'vol': 0.0040},
    'EURUSD': {'name': '欧元 / 美元', 'base': 1.0850, 'vol': 0.0022},
    'USDCHF': {'name': '美元 / 瑞郎', 'base': 0.8840, 'vol': 0.0026},
}
TICK_SECONDS = 30          # 实时模式每跳间隔
GOALS = {
    'first': {'name': '第一笔交易', 'desc': '完成一次开仓'},
    'profit': {'name': '小有收获', 'desc': '累计盈利超过 10'},
    'loss': {'name': '一起扛过去', 'desc': '经历一次亏损还不放弃'},
    'ten': {'name': '陪她走十回合', 'desc': '一起经历 10 回合行情'},
    'calm': {'name': '稳住心态', 'desc': '连续 3 回合盈利'},
}
NEWS: list[tuple[str, int, str]] = [
    ('美国就业数据好于预期，美元走强。', 1, 'hawk'),
    ('日银暗示可能调整政策，日元买盘涌入。', -1, 'dove'),
    ('市场传出干预传言，交易员们屏住呼吸。', -1, 'shock'),
    ('原油价格上扬，风险偏好升温。', 1, 'risk'),
    ('东京股市收盘走高，日元小幅回落。', 1, 'calm'),
    ('一位分析师说"汇率会回到 140"。没人当真，但都在看。', -1, 'noise'),
    ('深夜的报价屏闪了闪，什么也没发生。', 0, 'quiet'),
    ('利率决议公布，市场松了一口气。', 1, 'hawk'),
    ('电视上滚动着"円安加速"的标题，她皱了皱眉。', 1, 'noise'),
    ('一笔大单砸进来，报价跳了一格。', -1, 'shock'),
    ('周末前，交易员们都在平仓。', 0, 'quiet'),
    ('她小声说：今天就这样吧，别太勉强。', 0, 'care'),
]


def ensure_market(st: dict[str, Any]) -> dict[str, Any]:
    m = st.get('market')
    if not isinstance(m, dict):
        m = {}
    defaults: dict[str, Any] = {
        'mode': 'turn', 'round': 0, 'cash': 200.0, 'positions': {},
        'realized': 0.0, 'mood': 50.0, 'streak': 0, 'done': [],
        'last_tick': time.time(),
    }
    for k, v in defaults.items():
        if k not in m:
            m[k] = dict(v) if isinstance(v, dict) else (list(v) if isinstance(v, list) else v)
    # 老存档迁移：单品种 rate/position → USDJPY
    syms = m.setdefault('symbols', {})
    if 'USDJPY' not in syms and ('rate' in m or 'USDJPY' in m.get('positions', {})):
        syms['USDJPY'] = {'name': PAIRS['USDJPY']['name'], 'base': PAIRS['USDJPY']['base'],
                          'vol': PAIRS['USDJPY']['vol'], 'rate': float(m.get('rate', PAIRS['USDJPY']['base'])),
                          'prev': float(m.get('prev', PAIRS['USDJPY']['base'])),
                          'history': list(m.get('history', [])), 'last_tick': time.time()}
    if isinstance(m.get('position'), dict) and 'USDJPY' not in m['positions']:
        m['positions']['USDJPY'] = m.pop('position')
    for code, cfg in PAIRS.items():
        p = syms.get(code)
        if not isinstance(p, dict):
            syms[code] = {'name': cfg['name'], 'base': cfg['base'], 'vol': cfg['vol'],
                          'rate': cfg['base'], 'prev': cfg['base'], 'history': [], 'last_tick': time.time()}
        else:
            p.setdefault('history', [])
            p.setdefault('last_tick', time.time())
            p.setdefault('base', cfg['base'])
            p.setdefault('vol', cfg['vol'])
            p['name'] = cfg['name']
    st['market'] = m
    return m


def _rng(m: dict[str, Any], code: str) -> random.Random:
    return random.Random(20261128 + int(m['round']) * 7919 + len(code) * 131)


def _tick_one(m: dict[str, Any], code: str, news_text: str | None = None) -> dict[str, Any]:
    """推进一个品种一跳：抽新闻 → 冲击汇率 → 记录。"""
    cfg = PAIRS[code]
    p = m['symbols'][code]
    r = _rng(m, code)
    direction, kind = 0, 'quiet'
    if news_text is None:
        text, direction, kind = NEWS[r.randrange(len(NEWS))]
    else:
        text = news_text
    shock = r.gauss(0, cfg['vol']) + direction * (cfg['vol'] * 0.8 if kind in ('hawk', 'shock') else cfg['vol'] * 0.4)
    pull = (cfg['base'] - float(p['rate'])) / cfg['base'] * 0.03
    p['prev'] = float(p['rate'])
    p['rate'] = round(max(cfg['base'] * 0.7, min(cfg['base'] * 1.3, p['rate'] * (1 + shock + pull))), 4)
    entry = {'round': m['round'], 'rate': p['rate'], 'prev': p['prev'],
             'news': text, 'kind': kind}
    p['history'].append(entry)
    if len(p['history']) > 60:
        del p['history'][:-60]
    # 心态：持仓的品种盈亏影响她
    pos = m['positions'].get(code)
    if pos:
        delta = max(-8, min(8, _pnl(pos, p['rate'], cfg) * 0.4))
        m['mood'] = round(max(0, min(100, float(m['mood']) + delta)), 1)
    elif kind in ('care', 'quiet'):
        m['mood'] = round(max(0, min(100, float(m['mood']) + 3)), 1)
    return entry


def advance(m: dict[str, Any], code: str, count: int = 1) -> list[dict[str, Any]]:
    """回合模式：手动推进某品种 N 跳，每跳一条新闻。"""
    out = []
    for _ in range(max(1, min(10, count))):
        m['round'] = int(m.get('round', 0)) + 1
        out.append(_tick_one(m, code))
    _check_goals(m)
    return out


def catch_up_realtime(m: dict[str, Any]) -> list[dict[str, Any]]:
    """实时模式：按距上次的时间差补跳（不依赖后台定时器）。"""
    if m.get('mode') != 'realtime':
        return []
    now = time.time()
    steps = min(60, int((now - float(m.get('last_tick', now))) // TICK_SECONDS))
    if steps <= 0:
        return []
    out = []
    for _ in range(steps):
        m['round'] = int(m.get('round', 0)) + 1
        code, direction, kind = 'USDJPY', 0, 'quiet'
        text = '时间又走了一格，报价屏闪了闪。'
        for c in PAIRS:
            out.append(_tick_one(m, c, text if c != 'USDJPY' else None))
    m['last_tick'] = now
    _check_goals(m)
    return out


def _pnl(pos: dict[str, Any], rate: float, cfg: dict[str, Any]) -> float:
    diff = (rate - float(pos['entry'])) * (1 if pos['side'] == 'long' else -1)
    digits = 10000 if cfg['base'] < 10 else 100
    return diff * float(pos['lots']) * digits / max(1, int(pos.get('lever', 1)))


def open_position(m: dict[str, Any], code: str, side: str, lots: float, lever: int = 5) -> dict[str, Any]:
    if code not in PAIRS:
        return {'ok': False, 'error': '没有这个货币对'}
    if m['positions'].get(code):
        return {'ok': False, 'error': '这个货币对已经持仓了，先平掉吧'}
    side = 'long' if str(side).lower() in ('long', 'buy', '多', '买') else 'short'
    lots = max(0.1, min(5.0, round(float(lots), 1)))
    lever = max(1, min(25, int(lever)))
    need = round(lots * 20 / lever, 2)
    if float(m['cash']) < need:
        return {'ok': False, 'error': '筹码不够啦'}
    m['cash'] = round(float(m['cash']) - need, 2)
    pos = {'side': side, 'lots': lots, 'entry': float(m['symbols'][code]['rate']),
           'lever': lever, 'margin': need, 'round': m['round']}
    m['positions'][code] = pos
    m['streak'] = 0
    _check_goals(m)
    return {'ok': True, 'position': pos, 'cash': m['cash']}


def close_position(m: dict[str, Any], code: str, lots: float = 0) -> dict[str, Any]:
    pos = m['positions'].get(code)
    if not pos:
        return {'ok': False, 'error': '这个货币对没有持仓'}
    cfg = PAIRS[code]
    total = float(pos['lots'])
    part = round(float(lots), 2) if lots else 0.0
    if part <= 0 or part >= total:
        part = total
    ratio = part / total
    pnl = round(_pnl(pos, float(m['symbols'][code]['rate']), cfg) * ratio, 2)
    margin_back = round(float(pos['margin']) * ratio, 2)
    m['cash'] = round(float(m['cash']) + margin_back + pnl, 2)
    m['realized'] = round(float(m['realized']) + pnl, 2)
    m['mood'] = round(max(0, min(100, float(m['mood']) + (5 if pnl > 0 else -6) * ratio)), 1)
    m['streak'] = (int(m.get('streak', 0)) + 1) if pnl > 0 else 0
    if part >= total:
        del m['positions'][code]
    else:
        pos['lots'] = round(total - part, 2)
        pos['margin'] = round(float(pos['margin']) - margin_back, 2)
    _check_goals(m)
    return {'ok': True, 'pnl': pnl, 'cash': m['cash'],
            'closed_lots': round(part, 2), 'remaining': 0 if code not in m['positions'] else pos['lots']}


def set_mode(m: dict[str, Any], mode: str) -> dict[str, Any]:
    if mode not in ('turn', 'realtime'):
        return {'ok': False, 'error': '没有这个模式'}
    m['mode'] = mode
    m['last_tick'] = time.time()
    return {'ok': True, 'mode': mode}


def top_up(m: dict[str, Any], amount: float = 100.0) -> dict[str, Any]:
    amt = round(max(0.0, min(300.0, float(amount))), 2)
    m['cash'] = round(float(m['cash']) + amt, 2)
    return {'ok': True, 'cash': m['cash'], 'amount': amt}


def _check_goals(m: dict[str, Any]) -> None:
    done = m.setdefault('done', [])
    def add(gid: str) -> None:
        if gid not in done:
            done.append(gid)
    if m.get('positions'):
        add('first')
    if m.get('round', 0) >= 10:
        add('ten')
    if int(m.get('streak', 0)) >= 3:
        add('calm')
    if float(m.get('realized', 0)) > 10:
        add('profit')
    if float(m.get('realized', 0)) < -5:
        add('loss')


def role_comment(m: dict[str, Any], code: str = 'USDJPY') -> str:
    p = m['symbols'].get(code, {})
    hist = p.get('history', [])
    news = hist[-1]['news'] if hist else '报价屏静静亮着。'
    pos = m['positions'].get(code)
    if pos:
        pnl = _pnl(pos, float(p['rate']), PAIRS[code])
        if pnl > 8:
            return news + '　……赚到了呢。要不要先收一点？我有点紧张。'
        if pnl > 0:
            return news + '　还好，现在是正的。我们再看看。'
        if pnl > -5:
            return news + '　嗯……稍微跌了点。别慌，还在能接受的范围。'
        return news + '　……对不起。要不要先停下来？我们可以慢慢来。'
    if m.get('mood', 50) < 35:
        return news + '　有点累了吧。今天先到这儿，也挺好的。'
    return news + '　怎么看？我跟着你。'


def state(m: dict[str, Any], code: str = 'USDJPY') -> dict[str, Any]:
    catch_up_realtime(m)
    p = m['symbols'].get(code, {})
    pos = m['positions'].get(code)
    pnl = round(_pnl(pos, float(p['rate']), PAIRS[code]), 2) if pos else 0.0
    floating = sum(round(_pnl(v, float(m['symbols'][k]['rate']), PAIRS[k]), 2)
                   for k, v in m['positions'].items() if k in m['symbols'])
    return {
        'mode': m.get('mode', 'turn'), 'code': code,
        'round': m['round'], 'rate': p.get('rate'), 'prev': p.get('prev'),
        'cash': round(float(m['cash']), 2), 'realized': round(float(m['realized']), 2),
        'floating': pnl, 'total_floating': round(floating, 2),
        'equity': round(float(m['cash']) + floating, 2),
        'position': pos, 'mood': m['mood'], 'streak': m.get('streak', 0),
        'history': p.get('history', [])[-40:],
        'symbols': {k: {'name': v['name'], 'rate': v['rate'], 'prev': v['prev'],
                        'history': v['history'][-40:]} for k, v in m['symbols'].items()},
        'positions': m['positions'],
        'goals': [{'id': k, **v, 'done': k in m.get('done', [])} for k, v in GOALS.items()],
        'comment': role_comment(m, code),
    }
