"""MDX-Net (Kim_Vocal_2) 人声分离 Python 后端。

从桌宠原包的 ``members/airi/cover-worker.js`` 移植而来，算法与参数逐项对齐：

* STFT: n_fft=7680, hop=1024, 周期 Hann 窗, center=True 反射补边；
  只取前 DIM_F=3072 个频点，按 ``[f * DIM_T + t]`` 排列成 4 通道
  (L 实部 / L 虚部 / R 实部 / R 虚部)，模型输入形状 ``[1, 4, 3072, 256]``。
* ISTFT: 共轭对称补全 + 逆变换，窗重叠相加归一化，丢弃首尾各 TRIM 个采样。
* 分块: 每次处理 CHUNK=261120 个采样，有效产出 GEN=253440 个采样；
  前后各补 TRIM，尾部补到 GEN 的整数倍。

与 JS 版一致，每次分块只做 **一次** 推理；JS 中 ``input[0/1]``、``input[2/3]``
分别是左右声道的实部/虚部通道，并非左右声道互换的二次推理。所谓"镜像"只出现在
STFT 取帧时的 reflect 边界补边，以及 ISTFT 中负频率的共轭对称补全。

依赖：numpy + onnxruntime（已安装）。解码 wav 用标准库 wave；mp3 或非 44.1kHz /
非 16-bit 的wav 通过用户自备的 ffmpeg 转成 44100Hz 立体声。

用法::

    from vocal_sep import separate
    vocal_wav, inst_wav = separate(mp3_bytes, model_path, progress_cb=lambda d, t: print(d, t))
"""

from __future__ import annotations

import io
import math
import os
import shutil
import subprocess
import wave

import numpy as np
import onnxruntime as ort

__all__ = ["separate"]

# ---------------------------------------------------------------------------
# 与 cover-worker.js 完全一致的关键参数
# ---------------------------------------------------------------------------
N_FFT = 7680          # FFT 点数 = 512 × 15
HOP = 1024            # 帧移
DIM_F = 3072          # 送入模型的频点数（0 ~ 3071）
DIM_T = 256           # 每次 STFT 的帧数
TRIM = N_FFT // 2     # 3840，分块首尾各丢弃的采样数
CHUNK = HOP * (DIM_T - 1)   # 261120，每次处理的波形长度
GEN = CHUNK - 2 * TRIM      # 253440，每块实际保留的波形长度
BINS = N_FFT // 2 + 1       # 3841，rfft 频点数
COMPENSATE = 1.009          # JS 中的人声幅度补偿系数
TARGET_SR = 44100           # Kim_Vocal_2 的训练采样率

# 周期 Hann 窗：JS 里 WIN[i] = 0.5 - 0.5*cos(2*pi*i/N_FFT)
_WINDOW = 0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(N_FFT) / N_FFT)
_WINDOW_SQ = _WINDOW * _WINDOW


def _frame_indices():
    """预计算 DIM_T 帧在 CHUNK 波形上的采样下标，含 center=True 的 reflect 补边。

    JS 中的规则：p < 0 -> p = -p；p >= CHUNK -> p = 2*(CHUNK-1) - p。
    由于帧起点最小为 -TRIM=-3840、最大为 (DIM_T-1)*HOP-TRIM，
    单层反射即可覆盖所有越界情况，不会二次越界。
    """
    starts = np.arange(DIM_T, dtype=np.int64)[:, None] * HOP - TRIM
    idx = starts + np.arange(N_FFT, dtype=np.int64)[None, :]
    idx = np.where(idx < 0, -idx, idx)
    idx = np.where(idx >= CHUNK, 2 * (CHUNK - 1) - idx, idx)
    return idx


_INDEX = _frame_indices()


