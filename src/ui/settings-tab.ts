import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type VideoNotePlugin from "../main";
import { AI_PRESETS, type AsrProvider, type OcrProvider } from "../settings";
import { resolveFfmpeg, resolveYtdlp } from "../media/ffmpeg";
import { isMobileRuntime } from "../node";

export class VideoNoteSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: VideoNotePlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const mobile = isMobileRuntime();
    containerEl.empty();
    containerEl.addClass("vnp-settings");

    const hero = containerEl.createDiv({ cls: "vnp-settings-hero" });
    const logo = hero.createDiv({ cls: "vnp-settings-logo", text: "▶" });
    const heroText = hero.createDiv();
    heroText.createEl("h2", { text: "Wuguzhou Video Not" });
    heroText.createEl("div", {
      cls: "vnp-muted",
      text: "在 Obsidian 中播放本地 / B站视频，插入可回跳的时间戳、截图、逐字稿与 AI 识屏问答。",
    });

    containerEl.createEl("h3", { text: "视频笔记" });
    new Setting(containerEl)
      .setName("笔记文件夹")
      .setDesc("新建视频笔记时存放的目录，留空则放在库根目录")
      .addText((text) =>
        text
          .setPlaceholder("视频笔记")
          .setValue(this.plugin.settings.noteFolder)
          .onChange(async (value) => {
            this.plugin.settings.noteFolder = value.trim();
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("截图文件夹")
      .setDesc("截图与识屏图片的保存位置")
      .addText((text) =>
        text
          .setPlaceholder("视频笔记/截图")
          .setValue(this.plugin.settings.screenshotFolder)
          .onChange(async (value) => {
            this.plugin.settings.screenshotFolder = value.trim();
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("打开工作台时显示视频列表")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showLibraryByDefault).onChange(async (value) => {
          this.plugin.settings.showLibraryByDefault = value;
          await this.plugin.saveSettings();
        }),
      );

    containerEl.createEl("h3", { text: "播放与字幕" });
    new Setting(containerEl)
      .setName("默认倍速")
      .addDropdown((dropdown) => {
        for (const rate of [0.75, 1, 1.25, 1.5, 1.75, 2]) dropdown.addOption(String(rate), `${rate}x`);
        dropdown.setValue(String(this.plugin.settings.defaultSpeed));
        dropdown.onChange(async (value) => {
          this.plugin.settings.defaultSpeed = Number(value);
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName("字幕字号")
      .setDesc("视频画面下方叠加字幕的字号（px）")
      .addSlider((slider) =>
        slider
          .setLimits(12, 28, 1)
          .setValue(this.plugin.settings.subtitleFontSize)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.subtitleFontSize = value;
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("记住播放进度")
      .setDesc("再次打开同一视频时回到上次的位置")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.resumePlayback).onChange(async (value) => {
          this.plugin.settings.resumePlayback = value;
          await this.plugin.saveSettings();
        }),
      );

    if (!mobile) {
      containerEl.createEl("h3", { text: "转录与字幕" });
    new Setting(containerEl)
      .setName("语音转写服务商")
      .setDesc("无字幕视频可抽取音轨转写。硅基流动 SenseVoice 目前有免费额度。")
      .addDropdown((dropdown) => {
        dropdown.addOption("siliconflow", "硅基流动 TeleSpeechASR / SenseVoice");
        dropdown.addOption("openai", "OpenAI Whisper");
        dropdown.addOption("groq", "Groq Whisper");
        dropdown.addOption("local-whisper", "本地离线 Whisper");
        dropdown.setValue(this.plugin.settings.asrProvider);
        dropdown.onChange(async (value) => {
          const provider = value as AsrProvider;
          this.plugin.settings.asrProvider = provider;
          if (provider === "siliconflow") {
            this.plugin.settings.asrBaseUrl = "https://api.siliconflow.cn/v1";
            this.plugin.settings.asrModel = "FunAudioLLM/SenseVoiceSmall";
          } else if (provider === "openai") {
            this.plugin.settings.asrBaseUrl = "https://api.openai.com/v1";
            this.plugin.settings.asrModel = "whisper-1";
          } else if (provider === "groq") {
            this.plugin.settings.asrBaseUrl = "https://api.groq.com/openai/v1";
            this.plugin.settings.asrModel = "whisper-large-v3-turbo";
          }
          await this.plugin.saveSettings();
          this.display();
        });
      });
    if (this.plugin.settings.asrProvider !== "local-whisper") {
      new Setting(containerEl)
        .setName("转写 API 地址")
        .addText((text) =>
          text
            .setPlaceholder("https://api.siliconflow.cn/v1")
            .setValue(this.plugin.settings.asrBaseUrl)
            .onChange(async (value) => {
              this.plugin.settings.asrBaseUrl = value.trim();
              await this.plugin.saveSettings();
            }),
        );
      new Setting(containerEl)
        .setName("转写 API Key")
        .addText((text) => {
          text.inputEl.type = "password";
          text
            .setPlaceholder("sk-...")
            .setValue(this.plugin.settings.asrApiKey)
            .onChange(async (value) => {
              this.plugin.settings.asrApiKey = value.trim();
              await this.plugin.saveSettings();
            });
        });
      new Setting(containerEl)
        .setName("转写模型")
        .setDesc("硅基流动推荐 FunAudioLLM/SenseVoiceSmall")
        .addText((text) =>
          text
            .setValue(this.plugin.settings.asrModel)
            .onChange(async (value) => {
              this.plugin.settings.asrModel = value.trim();
              await this.plugin.saveSettings();
            }),
        );
    }
    new Setting(containerEl)
      .setName("识别语言")
      .setDesc("中文填 zh；auto 为自动检测（部分服务商不支持 auto）")
      .addText((text) =>
        text
          .setValue(this.plugin.settings.asrLanguage)
          .onChange(async (value) => {
            this.plugin.settings.asrLanguage = value.trim() || "zh";
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("热词 / 专有名词")
      .setDesc("用逗号分隔，帮助模型识别 Transformer、softmax 这类术语")
      .addText((text) =>
        text
          .setPlaceholder("Transformer, softmax, QKV")
          .setValue(this.plugin.settings.asrHotwords)
          .onChange(async (value) => {
            this.plugin.settings.asrHotwords = value.trim();
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("切片时长（秒）")
      .setDesc("长视频按此长度切片转写，再按句分配时间轴。推荐 30-60 秒。")
      .addSlider((slider) =>
        slider
          .setLimits(15, 120, 5)
          .setValue(this.plugin.settings.chunkSeconds)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.chunkSeconds = value;
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("自动加载同名同目录字幕")
      .setDesc("支持 .srt / .vtt / .json（Whisper 输出）")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoLoadSidecar).onChange(async (value) => {
          this.plugin.settings.autoLoadSidecar = value;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("打开视频时自动转写")
      .setDesc("没有字幕时自动调用 ASR（会产生费用/耗时，默认关闭）")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoTranscribe).onChange(async (value) => {
          this.plugin.settings.autoTranscribe = value;
          await this.plugin.saveSettings();
        }),
      );
    if (this.plugin.settings.asrProvider === "local-whisper") {
      new Setting(containerEl)
        .setName("Whisper 可执行文件")
        .setDesc("留空则使用 PATH 中的 whisper；需要已安装 openai-whisper")
        .addText((text) =>
          text
            .setPlaceholder("whisper")
            .setValue(this.plugin.settings.whisperPath)
            .onChange(async (value) => {
              this.plugin.settings.whisperPath = value.trim();
              await this.plugin.saveSettings();
            }),
        );
      new Setting(containerEl)
        .setName("Whisper 模型")
        .setDesc("tiny / base / small / medium / large-v3")
        .addText((text) =>
          text
            .setValue(this.plugin.settings.whisperModel || "small")
            .onChange(async (value) => {
              this.plugin.settings.whisperModel = value.trim();
              await this.plugin.saveSettings();
            }),
        );
    }
    new Setting(containerEl)
      .setName("ffmpeg 路径")
      .setDesc("留空则自动在 PATH 中查找。转写需要用它抽取音轨。")
      .addText((text) =>
        text
          .setPlaceholder("C:\\...\\ffmpeg.exe")
          .setValue(this.plugin.settings.ffmpegPath)
          .onChange(async (value) => {
            this.plugin.settings.ffmpegPath = value.trim();
            await this.plugin.saveSettings();
          }),
      )
      .addButton((button) =>
        button.setButtonText("检测").onClick(async () => {
          const found = await resolveFfmpeg(this.plugin.settings.ffmpegPath);
          new Notice(found ? `找到 ffmpeg：${found}` : "没有找到 ffmpeg，请安装或填写完整路径");
        }),
      );
    } else {
      containerEl.createEl("p", {
        cls: "vnp-muted",
        text: "语音转写、ffmpeg 与本地 Whisper 仅在桌面端使用；移动端可直接阅读已有逐字稿。",
      });
    }

    containerEl.createEl("h3", { text: "AI 问答与识图" });
    new Setting(containerEl)
      .setName("快速预设")
      .setDesc("填入地址与常用模型，Key 仍需自己填")
      .addDropdown((dropdown) => {
        AI_PRESETS.forEach((preset, index) => dropdown.addOption(String(index), preset.label));
        const active = AI_PRESETS.findIndex((preset) => {
          if (!preset.baseUrl) return false;
          if (this.plugin.settings.chatModel && preset.chat !== this.plugin.settings.chatModel) {
            return false;
          }
          return sameApiBase(preset.baseUrl, this.plugin.settings.aiBaseUrl);
        });
        dropdown.setValue(String(active >= 0 ? active : 0));
        dropdown.onChange(async (value) => {
          const preset = AI_PRESETS[Number(value)];
          if (!preset || !preset.baseUrl) return;
          this.plugin.settings.aiBaseUrl = preset.baseUrl;
          this.plugin.settings.visionBaseUrl = preset.visionBaseUrl || "";
          if (preset.chat) this.plugin.settings.chatModel = preset.chat;
          if (preset.vision) this.plugin.settings.visionModel = preset.vision;
          await this.plugin.saveSettings();
          this.display();
        });
      });
    new Setting(containerEl)
      .setName("AI 接口地址")
      .setDesc("OpenAI 兼容接口，例如 https://api.siliconflow.cn/v1")
      .addText((text) =>
        text
          .setValue(this.plugin.settings.aiBaseUrl)
          .onChange(async (value) => {
            this.plugin.settings.aiBaseUrl = value.trim();
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("AI API Key")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("sk-...")
          .setValue(this.plugin.settings.aiApiKey)
          .onChange(async (value) => {
            this.plugin.settings.aiApiKey = value.trim();
            await this.plugin.saveSettings();
          });
      });
    new Setting(containerEl)
      .setName("识图接口地址")
      .setDesc("留空则沿用上面的 AI 接口；可单独填硅基流动等视觉服务")
      .addText((text) =>
        text
          .setPlaceholder("留空沿用 AI 接口")
          .setValue(this.plugin.settings.visionBaseUrl)
          .onChange(async (value) => {
            this.plugin.settings.visionBaseUrl = value.trim();
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("识图 API Key")
      .setDesc("留空则沿用上面的 AI Key")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("留空沿用 AI Key")
          .setValue(this.plugin.settings.visionApiKey)
          .onChange(async (value) => {
            this.plugin.settings.visionApiKey = value.trim();
            await this.plugin.saveSettings();
          });
      });
    new Setting(containerEl)
      .setName("问答模型")
      .setDesc("负责章节、摘要、精读笔记与问答")
      .addText((text) =>
        text
          .setValue(this.plugin.settings.chatModel)
          .onChange(async (value) => {
            this.plugin.settings.chatModel = value.trim();
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("识图模型")
      .setDesc("负责截帧识读、公式 OCR、识屏问答第一步")
      .addText((text) =>
        text
          .setValue(this.plugin.settings.visionModel)
          .onChange(async (value) => {
            this.plugin.settings.visionModel = value.trim();
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("检测接口与模型")
      .setDesc("用当前 Key 请求 /models，确认地址与模型名是否正确")
      .addButton((button) =>
        button.setButtonText("检测").onClick(async () => {
          try {
            const models = await this.plugin.ai.listModels();
            new Notice(
              models.length
                ? `连接正常，可用模型：${models.slice(0, 12).join("、")}${models.length > 12 ? "…" : ""}`
                : "连接正常，但接口没有返回模型列表",
              10000,
            );
          } catch (err) {
            new Notice((err as Error).message, 10000);
          }
        }),
      );
    new Setting(containerEl)
      .setName("温度")
      .addSlider((slider) =>
        slider
          .setLimits(0, 1, 0.1)
          .setValue(this.plugin.settings.temperature)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.temperature = value;
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("最大输出 tokens")
      .addSlider((slider) =>
        slider
          .setLimits(800, 16000, 400)
          .setValue(this.plugin.settings.maxTokens)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.maxTokens = value;
            await this.plugin.saveSettings();
          }),
      );

    containerEl.createEl("h3", { text: "文字识别（OCR）" });
    new Setting(containerEl)
      .setName("OCR 服务商")
      .setDesc("默认复用识图模型；也可以接百度 PP-OCRv5 或任意 OpenAI 兼容视觉接口。")
      .addDropdown((dropdown) => {
        dropdown.addOption("vision", "使用识图模型（默认）");
        dropdown.addOption("baidu", "百度智能云 PP-OCRv5");
        dropdown.addOption("custom", "自定义 OpenAI 兼容接口");
        dropdown.setValue(this.plugin.settings.ocrProvider);
        dropdown.onChange(async (value) => {
          this.plugin.settings.ocrProvider = value as OcrProvider;
          if (value === "baidu" && !/baidubce\.com/i.test(this.plugin.settings.ocrApiUrl)) {
            this.plugin.settings.ocrApiUrl = "https://aip.baidubce.com/rest/2.0/ocr/v1/pp_ocrv5";
          }
          if (value === "custom" && /baidubce\.com/i.test(this.plugin.settings.ocrApiUrl)) {
            this.plugin.settings.ocrApiUrl = "";
          }
          await this.plugin.saveSettings();
          this.display();
        });
      });
    new Setting(containerEl)
      .setName("收藏时自动 OCR")
      .setDesc("收藏当前画面后自动识别图中文字，并写入卡片")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.ocrAuto).onChange(async (value) => {
          this.plugin.settings.ocrAuto = value;
          await this.plugin.saveSettings();
        }),
      );

    if (this.plugin.settings.ocrProvider === "baidu") {
      new Setting(containerEl)
        .setName("百度 OCR API Key")
        .setDesc("百度智能云 OCR 应用的 API Key（client_id）")
        .addText((text) => {
          text.inputEl.type = "password";
          text
            .setValue(this.plugin.settings.ocrApiKey)
            .onChange(async (value) => {
              this.plugin.settings.ocrApiKey = value.trim();
              await this.plugin.saveSettings();
            });
        });
      new Setting(containerEl)
        .setName("百度 OCR Secret Key")
        .setDesc("百度智能云 OCR 应用的 Secret Key（client_secret）")
        .addText((text) => {
          text.inputEl.type = "password";
          text
            .setValue(this.plugin.settings.ocrSecretKey)
            .onChange(async (value) => {
              this.plugin.settings.ocrSecretKey = value.trim();
              await this.plugin.saveSettings();
            });
        });
      new Setting(containerEl)
        .setName("Access Token（可选）")
        .setDesc("已经手动换好 token 时填这里，留空则用上面的 Key/Secret 自动换取")
        .addText((text) => {
          text.inputEl.type = "password";
          text
            .setValue(this.plugin.settings.ocrAccessToken)
            .onChange(async (value) => {
              this.plugin.settings.ocrAccessToken = value.trim();
              await this.plugin.saveSettings();
            });
        });
      new Setting(containerEl)
        .setName("百度 OCR 接口地址")
        .addText((text) =>
          text
            .setValue(this.plugin.settings.ocrApiUrl)
            .onChange(async (value) => {
              this.plugin.settings.ocrApiUrl = value.trim();
              await this.plugin.saveSettings();
            }),
        );
      new Setting(containerEl)
        .setName("识别语言")
        .addDropdown((dropdown) => {
          for (const [value, label] of [
            ["CHN_ENG", "中英文 CHN_ENG"],
            ["ENG", "英文 ENG"],
            ["JAP", "日文 JAP"],
            ["KOR", "韩文 KOR"],
          ]) {
            dropdown.addOption(value, label);
          }
          dropdown.setValue(this.plugin.settings.ocrLanguage || "CHN_ENG");
          dropdown.onChange(async (value) => {
            this.plugin.settings.ocrLanguage = value;
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("保留段落")
        .setDesc("让百度 OCR 按段落返回，适合课件与代码截图")
        .addToggle((toggle) =>
          toggle.setValue(this.plugin.settings.ocrParagraph).onChange(async (value) => {
            this.plugin.settings.ocrParagraph = value;
            await this.plugin.saveSettings();
          }),
        );
    }

    if (this.plugin.settings.ocrProvider === "custom") {
      new Setting(containerEl)
        .setName("自定义 OCR 接口地址")
        .setDesc("OpenAI 兼容的 /chat/completions 地址；也可只填 base（会自动补 /v1/chat/completions）")
        .addText((text) =>
          text
            .setPlaceholder("https://api.example.com/v1/chat/completions")
            .setValue(this.plugin.settings.ocrApiUrl)
            .onChange(async (value) => {
              this.plugin.settings.ocrApiUrl = value.trim();
              await this.plugin.saveSettings();
            }),
        );
      new Setting(containerEl)
        .setName("自定义 OCR API Key")
        .addText((text) => {
          text.inputEl.type = "password";
          text
            .setValue(this.plugin.settings.ocrApiKey)
            .onChange(async (value) => {
              this.plugin.settings.ocrApiKey = value.trim();
              await this.plugin.saveSettings();
            });
        });
      new Setting(containerEl)
        .setName("自定义 OCR 模型")
        .setDesc("需要支持图片输入，例如 gpt-4o、qwen-vl-max 或你的 OCR 专用模型")
        .addText((text) =>
          text
            .setPlaceholder("gpt-4o")
            .setValue(this.plugin.settings.ocrModel)
            .onChange(async (value) => {
              this.plugin.settings.ocrModel = value.trim();
              await this.plugin.saveSettings();
            }),
        );
    }

    containerEl.createEl("h3", { text: "B站与视频源" });
    if (!mobile) {
      new Setting(containerEl)
        .setName("yt-dlp 路径")
      .setDesc("缓存 B站视频为本地 MP4 后才能截帧、识屏。留空则自动在 PATH 中查找。")
      .addText((text) =>
        text
          .setPlaceholder("C:\\...\\yt-dlp.exe")
          .setValue(this.plugin.settings.ytdlpPath)
          .onChange(async (value) => {
            this.plugin.settings.ytdlpPath = value.trim();
            await this.plugin.saveSettings();
          }),
      )
      .addButton((button) =>
        button.setButtonText("检测").onClick(async () => {
          const found = await resolveYtdlp(this.plugin.settings.ytdlpPath);
          new Notice(found ? `找到 yt-dlp：${found}` : "没有找到 yt-dlp，B站将使用嵌入播放");
        }),
      );
    new Setting(containerEl)
      .setName("浏览器 Cookies")
      .setDesc("用于下载需要登录的 1080P 视频；留空表示不使用")
      .addDropdown((dropdown) => {
        dropdown.addOption("", "不使用");
        for (const browser of ["chrome", "edge", "firefox", "brave"]) {
          dropdown.addOption(browser, browser);
        }
        dropdown.setValue(this.plugin.settings.cookiesBrowser);
        dropdown.onChange(async (value) => {
          this.plugin.settings.cookiesBrowser = value;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName("cookies.txt 路径")
      .setDesc("Netscape 格式的 cookies 文件，优先级高于浏览器 Cookies；适合 Edge/Chrome 锁库或需要登录的 1080P 视频")
      .addText((text) =>
        text
          .setPlaceholder("C:\\...\\cookies.txt")
          .setValue(this.plugin.settings.cookiesFile)
          .onChange(async (value) => {
            this.plugin.settings.cookiesFile = value.trim();
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("额外的视频文件夹")
      .setDesc("每行一个本地目录，添加视频时会和库内视频一起列出")
      .addTextArea((area) => {
        area.setPlaceholder("D:\\Videos\\课程\nE:\\录屏");
        area.setValue(this.plugin.settings.externalFolders.join("\n"));
        area.inputEl.rows = 3;
        area.onChange(async (value) => {
          this.plugin.settings.externalFolders = value
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean);
          await this.plugin.saveSettings();
        });
      });
    } else {
      new Setting(containerEl)
        .setName("B站 Cookie")
        .setDesc("移动端从已登录的 B站 复制整段 Cookie（至少包含 SESSDATA），用于收藏夹、字幕和登录视频")
        .addTextArea((area) => {
          area.setPlaceholder("SESSDATA=...; bili_jct=...; DedeUserID=...");
          area.setValue(this.plugin.settings.biliCookie);
          area.inputEl.rows = 4;
          area.onChange(async (value) => {
            this.plugin.settings.biliCookie = value.trim();
            await this.plugin.saveSettings();
          });
        });
    }

    containerEl.createEl("h3", { text: "更新" });
    new Setting(containerEl)
      .setName("GitHub 仓库")
      .setDesc("Release 仓库，格式 owner/repo；发布新版后插件会自动检查并下载")
      .addText((text) =>
        text
          .setPlaceholder("wsdpl/wuguzhou-video-note")
          .setValue(this.plugin.settings.updateRepo)
          .onChange(async (value) => {
            this.plugin.settings.updateRepo = value.trim();
            await this.plugin.saveSettings();
          }),
      );
    new Setting(containerEl)
      .setName("自动检查更新")
      .setDesc("每 6 小时检查一次；移动端下载后重启 Obsidian 生效")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoCheckUpdates).onChange(async (value) => {
          this.plugin.settings.autoCheckUpdates = value;
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName(`当前版本 v${this.plugin.manifest.version}`)
      .setDesc(this.plugin.settings.updateRepo || "尚未配置仓库")
      .addButton((button) =>
        button.setButtonText("检查更新").onClick(() => void this.plugin.updates.check(true)),
      )
      .addButton((button) =>
        button.setButtonText("打开 Releases").onClick(() => {
          window.open(this.plugin.updates.releaseUrl, "_blank");
        }),
      );

    containerEl.createEl("h3", { text: "关于" });
    const about = containerEl.createDiv({ cls: "vnp-about-card" });
    about.createEl("p", {
      text: "Wuguzhou Video Not 是一个本地优先的视频精读工作台：视频与截图留在本机，只有启用 AI/ASR 时才会把逐字稿或截图发送到你配置的接口。",
    });
    about.createEl("p", {
      cls: "vnp-muted",
      text: "快捷键：空格播放/暂停 · ←/→ 5 秒 · Shift+←/→ 1 秒 · ↑/↓ 音量 · C 截图 · B 收藏当前画面 · A 打开 A/B 循环",
    });
  }
}

function sameApiBase(a: string, b: string): boolean {
  const normalize = (value: string): string => {
    const raw = (value || "").trim();
    if (!raw) return "";
    try {
      const url = new URL(raw);
      const path = url.pathname.replace(/\/+$/, "").replace(/\/v1$/i, "");
      return `${url.host}${path}`.toLowerCase();
    } catch {
      return raw.replace(/\/+$/, "").replace(/\/v1$/i, "").toLowerCase();
    }
  };
  return normalize(a) === normalize(b);
}
