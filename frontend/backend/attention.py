# 选择性注意：显著性打分 → respond_now/defer/observe/remember_only/ignore。
# 等价 companion 四柱的 L2，但只服务单窗口桌宠。
from __future__ import annotations

import re
import time
from typing import Any

# 确定性沉默：这些输入不值得回
# 2026-11-28 修正：' ok' 原来带前导空格，strip 后永远匹配不到（NEW-B-8 时代在
# main._should_ignore 打的补丁）。这里直接修根：允许开头任意空白，ok/OK 都拦下。
SILENT_PATTERNS = [
    r'^(晚安|拜拜|再见|goodbye|bye|睡了|我去睡了)[。！!~～.]*$',
    r'^\s*(嗯|哦|好|ok|okay|知道了)[。！!~～.]*$',
    r'^(哈哈+|呵呵+[。！!~～.]*)$',
]

LOW_INFO = re.compile(r'^[\s。！!？?~～.…]{0,4}$')


def should_ignore(text: str, last_our_reply: str = '') -> bool:
    """晚安死循环拦截 + 纯语气词不调模型。"""
    stripped = text.strip()
    if LOW_INFO.match(stripped):
        return True
    for pattern in SILENT_PATTERNS:
        if re.match(pattern, stripped, re.IGNORECASE):
            # B-P1-9: 晚安/告别类只在"我们上一轮已经收尾过"时才沉默；
            # 原先无论 last_our_reply 如何都 return True，导致首次道别也得不到回应。
            if any(word in stripped for word in ['晚安', '睡了', '拜拜', '再见']):
                return any(word in last_our_reply for word in ['晚安', '睡吧', '早点休息', '拜拜'])
            return True
    return False


def salience(text: str, context: dict[str, Any] | None = None) -> float:
    """原包显著性公式的简化版，0-1。"""
    context = context or {}
    score = 0.0
    if context.get('addressed'):
        score += 0.30
    if '?' in text or '？' in text:
        score += 0.20
    if any(word in text for word in ['记得', '上次', '约定', '生日', '考试', '重要']):
        score += 0.15
    novel = len(set(text) - set(context.get('recent_text', ''))) / max(1, len(text))
    score += 0.15 * min(1.0, novel)
    if any(word in text for word in ['难过', '生气', '开心', '烦', '累']):
        score += 0.10
    if context.get('user_replied_recently'):
        score += 0.10
    if context.get('busy'):
        score -= 0.25
    if context.get('recent_load', 0) > 3:
        score -= 0.20
    return max(0.0, min(1.0, score))


def action(score: float) -> str:
    if score >= 0.55:
        return 'respond_now'
    if score >= 0.35:
        return 'defer'
    if score >= 0.18:
        return 'observe'
    if score >= 0.08:
        return 'remember_only'
    return 'ignore'


class AttentionLedger:
    """记录 observe/remember_only，避免重复处理同一句。"""
    def __init__(self) -> None:
        self.records: list[dict[str, Any]] = []

    def note(self, text: str, action_name: str) -> None:
        self.records.append({'at': time.time(), 'text': text[:100], 'action': action_name})
        if len(self.records) > 100:
            self.records.pop(0)

    def stats(self) -> dict[str, int]:
        out: dict[str, int] = {}
        for item in self.records:
            out[item['action']] = out.get(item['action'], 0) + 1
        return out


ledger = AttentionLedger()
