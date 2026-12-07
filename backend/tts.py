# TTS provider 抽象：edge-tts（免费）与 OpenAI 兼容音频接口（可接任意付费/克隆音色服务）。
from __future__ import annotations

import asyncio
import io
import json
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


def _post_json(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: int) -> dict[str, Any]:
    request = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode('utf-8'),
        headers=dict(headers, **{'Content-Type': 'application/json'}),
        method='POST',
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode('utf-8'))


def trim_leading_silence(audio: bytes) -> bytes:
    """CosyVoice2 克隆音色不稳定：句首/句尾偶尔冒出长静音或一小段呓语。
    处理：先去前导静音；只在「长静音之后几乎没有内容」（真正的尾部呓语）时截断。
    正常长句中间的停顿后面还有大段语音，绝不能截——否则话没说完音频就停了。"""
    if not audio:
        return audio
    try:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return audio
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / 'in.mp3'
        mid = Path(tmp) / 'mid.mp3'
        dst = Path(tmp) / 'out.mp3'
        src.write_bytes(audio)
        # 第一步：去前导静音
        cmd1 = [ffmpeg, '-y', '-i', str(src),
                '-af', 'silenceremove=start_periods=1:start_duration=0.05:start_threshold=-45dB',
                '-ac', '1', '-ar', '44100', str(mid), '-loglevel', 'error']
        try:
            subprocess.run(cmd1, capture_output=True, timeout=30, check=True)
            if not mid.exists():
                return audio
            # 第二步：检测中间长静音，取第一个 >1.2s 的 silence_start 作为截断点。
            # 注意：短句（主动说话/提醒常只有一两句）里的自然停顿、句尾静音也可能 >1.2s，
            # 一律截断会把语音砍得只剩一点点。因此只对明显过长的音频做“吐呓语”截断。
            import re
            probe_dur = subprocess.run(
                [ffmpeg, '-hide_banner', '-i', str(mid), '-f', 'null', '-'],
                capture_output=True, timeout=30
            )
            dur_m = re.search(r'Duration: (\d+):(\d+):([\d.]+)', probe_dur.stderr.decode('utf-8', 'replace'))
            duration = (int(dur_m.group(1)) * 3600 + int(dur_m.group(2)) * 60
                        + float(dur_m.group(3))) if dur_m else 0.0
            cut_at = None
            if duration >= 8.0:
                probe = subprocess.run(
                    [ffmpeg, '-hide_banner', '-i', str(mid),
                     '-af', 'silencedetect=noise=-45dB:d=1.2', '-f', 'null', '-'],
                    capture_output=True, timeout=30
                )
                log = probe.stderr.decode('utf-8', 'replace')
                # 配对每个 silence_start / silence_end。只把「静音后所剩语音很短」的
                # 当作尾部呓语截断；正常长句中间的停顿后还有大段内容，必须保留。
                events = []
                for m in re.finditer(r'silence_start: ([0-9.]+)', log):
                    s = float(m.group(1))
                    e_m = re.search(r'silence_end: ([0-9.]+)', log[m.end():])
                    events.append((s, float(e_m.group(1)) if e_m else None))
                for s, e in events:
                    if s <= 2.0:  # 前导静音已去掉，忽略
                        continue
                    if e is None:  # 静音一直持续到结尾 = 纯尾部静音，截掉
                        cut_at = s
                        break
                    tail = duration - e  # 这段静音之后还剩多少语音
                    if 0 < tail <= 1.5:  # 静音后只剩一两个音节 = 呓语，截掉
                        cut_at = s
                        break
            if cut_at is not None:
                # 截断点前留 0.12s，避免切掉尾音
                end = max(0.5, cut_at + 0.12)
                cmd2 = [ffmpeg, '-y', '-i', str(mid), '-t', str(end),
                        '-ac', '1', '-ar', '44100', str(dst), '-loglevel', 'error']
                subprocess.run(cmd2, capture_output=True, timeout=30, check=True)
            else:
                cmd2 = [ffmpeg, '-y', '-i', str(mid), '-c', 'copy', str(dst), '-loglevel', 'error']
                subprocess.run(cmd2, capture_output=True, timeout=30, check=True)
            if dst.exists():
                trimmed = dst.read_bytes()
                if trimmed:
                    return trimmed
        except Exception:
            pass
    return audio


