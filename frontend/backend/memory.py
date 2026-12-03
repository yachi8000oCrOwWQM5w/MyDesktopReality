# M1 记忆层：时间线 / 断言 / 核心档案三表 + bge-m3 向量 + rerank。
# 设计见 MEMORY_ARCHITECTURE.md。
from __future__ import annotations

import json
import re
import sqlite3
import urllib.request
from pathlib import Path
from paths import DATA_DIR
from typing import Any
from datetime import datetime, timedelta

from role_data import RolePath, ensure_migrated
ensure_migrated()
DB_PATH = RolePath('pet.db')


def connect() -> sqlite3.Connection:
    return connect_for()


def connect_for(role_id: str | None = None) -> sqlite3.Connection:
    """连接指定角色的记忆库；role_id 为空时用当前角色。
    群聊里每位说话人的记忆要写进各自的库，不能都写进当前角色（审计 P1）。"""
    from role_data import role_path
    path = role_path('pet.db', role_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(str(path), timeout=15)
    connection.row_factory = sqlite3.Row
    # 审计 P1：FastAPI 同步端点跑在线程池，多请求并发写同一库；
    # 默认回滚日志 + 5s 锁等待会 "database is locked"。启用 WAL 并延长等待。
    try:
        connection.execute('PRAGMA journal_mode=WAL')
        connection.execute('PRAGMA busy_timeout=15000')
    except Exception:
        pass
    return connection


def init_db(connection: sqlite3.Connection | None = None) -> None:
    """初始化记忆库表结构。传 connection 时在该连接上建表（用于群聊里未激活角色的库）。"""
    if connection is not None:
        _init_schema(connection)
        return
    with connect() as connection:
        _init_schema(connection)


def _init_schema(connection: sqlite3.Connection) -> None:
    connection.executescript(
        '''
        CREATE TABLE IF NOT EXISTS timeline (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            at TEXT NOT NULL,
            speaker TEXT NOT NULL,
            text TEXT NOT NULL,
            source TEXT DEFAULT 'chat',
            summarized INTEGER DEFAULT 0,
            mood TEXT DEFAULT '',
            affection TEXT DEFAULT '',
                voice_id TEXT DEFAULT '',
                cache_key TEXT DEFAULT '',
                mode TEXT DEFAULT 'chat'
            );
        CREATE TABLE IF NOT EXISTS assertions (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            text TEXT NOT NULL,
            importance REAL DEFAULT 0.5,
            salience REAL DEFAULT 1.0,
            decay_class TEXT DEFAULT 'normal',
            visibility TEXT DEFAULT 'normal',
            mention_policy TEXT DEFAULT 'soft_echo',
            source_ids TEXT DEFAULT '[]',
            vector TEXT,
            created_at TEXT NOT NULL,
            last_mentioned_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS core_facts (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS assertions_fts USING fts5(
            id UNINDEXED, text, tokenize='unicode61'
        );
        CREATE TABLE IF NOT EXISTS feedback_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            assertion_id TEXT NOT NULL,
            signal TEXT NOT NULL,
            at TEXT NOT NULL
        );
        -- 内容墓碑：用户忘掉的东西，模型不能自己写回来（normalized_text 的 sha256）
        CREATE TABLE IF NOT EXISTS memory_tombstones (
            digest TEXT PRIMARY KEY,
            at REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_timeline_summarized ON timeline(summarized);
        -- 2026-11-28 第四轮：recall 主查询（visibility+created_at desc limit 100）
        -- 与 proactive 的日程类查询（kind+visibility+created_at）各配一条覆盖索引。
        CREATE INDEX IF NOT EXISTS idx_assertions_vis_created ON assertions(visibility, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_assertions_kind_vis ON assertions(kind, visibility, created_at DESC);
        '''
    )
    # 平滑迁移：给老库的 timeline 补情绪/好感/音色列（聊天记录面板要用）
    tl_cols = {row['name'] for row in connection.execute('PRAGMA table_info(timeline)')}
    for column, definition in [
        ('mood', "TEXT DEFAULT ''"),
        ('affection', "TEXT DEFAULT ''"),
            ('voice_id', "TEXT DEFAULT ''"),
            ('cache_key', "TEXT DEFAULT ''"),
            ('mode', "TEXT DEFAULT 'chat'")
        ]:
        if column not in tl_cols:
            connection.execute('ALTER TABLE timeline ADD COLUMN ' + column + ' ' + definition)

    # 平滑迁移：加列（SQLite 不支持 IF NOT EXISTS for column）
    existing = {row['name'] for row in connection.execute('PRAGMA table_info(assertions)')}
    for column, definition in [
        ('occurred_at', 'TEXT'),
        ('supersedes_id', 'TEXT'),
        ('fingerprint', 'TEXT'),
        ('emotional_weight', 'REAL DEFAULT 0.5'),
        ('last_reinforced_at', 'TEXT'),
        # 信任分档 + 候选状态（借鉴 Agentic Complex）
        ('authority', "TEXT DEFAULT 'trusted'"),
        ('state', "TEXT DEFAULT 'active'"),
        ('version', 'INTEGER DEFAULT 1')
    ]:
        if column not in existing:
            connection.execute('ALTER TABLE assertions ADD COLUMN ' + column + ' ' + definition)
    # 老库的既有断言保持可用：默认是 trusted/active（与改造前行为一致）
    connection.execute("UPDATE assertions SET authority='trusted' WHERE authority IS NULL OR authority=''")
    connection.execute("UPDATE assertions SET state='active' WHERE state IS NULL OR state=''")
    connection.execute("UPDATE assertions SET version=1 WHERE version IS NULL OR version=0")

    # FTS5 回填 + 同步触发器
    try:
        connection.execute('INSERT INTO assertions_fts(id, text) SELECT id, text FROM assertions WHERE id NOT IN (SELECT id FROM assertions_fts)')
        connection.executescript(
            '''
            CREATE TRIGGER IF NOT EXISTS assertions_ai AFTER INSERT ON assertions BEGIN
                INSERT INTO assertions_fts(id, text) VALUES (NEW.id, NEW.text);
            END;
            CREATE TRIGGER IF NOT EXISTS assertions_ad AFTER DELETE ON assertions BEGIN
                DELETE FROM assertions_fts WHERE id = OLD.id;
            END;
            CREATE TRIGGER IF NOT EXISTS assertions_au AFTER UPDATE OF text ON assertions BEGIN
                DELETE FROM assertions_fts WHERE id = OLD.id;
                INSERT INTO assertions_fts(id, text) VALUES (NEW.id, NEW.text);
            END;
            '''
        )
    except Exception:
        pass


# 记忆治理参数（借鉴 Agentic Complex）
_LOW_TRUST_MIN = 0.5          # 观察/推断类记忆要够相关才进 prompt
_RECENT_MENTION_PENALTY = 0.8  # 6 小时内提过的记忆降权，避免车轱辘话
SELECT_CHARS = 1200           # 单轮注入的记忆总字符预算（含分槽，取更紧的那个）


def _normalized(text: str) -> str:
    import unicodedata
    return ' '.join(unicodedata.normalize('NFKC', str(text or '')).casefold().split())


def add_tombstone(text: str) -> None:
    """用户忘掉的内容留下墓碑，防止 LLM 之后又把它写回来。"""
    import hashlib
    import time as _time
    clean = _normalized(text)
    if not clean:
        return
    with connect() as connection:
        connection.execute(
            'INSERT OR REPLACE INTO memory_tombstones (digest, at) VALUES (?, ?)',
            (hashlib.sha256(clean.encode('utf-8')).hexdigest(), _time.time())
        )
        connection.commit()


def is_tombstoned(text: str) -> bool:
    import hashlib
    clean = _normalized(text)
    if not clean:
        return False
    with connect() as connection:
        row = connection.execute(
            'SELECT 1 FROM memory_tombstones WHERE digest = ?',
            (hashlib.sha256(clean.encode('utf-8')).hexdigest(),)
        ).fetchone()
    return bool(row)


def embed(texts: list[str], config: dict[str, Any]) -> list[list[float]] | None:
    if not config.get('api_key'):
        return None
    try:
        url = str(config.get('base_url', '')).rstrip('/') + '/embeddings'
        payload = json.dumps({'model': config.get('model', 'bge-m3'), 'input': texts}).encode('utf-8')
        request = urllib.request.Request(
            url, data=payload, method='POST',
            headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + str(config['api_key'])}
        )
        data = json.loads(urllib.request.urlopen(request, timeout=30).read())
        return [item['embedding'] for item in sorted(data['data'], key=lambda x: x.get('index', 0))]
    except Exception:
        return None


