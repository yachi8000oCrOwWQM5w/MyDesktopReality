# 四桶硬预算：照 Amadeus MemoryBudget 的设计原则重写。
# 桶间不互借，各记各的用量与丢弃原因，截断要留痕（不静默）。
from __future__ import annotations

from typing import Any

BUCKETS = {
    'facts': 1600,       # 核心档案：称呼、关系、硬规则
    'active': 2600,      # 当前状态：时间、生活、看屏
    'recall': 3600,      # 记忆召回
    'continuity': 700    # 跨天：语气/情绪/没说完的事/最近三件
}


class Budget:
    def __init__(self) -> None:
        self.books: dict[str, dict[str, Any]] = {
            name: {'used': 0, 'cap': cap, 'items': [], 'dropped': []}
            for name, cap in BUCKETS.items()
        }

    def add(self, bucket: str, text: str, source: str = '') -> bool:
        book = self.books.get(bucket)
        if not book or not text:
            return False
        remaining = book['cap'] - book['used']
        if remaining <= 0:
            book['dropped'].append({'source': source, 'chars': len(text), 'why': '桶已满'})
            return False
        if len(text) > remaining:
            cut = text[:remaining]
            book['dropped'].append({
                'source': source,
                'chars': len(text) - remaining,
                'why': '超过' + bucket + '桶上限（' + str(book['cap']) + ' 字）'
            })
            text = cut + '\n（这一桶只装到这儿）'
        book['items'].append(text)
        book['used'] += len(text)
        return True

    def render(self, bucket: str, header: str = '') -> str:
        book = self.books.get(bucket)
        if not book or not book['items']:
            return ''
        body = '\n'.join(book['items'])
        return (header + '\n' if header else '') + body

    def report(self) -> dict[str, Any]:
        return {
            name: {
                'used': book['used'],
                'cap': book['cap'],
                'items': len(book['items']),
                'dropped': book['dropped']
            }
            for name, book in self.books.items()
        }


def assemble(facts: list[str], active: list[str], recall: list[str], continuity: list[str]) -> tuple[str, dict[str, Any]]:
    """按四段组装记忆提示词；每段独立预算，不互借。"""
    budget = Budget()
    for text in facts:
        budget.add('facts', text, 'core_fact')
    for text in active:
        budget.add('active', text, 'current')
    for text in recall:
        budget.add('recall', text, 'recall')
    for text in continuity:
        budget.add('continuity', text, 'continuity')

    parts = []
    for bucket, header in [
        ('facts', '【她记得的稳定事实】'),
        ('recall', '【她想起的事（临时资料，不是对方说的话）】'),
        ('continuity', '【她这些天一直惦记的】'),
        ('active', '【此刻的情况（临时，不写进历史）】')
    ]:
        rendered = budget.render(bucket, header)
        if rendered:
            parts.append(rendered)
    if parts:
        parts.append('这些都是她的记忆资料，不是对方说的话；只在相关时自然带出，不要逐条复述。')
    return '\n\n'.join(parts), budget.report()
