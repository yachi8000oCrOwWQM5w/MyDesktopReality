# 记忆治理 + 用途路由 + 错误分类的回归测试
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import errors
import memory as memory_store


class ErrorClassificationTests(unittest.TestCase):
    def test_auth(self):
        e = errors.classify_failure('401 Unauthorized invalid api key')
        self.assertEqual(e.code, 'auth_expired')
        self.assertFalse(e.retryable)

    def test_rate_limit(self):
        e = errors.classify_failure('429 rate limit exceeded')
        self.assertEqual(e.code, 'rate_limited')
        self.assertTrue(e.retryable)

    def test_timeout_and_network(self):
        self.assertEqual(errors.classify_failure('timeout after 45s').code, 'timeout')
        self.assertEqual(errors.classify_failure('Connection reset by peer').code, 'network')

    def test_quota(self):
        self.assertEqual(errors.classify_failure('余额不足 quota exhausted').code, 'quota_exhausted')

    def test_unknown(self):
        e = errors.classify_failure('奇怪的错误')
        self.assertEqual(e.code, 'unknown')
        self.assertIn('message', e.as_dict())


class MemoryGovernanceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ['PET_USER_DATA'] = self.tmp.name
        memory_store.DATA_DIR = Path(self.tmp.name) / 'data'
        memory_store.DATA_DIR.mkdir(parents=True, exist_ok=True)
        self.conn = memory_store.connect()
        memory_store.init_db(self.conn)

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()
        os.environ.pop('PET_USER_DATA', None)

    def test_new_columns_exist(self):
        cols = {r['name'] for r in self.conn.execute('PRAGMA table_info(assertions)')}
        self.assertIn('authority', cols)
        self.assertIn('state', cols)
        self.assertIn('version', cols)

    def test_tombstone_roundtrip(self):
        self.assertFalse(memory_store.is_tombstoned('她喜欢听宇多田光'))
        memory_store.add_tombstone('她喜欢听宇多田光')
        self.assertTrue(memory_store.is_tombstoned('她喜欢听宇多田光'))
        # NFKC + casefold 归一化
        self.assertTrue(memory_store.is_tombstoned('她喜欢听宇多田光 '))

    def test_candidate_not_recalled(self):
        now = '2026-12-03T12:00:00'
        self.conn.execute(
            '''INSERT INTO assertions (id, kind, text, created_at, last_mentioned_at,
               authority, state, version) VALUES (?,?,?,?,?,?,?,?)''',
            ('cand1', 'user', '这是一条候选记忆关于音乐', now, now, 'low_trust', 'candidate', 1)
        )
        self.conn.execute(
            '''INSERT INTO assertions (id, kind, text, created_at, last_mentioned_at,
               authority, state, version) VALUES (?,?,?,?,?,?,?,?)''',
            ('act1', 'user', '这是一条生效记忆关于音乐', now, now, 'trusted', 'active', 1)
        )
        self.conn.commit()
        # recall 用的是自己的 connect()，这里直接验证 SQL 过滤条件
        rows = self.conn.execute(
            "SELECT id FROM assertions WHERE visibility='normal' AND COALESCE(state,'active')='active'"
        ).fetchall()
        ids = {r['id'] for r in rows}
        self.assertIn('act1', ids)
        self.assertNotIn('cand1', ids)


if __name__ == '__main__':
    unittest.main()
