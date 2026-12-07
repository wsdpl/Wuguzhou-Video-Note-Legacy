import { App, FileSystemAdapter } from "obsidian";
import { fs, isMobileRuntime, path } from "../node";
import type { TranscriptDoc, TranscriptSegment, VideoItem } from "../types";
import type { VideoNoteSettings } from "../settings";
import { normalizeSegments, parseWhisperJson } from "../core/parsers";
import { allocateSegments, splitSentences } from "../core/util";
import { extractAudio, probeDuration, resolveFfmpeg, run, tempDir, removeDir } from "../media/ffmpeg";

export interface AsrProgress {
  done: number;
  total: number;
  message: string;
}

interface AsrRequestOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  language: string;
  hotwords: string;
  provider: string;
}

export class AsrService {
  private cancelled = false;

  constructor(
    private app: App,
    private getSettings: () => VideoNoteSettings,
  ) {}

  cancel(): void {
    this.cancelled = true;
  }

  async transcribe(
    video: VideoItem,
    durationHint: number,
    onProgress: (p: AsrProgress) => void,
  ): Promise<TranscriptDoc> {
    if (isMobileRuntime()) {
      throw new Error("语音转写需要 ffmpeg，仅在 Obsidian 桌面端可用");
    }
    this.cancelled = false;
    const settings = this.getSettings();
    const source = await this.localFile(video);
    if (!source) throw new Error("需要先把视频缓存为本地文件，才能转写音轨");
    const ffmpeg = await resolveFfmpeg(settings.ffmpegPath);
    if (!ffmpeg) {
      throw new Error(
        "未找到 ffmpeg。语音转写需要 ffmpeg 抽取音轨：请安装 ffmpeg，或在设置中填写其完整路径。",
      );
    }
    if (settings.asrProvider === "local-whisper") {
      return this.transcribeWhisper(video, source, settings, onProgress);
    }
    if (!settings.asrApiKey) throw new Error("请先在设置中填写语音转写 API Key");
    if (!settings.asrModel) throw new Error("请先在设置中填写语音转写模型");

    const duration = durationHint > 0 ? durationHint : await probeDuration(ffmpeg, source);
    if (!duration) throw new Error("无法读取视频时长，请先播放一次视频");
    const chunk = Math.max(10, Math.min(300, settings.chunkSeconds || 45));
    const total = Math.max(1, Math.ceil(duration / chunk));
    const dir = await tempDir();
    const segments: TranscriptSegment[] = [];
    const startedAt = Date.now();

    try {
      for (let i = 0; i < total; i++) {
        if (this.cancelled) throw new Error("已取消转写");
        const start = i * chunk;
        const length = Math.min(chunk, duration - start);
        if (length < 0.8) break;
        onProgress({
          done: i,
          total,
          message: `正在抽取第 ${i + 1}/${total} 段音轨…`,
        });
        const file = path.join(dir, `chunk-${String(i).padStart(4, "0")}.mp3`);
        await extractAudio(ffmpeg, { input: source, output: file, start, duration: length, format: "mp3" });
        const text = await this.requestAsr(file, settings.asrProvider, {
          baseUrl: settings.asrBaseUrl,
          apiKey: settings.asrApiKey,
          model: settings.asrModel,
          language: settings.asrLanguage,
          hotwords: settings.asrHotwords,
          provider: settings.asrProvider,
        });
        const clean = text.trim();
        if (clean) {
          const pieces = splitSentences(clean);
          const allocated = allocateSegments(pieces, start, start + length);
          segments.push(...allocated);
        }
        onProgress({
          done: i + 1,
          total,
          message: `已转写 ${Math.min(duration, (i + 1) * chunk).toFixed(0)}s / ${duration.toFixed(0)}s`,
        });
      }
    } finally {
      await removeDir(dir);
    }

    if (!segments.length) throw new Error("没有识别到语音内容，可能是纯音乐或静音视频");
    return {
      videoId: video.id,
      source: "asr",
      language: settings.asrLanguage,
      model: settings.asrModel,
      segments: normalizeSegments(segments),
      createdAt: startedAt,
    };
  }

