/*!
 * games-rules.js —— SEKAI 桌宠四款小游戏的纯规则引擎
 *
 * 从 SEKAI 原包 mini-games/main.js 抽出纯规则逻辑（五子棋 / 斗地主 / 飞行棋 / UNO），
 * 去掉 Electron、IPC、DOM、文件读写、LLM 等一切宿主依赖。
 * 浏览器：IIFE 挂到 window.GamesRules；Node：module.exports = GamesRules。
 *
 * 统一接口（四个游戏对象都实现）：
 *   init(seats)          -> state          seats 为玩家名字字符串数组
 *   apply(state, action) -> {state, events} 不可变更新，events 为中文文字描述数组
 *   aiMove(state)        -> action | null   当前座位该做的动作；无动作返回 null
 *   isOver(state)        -> boolean
 *   result(state)        -> 名次数组（座位下标），附带 .order / .text 供 UI 读取
 *
 * state 全部为纯 JSON（无函数、无循环引用），可安全跨 IPC 传递。
 */
(function (root) {
  'use strict';

  /* ============================ 通用工具 ============================ */

  /** 深拷贝 state：state 均为纯 JSON，JSON 往返即可得到无副作用副本 */
  const clone = (x) => JSON.parse(JSON.stringify(x));
  /** 返回 [0,n) 的整数随机数 */
  const rand = (n) => Math.floor(Math.random() * n);
  /** 从数组随机取一个元素 */
  const pick = (a) => a[rand(a.length)];
  /** 原地 Fisher-Yates 洗牌，返回同一数组 */
  const shuffle = (a) => {
    for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  };
  /** 读取座位名字（兼容名字缺失的情况） */
  const nameOf = (s, i) => (s && s.seats && s.seats[i] != null) ? String(s.seats[i]) : ('座位' + (Number(i) + 1));
  /** 非法动作的统一返回：state 不变，events 给出原因 */
  const fail = (state, msg) => ({ state: clone(state), events: [String(msg)] });
  /** 构造名次数组；额外挂 .order / .text 以兼容 games.js 的 result 读取方式 */
  function ranked(order, text) {
    const arr = order.slice();
    arr.order = order.slice(); // 用副本，避免自引用导致 JSON.stringify 失败
    arr.text = text || '';
    return arr;
  }
  /** 规范化 seats：保证是字符串数组且至少给出默认座位 */
  const seatList = (seats, fallback) =>
    (Array.isArray(seats) && seats.length ? seats : fallback).map(String);

  /* ================================================================== */
  /*                              五子棋                                 */
  /* ================================================================== */

  const GSIZE = 15;
  const GDIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];

  /**
   * 判断在 board 的 idx 处落 who（棋子标记为 1/2）后是否形成五连。
   * 四个方向分别向正负两侧延伸，任一方向连续 >=5 即胜。
   */
  function gomokuWin(board, idx, who) {
    const r = Math.floor(idx / GSIZE), c = idx % GSIZE;
    for (const [dr, dc] of GDIRS) {
      let n = 1;
      for (let k = 1; k < 5; k++) {
        const rr = r + dr * k, cc = c + dc * k;
        if (rr < 0 || rr > 14 || cc < 0 || cc > 14 || board[rr * GSIZE + cc] !== who) break;
        n++;
      }
      for (let k = 1; k < 5; k++) {
        const rr = r - dr * k, cc = c - dc * k;
        if (rr < 0 || rr > 14 || cc < 0 || cc > 14 || board[rr * GSIZE + cc] !== who) break;
        n++;
      }
      if (n >= 5) return true;
    }
    return false;
  }

  /**
   * 五子棋 AI 评分：己方连子数²×4 + 对方连子数²×5 + 中心加分。
   * 对方权重更高意味着优先封堵；中心加分 7 - max(|r-7|,|c-7|)。
   */
  function gomokuScore(board, idx, me, opp) {
    let v = 0;
    const r = Math.floor(idx / GSIZE), c = idx % GSIZE;
    for (const [dr, dc] of GDIRS) {
      let mine = 0, theirs = 0;
      for (const sign of [1, -1]) {
        for (let k = 1; k < 5; k++) {
          const rr = r + dr * k * sign, cc = c + dc * k * sign;
          if (rr < 0 || rr > 14 || cc < 0 || cc > 14) break;
          const x = board[rr * GSIZE + cc];
          if (x === me) mine++;
          else if (x === opp) theirs++;
          else break;
        }
      }
      v += mine * mine * 4 + theirs * theirs * 5;
    }
    return v + (7 - Math.max(Math.abs(r - 7), Math.abs(c - 7)));
  }

  /** 初始化五子棋：15×15 空棋盘，黑棋（座位 0）先手。棋子值 0=空，1=黑，2=白 */
  function gomokuInit(seats) {
    const list = seatList(seats, ['你', '对手']);
    return {
      game: 'gomoku', size: GSIZE, seats: list, turn: 0,
      board: Array(GSIZE * GSIZE).fill(0), last: null, winner: null, ranking: []
    };
  }

  /** 应用一步落子：action = {type:'move', i:格下标}（也兼容 idx 字段） */
  function gomokuApply(state, action) {
    const s = clone(state);
    if (s.game !== 'gomoku') return fail(state, '不是五子棋局面');
    if (s.winner != null) return fail(s, '棋局已经结束');
    if (!action || action.type !== 'move') return fail(s, '无效操作：需要 move');
    const raw = action.i != null ? action.i : action.idx;
    const idx = Number(raw);
    if (!Number.isInteger(idx) || idx < 0 || idx >= GSIZE * GSIZE) return fail(s, '落子位置越界');
    if (s.board[idx] !== 0) return fail(s, '这里已经有棋子了');

    const who = s.turn + 1; // 棋子标记 1/2（UI 用 1=黑、2=白）
    s.board[idx] = who;
    s.last = idx;
    const nm = nameOf(s, s.turn);
    const events = [nm + ' 落子于第 ' + (Math.floor(idx / GSIZE) + 1) + ' 行第 ' + (idx % GSIZE + 1) + ' 列'];

    if (gomokuWin(s.board, idx, who)) {
      s.winner = s.turn;
      s.ranking = [s.turn];
      for (let i = 0; i < s.seats.length; i++) if (i !== s.turn) s.ranking.push(i);
      events.push(nm + ' 五连获胜！');
      return { state: s, events };
    }
    if (s.board.every((x) => x !== 0)) {
      s.winner = -1; // -1 表示平局
      s.ranking = s.seats.map((_, i) => i);
      events.push('棋盘已满，本局平局');
      return { state: s, events };
    }
    s.turn = (s.turn + 1) % s.seats.length;
    events.push('轮到 ' + nameOf(s, s.turn));
    return { state: s, events };
  }

  /** 五子棋 AI：扫描所有空点取评分最高者；无空点返回 null */
  function gomokuAI(state) {
    if (state.winner != null) return null;
    const me = state.turn + 1;
    const opp = ((state.turn + 1) % state.seats.length) + 1;
    let best = -1, bestV = -Infinity;
    for (let i = 0; i < GSIZE * GSIZE; i++) {
      if (state.board[i] !== 0) continue;
      const v = gomokuScore(state.board, i, me, opp);
      if (v > bestV) { bestV = v; best = i; }
    }
    return best < 0 ? null : { type: 'move', i: best, idx: best };
  }

  /** 五子棋是否结束（有人五连或棋盘下满） */
  const gomokuOver = (state) => state.winner != null;
  /** 五子棋结果：胜者（或平局时全员）的座位名次数组 */
  function gomokuResult(state) {
    if (state.winner == null) return ranked([], '对局进行中');
    if (state.winner === -1) return ranked(state.ranking || [], '平局');
    return ranked(state.ranking || [state.winner], nameOf(state, state.winner) + ' 五连获胜');
  }

  /* ================================================================== */
  /*                              斗地主                                 */
  /* ================================================================== */

  const SUITS = ['S', 'H', 'C', 'D']; // 黑桃 / 红桃 / 梅花 / 方块（与 UI cardText 一致）
  const RANK_NAME = { 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2', 16: '小王', 17: '大王' };
  const rankLabel = (v) => RANK_NAME[v] || String(v);

  /** 生成 54 张牌：3~15 各四张 + 小王(16) + 大王(17) */
  function ddzDeck() {
    const d = []; let id = 0;
    for (let r = 3; r <= 15; r++) {
      for (const s of SUITS) {
        d.push({ id: 'c' + (id++), rank: r, suit: s, label: rankLabel(r), red: s === 'H' || s === 'D' });
      }
    }
    d.push({ id: 'c' + (id++), rank: 16, suit: '', label: '小王', red: false });
    d.push({ id: 'c' + (id++), rank: 17, suit: '', label: '大王', red: true });
    return d;
  }

  /** 枚举 counts（点数->张数）中所有长度>=2 的连续三张区间，用于飞机识别 */
  function ddzPlaneChains(counts) {
    const out = [];
    for (let start = 3; start <= 14; start++) {
      if ((counts[start] || 0) < 3) continue;
      let len = 0;
      while (start + len <= 14 && (counts[start + len] || 0) >= 3) len++;
      for (let n = 2; n <= len; n++) out.push({ start, len: n });
    }
    return out;
  }

  /**
   * 识别一手牌的牌型，返回 {type,len,value} 或 null（非法牌型）。
   * 支持：单/对/三/三带一/三带二/顺子/连对/飞机(不带/带单/带对)/四带二/四带两对/炸弹/王炸。
   */
  function ddzCombo(cards) {
    if (!cards || !cards.length) return null;
    const ranks = cards.map((c) => c.rank).sort((a, b) => a - b);
    const counts = {};
    for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
    const vals = Object.keys(counts).map(Number).sort((a, b) => a - b);
    const n = cards.length;
    if (n === 2 && ranks[0] === 16 && ranks[1] === 17) return { type: 'rocket', len: 2, value: 100 };
    if (n === 4 && vals.length === 1) return { type: 'bomb', len: 4, value: vals[0] };

    // 飞机：连续三张，可不带 / 带单 / 带对
    for (const ch of ddzPlaneChains(counts)) {
      const chainSet = new Set(Array.from({ length: ch.len }, (_, i) => ch.start + i));
      if (n === ch.len * 3) {
        const only = vals.every((v) => chainSet.has(v) && counts[v] === 3);
        if (only) return { type: 'plane', len: ch.len, value: ch.start };
      }
      const rest = vals.filter((v) => !chainSet.has(v));
      const restCount = rest.reduce((sum, v) => sum + counts[v], 0);
      if (n === ch.len * 4 && restCount === ch.len && rest.every((v) => counts[v] <= 2)) return { type: 'plane1', len: ch.len, value: ch.start };
      if (n === ch.len * 5 && rest.length === ch.len && rest.every((v) => counts[v] === 2)) return { type: 'plane2', len: ch.len, value: ch.start };
    }

    // 四带二 / 四带两对
    const four = vals.find((v) => counts[v] === 4);
    if (four != null) {
      const restCards = n - 4;
      if (restCards === 2) return { type: 'four2', len: 6, value: four };
      if (restCards === 4) {
        const others = vals.filter((v) => v !== four);
        if (others.length === 2 && others.every((v) => counts[v] === 2)) return { type: 'four22', len: 8, value: four };
      }
    }

    if (n === 1) return { type: 'single', len: 1, value: vals[0] };
    if (n === 2 && vals.length === 1) return { type: 'pair', len: 2, value: vals[0] };
    if (n === 3 && vals.length === 1) return { type: 'triple', len: 3, value: vals[0] };
    const tripleRank = vals.find((v) => counts[v] === 3);
    if (n === 4 && vals.length === 2 && tripleRank != null && vals.some((v) => counts[v] === 1)) return { type: 'triple1', len: 4, value: tripleRank };
    if (n === 5 && vals.length === 2 && tripleRank != null && vals.some((v) => counts[v] === 2)) return { type: 'triple2', len: 5, value: tripleRank };
    if (n >= 5 && vals.length === n && vals.every((v, i) => i === 0 || v === vals[i - 1] + 1) && vals[vals.length - 1] <= 14) return { type: 'straight', len: n, value: vals[0] };
    if (n >= 6 && n % 2 === 0 && vals.every((v) => counts[v] === 2) && vals.every((v, i) => i === 0 || v === vals[i - 1] + 1) && vals[vals.length - 1] <= 14) return { type: 'dstraight', len: n, value: vals[0] };
    return null;
  }

  /** a 能否压过 b；b 为 null 表示自由出牌。王炸最大，炸弹压普通牌 */
  function ddzBeats(a, b) {
    if (!b) return true;
    if (a.type === 'rocket') return true;
    if (b.type === 'rocket') return false;
    if (a.type === 'bomb' && b.type !== 'bomb') return true;
    if (b.type === 'bomb' && a.type !== 'bomb') return false;
    return a.type === b.type && a.len === b.len && a.value > b.value;
  }

  /**
   * 穷举手牌中所有能压过 last 的合法出牌，按牌值从小到大排序（AI/提示取第一项）。
   * 飞机/四带二的附件组合有上限（30/20/12），避免组合爆炸。
   */
  function ddzGen(hand, last) {
    const by = {};
    for (const c of hand) (by[c.rank] = by[c.rank] || []).push(c);
    const out = [];
    const add = (cards) => {
      const cb = ddzCombo(cards);
      if (cb && (!last || ddzBeats(cb, last))) out.push({ cards: cards.slice(), combo: cb });
    };
    for (const r of Object.keys(by)) {
      const arr = by[r];
      add([arr[0]]);
      if (arr.length >= 2) add(arr.slice(0, 2));
      if (arr.length >= 3) add(arr.slice(0, 3));
      if (arr.length >= 4) add(arr.slice(0, 4));
    }
    // 三带一 / 三带二
    for (const r of Object.keys(by)) {
      if (by[r].length < 3) continue;
      for (const r2 of Object.keys(by)) {
        if (r2 === r) continue;
        add(by[r].slice(0, 3).concat(by[r2].slice(0, 1)));
        if (by[r2].length >= 2) add(by[r].slice(0, 3).concat(by[r2].slice(0, 2)));
      }
    }
    // 飞机 / 飞机带单 / 飞机带对
    const tripleRanks = Object.keys(by).map(Number).filter((r) => r <= 14 && by[r].length >= 3).sort((a, b) => a - b);
    const combosOf = (arr, k, limit) => {
      const result = [];
      const walk = (start, cur) => {
        if (result.length >= limit) return;
        if (cur.length === k) { result.push(cur.slice()); return; }
        for (let i = start; i <= arr.length - (k - cur.length); i++) walk(i + 1, cur.concat(arr[i]));
      };
      walk(0, []);
      return result;
    };
    for (let i = 0; i < tripleRanks.length; i++) {
      const run = [tripleRanks[i]];
      for (let j = i + 1; j < tripleRanks.length && tripleRanks[j] === tripleRanks[j - 1] + 1; j++) run.push(tripleRanks[j]);
      for (let len = 2; len <= run.length; len++) {
        const chain = run.slice(0, len);
        const chainCards = chain.flatMap((r) => by[r].slice(0, 3));
        add(chainCards);
        const rest = Object.keys(by).map(Number).filter((r) => !chain.includes(r)).flatMap((r) => by[r]);
        if (rest.length >= len) for (const w of combosOf(rest, len, 30)) add(chainCards.concat(w));
        const restPairs = Object.keys(by).map(Number).filter((r) => !chain.includes(r) && by[r].length >= 2);
        if (restPairs.length >= len) {
          for (const pc of combosOf(restPairs, len, 20)) add(chainCards.concat(pc.flatMap((r) => by[r].slice(0, 2))));
        }
      }
    }
    // 四带二 / 四带两对
    for (const r of Object.keys(by)) {
      if (by[r].length < 4) continue;
      const four = by[r].slice(0, 4);
      const rest = Object.keys(by).map(Number).filter((x) => String(x) !== String(r)).flatMap((x) => by[x]);
      if (rest.length >= 2) for (const w of combosOf(rest, 2, 20)) add(four.concat(w));
      const pairRanks = Object.keys(by).map(Number).filter((x) => String(x) !== String(r) && by[x].length >= 2);
      if (pairRanks.length >= 2) for (const pc of combosOf(pairRanks, 2, 12)) add(four.concat(pc.flatMap((x) => by[x].slice(0, 2))));
    }
    // 顺子
    const ranks = Object.keys(by).map(Number).filter((r) => r <= 14).sort((a, b) => a - b);
    for (let i = 0; i < ranks.length; i++) {
      const run = [ranks[i]];
      for (let j = i + 1; j < ranks.length && ranks[j] === ranks[j - 1] + 1; j++) {
        run.push(ranks[j]);
        if (run.length >= 5) add(run.flatMap((r) => by[r].slice(0, 1)));
      }
      for (let len = 5; len <= run.length; len++) add(run.slice(0, len).flatMap((r) => by[r].slice(0, 1)));
    }
    // 连对
    const pairs = Object.keys(by).map(Number).filter((r) => r <= 14 && by[r].length >= 2).sort((a, b) => a - b);
    for (let i = 0; i < pairs.length; i++) {
      const run = [pairs[i]];
      for (let j = i + 1; j < pairs.length && pairs[j] === pairs[j - 1] + 1; j++) run.push(pairs[j]);
      for (let len = 3; len <= run.length; len++) add(run.slice(0, len).flatMap((r) => by[r].slice(0, 2)));
    }
    // 王炸
    if (by[16] && by[17]) add([by[16][0], by[17][0]]);
    // 小牌优先，炸弹/王炸排最后
    return out.sort((a, b) =>
      ((a.combo.type === 'bomb' || a.combo.type === 'rocket') ? 50 : 0) + a.combo.value -
      (((b.combo.type === 'bomb' || b.combo.type === 'rocket') ? 50 : 0) + b.combo.value));
  }

  /** 把牌型翻译成中文短标签，用于事件描述，例如「一对3」 */
  function ddzComboLabel(combo, cards) {
    const v = rankLabel(combo.value);
    switch (combo.type) {
      case 'single': return '单张' + (cards && cards[0] ? (cards[0].label || v) : v);
      case 'pair': return '一对' + v;
      case 'triple': return '三个' + v;
      case 'triple1': return '三带一(' + v + ')';
      case 'triple2': return '三带二(' + v + ')';
      case 'straight': return '顺子' + v + '起' + combo.len + '张';
      case 'dstraight': return '连对' + v + '起' + (combo.len / 2) + '对';
      case 'plane': return '飞机' + v + '起' + combo.len + '连';
      case 'plane1': return '飞机带单' + v + '起' + combo.len + '连';
      case 'plane2': return '飞机带对' + v + '起' + combo.len + '连';
      case 'four2': return '四带二(' + v + ')';
      case 'four22': return '四带两对(' + v + ')';
      case 'bomb': return '炸弹' + v;
      case 'rocket': return '王炸';
      default: return '一手牌';
    }
  }

  /** 初始化斗地主：54 张洗牌，51 张轮流发，底牌 3 张归随机地主 */
  function ddzInit(seats, opts) {
    const list = seatList(seats, ['你', 'AI1', 'AI2']);
    const n = list.length;
    const deck = shuffle(ddzDeck());
    const hands = list.map(() => []);
    for (let i = 0; i < 51; i++) hands[i % n].push(deck[i]);
    const bottom = deck.slice(51);
    let landlord = rand(n);
    if (opts && Number.isInteger(opts.landlord) && opts.landlord >= 0 && opts.landlord < n) landlord = opts.landlord;
    hands[landlord].push(...bottom);
    hands.forEach((h) => h.sort((a, b) => a.rank - b.rank || String(a.suit).localeCompare(String(b.suit))));
    return {
      game: 'ddz', seats: list, hands, bottom, landlord, turn: landlord,
      lastPlay: null, passes: 0, trickLeader: landlord, winner: null, ranking: []
    };
  }

  /** 将 action.cards 统一为牌 id 列表：数字按当前座位手牌下标解释，字符串按 id 解释 */
  function ddzIds(hand, cards) {
    const arr = Array.isArray(cards) ? cards : [];
    return arr.map((x) => {
      if (typeof x === 'number') { const c = hand[x]; return c ? c.id : null; }
      if (x && typeof x === 'object') return x.id;
      return String(x);
    }).filter(Boolean);
  }

  /** 斗地主出牌 / 过牌：action = {type:'play', cards:[手牌下标或牌id]} | {type:'pass'} */
  function ddzApply(state, action) {
    const s = clone(state);
    if (s.game !== 'ddz') return fail(state, '不是斗地主局面');
    if (s.winner != null) return fail(s, '本局已经结束');
    if (!action || (action.type !== 'play' && action.type !== 'pass')) return fail(s, '无效操作');
    const seat = action.seat == null ? s.turn : action.seat;
    if (!Number.isInteger(seat) || seat < 0 || seat >= s.seats.length) return fail(s, '座位不合法');
    if (s.turn !== seat) return fail(s, '还没轮到 ' + nameOf(s, seat));

    if (action.type === 'pass') {
      if (!s.lastPlay || s.lastPlay.seat === seat) return fail(s, '你是先手，必须出牌');
      s.passes++;
      const events = [nameOf(s, seat) + ' 过'];
      if (s.passes >= 2) {
        const leader = s.trickLeader;
        s.lastPlay = null;
        s.passes = 0;
        s.turn = leader;
        events.push('新一圈，' + nameOf(s, leader) + ' 先出');
      } else {
        s.turn = (s.turn + 1) % s.seats.length;
        events.push('轮到 ' + nameOf(s, s.turn));
      }
      return { state: s, events };
    }

    const hand = s.hands[seat];
    const ids = ddzIds(hand, action.cards);
    const cards = hand.filter((c) => ids.includes(c.id));
    if (!cards.length) return fail(s, '先选牌');
    const combo = ddzCombo(cards);
    if (!combo) return fail(s, '这些牌不是合法牌型');
    const last = s.lastPlay && s.lastPlay.seat !== seat ? s.lastPlay.combo : null;
    if (last && !ddzBeats(combo, last)) return fail(s, '压不过上家，换牌或过');

    s.hands[seat] = hand.filter((c) => !ids.includes(c.id));
    s.lastPlay = { seat, cards, combo };
    s.passes = 0;
    s.trickLeader = seat;
    const nm = nameOf(s, seat);
    const events = [nm + ' 出了' + ddzComboLabel(combo, cards)];
    if (!s.hands[seat].length) {
      const winners = seat === s.landlord ? [seat] : s.seats.map((_, i) => i).filter((i) => i !== s.landlord);
      s.winner = seat;
      s.ranking = winners.slice();
      events.push(nm + (seat === s.landlord ? ' 地主获胜！' : ' 农民获胜！'));
      return { state: s, events };
    }
    s.turn = (s.turn + 1) % s.seats.length;
    events.push('轮到 ' + nameOf(s, s.turn));
    return { state: s, events };
  }

  /** 斗地主 AI：穷举所有可压牌型取最小一手；无牌可压则过。cards 为当前手牌下标 */
  function ddzAI(state) {
    if (state.winner != null) return null;
    const seat = state.turn;
    const last = state.lastPlay && state.lastPlay.seat !== seat ? state.lastPlay.combo : null;
    const cands = ddzGen(state.hands[seat], last);
    if (!cands.length) return { type: 'pass', seat };
    const hand = state.hands[seat];
    const idxs = cands[0].cards.map((c) => hand.findIndex((x) => x.id === c.id)).filter((i) => i >= 0);
    return { type: 'play', seat, cards: idxs };
  }

  /** 斗地主是否结束 */
  const ddzOver = (state) => state.winner != null;
  /** 斗地主结果：获胜方座位下标（地主 1 人 / 农民 2 人） */
  function ddzResult(state) {
    if (state.winner == null) return ranked([], '对局进行中');
    const winners = state.ranking || [state.winner];
    const who = state.winner === state.landlord ? '地主获胜' : '农民获胜';
    return ranked(winners, who + '（' + winners.map((i) => nameOf(state, i)).join('、') + '）');
  }

  /* ================================================================== */
  /*                              飞行棋                                 */
  /* ================================================================== */

  const LUDO_CELLS = 36;
  const LUDO_SPECIAL = { 5: 3, 10: -2, 17: 2, 23: -3, 30: 1 }; // 落到该格后额外前进/后退
  const LUDO_GOAL = 3; // 决出前三名

  /** 同时写 pieces 与 pos 两个字段，保持两者一致（兼容不同 UI 取字段名） */
  const ludoSet = (s, seat, v) => { s.pieces[seat] = v; if (s.pos) s.pos[seat] = v; };
  /** 轮到下一个未到终点的玩家 */
  function ludoNext(s) {
    const n = s.seats.length;
    for (let i = 0; i < n; i++) {
      s.turn = (s.turn + 1) % n;
      if (!s.finished[s.turn]) break;
    }
  }

  /** 初始化飞行棋：所有棋子在第 0 格，座位 0 先掷 */
  function ludoInit(seats) {
    const list = seatList(seats, ['你', 'AI1', 'AI2', 'AI3']);
    const pieces = list.map(() => 0);
    return {
      game: 'ludo', seats: list, turn: 0, cells: LUDO_CELLS,
      pieces, pos: pieces.slice(), ranking: [], finished: list.map(() => false),
      winner: null, lastRoll: 0
    };
  }

  /**
   * 掷骰子：action = {type:'roll', dice?:1-6}。dice 省略则随机；
   * 落到特殊格触发加减，掷出 6 可再掷；到终点记名次，决出前三即结束。
   */
  function ludoApply(state, action) {
    const s = clone(state);
    if (s.game !== 'ludo') return fail(state, '不是飞行棋局面');
    if (s.winner != null) return fail(s, '比赛已经结束');
    if (!action || (action.type !== 'roll' && action.type !== 'skip')) return fail(s, '无效操作');
    const seat = action.seat == null ? s.turn : action.seat;
    if (s.turn !== seat) return fail(s, '还没轮到 ' + nameOf(s, seat));
    if (action.type === 'skip') {
      ludoNext(s);
      return { state: s, events: [nameOf(s, seat) + ' 已到终点，跳过'] };
    }
    if (s.finished[seat]) return fail(s, '你已经到终点了');

    let d = action.dice;
    if (d == null) d = 1 + rand(6);
    else { d = Number(d); if (!Number.isInteger(d) || d < 1 || d > 6) return fail(s, '骰子点数必须是 1 到 6'); }

    let pos = s.pieces[seat] + d;
    const sp = LUDO_SPECIAL[pos] || 0;
    pos += sp;
    pos = Math.max(0, Math.min(LUDO_CELLS, pos));
    ludoSet(s, seat, pos);
    s.lastRoll = d;
    const nm = nameOf(s, seat);
    const events = [nm + ' 掷出 ' + d + '，到第 ' + pos + ' 格'];
    if (sp) events.push(nm + (sp > 0 ? ' 触发加速 +' : ' 触发后退 ') + sp + ' 格');

    if (pos >= LUDO_CELLS && !s.finished[seat]) {
      s.finished[seat] = true;
      s.ranking.push(seat);
      events.push(nm + ' 到达终点，第 ' + s.ranking.length + ' 名！');
      if (s.ranking.length >= Math.min(LUDO_GOAL, s.seats.length)) {
        const target = Math.min(LUDO_GOAL, s.seats.length);
        for (let i = 0; i < s.seats.length; i++) if (!s.ranking.includes(i)) s.ranking.push(i);
        s.winner = s.ranking[0];
        events.push('比赛结束：' + s.ranking.slice(0, target).map((x, i) => '第' + (i + 1) + ' ' + nameOf(s, x)).join(' · '));
        return { state: s, events };
      }
      ludoNext(s);
      events.push('轮到 ' + nameOf(s, s.turn));
      return { state: s, events };
    }
    if (d === 6) events.push(nm + ' 掷出 6，再掷一次');
    else { ludoNext(s); events.push('轮到 ' + nameOf(s, s.turn)); }
    return { state: s, events };
  }

  /** 飞行棋 AI：未到终点的玩家一律掷骰（点数随机由 apply 决定） */
  function ludoAI(state) {
    if (state.winner != null) return null;
    const seat = state.turn;
    return state.finished[seat] ? { type: 'skip', seat } : { type: 'roll', seat };
  }

  /** 飞行棋是否结束（前三名决出） */
  const ludoOver = (state) => state.winner != null;
  /** 飞行棋结果：名次数组，前三名确定，其余按剩余顺序补齐 */
  function ludoResult(state) {
    if (state.winner == null) return ranked([], '比赛进行中');
    const target = Math.min(LUDO_GOAL, state.seats.length);
    return ranked(state.ranking || [], (state.ranking || []).slice(0, target).map((x, i) => '第' + (i + 1) + ' ' + nameOf(state, x)).join(' · '));
  }

  /* ================================================================== */
  /*                                UNO                                  */
  /* ================================================================== */

  const UNO_COLORS = ['R', 'Y', 'G', 'B']; // 红 黄 绿 蓝；W = 万能
  const UNO_COLOR_NAME = { R: '红', Y: '黄', G: '绿', B: '蓝', W: '万能' };
  const UNO_GOAL = 4; // 决出前四名

  /** UNO 牌的中文描述，用于事件文字 */
  function unoLabel(card) {
    if (!card) return '';
    if (card.color === 'W') return card.value === 'draw4' ? '万能+4' : '万能';
    const v = { skip: '禁止', reverse: '反转', draw2: '+2' }[card.value] || card.value;
    return UNO_COLOR_NAME[card.color] + ' ' + v;
  }

  /** 生成 108 张标准 UNO：每色 0×1、1-9×2、功能牌×2，另加 4 张 wild 与 4 张 draw4 */
  function unoDeck() {
    const d = []; let id = 0;
    const add = (color, value, rank) => {
      const card = { id: 'u' + (id++), color, suit: color, value, rank: (rank == null ? value : rank) };
      card.label = unoLabel(card);
      d.push(card);
    };
    for (const c of UNO_COLORS) {
      add(c, '0', 0);
      for (let n = 1; n <= 9; n++) { add(c, String(n), n); add(c, String(n), n); }
      for (const a of ['skip', 'reverse', 'draw2']) { add(c, a, a); add(c, a, a); }
    }
    for (let i = 0; i < 4; i++) { add('W', 'wild', 'wild'); add('W', 'draw4', 'draw4'); }
    return d;
  }

  /** UNO 接牌判定：万能牌永远可接；同色或同数字/功能也可接 */
  function unoValid(card, top, color) {
    if (!card) return false;
    return card.color === 'W' || card.color === color || !!(top && card.value === top.value);
  }

  /** 统计手牌中除万能牌外最多的颜色，作为 wild 的默认选色 */
  function mostColor(hand) {
    const count = {};
    for (const c of hand) if (c.color !== 'W') count[c.color] = (count[c.color] || 0) + 1;
    const keys = Object.keys(count).sort((a, b) => count[b] - count[a]);
    return keys[0] || 'R';
  }

  /** 同步当前颜色字段（color 与 topColor 保持一致） */
  const unoSetColor = (s, c) => { s.color = c; s.topColor = c; };

  /** 从牌堆摸 n 张；牌堆空时把弃牌堆（保留顶牌）洗回牌堆 */
  function unoDrawCards(s, n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      if (!s.deck.length) {
        if (!s.discard.length) break;
        const keep = s.discard.pop();
        s.deck = shuffle(s.discard);
        s.discard = [keep];
      }
      if (s.deck.length) out.push(s.deck.pop());
    }
    return out;
  }

  /** 沿着 dir 方向移动 step 位，跳过已出完的玩家 */
  function unoNextSeat(s, step) {
    let idx = s.turn;
    for (let k = 0; k < step; k++) {
      let guard = 0;
      do {
        idx = (idx + s.dir + s.seats.length) % s.seats.length;
        guard++;
      } while (s.finished[idx] && guard < s.seats.length * 2);
    }
    return idx;
  }

  /** 初始化 UNO：每人 7 张，翻开一张非万能非功能牌作起始顶牌 */
  function unoInit(seats) {
    const list = seatList(seats, ['你', 'AI1', 'AI2', 'AI3', 'AI4']);
    const deck = shuffle(unoDeck());
    const hands = list.map(() => []);
    for (let i = 0; i < list.length * 7; i++) hands[i % list.length].push(deck.pop());
    let top = deck.pop();
    let guard = 0;
    while (top && (top.color === 'W' || ['skip', 'reverse', 'draw2'].includes(top.value))) {
      deck.unshift(top);
      top = deck.pop();
      if (++guard > 300) break;
    }
    if (!top) top = { id: 'u-fallback', color: 'R', suit: 'R', value: '0', rank: 0, label: '红 0' };
    const s = {
      game: 'uno', seats: list, hands, deck, discard: [top], top,
      color: top.color, topColor: top.color, turn: 0, dir: 1,
      winner: null, pending: null, finished: list.map(() => false), ranking: []
    };
    return s;
  }

  /**
   * 应用 UNO 动作：
   *   {type:'play', card:手牌下标, color?:'R'|'Y'|'G'|'B'}（也兼容 index/i 字段）
   *   {type:'draw'} / {type:'skip'}
   */
  function unoApply(state, action) {
    const s = clone(state);
    if (s.game !== 'uno') return fail(state, '不是 UNO 局面');
    if (s.winner != null) return fail(s, '比赛已经结束');
    if (!action || !['play', 'draw', 'skip'].includes(action.type)) return fail(s, '无效操作');
    const seat = action.seat == null ? s.turn : action.seat;
    if (s.turn !== seat) return fail(s, '还没轮到 ' + nameOf(s, seat));
    if (s.finished[seat]) return fail(s, '你已经出完手牌了');
    const nm = nameOf(s, seat);

    if (action.type === 'skip') {
      s.turn = unoNextSeat(s, 1);
      return { state: s, events: [nm + ' 跳过'] };
    }
    if (action.type === 'draw') {
      const got = unoDrawCards(s, 1);
      s.hands[seat].push(...got);
      s.turn = unoNextSeat(s, 1);
      const events = [nm + ' 摸了一张牌'];
      if (got.length) events.push('摸到 ' + unoLabel(got[0]));
      events.push('轮到 ' + nameOf(s, s.turn));
      return { state: s, events };
    }

    const hand = s.hands[seat];
    const raw = action.card != null ? action.card : (action.index != null ? action.index : action.i);
    const idx = Number(raw);
    if (!Number.isInteger(idx) || idx < 0 || idx >= hand.length) return fail(s, '没有这张牌');
    const card = hand[idx];
    if (!unoValid(card, s.top, s.color)) return fail(s, '这张牌接不上');

    // 万能牌选色：优先用动作指定颜色（UI 传当前顶牌色），否则选手牌最多的颜色
    let chosen = card.color;
    if (card.color === 'W') {
      chosen = UNO_COLORS.includes(action.color) ? action.color : mostColor(hand);
    }
    hand.splice(idx, 1);
    s.top = card;
    s.discard.push(card);
    unoSetColor(s, chosen);
    s.pending = null;
    const events = [nm + ' 出了' + unoLabel(card) + (card.color === 'W' ? '（选' + UNO_COLOR_NAME[chosen] + '）' : '')];

    const justFinished = hand.length === 0;
    if (justFinished) {
      s.finished[seat] = true;
      s.ranking.push(seat);
      events.push(nm + ' 出完手牌，第 ' + s.ranking.length + ' 名！');
    }

    let step = 1;
    if (card.value === 'reverse') {
      s.dir *= -1;
      if (s.seats.length === 2) step = 1;
      events.push('方向反转');
    }
    if (card.value === 'skip') { step = 2; events.push(nm + ' 跳过下一位'); }
    if (card.value === 'draw2' || card.value === 'draw4') {
      const n = card.value === 'draw2' ? 2 : 4;
      const victim = unoNextSeat(s, 1);
      const drawn = unoDrawCards(s, n);
      s.hands[victim].push(...drawn);
      step = 2;
      events.push(nameOf(s, victim) + ' 被 +' + n + '，摸了 ' + drawn.length + ' 张');
    }
    s.turn = unoNextSeat(s, step);

    const target = Math.min(UNO_GOAL, s.seats.length);
    if (s.ranking.length >= target) {
      s.winner = s.ranking[0];
      events.push('比赛结束：' + s.ranking.slice(0, target).map((x, i) => '第' + (i + 1) + ' ' + nameOf(s, x)).join(' · '));
      return { state: s, events };
    }
    if (!justFinished) events.push('轮到 ' + nameOf(s, s.turn) + '（' + UNO_COLOR_NAME[s.color] + '）');
    return { state: s, events };
  }

  /** UNO AI：有可接的牌就出第一张（万能牌选手上最多的颜色），否则摸牌 */
  function unoAI(state) {
    if (state.winner != null) return null;
    const seat = state.turn;
    if (state.finished[seat]) return { type: 'skip', seat };
    const hand = state.hands[seat];
    const idx = hand.findIndex((c) => unoValid(c, state.top, state.color));
    if (idx < 0) return { type: 'draw', seat };
    const card = hand[idx];
    const color = card.color === 'W' ? mostColor(hand) : card.color;
    return { type: 'play', seat, card: idx, index: idx, color };
  }

  /** UNO 是否结束（前四名决出） */
  const unoOver = (state) => state.winner != null;
  /** UNO 结果：前四名（不足四人时取全部）座位下标数组 */
  function unoResult(state) {
    if (state.winner == null) return ranked([], '比赛进行中');
    const target = Math.min(UNO_GOAL, state.seats.length);
    return ranked(state.ranking || [], (state.ranking || []).slice(0, target).map((x, i) => '第' + (i + 1) + ' ' + nameOf(state, x)).join(' · '));
  }

  /* ================================================================== */
  /*                              导出                                   */
  /* ================================================================== */

  const GamesRules = {
    /** 五子棋：15×15，四方向五连，AI 评分落子 */
    gomoku: { init: gomokuInit, apply: gomokuApply, aiMove: gomokuAI, isOver: gomokuOver, result: gomokuResult, win: gomokuWin },
    /** 斗地主：54 张牌，牌型识别/压牌/最小可压牌穷举 AI */
    ddz: { init: ddzInit, apply: ddzApply, aiMove: ddzAI, isOver: ddzOver, result: ddzResult, combo: ddzCombo, beats: ddzBeats, gen: ddzGen },
    /** 飞行棋：36 格 + 特殊格，掷 6 再掷，决出前三 */
    ludo: { init: ludoInit, apply: ludoApply, aiMove: ludoAI, isOver: ludoOver, result: ludoResult },
    /** UNO：108 张牌，万能选色 + skip/reverse/+2/+4，决出前四 */
    uno: { init: unoInit, apply: unoApply, aiMove: unoAI, isOver: unoOver, result: unoResult, valid: unoValid }
  };

  root.GamesRules = GamesRules;
  if (typeof module !== 'undefined' && module.exports) module.exports = GamesRules;
})(typeof window !== 'undefined' ? window : globalThis);