def _split_for_tts(text: str, max_chars: int = 180) -> list[str]:
    """按中文/英文标点切句，每段不超过 max_chars 字。

    CosyVoice2 等模型单次输入有长度上限（官方建议 ≤200 字），超长会被截断。
    这里按标点优先、超长句硬切两级分段，保证每段都在限制内。
    """
    text = str(text or '').strip()
    if not text:
        return []
    if len(text) <= max_chars:
        return [text]
    import re as _re
    # 在标点后断开（保留标点），再合并成不超过上限的段
    parts = [p for p in _re.split(r'(?<=[。！？!?；;,.，、\n])', text) if p]
    chunks: list[str] = []
    buf = ''
    for p in parts:
        if len(p) > max_chars:  # 单个分句就超长：硬切
            if buf:
                chunks.append(buf)
                buf = ''
            for i in range(0, len(p), max_chars):
                chunks.append(p[i:i + max_chars])
        elif len(buf) + len(p) <= max_chars:
            buf += p
        else:
            chunks.append(buf)
            buf = p
    if buf:
        chunks.append(buf)
    return chunks


def _concat_mp3(chunks: list[bytes]) -> bytes:
    """把多段 mp3 音频顺序拼接（用 ffmpeg concat demuxer，避免直接字节拼接产生的播放异常）。"""
    if len(chunks) == 1:
        return chunks[0]
    try:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        # 拿不到 ffmpeg 时退化为字节拼接：mp3 帧拼接多数播放器仍能播
        return b''.join(chunks)
    with tempfile.TemporaryDirectory() as tmp:
        list_file = Path(tmp) / 'list.txt'
        lines = []
        for i, data in enumerate(chunks):
            p = Path(tmp) / f'part{i}.mp3'
            p.write_bytes(data)
            lines.append(f"file '{p.as_posix()}'")
        list_file.write_text('\n'.join(lines), encoding='utf-8')
        out = Path(tmp) / 'out.mp3'
        try:
            subprocess.run([ffmpeg, '-y', '-f', 'concat', '-safe', '0', '-i', str(list_file),
                            '-c', 'copy', str(out), '-loglevel', 'error'],
                           capture_output=True, timeout=60, check=True)
            if out.exists() and out.stat().st_size:
                return out.read_bytes()
        except Exception:
            pass
    return b''.join(chunks)


