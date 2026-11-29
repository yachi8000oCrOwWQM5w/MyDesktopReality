"""她的银行与股市 —— 用生活系统的真实 money，纯本地模拟，不构成投资建议。

与 market.py(FX) 的区别：
  * FX：玩具筹码、陪伴叙事、回合/实时
  * 本模块：真实经济（打工赚的钱可以存/投），有复利、贷款、抵押、指数

设计（参考 pet-life 1.3.14，但修掉它的破坏性设计）：
  * 银行：日利率 0.5%（温和，单利按天结算，不按调用频率复利）；存款与现金分离
  * 贷款：需抵押背包物品，无抵押额度上限 200；日利率 1%；先息后本
  * 股市：9 只虚拟股票，60 秒波动一次；杠杆上限 20（不是无限）；
          正/负漂移归零+均值回归（不会印钞）；手续费 0.1%（封顶保证金 10%）
  * 所有金额精度 2 位；盈亏结算回 state['money']

state['finance'] 字段：
  savings / savings_at  存款与上次计息时间
  loan                  None 或 {principal, accrued, at, collateral:[{uid,name,value}]}
  prices / history      股票价格与历史（每只 {points:[{at,p}]}）
  index_history         指数历史
  last_tick             上次行情推进时间
  positions             {code: {shares, cost, borrowed}}
  realized              累计盈亏
"""

from __future__ import annotations

import random
import time
from typing import Any

# 9 只虚拟股票（用虚构名，避免真实公司商标/投资联想）
STOCKS: dict[str, dict[str, Any]] = {
    'MMJ': {'name': 'More More Jump', 'base': 12.0, 'vol': 0.035},
    'N25': {'name': '25时音乐社', 'base': 9.5, 'vol': 0.060},
    'LNEED': {'name': '狮心乐团', 'base': 7.0, 'vol': 0.050},
    'VBS': {'name': '街头节拍', 'base': 11.0, 'vol': 0.055},
    'WXS': {'name': '奇想剧团', 'base': 8.5, 'vol': 0.065},
    'SEKAI': {'name': '世界剧场', 'base': 8.0, 'vol': 0.050},
    'LIVE': {'name': '演出企划', 'base': 4.5, 'vol': 0.070},
    'CAFE': {'name': '咖啡连锁', 'base': 3.0, 'vol': 0.040},
    'STAR': {'name': '星光经纪', 'base': 20.0, 'vol': 0.030},
}
TICK_SECONDS = 60
DEPOSIT_RATE = 0.005     # 日利率 0.5%
LOAN_RATE = 0.01         # 日利率 1%
MAX_UNSECURED = 200.0
COLLATERAL_RATIO = 0.7
MAX_LEVER = 20
FEE_RATE = 0.001


def ensure_finance(st: dict[str, Any]) -> dict[str, Any]:
    f = st.get('finance')
    if not isinstance(f, dict):
        f = {}
    now = time.time()
    defaults: dict[str, Any] = {
        'savings': 0.0, 'savings_at': now, 'loan': None,
        'prices': {}, 'history': {}, 'index_history': [], 'last_tick': now,
        'positions': {}, 'realized': 0.0,
    }
    for k, v in defaults.items():
        if k not in f:
            f[k] = dict(v) if isinstance(v, dict) else (list(v) if isinstance(v, list) else v)
    for code, cfg in STOCKS.items():
        f['prices'].setdefault(code, cfg['base'])
        h = f['history'].setdefault(code, {'points': []})
        if isinstance(h, list):   # 老格式兼容
            h = {'points': h}
            f['history'][code] = h
        h.setdefault('points', [])
        if not h['points']:
            h['points'].append({'at': now, 'p': cfg['base']})
    if not f['index_history']:
        f['index_history'].append({'at': now, 'p': 1000.0})
    st['finance'] = f
    return f


def _apply_interest(st: dict[str, Any], f: dict[str, Any]) -> None:
    """单利按天结算；每次调用后重置时间点，避免按调用频率隐式复利。"""
    now = time.time()
    days = max(0.0, (now - float(f.get('savings_at', now))) / 86400)
    if days > 0 and float(f.get('savings', 0)) > 0:
        interest = round(float(f['savings']) * DEPOSIT_RATE * min(days, 30), 2)
        f['savings'] = round(float(f['savings']) + interest, 2)
    f['savings_at'] = now
    loan = f.get('loan')
    if loan and days > 0:
        base = float(loan.get('principal', 0)) + float(loan.get('accrued', 0))
        loan['accrued'] = round(float(loan.get('accrued', 0)) + base * LOAN_RATE * min(days, 30), 2)
        loan['at'] = now


