# Wuguzhou Video Not

在 Obsidian 里把本地 / B站视频变成可精读、可回跳、可问 AI 的笔记工作台。

交互参考了 Alist Video Note Pro 的演示视频，代码与 UI 为独立实现；不包含原插件的品牌素材、授权或云端服务。

## 功能

- **视频库**：添加本地视频、整个本地文件夹、库内视频、B站链接（单集 / 合集选集），或任意网页 / 抖音 / AList / 直链；支持视频夹分组，合集可自动放进同名视频夹。
- **播放器**：本地视频原生播放、倍速、字幕叠加、A/B 循环、全屏；点击画面播放/暂停，空格播放/暂停，←/→ 快退快进，↑/↓ 调音量；B站、抖音、AList、网页视频优先用 yt-dlp 缓存后本地播放。
- **时间戳**：一键插入当前时间点；点击 `▶ 08:24` 回到视频那一秒；片段链接会同时设置 A/B。
- **截图入笔记**：当前帧直接保存为 PNG 并插入 `![[...]]`，带可点击时间戳。
- **逐字稿**：自动加载同名 `.srt` / `.vtt` / `.json` 字幕；B站视频尝试拉取 AI 字幕；无字幕可调用 ASR 转写；点句跳转、划词插入。
- **AI 章节 / 摘要 / 精读笔记**：基于逐字稿生成章节、核心摘要、结构化笔记，可一键插入当前笔记。
- **收藏集**：把重点画面存成卡片，支持标签、备注、OCR 文字、回跳、AI 问答和插入笔记。
- **识屏问答**：直接截取当前画面，或框选局部 ROI；视觉模型读图，问答模型结合前后 30 秒台词回答；可连图入笔记。
- **深链**：`obsidian://video-note?video=<id>&t=<秒>&end=<秒>` 可从任意笔记跳回视频。
- **移动端浮窗**：手机上点「浮窗」，视频变成可拖动/缩放的浮层，切到笔记标签仍继续播放，接近“边看边记”；桌面端不显示该按钮。

## 安装

要求：Obsidian 1.5+，桌面端与移动端均可安装。移动端支持库内视频、B站/网页嵌入、视频列表、时间戳、A-B、笔记、AI 问答，以及粘贴 Cookie 后的 B站收藏夹导入；本地绝对路径、yt-dlp 缓存、ffmpeg/ASR 需要桌面端。

1. 解压发布包，得到 `video-note-workbench` 文件夹。
2. 放到 `<你的仓库>/.obsidian/plugins/video-note-workbench/`，确保里面有：
   - `manifest.json`
   - `main.js`
   - `styles.css`
3. 打开 Obsidian → 设置 → 第三方插件 → 关闭「安全模式」→ 启用 **Wuguzhou Video Not**。
4. 重启 Obsidian，或执行命令「重新加载应用」。

## 自动更新

设置 → **Wuguzhou Video Not → 更新**：

- `GitHub 仓库`：`owner/repo`，默认 `wsdpl/wuguzhou-video-note`；
- 启用「自动检查更新」后每 6 小时检查一次 GitHub Releases；
- Release 需要附带 `main.js`、`styles.css`、`manifest.json` 三个资产；
- 桌面端写入插件目录，移动端通过 vault adapter 写入 `.obsidian/plugins/video-note-workbench`，重启 Obsidian 后生效；
- 也可以手动执行命令 **检查更新**，或直接打开 Releases 手动下载。

发布新版只需推送 `v*` tag，仓库自带的 Release 工作流会构建并上传三个资产。

## 快速开始

1. 命令面板执行 **Wuguzhou Video Not: 打开视频笔记工作台**。
2. 点「添加视频」：
   - 本地文件 / 文件夹：直接选，文件夹会生成播放列表；
   - 库内视频：选择 vault 里的视频文件；
   - B站：粘贴 `https://www.bilibili.com/video/BV...`，识别后可选集加入；如果视频属于合集，会自动展开合集全部分集，默认全选，可取消不想导入的集。
   - B站收藏夹：先配置 `cookies.txt`，点「B站收藏夹」快捷卡，选择收藏夹后勾选视频批量导入；收藏夹里的合集也会展开分集供你选择。