def cosine(a: list[float], b: list[float]) -> float:
    if not a or not b:
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = sum(x * x for x in a) ** 0.5
    nb = sum(y * y for y in b) ** 0.5
    return dot / (na * nb) if na and nb else 0.0


def route_of(query: str) -> str:
    """文档 §4.1：低信息 / 纠错 / 当前状态 / 最近上下文 / 时间窗口 / 长期记忆。"""
    stripped = query.strip()
    if len(stripped) <= 1 or all(char in '嗯啊哦好哈哈。！？~' for char in stripped):
        return 'low_info'
    if any(word in stripped for word in ['不是', '错了', '我说的是', '不对']):
        return 'correction'
    if any(word in stripped for word in ['吃了吗', '在干嘛', '累不累', '几点', '现在']):
        return 'current_state'
    if any(word in stripped for word in ['刚才', '继续', '后来呢', '之后呢']):
        return 'recent_context'
    if any(word in stripped for word in ['上周', '前几天', '昨天', '那天', '明天', '今天', '下周', '月', '号']):
        return 'time_window'
    return 'long_term'


SLOT_LIMITS = {
    'open_loops': 60,
    'schedule': 60,
    'user_profile': 80,
    'current_window': 40,
    'relation': 60,
    'creative': 60,
    'uncertain': 40
}


