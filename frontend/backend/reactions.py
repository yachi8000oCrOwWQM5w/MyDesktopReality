# 表情包系统：按 companion V1 设计重写，适配桌宠气泡旁的小图。
# 核心：意图签名 + 按意图分桶学习 + 词法/语义簇/向量排序 + 近用惩罚 + 情绪旁路 + 确定性采样。
from __future__ import annotations

import hashlib
import json
import mimetypes
import random
import re
import sqlite3
import time
import urllib.request
from pathlib import Path
from paths import APP_DIR as ROOT, DATA_DIR
from typing import Any

DB_PATH = DATA_DIR / 'reactions.db'
# 表情素材是程序自带资源，留在程序目录（不外置）
ASSETS_DIR = ROOT / 'frontend' / 'assets' / 'reactions'
if not ASSETS_DIR.is_dir():
    ASSETS_DIR = ROOT / 'assets' / 'reactions'

# 源库 V1 的 10 个语义簇
CLUSTERS = {
    '开心喜悦': ['开心', '高兴', '笑', '喜悦', '哈哈', '太好了', '喜欢'],
    '安慰陪伴': ['安慰', '陪', '没关系', '别难过', '辛苦', '累了'],
    '无语无奈': ['无语', '无奈', '算了', '唉', '服了', '我草'],
    '害羞脸红': ['害羞', '脸红', '不好意思', '别这样', '讨厌'],
    '难过委屈': ['难过', '委屈', '伤心', '哭', '可惜'],
    '惊讶意外': ['惊讶', '没想到', '居然', '什么', '居然这样'],
    '生气恼火': ['生气', '恼火', '烦', '火大', '不爽'],
    '吐槽接梗': ['吐槽', '这啥', '什么鬼', '离谱', '玩梗'],
    '赞同回应': ['对', '没错', '是的', '同意', '好'],
    '拒绝摇头': ['不要', '不行', '拒绝', '别', '算了']
}
NEGATION = re.compile(r'(不|没|别|无)(开心|高兴|喜欢|难过|生气|accept)')


def _connect() -> sqlite3.Connection:
    connection = sqlite3.connect(str(DB_PATH))
    connection.row_factory = sqlite3.Row
    return connection


def init_db() -> None:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    with _connect() as connection:
        connection.executescript(
            '''
            CREATE TABLE IF NOT EXISTS assets (
                id TEXT PRIMARY KEY,
                path TEXT NOT NULL,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                tags TEXT DEFAULT '[]',
                emotions TEXT DEFAULT '[]',
                intents TEXT DEFAULT '[]',
                visible_text TEXT DEFAULT '',
                content_hash TEXT NOT NULL,
                analysis_status TEXT DEFAULT 'unprocessed',
                usage_count INTEGER DEFAULT 0,
                last_used_at REAL DEFAULT 0,
                enabled INTEGER DEFAULT 1,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS usage (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id TEXT NOT NULL,
                used_at REAL NOT NULL,
                purpose TEXT DEFAULT '',
                signature TEXT DEFAULT '',
                delivered INTEGER DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS intent_scores (
                asset_id TEXT NOT NULL,
                signature TEXT NOT NULL,
                score REAL DEFAULT 0,
                PRIMARY KEY (asset_id, signature)
            );
            CREATE TABLE IF NOT EXISTS deliveries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id TEXT NOT NULL,
                delivered_at REAL NOT NULL
            );
            '''
        )
        # 平滑迁移：旧 usage 表没有 signature 列（审计 P1-9：反馈分桶必须用
        # 与 score_asset 查询键一致的意图签名，不能再用 purpose 簇名）
        columns = {row['name'] for row in connection.execute('PRAGMA table_info(usage)')}
        if 'signature' not in columns:
            connection.execute("ALTER TABLE usage ADD COLUMN signature TEXT DEFAULT ''")


def content_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:24]