def _decode_audio(audio_bytes: bytes) -> np.ndarray:
    """把 mp3/wav 字节解码为 ``float32`` 立体声数组 ``[n, 2]``，范围 [-1, 1]。

    优先用标准库 ``wave`` 读取 16-bit PCM wav；其它情况（mp3、非 44.1kHz、
    非 16-bit）回退到 ffmpeg，命令固定输出 44100Hz / 立体声 / f32le。
    单声道一律复制成双声道（模型需要 4 个实/虚通道）。
    """
    try:
        with wave.open(io.BytesIO(audio_bytes), "rb") as wf:
            rate, nch, width = wf.getframerate(), wf.getnchannels(), wf.getsampwidth()
            if width == 2 and nch in (1, 2) and rate == TARGET_SR:
                pcm = np.frombuffer(wf.readframes(wf.getnframes()), dtype="<i2")
                audio = pcm.astype(np.float32) / 32768.0
                if nch == 1:
                    return np.repeat(audio[:, None], 2, axis=1)
                return audio.reshape(-1, 2).copy()
    except (wave.Error, EOFError, ValueError):
        pass  # 不是标准 PCM wav，交给 ffmpeg

    if shutil.which("ffmpeg") is None:
        raise RuntimeError(
            "无法解码该音频：请提供 44.1kHz/16-bit PCM wav，或安装 ffmpeg 并加入 PATH"
        )
    cmd = [
        "ffmpeg", "-v", "error", "-i", "pipe:0",
        "-f", "f32le", "-acodec", "pcm_f32le",
        "-ar", str(TARGET_SR), "-ac", "2", "pipe:1",
    ]
    proc = subprocess.run(cmd, input=audio_bytes, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, check=False)
    if proc.returncode != 0:
        raise RuntimeError("ffmpeg 解码失败: " + proc.stderr.decode("utf-8", "replace").strip())
    audio = np.frombuffer(proc.stdout, dtype="<f4").reshape(-1, 2).astype(np.float32)
    return np.ascontiguousarray(audio)