def slot_of(kind: str, importance: float) -> str:
    if kind == 'open_loop':
        return 'open_loops'
    if kind == 'schedule':
        return 'schedule'
    if kind in ('user', 'preference'):
        return 'user_profile'
    if kind == 'relation':
        return 'relation'
    if kind == 'creative':
        return 'creative'
    if importance < 0.4:
        return 'uncertain'
    return 'user_profile'


def fts_candidates(query: str, connection: sqlite3.Connection) -> list[dict[str, Any]]:
    """FTS5 粗召回；表不存在时返回空。"""
    try:
        rows = connection.execute(
            '''SELECT a.* FROM assertions_fts f JOIN assertions a ON a.id = f.id
               WHERE assertions_fts MATCH ? ORDER BY rank LIMIT 30''',
            (query,)
        ).fetchall()
        return [dict(row) for row in rows]
    except Exception:
        return []


def query_tokens(query: str) -> list[str]:
    """中文查询切成整词 + 2 字片段；英文按词。FTS5 对中文不可靠时用它兜底。"""
    text = str(query or '').strip()
    tokens: list[str] = []
    for part in re.split(r'[\s,，。！？、；;:：]+', text):
        if not part:
            continue
        if re.search(r'[\u4e00-\u9fff]', part):
            for token in [part] + [part[i:i + 2] for i in range(len(part) - 1)]:
                if token not in tokens:
                    tokens.append(token)
        elif len(part) >= 2 and part.lower() not in tokens:
            tokens.append(part.lower())
    return tokens