3. 打开视频后，底部是播放器，右侧是逐字稿 / 章节 / 收藏 / 识屏面板。
4. 工具条：`列表`、`添加`、`时间点`、`截图`、`A/B循环`、`收藏`、`识屏问答`、`逐字稿`、`打开笔记`、`设置`。
5. 播放时点击画面或按空格暂停/播放；←/→ 快退/快进 5 秒（Shift 为 1 秒），↑/↓ 调音量。
6. 「新建视频夹」在视频列表工具栏；视频卡悬停左上角的文件夹按钮可移动到其它视频夹；合集导入时如果没改视频夹名称，会自动使用合集标题作为视频夹。
7. 第一次使用 AI / 转写前，到设置页填写 API Key 与模型。

### B站视频

- 安装 [yt-dlp](https://github.com/yt-dlp/yt-dlp)，在设置里填 `yt-dlp` 可执行文件路径；也可以放在 PATH 中。
- 有 yt-dlp 时，第一次打开会下载并缓存到插件 `data/cache/videos/`，之后可截帧、识屏、A/B。
- 没有 yt-dlp 时退回 B站 iframe 播放；此时无法截帧 / 识屏，但时间戳、笔记仍可用。
- 需要登录的合集可在设置里填 `cookiesBrowser`（如 `chrome`），由 yt-dlp 读取浏览器 cookies。
- 如果浏览器正在运行导致 cookie 库被锁，推荐用浏览器扩展导出 Netscape 格式的 `cookies.txt`，在设置里填「cookies.txt 路径」；它优先于浏览器 cookies。
- B站收藏夹导入需要 `cookies.txt` 中包含 `SESSDATA`；插件用该登录态读取账号收藏夹并批量导入视频。

### 字幕与转写

- 本地视频：把 `demo.srt` / `demo.vtt` 放在 `demo.mp4` 同目录，打开视频会自动加载。
- B站：优先尝试平台 AI 字幕；**字幕接口需要登录态**，请先在设置里填写包含 `SESSDATA` 的 `cookies.txt`。插件使用 WBI 签名请求 `/x/player/wbi/v2`，遇到空字幕或错链会自动重试；仍失败时会提示原因，可改用 ASR。
- ASR 需要 `ffmpeg`：
  - 硅基流动（默认，SenseVoice，通常有免费额度）
  - OpenAI / Groq Whisper（OpenAI 兼容接口）
  - 本地 `whisper` CLI（离线）
- 长视频按 45 秒切片，句级时间按字数比例分配；暂不支持断点续传。

### AI 配置

设置 → **AI 问答与识图**：

- `AI 接口地址`：任意 OpenAI 兼容接口，例如 `https://api.deepseek.com/v1`、`https://api.siliconflow.cn/v1`；也可以直接填完整的 `/chat/completions` 地址
- `AI API Key`
- `问答模型`：如 `deepseek-v4.1`（官方自动映射 `deepseek-v4-pro`）、`deepseek-v4-pro`、`deepseek-flash`
- `识图模型`：需要支持图片输入。DeepSeek 官方请填 `deepseek-flash`（`deepseek-v4-pro` 会忽略图片）；也可用 `Qwen/Qwen2.5-VL-72B-Instruct`、`gpt-4o`
- 识图接口地址 / 识图 API Key 可以单独填写：例如问答用 DeepSeek 官方，识图用硅基流动的 Qwen2.5-VL；留空则沿用上面的 AI 接口与 Key。官方 DeepSeek 地址下会自动复用同一个 Key。
- `检测接口与模型`：用当前 Key 请求 `/models`，确认地址和模型名是否可用。

> DeepSeek 官方 API 目前只提供 `deepseek-flash`、`deepseek-v4-pro`，没有名为 `deepseek-v4.1` 的模型。
> 在官方地址下填 `deepseek-v4.1` 会自动使用 `deepseek-v4-pro`；识图则自动改用 `deepseek-flash`。
> 如果你用的是第三方网关，请把 `AI 接口地址` 改成网关地址，并填网关实际支持的模型 ID。
>
> 推理型模型（v4-pro、reasoner 等）会返回 `reasoning_content`；插件在 `content` 为空时会自动回退到推理内容，
> 并且不会向这类模型发送 `temperature`。如果仍然为空，请调大「最大输出 tokens」。
> DeepSeek `deepseek-flash` 做 OCR 时 reasoning 很耗 token，建议把最大输出设为 **8192**。

### OCR 文字识别

设置 → **文字识别（OCR）**：

- `使用识图模型`：默认，复用上面的视觉模型；DeepSeek 官方地址下会使用 `deepseek-flash`，同一 Key 即可，无需额外 OCR Key
- `百度智能云 PP-OCRv5`：填 API Key、Secret Key（或已经换好的 Access Token），适合公式、课件、表格
- `自定义 OpenAI 兼容接口`：单独填 OCR 地址、Key、模型，适合第三方 OCR 网关或专用视觉模型
- `收藏时自动 OCR`：收藏当前画面后自动把图中文字写入卡片

`OCR 接口地址`既可以是 base（自动补 `/v1/chat/completions`），也可以是完整的 `/chat/completions` 地址。

> 所有请求只发往你填写的接口；Key 保存在本仓库的插件数据里，不会上传到其他地方。

## 数据位置

插件目录下：

```
.obsidian/plugins/video-note-workbench/
  data/store.json          # 视频库、收藏
  data/transcripts/*.json  # 逐字稿
  data/qa/*.json           # 识屏问答历史
  data/cache/videos/       # yt-dlp 缓存
```

笔记与截图默认写入：

- 笔记：`视频笔记/`
- 截图：`视频笔记/截图/`

可在设置里修改。

## 命令

- `打开视频笔记工作台`
- `添加视频到工作台`
- `把当前文件添加为视频`
- `打开当前视频的笔记`
- `截取当前画面到笔记`
- `切换 A/B 循环`
- `收藏当前画面`

命令可在 设置 → 快捷键 里绑定热键。

## 已知限制

- 移动端不支持本地绝对路径、yt-dlp 缓存、ffmpeg/ASR；移动端 B站收藏夹在「设置 → B站与视频源 → B站 Cookie」粘贴浏览器 Cookie 后使用。
- 移动端截图/识屏受浏览器跨域限制：vault 视频通常可用；B站 iframe 无法截帧，建议用「逐字稿」或桌面端缓存后识屏。
- 移动端浮窗是 Obsidian 内部浮层，只能盖在 Obsidian 上，无法像系统级悬浮窗那样盖住其它 App；切回桌面端不会显示浮窗按钮。
- 移动端自动更新会通过 vault adapter 写入 `.obsidian/plugins/<id>`，部分平台可能禁止写入，失败时会提示改用 GitHub Releases 手动更新。
- 视频源支持本地文件、vault 文件、B站 BV/AV/分P/收藏夹、抖音、AList / 任意网页 / 直链；B站 b23 短链、番剧 ep/ss，以及百度/阿里/夸克/OneDrive 的账号登录尚未接入。
- 没有 yt-dlp 时 B站、抖音、网页视频只能 iframe / 直链播放，无法截帧 / 识屏。
- B站字幕接口可能需要登录；失败时请用 ASR。
- ASR 不保存分片进度，中断后需重新转写。
- 本地 Whisper 需要自行安装 `whisper` CLI。
- OCR 可走识图模型、百度 PP-OCRv5 或自定义 OpenAI 兼容接口；DeepSeek 官方识图用 `deepseek-flash`，需把最大输出设为 8192 左右。
- DeepSeek 官方没有 `deepseek-v4.1` 模型名；插件在官方地址下会自动回退到 `deepseek-v4-pro`。

与原插件的逐项功能对照见 [FEATURE-PARITY.md](FEATURE-PARITY.md)。

## 开发

```bash
npm install --ignore-scripts
npm run build      # tsc + esbuild -> main.js
npm test           # 纯函数单测
```

构建产物：`main.js`、`manifest.json`、`styles.css`。源码在 `src/`。