def bank_deposit(st: dict[str, Any], amount: float) -> dict[str, Any]:
    f = ensure_finance(st)
    _apply_interest(st, f)
    amt = round(float(amount), 2)
    if amt <= 0 or float(st.get('money', 0)) < amt:
        return {'ok': False, 'error': '手头不够'}
    st['money'] = round(float(st['money']) - amt, 2)
    f['savings'] = round(float(f['savings']) + amt, 2)
    return {'ok': True, 'money': st['money'], 'savings': f['savings']}


def bank_withdraw(st: dict[str, Any], amount: float) -> dict[str, Any]:
    f = ensure_finance(st)
    _apply_interest(st, f)
    amt = round(float(amount), 2)
    if amt <= 0 or amt > float(f['savings']):
        return {'ok': False, 'error': '存款不够'}
    f['savings'] = round(float(f['savings']) - amt, 2)
    st['money'] = round(float(st['money']) + amt, 2)
    return {'ok': True, 'money': st['money'], 'savings': f['savings']}


def loan_total(f: dict[str, Any]) -> float:
    l = f.get('loan')
    if not l:
        return 0.0
    return round(float(l.get('principal', 0)) + float(l.get('accrued', 0)), 2)


def bank_borrow(st: dict[str, Any], amount: float, item_uids: list[str] | None = None) -> dict[str, Any]:
    f = ensure_finance(st)
    _apply_interest(st, f)
    amt = round(float(amount), 2)
    if amt <= 0:
        return {'ok': False, 'error': '金额不对'}
    # 计算抵押物价值
    uids = [str(x) for x in (item_uids or [])]
    inv = st.get('inventory', [])
    locked = set()
    loan = f.get('loan') or {}
    locked.update(str(c.get('uid')) for c in loan.get('collateral', []))
    collateral, extra = [], 0.0
    for uid in uids:
        if uid in locked:
            continue
        item = next((x for x in inv if str(x.get('uid')) == uid), None)
        if item:
            from state import SHOP_ITEMS
            price = float(SHOP_ITEMS.get(item.get('id'), {}).get('price', 0))
            if price <= 0:
                price = float(item.get('price', 0))
            collateral.append({'uid': uid, 'name': item.get('name', ''), 'value': price})
            extra += price * COLLATERAL_RATIO
    limit = MAX_UNSECURED + extra
    debt = loan_total(f)
    if debt + amt > limit:
        return {'ok': False, 'error': f'额度不够（当前上限 {limit:.1f}）'}
    if not f.get('loan'):
        f['loan'] = {'principal': 0.0, 'accrued': 0.0, 'at': time.time(), 'collateral': []}
    f['loan']['principal'] = round(float(f['loan']['principal']) + amt, 2)
    f['loan']['collateral'] = list(f['loan'].get('collateral', [])) + collateral
    st['money'] = round(float(st['money']) + amt, 2)
    return {'ok': True, 'money': st['money'], 'debt': loan_total(f)}


def bank_repay(st: dict[str, Any], amount: float) -> dict[str, Any]:
    f = ensure_finance(st)
    _apply_interest(st, f)
    debt = loan_total(f)
    if debt <= 0:
        return {'ok': False, 'error': '没有欠款'}
    amt = round(min(float(amount), debt, float(st.get('money', 0))), 2)
    if amt <= 0:
        return {'ok': False, 'error': '手头不够'}
    loan = f['loan']
    # 先息后本
    accrued = float(loan.get('accrued', 0))
    if amt <= accrued:
        loan['accrued'] = round(accrued - amt, 2)
    else:
        loan['accrued'] = 0.0
        loan['principal'] = round(max(0, float(loan['principal']) - (amt - accrued)), 2)
    st['money'] = round(float(st['money']) - amt, 2)
    if loan_total(f) <= 0.005:
        f['loan'] = None
    return {'ok': True, 'money': st['money'], 'debt': loan_total(f)}


def _market_index(f: dict[str, Any]) -> float:
    total = sum(float(f['prices'][c]) / cfg['base'] for c, cfg in STOCKS.items())
    return round(total / len(STOCKS) * 1000, 2)


