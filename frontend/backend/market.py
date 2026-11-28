"""和她一起做 FX —— 单品种、回合制、陪伴向模拟（纯本地、无联网、无真实行情）。

设计原则（参考「和久留美一起 FX」v5）：
* 只有 USD/JPY 一个标的：少即是多，注意力放在"和她一起经历涨跌"而非交易策略。
* 回合制推进：按"回合"走，每回合一条新闻 + 一段行情波动，不按真实时间刷屏。
* 心态而非收益率：输赢会影响她的情绪，但筹码独立于生活 money。
* 新闻驱动：汇率变化有叙事理由（"日银发言""就业数据"），她会评论。
* 纯娱乐，不构成投资建议，不接任何外部 API。

state['market'] 字段：
  round/prev/rate   回合数、上回合汇率、当前汇率
  history           [{round, rate, prev, news, kind, mood}] 最近 60 回合
  cash              游戏内筹码（独立于生活 money）
  position          None 或 {side, lots, entry, lever, margin}
  realized          累计盈亏
  mood              她的心态 0-100（50 平静）
  streak            连续盈利回合
  done              已达成的小目标 id
"""

from __future__ import annotations

import random
from typing import Any

BASE = 148.20
GOALS = {
    'first': {'name': '第一笔交易', 'desc': '完成一次开仓'},
    'profit': {'name': '小有收获', 'desc': '累计盈利超过 10'},
    'loss': {'name': '一起扛过去', 'desc': '经历一次亏损还不放弃'},
    'ten': {'name': '陪她走十回合', 'desc': '一起经历 10 回合行情'},
    'calm': {'name': '稳住心态', 'desc': '连续 3 回合盈利'},
}

# 新闻事件：文案 + 冲击方向 + 情绪类型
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
        'round': 0, 'rate': BASE, 'prev': BASE, 'history': [], 'cash': 200.0,
        'position': None, 'realized': 0.0, 'mood': 50.0, 'streak': 0, 'done': [],
    }
    for k, v in defaults.items():
        if k not in m:
            m[k] = list(v) if isinstance(v, list) else (dict(v) if isinstance(v, dict) else v)
    st['market'] = m
    return m


def _rng(m: dict[str, Any]) -> random.Random:
    # 固定种子 + 回合数：同一序列可复现，便于调试
    return random.Random(20261128 + int(m['round']) * 7919)


def advance(m: dict[str, Any], count: int = 1) -> list[dict[str, Any]]:
    """推进 N 回合：抽新闻 → 冲击汇率 → 记录 → 结算心态。"""
    out = []
    for _ in range(max(1, min(10, count))):
        r = _rng(m)
        m['round'] = int(m.get('round', 0)) + 1
        m['prev'] = float(m['rate'])
        text, direction, kind = NEWS[r.randrange(len(NEWS))]
        shock = r.gauss(0, 0.0035) + direction * (0.0035 if kind in ('hawk', 'shock') else 0.002)
        pull = (BASE - float(m['rate'])) / BASE * 0.03
        rate = max(BASE * 0.7, min(BASE * 1.3, float(m['rate']) * (1 + shock + pull)))
        m['rate'] = round(rate, 3)
        pos = m.get('position')
        delta = 0.0
        if pos:
            delta = max(-8, min(8, _pnl(pos, m['rate']) * 0.4))
        elif kind in ('care', 'quiet'):
            delta = 3
        m['mood'] = round(max(0, min(100, float(m['mood']) + delta)), 1)
        entry = {'round': m['round'], 'rate': m['rate'], 'prev': m['prev'],
                 'news': text, 'kind': kind, 'mood': m['mood']}
        m['history'].append(entry)
        if len(m['history']) > 60:
            del m['history'][:-60]
        out.append(entry)
    _check_goals(m)
    return out


def _pnl(pos: dict[str, Any], rate: float) -> float:
    diff = (rate - float(pos['entry'])) * (1 if pos['side'] == 'long' else -1)
    return diff * float(pos['lots']) * 100 / max(1, int(pos.get('lever', 1)))