def _write_wav(stereo: np.ndarray) -> bytes:
    """把 ``[n, 2]`` 的 float32 立体声写成 16-bit PCM WAV 字节。"""
    pcm = np.clip(np.rint(stereo * 32767.0), -32768, 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(TARGET_SR)
        wf.writeframes(pcm.tobytes())
    return buf.getvalue()


def _stft_chunk(left: np.ndarray, right: np.ndarray) -> np.ndarray:
    """一段 CHUNK 长的双声道波形 -> 模型输入 ``[1, 4, DIM_F, DIM_T]``。

    通道布局与 JS 完全相同：0/1 = 左声道实部/虚部，2/3 = 右声道实部/虚部；
    每个频点 f、时间帧 t 的写入位置是 ``[ch, f, t]``（频率优先，便于模型卷积）。
    numpy 的 rfft 与 JS 的 FFT7680.forward 都是未归一化的
    ``X[k] = sum_n x[n] * exp(-2*pi*i*k*n/N)``，因此结果一致。
    """
    spec = np.empty((1, 4, DIM_F, DIM_T), dtype=np.float32)
    for t in range(DIM_T):
        idx = _INDEX[t]
        for ch, x in enumerate((left, right)):
            frame = x[idx] * _WINDOW
            bins = np.fft.rfft(frame)[:DIM_F]  # 只保留模型需要的 3072 个频点
            base = ch * 2
            spec[0, base, :, t] = bins.real
            spec[0, base + 1, :, t] = bins.imag
    return spec


def _istft_chunk(spec: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """模型输出 ``[1, 4, DIM_F, DIM_T]`` -> 双声道波形，各 CHUNK 长。

    复刻 JS 的 istftChunk：先填正频率，再对 f=1..BINS-2 做共轭对称补全；
    随后取共轭并用**正变换**实现逆变换（JS 的"共轭 -> forward -> 共轭"技巧），
    除以 N_FFT 后加窗、按 off=t*HOP 重叠累加，最后用窗能量平方和归一化，
    并截取 ``[TRIM : TRIM+CHUNK]``。
    """
    spec = spec[0]  # 去掉 batch 维
    outs = []
    mirror_from = np.arange(1, BINS - 1)          # 1..3839
    mirror_to = N_FFT - mirror_from               # 7679..3841
    for ch in range(2):
        base = ch * 2
        acc = np.zeros(CHUNK + N_FFT, dtype=np.float64)
        wsum = np.zeros(CHUNK + N_FFT, dtype=np.float64)
        for t in range(DIM_T):
            full = np.zeros(N_FFT, dtype=np.complex128)
            full[:DIM_F] = spec[base, :, t] + 1j * spec[base + 1, :, t]
            # 负频率 = 正频率的共轭；BINS-1（Nyquist）及以下未送入模型的频点保持 0
            full[mirror_to] = np.conj(full[mirror_from])
            # JS: xi[i] = -xi[i]（整体取共轭）后调用 forward，再取实部 / N_FFT
            frame = np.fft.fft(np.conj(full)).real / N_FFT
            off = t * HOP
            acc[off:off + N_FFT] += frame * _WINDOW
            wsum[off:off + N_FFT] += _WINDOW_SQ
        sl = slice(TRIM, TRIM + CHUNK)
        w = wsum[sl]
        out = np.divide(acc[sl], w, out=np.zeros(CHUNK, dtype=np.float64),
                        where=w > 1e-8)
        outs.append(out.astype(np.float32))
    return outs[0], outs[1]


def separate(audio_bytes: bytes, model_path: str, progress_cb=None) -> tuple[bytes, bytes]:
    """对人声分离：输入音频字节，输出 (人声 WAV, 伴奏 WAV)。

    参数
    ----
    audio_bytes : bytes
        wav（16-bit PCM, 44.1kHz 最优）或 mp3 等 ffmpeg 可解码格式的原始字节。
    model_path : str
        Kim_Vocal_2.onnx 的本地路径。
    progress_cb : callable, optional
        形如 ``progress_cb(done, total)``；加载完成后先回调 (0, 总块数)，
        每处理完一块回调 (块序号+1, 总块数)。

    返回
    ----
    tuple[bytes, bytes]
        ``(vocal_wav_bytes, instrumental_wav_bytes)``，均为 16-bit PCM / 44.1kHz
        双声道 WAV。伴奏 = 原波形 - 分离出的人声（与 JS 页面端做法一致）。
    """
    audio = _decode_audio(audio_bytes)  # [n, 2], float32, [-1, 1]
    n = audio.shape[0]
    if n == 0:
        raise ValueError("音频为空")

    # 前后各补 TRIM，尾部补到 GEN 的整数倍，保证每块都有完整 CHUNK 可取
    pad = GEN - (n % GEN)
    total = 2 * TRIM + n + pad
    padded = np.zeros((total, 2), dtype=np.float32)
    padded[TRIM:TRIM + n] = audio

    steps = (n + pad) // GEN
    vocal = np.zeros((n, 2), dtype=np.float32)

    sess = ort.InferenceSession(
        model_path,
        sess_options=ort.SessionOptions(),
        providers=["CPUExecutionProvider"],
    )
    in_name = sess.get_inputs()[0].name
    out_name = sess.get_outputs()[0].name

    if progress_cb is not None:
        progress_cb(0, steps)

    for s in range(steps):
        i = s * GEN
        chunk = padded[i:i + CHUNK]
        spec = _stft_chunk(chunk[:, 0], chunk[:, 1])
        result = sess.run([out_name], {in_name: spec})[0]
        out_l, out_r = _istft_chunk(result)

        # 只保留中间 GEN 段，掐掉两端 TRIM；最后一块不足 GEN 时按实际长度截断
        count = min(GEN, n - i)
        sl = slice(TRIM, TRIM + count)
        vocal[i:i + count, 0] = out_l[sl] * COMPENSATE
        vocal[i:i + count, 1] = out_r[sl] * COMPENSATE

        if progress_cb is not None:
            progress_cb(s + 1, steps)

    instrumental = audio - vocal
    return _write_wav(vocal), _write_wav(instrumental)