async def synthesize(text: str, cfg: dict[str, Any], root, full_cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """返回 {'audio': bytes, 'words': list, 'content_type': str}。"""
    provider = str(cfg.get('provider', 'edge') or 'edge').lower()
    if provider == 'openai':
        # CosyVoice2 等模型单次输入有长度上限：按句分段合成再拼接，避免长语音被截断。
        segments = _split_for_tts(text, 180) if 'cosyvoice' in str(cfg.get('model', '')).lower() else [text]
        audios: list[bytes] = []
        content_type = 'audio/mpeg'
        for seg in segments:
            result = await asyncio.to_thread(_openai, seg, cfg, full_cfg)
            content_type = result.get('content_type', content_type)
            data = result.get('audio', b'')
            if 'cosyvoice' in str(cfg.get('model', '')).lower():
                data = await asyncio.to_thread(trim_leading_silence, data)
            audios.append(data)
        return {'audio': _concat_mp3(audios), 'words': [], 'content_type': content_type}
    if provider == 'minimax':
        # MiniMax 原生 T2A v2：/v1/t2a_v2，音频在 JSON 的 data.audio（hex）。
        # 使用 MiniMax 官方 T2A v2 协议。
        return await asyncio.to_thread(_minimax, text, cfg, full_cfg)
    return await _edge(text, cfg)


async def _edge(text: str, cfg: dict[str, Any]) -> dict[str, Any]:
    import edge_tts  # 延迟导入，缺依赖时不影响其它 provider

    # B-P1-8: 配置里空串音色不能原样交给 edge_tts，否则中文合成必然失败
    voice = str(cfg.get('voice') or 'ja-JP-NanamiNeural')
    rate = str(cfg.get('rate', '+0%'))
    volume = str(cfg.get('volume', '+0%'))
    communicate = edge_tts.Communicate(text, voice, rate=rate, volume=volume)
    buffer = io.BytesIO()
    words: list[dict[str, Any]] = []
    async for chunk in communicate.stream():
        if chunk.get('type') == 'audio':
            buffer.write(chunk['data'])
        elif chunk.get('type') == 'WordBoundary':
            offset = int(chunk.get('offset', 0) / 10000)
            end = int((chunk.get('offset', 0) + chunk.get('duration', 0)) / 10000)
            words.append({'t0': offset, 't1': end, 'b': offset, 'e': end, 'w': str(chunk.get('text', ''))})
    audio = buffer.getvalue()
    if not audio:
        raise RuntimeError('Edge TTS 没返回音频')
    return {'audio': audio, 'words': words, 'content_type': 'audio/mpeg'}


def _openai(text: str, cfg: dict[str, Any], full_cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """兼容 /v1/audio/speech（MiniMax、DashScope、OpenAI 及多数克隆音色服务）。"""
    base_url = str(cfg.get('base_url', '')).rstrip('/')
    api_key = _resolve_key(cfg, full_cfg)
    if not base_url or not api_key:
        raise RuntimeError('OpenAI 兼容 TTS 需要 base_url 和 api_key')
    model = str(cfg.get('model', '') or 'speech-2.8-hd')
    voice = str(cfg.get('voice', '') or cfg.get('voice_id', ''))
    if not voice:
        raise RuntimeError('需要填写音色 voice / voice_id')

    # 不再给 CosyVoice 文本补 "..."：
    # 短句补它会被模型当成"话没说完"而在后面吐一小段呓语；
    # 长句补它会让整段话没念完就停。呓语统一交给 trim_leading_silence 在音频层截掉。
    spoken_text = text

    payload: dict[str, Any] = {
        'model': model,
        'input': spoken_text,
        'voice': voice,
        'response_format': 'mp3',
    }
    speed = cfg.get('speed')
    if speed not in (None, ''):
        try:
            payload['speed'] = float(speed)
        except Exception:
            pass
    # 硅基流动支持 gain（dB）与 sample_rate；其它服务一般忽略未知字段
    gain = cfg.get('gain')
    if gain not in (None, ''):
        try:
            payload['gain'] = float(gain)
        except Exception:
            pass
    if cfg.get('sample_rate'):
        try:
            payload['sample_rate'] = int(cfg['sample_rate'])
        except Exception:
            pass
    # MiniMax 特有字段：有就带上，兼容服务一般忽略未知字段
    if cfg.get('emotion'):
        payload['emotion'] = cfg['emotion']
    if cfg.get('language_boost'):
        payload['language_boost'] = cfg['language_boost']

    url = base_url + '/audio/speech'
    request = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode('utf-8'),
        headers={'Authorization': 'Bearer ' + api_key, 'Content-Type': 'application/json'},
        method='POST',
    )
    try:
        response = urllib.request.urlopen(request, timeout=int(cfg.get('timeout', 60) or 60))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode('utf-8', 'replace')[:500]
        raise RuntimeError('TTS HTTP ' + str(exc.code) + '：' + body)
    with response:
        audio = response.read()
        content_type = response.headers.get('Content-Type', 'audio/mpeg')
    if not audio:
        raise RuntimeError('TTS 服务没返回音频')
    return {'audio': audio, 'words': [], 'content_type': content_type.split(';')[0].strip() or 'audio/mpeg'}


MINIMAX_BASE = 'https://api.minimaxi.com'  # 国内版；国际版可填 https://api.minimax.io
MINIMAX_MODEL = 'speech-2.8-hd'
_MINIMAX_ERR = {
    1001: '超时', 1002: '请求太频繁', 1004: '密钥不对或没有权限',
    1039: '请求太频繁', 1042: '文本里无效字符太多', 2013: '参数不对（检查音色 ID 和模型名）',
}


def _minimax(text: str, cfg: dict[str, Any], full_cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """MiniMax 原生语音合成 POST /v1/t2a_v2，返回 data.audio（hex 编码的 mp3）。"""
    api_key = _resolve_key(cfg, full_cfg)
    voice_id = str(cfg.get('voice', '') or cfg.get('voice_id', '') or '').strip()
    if not api_key:
        raise RuntimeError('MiniMax TTS 需要填写 API 密钥')
    if not voice_id:
        raise RuntimeError('MiniMax TTS 需要填写音色 ID（在 MiniMax 上做好的音色）')

    base = str(cfg.get('base_url', '') or MINIMAX_BASE).rstrip('/')
    model = str(cfg.get('model', '') or MINIMAX_MODEL)
    url = base + '/v1/t2a_v2'
    if cfg.get('group_id'):
        url += '?GroupId=' + urllib.parse.quote(str(cfg['group_id']), safe='')

    speed = 1.0
    if cfg.get('speed') not in (None, ''):
        try:
            speed = float(cfg['speed'])
        except Exception:
            pass
    voice_setting: dict[str, Any] = {'voice_id': voice_id, 'speed': speed, 'vol': 1, 'pitch': 0}
    emotion = str(cfg.get('emotion', '') or '').strip()
    if emotion and emotion.lower() != 'auto':
        voice_setting['emotion'] = emotion
    payload: dict[str, Any] = {
        'model': model,
        'text': text,
        'stream': False,
        'output_format': 'hex',
        'voice_setting': voice_setting,
        'audio_setting': {'sample_rate': 32000, 'bitrate': 128000, 'format': 'mp3', 'channel': 1},
    }
    boost = str(cfg.get('language_boost', '') or '').strip()
    if boost:
        payload['language_boost'] = boost

    request = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode('utf-8'),
        headers={'Authorization': 'Bearer ' + api_key, 'Content-Type': 'application/json'},
        method='POST',
    )
    try:
        with urllib.request.urlopen(request, timeout=int(cfg.get('timeout', 60) or 60)) as response:
            data = json.loads(response.read().decode('utf-8'))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode('utf-8', 'replace')[:300]
        raise RuntimeError('MiniMax TTS HTTP ' + str(exc.code) + '：' + body)
    except urllib.error.URLError as exc:
        raise RuntimeError('连不上 MiniMax 语音服务：' + str(exc.reason))

    code = (data.get('base_resp') or {}).get('status_code', 0) if isinstance(data, dict) else 0
    if code:
        msg = (data.get('base_resp') or {}).get('status_msg', '')
        raise RuntimeError('MiniMax 语音 ' + str(code) + ' ' + _MINIMAX_ERR.get(code, '') + ' ' + str(msg))
    audio_hex = ((data.get('data') or {}).get('audio') if isinstance(data, dict) else None)
    if not audio_hex:
        raise RuntimeError('MiniMax 语音回复里没有声音')
    try:
        audio = bytes.fromhex(audio_hex)
    except Exception:
        raise RuntimeError('MiniMax 语音数据格式不对')
    if not audio:
        raise RuntimeError('MiniMax 语音数据为空')
    return {'audio': audio, 'words': [], 'content_type': 'audio/mpeg'}


def _api_root(cfg: dict[str, Any]) -> str:
    base = str(cfg.get('base_url', '')).rstrip('/')
    if base.endswith('/v1'):
        return base
    return base + '/v1'


def _resolve_key(tts_cfg: dict[str, Any], full_cfg: dict[str, Any] | None = None) -> str:
    """TTS 没单独填 key 时，复用同 base_url 的其它服务（如 ASR/Vision）的 key。"""
    key = str(tts_cfg.get('api_key', '') or '')
    if key:
        return key
    if not full_cfg:
        return ''
    base = str(tts_cfg.get('base_url', '')).rstrip('/').lower()
    if not base:
        return ''
    for section in ('asr', 'vision', 'summarizer', 'llm'):
        other = full_cfg.get(section) or {}
        other_base = str(other.get('base_url', '')).rstrip('/').lower()
        if other_base and (other_base == base or other_base.startswith(base) or base.startswith(other_base)):
            return str(other.get('api_key', '') or '')
    return ''


def list_voices(cfg: dict[str, Any], full_cfg: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """列出用户已上传的音色。MiniMax 音色需在官网自行制作后填 ID，这里给出空列表。"""
    if str(cfg.get('provider', '')).lower() == 'minimax':
        return []
    api_key = _resolve_key(cfg, full_cfg)
    if not api_key:
        raise RuntimeError('需要先配置 TTS API 密钥，或在 ASR/视觉里填同地址的密钥')
    request = urllib.request.Request(
        _api_root(cfg) + '/audio/voice/list',
        headers={'Authorization': 'Bearer ' + api_key},
        method='GET',
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        data = json.loads(response.read().decode('utf-8'))
    if isinstance(data, dict):
        for key in ('data', 'voices', 'items', 'results'):
            if isinstance(data.get(key), list):
                return data[key]
    return data if isinstance(data, list) else []


def upload_voice(cfg: dict[str, Any], audio_bytes: bytes, filename: str,
                 text: str, custom_name: str, full_cfg: dict[str, Any] | None = None) -> str:
    """POST /v1/uploads/audio/voice —— 上传参考音频注册音色，返回 uri。"""
    if str(cfg.get('provider', '')).lower() == 'minimax':
        raise RuntimeError('MiniMax 音色请在 MiniMax 官网制作，再把音色 ID 填到设置里（这里不支持上传）')
    api_key = _resolve_key(cfg, full_cfg)
    if not api_key:
        raise RuntimeError('需要先配置 TTS API 密钥')
    if not text.strip():
        raise RuntimeError('需要填写参考音频对应的文字')
    boundary = '----PetTTSBoundary' + str(abs(hash(audio_bytes)))
    model = str(cfg.get('model', '') or 'FunAudioLLM/CosyVoice2-0.5B')

    def _clean_header(v: str) -> str:
        # 防 multipart 头注入：CRLF/引号只能出现在 header 的 name/filename 里才危险
        return str(v or '').replace('\r', '').replace('\n', ' ').replace('"', '').strip()

    def field(name: str, value: str) -> bytes:
        # value 在 body 里，允许换行（参考音频原文可能多行）
        return (f'--{boundary}\r\nContent-Disposition: form-data; name="{_clean_header(name)}"\r\n\r\n'
                + str(value) + '\r\n').encode('utf-8')

    parts: list[bytes] = [
        field('model', model),
        field('customName', custom_name or 'kanade'),
        field('text', text.strip()),
    ]
    safe_name = _clean_header((filename or 'reference.mp3').split('/')[-1].split('\\')[-1])[:120]
    parts.append(
        (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{safe_name}"\r\n'
         'Content-Type: audio/mpeg\r\n\r\n').encode('utf-8')
    )
    parts.append(audio_bytes)
    parts.append(f'\r\n--{boundary}--\r\n'.encode('utf-8'))
    body = b''.join(parts)

    request = urllib.request.Request(
        _api_root(cfg) + '/uploads/audio/voice',
        data=body,
        headers={
            'Authorization': 'Bearer ' + api_key,
            'Content-Type': 'multipart/form-data; boundary=' + boundary,
        },
        method='POST',
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        data = json.loads(response.read().decode('utf-8'))
    uri = data.get('uri') if isinstance(data, dict) else None
    if not uri:
        raise RuntimeError('音色上传失败：' + str(data)[:200])
    return str(uri)