def open_position(m: dict[str, Any], side: str, lots: float, lever: int = 5) -> dict[str, Any]:
    if m.get('position'):
        return {'ok': False, 'error': '已经持仓了，先平掉这一笔吧'}
    side = 'long' if str(side).lower() in ('long', 'buy', '多', '买') else 'short'
    lots = max(0.1, min(5.0, round(float(lots), 1)))
    lever = max(1, min(25, int(lever)))
    need = round(lots * 20 / lever, 2)   # 玩具保证金：20 元/手/1 倍杠杆
    if float(m['cash']) < need:
        return {'ok': False, 'error': '筹码不够啦'}
    m['cash'] = round(float(m['cash']) - need, 2)
    m['position'] = {'side': side, 'lots': lots, 'entry': float(m['rate']),
                     'lever': lever, 'margin': need, 'round': m['round']}
    m['streak'] = 0
    _check_goals(m)
    return {'ok': True, 'position': m['position'], 'cash': m['cash']}


def close_position(m: dict[str, Any], lots: float = 0) -> dict[str, Any]:
    """平仓。lots=0 全平；否则按比例平掉一部分（参考原包的部分卖出）。"""
    pos = m.get('position')
    if not pos:
        return {'ok': False, 'error': '现在没有持仓'}
    total = float(pos['lots'])
    part = round(float(lots), 2) if lots else 0.0
    # 非法/超额时按全平处理
    if part <= 0 or part >= total:
        part = total
    ratio = part / total
    pnl = round(_pnl(pos, float(m['rate'])) * ratio, 2)
    margin_back = round(float(pos['margin']) * ratio, 2)
    m['cash'] = round(float(m['cash']) + margin_back + pnl, 2)
    m['realized'] = round(float(m['realized']) + pnl, 2)
    m['mood'] = round(max(0, min(100, float(m['mood']) + (5 if pnl > 0 else -6) * ratio)), 1)
    m['streak'] = (int(m.get('streak', 0)) + 1) if pnl > 0 else 0
    if part >= total:
        m['position'] = None
    else:
        pos['lots'] = round(total - part, 2)
        pos['margin'] = round(float(pos['margin']) - margin_back, 2)
    _check_goals(m)
    return {'ok': True, 'pnl': pnl, 'cash': m['cash'],
            'closed_lots': round(part, 2), 'remaining': 0 if m['position'] is None else pos['lots']}


def top_up(m: dict[str, Any], amount: float = 100.0) -> dict[str, Any]:
    """筹码见底时补一点（玩具机制，与她的生活钱无关）。"""
    amt = round(max(0.0, min(300.0, float(amount))), 2)
    m['cash'] = round(float(m['cash']) + amt, 2)
    return {'ok': True, 'cash': m['cash'], 'amount': amt}


def _check_goals(m: dict[str, Any]) -> None:
    done = m.setdefault('done', [])
    def add(gid: str) -> None:
        if gid not in done:
            done.append(gid)
    if m.get('position'):
        add('first')
    if m.get('round', 0) >= 10:
        add('ten')
    if int(m.get('streak', 0)) >= 3:
        add('calm')
    if float(m.get('realized', 0)) > 10:
        add('profit')
    if float(m.get('realized', 0)) < -5:
        add('loss')


def role_comment(m: dict[str, Any]) -> str:
    """她的即时反应：根据持仓盈亏、心态、最近新闻说话（零 token 规则生成）。"""
    hist = m.get('history', [])
    news = hist[-1]['news'] if hist else '报价屏静静亮着。'
    pos = m.get('position')
    if pos:
        pnl = _pnl(pos, float(m['rate']))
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


def state(m: dict[str, Any]) -> dict[str, Any]:
    """给前端的完整快照。"""
    pos = m.get('position')
    pnl = round(_pnl(pos, float(m['rate'])), 2) if pos else 0.0
    return {
        'round': m['round'], 'rate': m['rate'], 'prev': m['prev'],
        'cash': round(float(m['cash']), 2), 'realized': round(float(m['realized']), 2),
        'floating': pnl, 'equity': round(float(m['cash']) + pnl, 2),
        'position': pos, 'mood': m['mood'], 'streak': m.get('streak', 0),
        'history': m['history'][-40:],
        'goals': [{'id': k, **v, 'done': k in m.get('done', [])} for k, v in GOALS.items()],
        'comment': role_comment(m),
    }
