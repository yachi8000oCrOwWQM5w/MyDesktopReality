# 模型/网关错误归一化：把各厂商五花八门的原始错误文本收敛成稳定 code。
# 借鉴 Agentic Complex 的 harness/transport.classify_failure，
# 但我们没有多内核，只做这一层分类，不引入整套 transport。
from __future__ import annotations

import re
from typing import Any


class GatewayError(RuntimeError):
    """带稳定 code 的网关异常。前端可据 code/retryable 决定是否重试。"""

    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code = code
        self.retryable = retryable

    def as_dict(self) -> dict[str, Any]:
        return {'code': self.code, 'message': str(self), 'retryable': self.retryable}


# 中文文案：给最终用户看的，不暴露网关原文里的密钥/路径
PUBLIC_MESSAGES = {
    'auth_expired': '模型密钥失效了，去设置里重新填一下就好。',
    'quota_exhausted': '这个模型今天的额度用完了，换个档位或明天再说。',
    'rate_limited': '网关有点忙，稍等一下再试。',
    'timeout': '网关响应太慢，这次没接上。',
    'network': '连不上模型服务，检查一下网络或地址。',
    'model_not_found': '模型名不对，去设置里核对一下。',
    'bad_response': '网关返回的内容格式不对，这次先跳过。',
    'unknown': '模型这边出了点状况，稍后再试。',
}

# 顺序重要：先判具体的，再判宽泛的
_PATTERNS = [
    ('auth_expired', re.compile(r'unauthorized|401|invalid.*api.?key|authentication|token.*(invalid|expired)', re.I), False),
    ('quota_exhausted', re.compile(r'quota|insufficient.*(balance|credit)|余额不足|额度|429.*(day|month)', re.I), False),
    ('rate_limited', re.compile(r'rate.?limit|429|too many requests|限流', re.I), True),
    ('model_not_found', re.compile(r'model.*not (found|exist)|404.*model|unknown model|模型.*不存在', re.I), False),
    ('timeout', re.compile(r'timed? ?out|timeout|超时', re.I), True),
    ('network', re.compile(r'connection|dns|unreachable|network|econnreset|ssl|连接失败', re.I), True),
    ('bad_response', re.compile(r'missing choices|响应结构异常|invalid json', re.I), False),
]


def classify_failure(exc: BaseException | str) -> GatewayError:
    """把异常或错误文本归一成 GatewayError。"""
    text = str(exc)
    if isinstance(exc, GatewayError):
        return exc
    for code, pattern, retryable in _PATTERNS:
        if pattern.search(text):
            return GatewayError(code, PUBLIC_MESSAGES[code], retryable)
    return GatewayError('unknown', PUBLIC_MESSAGES['unknown'], False)


def public_message(exc: BaseException | str) -> str:
    return classify_failure(exc).as_dict()['message']