def import_assets(config: dict[str, Any] | None = None) -> dict[str, Any]:
    """导入 frontend/assets/reactions 下的图片，去重；有配置则用视觉模型自动打标签。"""
    init_db()
    added = 0
    skipped = 0
    with _connect() as connection:
        for path in sorted(ASSETS_DIR.iterdir()):
            if path.suffix.lower() not in ('.png', '.jpg', '.jpeg', '.webp', '.gif'):
                continue
            digest = content_hash(path)
            exists = connection.execute('SELECT 1 FROM assets WHERE content_hash = ?', (digest,)).fetchone()
            if exists:
                skipped += 1
                continue
            asset_id = 'r_' + digest[:16]
            description, tags, emotions, intents = '', [], [], []
            if config and config.get('api_key'):
                description, tags, emotions, intents = _analyze_image(path, config)
            connection.execute(
                '''INSERT INTO assets
                   (id, path, name, description, tags, emotions, intents, content_hash,
                    analysis_status, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                (asset_id, str(path.relative_to(ROOT)), path.stem, description,
                 json.dumps(tags, ensure_ascii=False), json.dumps(emotions, ensure_ascii=False),
                 json.dumps(intents, ensure_ascii=False), digest,
                 'complete' if description else 'unprocessed',
                 time.strftime('%Y-%m-%dT%H:%M:%S'))
            )
            added += 1
    return {'added': added, 'skipped': skipped, 'total': added + skipped}


def _analyze_image(path: Path, config: dict[str, Any]) -> tuple[str, list[str], list[str], list[str]]:
    """用视觉模型给素材生成 tags/emotions/intents。"""
    import base64

    mime = mimetypes.guess_type(str(path))[0] or 'image/png'
    b64 = base64.b64encode(path.read_bytes()).decode('ascii')
    payload = {
        'model': config.get('model', ''),
        'messages': [
            {'role': 'system', 'content': '你是表情包标注助手。只输出 JSON：{"description":"图片内容20字内","tags":["标签"],"emotions":["情绪"],"intents":["用途"]}。tags 2-8个、emotions 1-4个、intents 1-5个，都用中文短词。'},
            {'role': 'user', 'content': [
                {'type': 'text', 'text': '标注这张表情包。'},
                {'type': 'image_url', 'image_url': {'url': 'data:' + mime + ';base64,' + b64}}
            ]}
        ],
        'temperature': 0.2,
        'max_tokens': 300
    }
    try:
        url = str(config.get('base_url', '')).rstrip('/') + '/chat/completions'
        request = urllib.request.Request(
            url, data=json.dumps(payload, ensure_ascii=False).encode('utf-8'), method='POST',
            headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + str(config['api_key'])}
        )
        data = json.loads(urllib.request.urlopen(request, timeout=60).read())
        content = data['choices'][0]['message']['content']
        start, end = content.find('{'), content.rfind('}')
        if start >= 0 and end > start:
            parsed = json.loads(content[start:end + 1])
            return (
                str(parsed.get('description', ''))[:200],
                [str(x) for x in parsed.get('tags', [])][:8],
                [str(x) for x in parsed.get('emotions', [])][:4],
                [str(x) for x in parsed.get('intents', [])][:5]
            )
    except Exception:
        pass
    return '', [], [], []


def intent_signature(purpose: str, emotion: str, intensity: int, queries: list[str]) -> str:
    raw = purpose + '|' + emotion + '|' + str(intensity) + '|' + '|'.join(sorted(queries))
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:24]


def parse_intent(text: str) -> dict[str, Any]:
    """从用户消息/回复粗判本轮回应意图。"""
    purpose = '回应'
    emotion = 'calm'
    intensity = 2
    for cluster, words in CLUSTERS.items():
        if any(word in text for word in words):
            if NEGATION.search(text) and cluster in ('开心喜悦', '喜欢'):
                continue
            emotion = cluster
            purpose = cluster
            intensity = 4
            break
    queries = [text[:40]] + [word for word in CLUSTERS.get(emotion, []) if word in text][:3]
    return {
        'purpose': purpose,
        'emotion': emotion,
        'intensity': intensity,
        'context': '',
        'candidate_queries': queries,
        'signature': intent_signature(purpose, emotion, intensity, queries)
    }


def score_asset(asset: dict[str, Any], intent: dict[str, Any], now: float,
                learned_by_asset: dict[str, float] | None = None) -> float:
    """源库 V1 排序：词法 + 语义簇 + 偏置 - 近用惩罚。"""
    queries = intent['candidate_queries']
    haystack = (asset['name'] + ' ' + asset['description'] + ' ' +
                ' '.join(json.loads(asset['tags'] or '[]')) + ' ' +
                ' '.join(json.loads(asset['emotions'] or '[]')) + ' ' +
                ' '.join(json.loads(asset['intents'] or '[]')) + ' ' +
                asset['visible_text'])
    score = 0.0
    for query in queries:
        if query and query in haystack:
            score += 1.7
        for token in query:
            if len(token) >= 2 and token in haystack:
                score += 0.38 if len(token) <= 2 else 0.62

    # 语义簇共享 +0.4/簇，封顶 +0.7
    asset_clusters = set()
    for word in CLUSTERS:
        if word in haystack:
            asset_clusters.add(word)
    shared = asset_clusters & {intent['emotion']}
    # 簇名未直接出现时，用该簇的关键词在素材文本里找
    if not shared and not NEGATION.search(haystack):
        cluster_words = CLUSTERS.get(intent['emotion'], [])
        if any(word in haystack for word in cluster_words):
            shared = {intent['emotion']}
    if shared and not NEGATION.search(haystack):
        score += min(0.7, 0.4 * len(shared))

    # 学到的偏好：按意图签名分桶
    # 2026-11-28 第四轮：N+1 合并——原来每张素材各开一条连接查一次 intent_scores
    # （N 张素材 = N 次建连 N 次查询，pick 每轮都跑）；pick() 现在按签名一次
    # 性取回映射后传入。learned_by_asset 为 None 时保留旧的单查行为，兼容其它调用方。
    learned_score = None
    if learned_by_asset is not None:
        learned_score = learned_by_asset.get(str(asset['id']))
    else:
        with _connect() as connection:
            learned = connection.execute(
                'SELECT score FROM intent_scores WHERE asset_id = ? AND signature = ?',
                (asset['id'], intent['signature'])
            ).fetchone()
            learned_score = learned['score'] if learned else None
    if learned_score is not None:
        score += max(-1.2, min(1.2, learned_score * 0.16))

    # 近用惩罚：6h 内最高 1.1，6-24h 尾段 0.18，累计使用最多 0.08
    penalty = min(20, asset['usage_count']) * 0.004
    last = asset['last_used_at'] or 0
    if last:
        age = now - last
        if age < 6 * 3600:
            penalty += 1.1 * (1 - age / (6 * 3600))
        elif age < 24 * 3600:
            penalty += 0.18 * (1 - (age - 6 * 3600) / (18 * 3600))
    return score - penalty


def should_bypass_probability(intent: dict[str, Any]) -> bool:
    """情绪旁路：强情绪/明确意图可以跳过概率。"""
    emotion = intent['emotion']
    if intent['intensity'] >= 4 and emotion in ('安慰陪伴', '难过委屈', '生气恼火', '开心喜悦'):
        return True
    return emotion in ('吐槽接梗', '害羞脸红') and intent['intensity'] >= 4


def pick(text: str, force: bool = False, probability: float = 0.35) -> dict[str, Any] | None:
    """选一张表情包；返回 None 表示不发。"""
    init_db()
    with _connect() as connection:
        rows = connection.execute('SELECT * FROM assets WHERE enabled = 1').fetchall()
    if not rows:
        return None

    assets = [dict(row) for row in rows]
    intent = parse_intent(text)
    if not force and not should_bypass_probability(intent):
        # 确定性采样，同一批不抖动
        digest = hashlib.sha256((intent['signature'] + str(int(time.time() // 60))).encode()).hexdigest()
        if int(digest[:2], 16) / 255 > probability:
            return None

    now = time.time()
    # 2026-11-28 第四轮：该签名下所有素材的学习分一次取回（见 score_asset 注释）
    with _connect() as connection:
        learned_map = {str(r['asset_id']): r['score'] for r in connection.execute(
            'SELECT asset_id, score FROM intent_scores WHERE signature = ?',
            (intent['signature'],))}
    ranked = [(score_asset(asset, intent, now, learned_map), asset) for asset in assets]
    ranked = [pair for pair in ranked if pair[0] > 0.22]
    if not ranked:
        return None
    ranked.sort(key=lambda pair: pair[0], reverse=True)
    best_score, best = ranked[0]
    confidence = max(0.22, min(0.99, 0.35 + best_score / 2.8))

    with _connect() as connection:
        connection.execute(
            'UPDATE assets SET usage_count = usage_count + 1, last_used_at = ? WHERE id = ?',
            (now, best['id'])
        )
        connection.execute(
            'INSERT INTO usage (asset_id, used_at, purpose, signature, delivered) VALUES (?, ?, ?, ?, 0)',
            (best['id'], now, intent['purpose'], intent['signature'])
        )
    return {
        'id': best['id'],
        # 相对路径：Electron 用 file:// 加载页面，前导斜杠会被解析成磁盘根目录导致图片加载失败
        'path': 'assets/reactions/' + Path(best['path']).name,
        'name': best['name'],
        'score': round(best_score, 2),
        'confidence': round(confidence, 2),
        'intent': intent
    }


def feedback(asset_id: str, signal: str) -> dict[str, Any]:
    """按意图分桶更新偏好：accept/comfort 加分，deny/correct 减分。"""
    # NEW-B-13: 非法 signal 一律忽略，不再落到原来的 `else -1.5` 负反馈分支。
    # 前端传空串、拼写错误或未同步的新信号时，会把「无操作」误学成「不喜欢」。
    valid = {'accept', 'comfort', 'deny', 'correct'}
    signal = str(signal or '').strip()
    if signal not in valid:
        return {'ok': False, 'error': '无效 signal'}
    init_db()
    with _connect() as connection:
        last = connection.execute(
            'SELECT purpose, signature FROM usage WHERE asset_id = ? ORDER BY used_at DESC LIMIT 1', (asset_id,)
        ).fetchone()
        if not last:
            return {'ok': False, 'error': '没有使用记录'}
        # 桶键与 score_asset 的查询键一致：用选图时记录的完整意图签名；
        # 升级前的旧记录没有 signature，退回 purpose 簇名保持旧行为兼容
        signature = str(last['signature'] or '') or str(last['purpose'] or '')
        if not signature:
            return {'ok': False, 'error': '没有意图签名'}
        # NEW-B-13: 分派明确化；能走到这里的 signal 已通过上面的 valid 校验
        delta = 1.0 if signal in ('accept', 'comfort') else -1.5  # deny / correct
        connection.execute(
            '''INSERT INTO intent_scores (asset_id, signature, score) VALUES (?, ?, ?)
               ON CONFLICT(asset_id, signature) DO UPDATE SET score = score + excluded.score''',
            (asset_id, signature, delta)
        )
    return {'ok': True, 'signal': signal}


def mark_delivered(asset_id: str) -> None:
    # NEW-B-16: 本轮评估后保留原样、暂不接线。送达追踪闭环需要「前端实际展示成功后
    # 回调上报」或 main.py 新增 /api/reactions/delivered 端点，两者都不在本模块可改范围；
    # 若在 pick() 里直接标记会把「已选中」伪造成「已送达」，让曝光率统计恒为 100%，
    # 比留空更有误导性。待前端/主程序接线后直接调用本函数即可，函数本身无需改动。
    with _connect() as connection:
        connection.execute('INSERT INTO deliveries (asset_id, delivered_at) VALUES (?, ?)', (asset_id, time.time()))
        connection.execute('UPDATE usage SET delivered = 1 WHERE asset_id = ? AND delivered = 0', (asset_id,))


def stats() -> dict[str, Any]:
    init_db()
    with _connect() as connection:
        connection.row_factory = sqlite3.Row
        total = connection.execute('SELECT COUNT(*) AS n FROM assets').fetchone()['n']
        analyzed = connection.execute("SELECT COUNT(*) AS n FROM assets WHERE analysis_status='complete'").fetchone()['n']
        used = connection.execute('SELECT COUNT(*) AS n FROM usage').fetchone()['n']
        learned = connection.execute('SELECT COUNT(*) AS n FROM intent_scores').fetchone()['n']
    return {'assets': total, 'analyzed': analyzed, 'uses': used, 'intent_scores': learned}