def recall(query: str, config: dict[str, Any], top_k: int = 5) -> list[dict[str, Any]]:
    """多路召回 + 重排：关键词粗召回 + 向量召回，合并后 rerank。"""
    # 2026-11-28 第四轮优化：
    # - 一条连接跑完 SQL 段（原来 SELECT/归档/FTS 各开一条，每轮 2-3 次建连）；
    # - 主查询不再带 vector 列——bge-m3 一行向量 JSON 约 20KB，旧行为每轮拉
    #   100 行约 2MB 全量陪跑；现在配了 embedding api_key 才按候补 id 按需补取；
    # - 顺带修死权重：原 SELECT 漏了 emotional_weight 列，下方情绪加权恒为
    #   1.0 从未生效（写库端日记 0.7 / 摘要断言一直有值），现在真正参与打分。
    with connect() as connection:
        rows = connection.execute(
            '''SELECT id, kind, text, importance, salience, decay_class, visibility,
                      mention_policy, last_mentioned_at, created_at, fingerprint,
                      emotional_weight, authority, state, version
               FROM assertions WHERE visibility = 'normal'
                 AND COALESCE(state, 'active') = 'active'
               ORDER BY created_at DESC LIMIT 100'''
        ).fetchall()
        candidates = [dict(row) for row in rows]
        if not candidates:
            return []

        # 过期的一次性日程不再召回：文本里写了绝对日期且已过去，就自动归档。
        # 防止"下周三考试"这类旧安排被反复提起。
        try:
            today = datetime.now().date()
            stale_ids = []
            for item in candidates:
                if item.get('kind') != 'schedule':
                    continue
                m = re.search(r'(20\d{2})-(\d{1,2})-(\d{1,2})', str(item.get('text', '')))
                if not m:
                    continue
                try:
                    when = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).date()
                except Exception:
                    continue
                if when < today:
                    stale_ids.append(item['id'])
            if stale_ids:
                for sid in stale_ids:
                    connection.execute(
                        "UPDATE assertions SET visibility='archived', salience=0.05 WHERE id = ?", (sid,)
                    )
                connection.commit()  # 与旧行为一致：归档立即提交，后续出错不回滚
                candidates = [item for item in candidates if item['id'] not in stale_ids]
        except Exception:
            pass

        route = route_of(query)
        if route == 'low_info':
            return []

        # 粗召回：FTS5 + 关键词兜底
        fts_hits = fts_candidates(query, connection)

        # 向量按需取：只有配了 embedding 的 api_key 才值得查（NEW-B-17 思路前置到 SQL 层）
        _vmap: dict[str, Any] = {}
        if (config.get('memory') or {}).get('enabled', False) and config.get('embedding', {}).get('api_key'):
            try:
                _ids = [item['id'] for item in candidates]
                _vmap = {r['id']: r['vector'] for r in connection.execute(
                    'SELECT id, vector FROM assertions WHERE vector IS NOT NULL AND id IN (%s)'
                    % ','.join('?' * len(_ids)), _ids).fetchall()}
            except Exception:
                _vmap = {}
        for item in candidates:
            if item['id'] in _vmap:
                item['vector'] = _vmap[item['id']]

    # ---- 以下是对候补集的纯内存计算 ----
    fts_ids = {item['id'] for item in fts_hits}
    keyword_hits: list[dict[str, Any]] = []
    for item in candidates:
        if item['id'] in fts_ids or any(token in item['text'] for token in query_tokens(query)):
            keyword_hits.append(item)

    # 当前状态：只看近期锚点（近3小时）
    if route == 'current_state':
        cutoff = (datetime.now() - timedelta(hours=3)).isoformat(timespec='seconds')
        keyword_hits = [item for item in keyword_hits if (item.get('last_mentioned_at') or '') >= cutoff][:4]
        return keyword_hits

    # 向量召回
    # NEW-B-17: 先确认候选项里确实存在向量再发 embedding 请求。旧库/生成断言时未配
    # embedding 的情况下所有 item['vector'] 都是 None，原来那次付费 HTTP 调用纯属白费。
    # 语义记忆开关：用户没在设置页显式开启时只走关键词召回，
    # 不调用 embedding/rerank（省钱、行为可预测）。默认关。
    semantic_on = bool((config.get('memory') or {}).get('enabled', False))
    vector_hits: list[dict[str, Any]] = []
    if semantic_on and any(item.get('vector') for item in candidates):
        query_vectors = embed([query], config.get('embedding', {}))
        if query_vectors:
            scored = []
            for item in candidates:
                if not item.get('vector'):
                    continue
                try:
                    scored.append((cosine(query_vectors[0], json.loads(item['vector'])), item))
                except Exception:
                    continue
            scored.sort(key=lambda pair: pair[0], reverse=True)
            vector_hits = [item for _, item in scored[:top_k * 2]]

    # 合并去重
    seen: set[str] = set()
    merged: list[dict[str, Any]] = []
    for item in keyword_hits[:top_k * 2] + vector_hits:
        if item['id'] in seen:
            continue
        seen.add(item['id'])
        merged.append(item)
    if not merged:
        merged = keyword_hits[:top_k]

    # 精排：rerank 的名次转成加权系数，融进最终 score。
    # 旧版只按 rerank 顺序重排 merged，紧接着又被下面的 score 排序覆盖——
    # 等于花了一次网络请求却几乎不影响结果。现在真正参与打分。
    texts = [item['text'] for item in merged]
    order = rerank(query, texts, config.get('rerank', {})) if semantic_on else None
    rank_bonus: dict[str, float] = {}
    if order:
        n = max(1, len(order))
        for rank, idx in enumerate(order):
            if 0 <= idx < len(merged):
                # 第一名 +50%，末名 +0；相对靠前的相关记忆获得温和加成
                rank_bonus[merged[idx]['id']] = 0.5 * (1 - rank / n)

    # 衰减加权：重要度 × 显著性 × 情绪权重，慢衰减类不降权
    now_ts = datetime.now()
    for item in merged:
        decay_factor = 0.4 if item.get('decay_class') == 'normal' else 1.0
        emotional = 1.0 + 0.3 * (float(item.get('emotional_weight', 0.5) or 0.5) - 0.5)
        base = float(item.get('importance', 0.5)) * float(item.get('salience', 1.0)) * decay_factor * emotional
        score = base * (1.0 + rank_bonus.get(item['id'], 0.0))
        # 信任分档：观察/推断类（low_trust）默认不进 prompt，只在工具检索里用。
        # 借鉴 Agentic Complex 的 RELEVANT / LOW_TRUST_RELEVANT 双阈值。
        authority = str(item.get('authority') or 'trusted')
        item['authority'] = authority
        if authority == 'low_trust' and score < _LOW_TRUST_MIN:
            continue
        # 抗复读：6 小时内提过的降权（对方用 0.8，我们留个系数在配置外，先固定）
        mentioned = str(item.get('last_mentioned_at') or '')
        if mentioned:
            try:
                if (now_ts - datetime.fromisoformat(mentioned)).total_seconds() < 6 * 3600:
                    score *= _RECENT_MENTION_PENALTY
            except (ValueError, TypeError):
                pass
        item['score'] = score
    merged = [x for x in merged if 'score' in x]
    merged.sort(key=lambda item: item['score'], reverse=True)

    # 分槽裁剪：每槽有字数预算，防止日程/某类记忆占满前几名
    slot_counts: dict[str, int] = {}
    selected: list[dict[str, Any]] = []
    total_chars = 0
    for item in merged:
        slot = slot_of(item.get('kind', 'user'), float(item.get('importance', 0.5) or 0.5))
        limit = SLOT_LIMITS.get(slot, 80)
        used = slot_counts.get(slot, 0)
        if used >= limit:
            continue
        # P-P2-7: 原先 `and selected` 让首条超槽记忆照常入选，打穿分槽预算；
        # 现对每条（含首条）限长，单条最多占满一个槽。
        text = str(item.get('text', ''))
        room = min(limit - used, SELECT_CHARS - total_chars)
        if room <= 0:
            break
        if len(text) > room:
            text = text[:max(12, room - 1)] + '…（完整见记忆面板）'
            item['text'] = text
        size = len(text)
        if used + size > limit or total_chars + size > SELECT_CHARS:
            continue
        slot_counts[slot] = used + size
        total_chars += size
        item['slot'] = slot
        selected.append(item)
        if len(selected) >= top_k:
            break
    return selected


def rerank(query: str, texts: list[str], config: dict[str, Any]) -> list[int] | None:
    if not texts or not config.get('api_key'):
        return None
    try:
        url = str(config.get('base_url', '')).rstrip('/') + '/rerank'
        payload = json.dumps({
            'model': config.get('model', 'bge-reranker-large'),
            'query': query,
            'documents': texts
        }).encode('utf-8')
        request = urllib.request.Request(
            url, data=payload, method='POST',
            headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + str(config['api_key'])}
        )
        data = json.loads(urllib.request.urlopen(request, timeout=30).read())
        return [item['index'] for item in data.get('results', [])]
    except Exception:
        return None
