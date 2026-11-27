【kanade · 克隆音色材料】

音色 ID 是绑定账号的，不能直接分享。请用自己的硅基账号花一分钟炼一次：

1. 打开桌宠 → 设置 → 语音合成 TTS → 提供方选「OpenAI 兼容（硅基流动）」
2. 填好硅基 API 地址（https://api.siliconflow.cn/v1）、API 密钥、模型（FunAudioLLM/CosyVoice2-0.5B），点保存
3. 下方「声音克隆」区：
   - 参考音频：选本文件夹的 reference_28s.mp3
   - 音频原文：把 transcript.txt 的内容整段复制粘贴进去
   - 音色名称：填 kanade
   - 点「上传」
4. 上传成功后音色 ID 会自动填入「日语音色」框，再点一次底部保存即可

说明：
- 参考音频已截成 28 秒（硅基上限 30 秒），是实测效果最好的长度
- transcript.txt 是用 ASR 对这段音频转录的，文本与音频严格对齐
- 换音色后如果觉得不像，可以换 reference_28s.mp3 为其它 28 秒片段，但原文必须重新转录对齐