def advance_market(f: dict[str, Any], count: int = 1) -> list[dict[str, Any]]:
    """推进行情：均值回归随机游走，正/负漂移归零（不会印钞）。"""
    now = time.time()
    steps = min(120, max(1, int(count)))
    if steps == 1 and now - float(f.get('last_tick', now)) < TICK_SECONDS:
        return []   # 实时模式按时间节流
    out = []
    for _ in range(steps):
        for code, cfg in STOCKS.items():
            old = float(f['prices'][code])
            r = random.Random(int(now * 1000) + len(f['history'][code]['points']) * 7919 + len(code))
            shock = r.gauss(0, cfg['vol'])
            pull = (cfg['base'] - old) / cfg['base'] * 0.02
            price = round(max(cfg['base'] * 0.3, min(cfg['base'] * 3, old * (1 + shock + pull))), 2)
            f['prices'][code] = price
            f['history'][code]['points'].append({'at': now, 'p': price})
            if len(f['history'][code]['points']) > 180:
                del f['history'][code]['points'][:-180]
        idx = _market_index(f)
        f['index_history'].append({'at': now, 'p': idx})
        if len(f['index_history']) > 180:
            del f['index_history'][:-180]
        out.append({'at': now, 'index': idx})
    f['last_tick'] = now
    return out


def stock_buy(st: dict[str, Any], code: str, qty: int, lever: int = 1) -> dict[str, Any]:
    f = ensure_finance(st)
    advance_market(f)
    if code not in STOCKS:
        return {'ok': False, 'error': '没有这只股票'}
    qty = int(qty)
    if qty <= 0 or qty > 100000:
        return {'ok': False, 'error': '数量不对'}
    lever = max(1, min(MAX_LEVER, int(lever)))
    price = float(f['prices'][code])
    cost = round(price * qty, 2)
    own = round(cost / lever, 2)
    fee = round(min(cost * (FEE_RATE + lever * 0.00005), own * 0.1), 2)
    if float(st.get('money', 0)) < own + fee:
        return {'ok': False, 'error': f'手头不够（需 {own + fee:.1f}）'}
    st['money'] = round(float(st['money']) - own - fee, 2)
    pos = f['positions'].setdefault(code, {'shares': 0, 'cost': 0.0, 'borrowed': 0.0})
    pos['shares'] += qty
    pos['cost'] = round(float(pos['cost']) + cost, 2)
    pos['borrowed'] = round(float(pos['borrowed']) + (cost - own), 2)
    return {'ok': True, 'money': st['money'], 'position': pos, 'fee': fee}


def stock_sell(st: dict[str, Any], code: str, qty: int) -> dict[str, Any]:
    f = ensure_finance(st)
    advance_market(f)
    pos = f['positions'].get(code)
    qty = int(qty)
    if not pos or qty <= 0 or qty > int(pos['shares']):
        return {'ok': False, 'error': '持仓不够'}
    price = float(f['prices'][code])
    proceeds = round(price * qty, 2)
    ratio = qty / float(pos['shares'])
    repay = round(float(pos['borrowed']) * ratio, 2)
    net = round(proceeds - repay, 2)
    pos['cost'] = round(float(pos['cost']) * (1 - ratio), 2)
    pos['shares'] -= qty
    pos['borrowed'] = round(float(pos['borrowed']) - repay, 2)
    if pos['shares'] <= 0:
        del f['positions'][code]
    st['money'] = round(float(st['money']) + net, 2)
    f['realized'] = round(float(f['realized']) + (net - float(pos.get('cost', 0)) * ratio), 2)
    return {'ok': True, 'money': st['money'], 'net': net}


def overview(st: dict[str, Any]) -> dict[str, Any]:
    f = ensure_finance(st)
    _apply_interest(st, f)
    advance_market(f)
    stocks = []
    for code, cfg in STOCKS.items():
        price = float(f['prices'][code])
        pts = f['history'][code]['points']
        prev = float(pts[-2]['p']) if len(pts) > 1 else cfg['base']
        stocks.append({'code': code, 'name': cfg['name'], 'price': price,
                       'change': round((price / prev - 1) * 100, 2),
                       'points': pts[-60:]})
    inv = st.get('inventory', [])
    positions = []
    for code, pos in f['positions'].items():
        price = float(f['prices'][code])
        positions.append({'code': code, 'name': STOCKS[code]['name'], **pos,
                          'price': price,
                          'value': round(price * int(pos['shares']), 2)})
    return {'money': st.get('money', 0), 'savings': f['savings'],
            'debt': loan_total(f), 'loan': f.get('loan'),
            'inventory': inv, 'stocks': stocks, 'positions': positions,
            'index': f['index_history'][-60:], 'realized': f['realized']}