  private async transcribeWhisper(
    video: VideoItem,
    source: string,
    settings: VideoNoteSettings,
    onProgress: (p: AsrProgress) => void,
  ): Promise<TranscriptDoc> {
    const whisper = settings.whisperPath || "whisper";
    const dir = await tempDir("video-note-whisper-");
    const audio = path.join(dir, "audio.wav");
    try {
      onProgress({ done: 0, total: 1, message: "正在抽取完整音轨…" });
      await extractAudio(await resolveFfmpeg(settings.ffmpegPath) as string, {
        input: source,
        output: audio,
        format: "wav",
      });
      onProgress({ done: 0, total: 1, message: "Whisper 正在离线转写，可能需要几分钟…" });
      const model = settings.whisperModel || "small";
      const language = settings.asrLanguage && settings.asrLanguage !== "auto" ? settings.asrLanguage : "zh";
      const result = await run(whisper, [
        audio,
        "--model",
        model,
        "--output_format",
        "json",
        "--output_dir",
        dir,
        "--language",
        language,
        "--verbose",
        "False",
      ]);
      if (this.cancelled) throw new Error("已取消转写");
      if (result.code !== 0) {
        throw new Error(
          `本地 Whisper 运行失败（退出码 ${result.code}）：${(result.stderr || result.stdout).slice(-400)}`,
        );
      }
      const jsonFile = path.join(dir, "audio.json");
      const raw = await fs.promises.readFile(jsonFile, "utf8");
      const segments = normalizeSegments(parseWhisperJson(JSON.parse(raw)));
      if (!segments.length) throw new Error("Whisper 没有返回转写结果");
      onProgress({ done: 1, total: 1, message: `已生成 ${segments.length} 句逐字稿` });
      return {
        videoId: video.id,
        source: "whisper",
        language,
        model: `whisper:${model}`,
        segments,
        createdAt: Date.now(),
      };
    } finally {
      await removeDir(dir);
    }
  }

  private async requestAsr(
    file: string,
    provider: string,
    opts: AsrRequestOptions,
  ): Promise<string> {
    const buffer = await fs.promises.readFile(file);
    const blob = new Blob([new Uint8Array(buffer)], { type: "audio/mpeg" });
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.cancelled) throw new Error("已取消转写");
      const form = new FormData();
      form.append("file", blob, path.basename(file));
      form.append("model", opts.model);
      if (opts.language && opts.language !== "auto") form.append("language", opts.language);
      if (opts.hotwords) form.append("prompt", opts.hotwords);
      if (provider === "openai" || provider === "groq") {
        form.append("response_format", "verbose_json");
        form.append("temperature", "0");
      }
      let response: Response;
      try {
        response = await fetch(`${opts.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${opts.apiKey}` },
          body: form,
        });
      } catch (err) {
        lastError = new Error(`语音转写请求失败：${(err as Error).message}`);
        await sleep(1200 * (attempt + 1));
        continue;
      }
      if (response.ok) {
        const data = (await response.json()) as { text?: string };
        return data.text || "";
      }
      const body = await response.text();
      const message = `语音转写失败（HTTP ${response.status}）：${body.slice(0, 240)}`;
      if ((response.status === 429 || response.status >= 500) && attempt < 2) {
        lastError = new Error(message);
        await sleep(1500 * (attempt + 1));
        continue;
      }
      throw new Error(message);
    }
    throw lastError || new Error("语音转写失败");
  }

  private async localFile(video: VideoItem): Promise<string | null> {
    if (video.localPath && fs.existsSync(video.localPath)) return video.localPath;
    if (video.filePath && fs.existsSync(video.filePath)) return video.filePath;
    if (video.source === "vault" && video.path) {
      const adapter = this.app.vault.adapter;
      if (adapter instanceof FileSystemAdapter) {
        const full = adapter.getFullPath(video.path);
        if (fs.existsSync(full)) return full;
      }
    }
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
