import {
  FileSystemAdapter,
  Notice,
  Platform,
  Plugin,
  TFile,
  WorkspaceLeaf,
} from "obsidian";
import { fs, isMobileRuntime, path } from "./node";
import type { TranscriptDoc, VideoItem } from "./types";
import { DEFAULT_SETTINGS, mergeSettings, VIDEO_EXTENSIONS, type VideoNoteSettings } from "./settings";
import { PluginStore } from "./data/store";
import { MediaServer } from "./media/server";
import { AIClient } from "./ai/client";
import { AiFeatures } from "./ai/features";
import { NoteService } from "./notes";
import { AsrService } from "./transcript/asr";
import { OcrService } from "./ocr/ocr";
import { downloadVideo } from "./media/ytdlp";
import { resolveFfmpeg, resolveYtdlp } from "./media/ffmpeg";
import {
  bilibiliEmbedUrl,
  bilibiliVideoUrl,
  fetchBilibiliMeta,
  fetchBilibiliSubtitle,
} from "./sources/bilibili";
import { normalizeSegments, parseBilibiliSubtitle, parseSrt, parseVtt, parseWhisperJson } from "./core/parsers";
import { hashString } from "./core/util";
import { VideoNoteView, VIEW_TYPE_VIDEO_NOTE } from "./ui/view";
import { AddVideoModal } from "./ui/add-modal";
import { loadBilibiliCookies } from "./sources/bilibili-fav";
import { VideoNoteSettingTab } from "./ui/settings-tab";
import { UpdateService } from "./update";

export interface PlaybackSource {
  kind: "video" | "iframe";
  src: string;
  degraded?: boolean;
  note?: string;
}

export default class VideoNotePlugin extends Plugin {
  settings: VideoNoteSettings = DEFAULT_SETTINGS;
  store!: PluginStore;
  media!: MediaServer;
  ai!: AIClient;
  features!: AiFeatures;
  notes!: NoteService;
  asr!: AsrService;
  lastTranscriptError = "";
  ocr!: OcrService;
  updates!: UpdateService;

  async onload(): Promise<void> {
    await this.loadSettings();
    const pluginDir = this.manifest.dir || this.manifest.id;
    this.store = new PluginStore(this.app, pluginDir);
    await this.store.init();
    this.media = new MediaServer();
    this.ai = new AIClient(() => this.settings);
    this.features = new AiFeatures(this.ai);
    this.notes = new NoteService(this.app, () => this.settings);
    this.asr = new AsrService(this.app, () => this.settings);
    this.ocr = new OcrService(this.ai, () => this.settings);
    this.updates = new UpdateService(this.app, this, this.manifest);

    this.registerView(VIEW_TYPE_VIDEO_NOTE, (leaf: WorkspaceLeaf) => new VideoNoteView(leaf, this));
    this.addRibbonIcon("play-square", "打开视频笔记工作台", () => void this.activateView());
    this.addSettingTab(new VideoNoteSettingTab(this.app, this));

    this.addCommand({
      id: "open-video-workbench",
      name: "打开视频笔记工作台",
      callback: () => void this.activateView(),
    });
    this.addCommand({
      id: "add-video",
      name: "添加视频到工作台",
      callback: () => this.openAddVideo(),
    });
    this.addCommand({
      id: "add-active-file-as-video",
      name: "把当前文件添加为视频",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !isVideoPath(file.path)) return false;
        if (!checking) void this.addVaultVideo(file);
        return true;
      },
    });
    this.addCommand({
      id: "open-video-note",
      name: "打开当前视频的笔记",
      checkCallback: (checking) => {
        const view = this.activeView();
        const video = view?.getCurrentVideo();
        if (!video) return false;
        if (!checking) void this.notes.openNote(video);
        return true;
      },
    });
    this.addCommand({
      id: "capture-frame",
      name: "截取当前画面到笔记",
      callback: () => void this.activeView()?.captureAndInsert(),
    });
    this.addCommand({
      id: "toggle-ab-loop",
      name: "切换 A/B 循环",
      callback: () => this.activeView()?.toggleAbLoop(),
    });
    this.addCommand({
      id: "add-current-frame-to-collection",
      name: "收藏当前画面",
      callback: () => void this.activeView()?.collectCurrentFrame(),
    });

    this.addCommand({
      id: "check-updates",
      name: "检查更新",
      callback: () => void this.updates.check(true),
    });

    this.registerObsidianProtocolHandler("video-note", (params) => this.handleProtocol(params));

    this.app.workspace.onLayoutReady(() => {
      window.setTimeout(() => void this.updates.check(false), 8000);
    });
    this.registerInterval(
      window.setInterval(() => void this.updates.check(false), 6 * 60 * 60 * 1000),
    );
  }

  onunload(): void {
    void this.store?.destroy();
    this.media?.stop();
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_VIDEO_NOTE);
  }

  async loadSettings(): Promise<void> {
    this.settings = mergeSettings((await this.loadData()) as Partial<VideoNoteSettings>);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_VIDEO_NOTE)) {
      if (leaf.view instanceof VideoNoteView) leaf.view.applySettings();
    }
  }

  activeView(): VideoNoteView | null {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_VIDEO_NOTE);
    if (!leaves.length) return null;
    const active = this.app.workspace.activeLeaf;
    const match = leaves.find((leaf) => leaf === active) || leaves[0];
    return (match.view as VideoNoteView) || null;
  }

  async activateView(video?: VideoItem, startAt?: number, end?: number): Promise<void> {
    let leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_VIDEO_NOTE);
    if (!leaves.length) {
      const leaf = this.app.workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE_VIDEO_NOTE, active: true });
      leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_VIDEO_NOTE);
    }
    const leaf = leaves[0];
    this.app.workspace.revealLeaf(leaf);
    const view = leaf.view as VideoNoteView;
    if (video) await view.openVideo(video, { startAt, end });
    else view.refresh();
  }

  openAddVideo(): void {
    new AddVideoModal(this.app, this.settings, this.store.groups(), (result) => {
      this.store.upsertVideos(result.videos);
      void this.activateView(result.play ? result.videos[0] : undefined);
    }).open();
  }

  async addVaultVideo(file: TFile): Promise<void> {
    const video: VideoItem = {
      id: `vault:${hashString(file.path)}`,
      title: file.basename,
      subtitle: "库内视频",
      source: "vault",
      path: file.path,
      group: this.store.groups()[0] || "视频收藏",
      addedAt: Date.now(),
    };
    this.store.upsertVideo(video);
    await this.activateView(video);
  }

  async handleProtocol(params: Record<string, string>): Promise<void> {
    const id = params.video;
    const video = id ? this.store.getVideo(id) : undefined;
    if (!video) {
      new Notice("找不到这个视频，可能已从列表移除");
      return;
    }
    const time = Number(params.t);
    const end = params.end ? Number(params.end) : undefined;
    await this.activateView(video, Number.isFinite(time) ? time : undefined, end);
  }

  localPathFor(video: VideoItem): string | null {
    if (isMobileRuntime()) return null;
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

  async getPlaybackSource(
    video: VideoItem,
    onProgress?: (message: string, percent?: number) => void,
  ): Promise<PlaybackSource> {
    if (isMobileRuntime()) return this.mobilePlaybackSource(video);
    const local = this.localPathFor(video);
    if (local) {
      return { kind: "video", src: await this.media.urlFor(local) };
    }
    if (video.source === "bilibili" && video.bvid) {
      const ytdlp = await resolveYtdlp(this.settings.ytdlpPath);
      if (ytdlp) {
        try {
          const file = await this.cacheBilibili(video, onProgress);
          return { kind: "video", src: await this.media.urlFor(file) };
        } catch (err) {
          new Notice(`B站缓存失败：${(err as Error).message}`, 8000);
        }
      }
      return {
        kind: "iframe",
        src: bilibiliEmbedUrl(video.bvid, video.page || 1),
        degraded: true,
        note: ytdlp
          ? "缓存失败，已切换嵌入播放（无法截帧）"
          : "嵌入播放模式 · 安装 yt-dlp 后可缓存为本地视频，启用截帧与识屏",
      };
    }
    if (video.url) {
      const ytdlp = await resolveYtdlp(this.settings.ytdlpPath);
      if (ytdlp) {
        try {
          const file = await this.cacheRemote(video, onProgress);
          return { kind: "video", src: await this.media.urlFor(file) };
        } catch (err) {
          new Notice(`网页视频缓存失败：${(err as Error).message}`, 8000);
        }
      }
      if (isDirectMediaUrl(video.url)) {
        return {
          kind: "video",
          src: video.url,
          degraded: true,
          note: "直链播放 · 跨域图片可能无法截帧，安装 yt-dlp 后可缓存为本地视频",
        };
      }
      return { kind: "iframe", src: video.url, degraded: true, note: "网页嵌入模式" };
    }
    throw new Error("找不到视频文件，可能已被移动或删除");
  }

  private async mobilePlaybackSource(video: VideoItem): Promise<PlaybackSource> {
    if (video.source === "vault" && video.path) {
      const src = this.app.vault.adapter.getResourcePath(video.path);
      return {
        kind: "video",
        src,
        note: "库内视频 · 移动端",
      };
    }
    if (video.source === "bilibili" && video.bvid) {
      return {
        kind: "iframe",
        src: bilibiliEmbedUrl(video.bvid, video.page || 1),
        degraded: true,
        note: "移动端 B站嵌入播放 · 缓存、字幕下载与截帧需要桌面端",
      };
    }
    if (video.url) {
      if (isDirectMediaUrl(video.url)) {
        return {
          kind: "video",
          src: video.url,
          degraded: true,
          note: "移动端直链播放 · 截帧需要桌面端",
        };
      }
      return {
        kind: "iframe",
        src: video.url,
        degraded: true,
        note: "移动端网页嵌入播放",
      };
    }
    if (video.source === "local" || video.localPath || video.filePath) {
      throw new Error("移动端无法读取本地绝对路径；请把视频放进 vault，或用「库内视频」添加");
    }
    throw new Error("找不到可播放的视频来源");
  }

  async cacheRemote(
    video: VideoItem,
    onProgress?: (message: string, percent?: number) => void,
  ): Promise<string> {
    if (isMobileRuntime()) throw new Error("网页视频缓存需要 yt-dlp，仅在桌面端可用");
    if (!video.url) throw new Error("缺少视频链接");
    const destDir = path.join(this.dataDir, "cache", "videos");
    const id = hashString(video.id);
    onProgress?.("正在用 yt-dlp 缓存视频…", 0);
    const ffmpeg = (await resolveFfmpeg(this.settings.ffmpegPath)) || "";
    const file = await downloadVideo(this.settings.ytdlpPath, {
      url: video.url,
      destDir,
      id,
      cookiesBrowser: this.settings.cookiesBrowser || undefined,
      cookiesFile: this.settings.cookiesFile || undefined,
      ffmpegPath: ffmpeg || undefined,
      onProgress: (p) => onProgress?.(`正在缓存：${p.percent.toFixed(0)}%`, p.percent),
    });
    video.localPath = file;
    this.store.upsertVideo(video);
    onProgress?.("缓存完成", 100);
    return file;
  }

  async cacheBilibili(
    video: VideoItem,
    onProgress?: (message: string, percent?: number) => void,
  ): Promise<string> {
    if (isMobileRuntime()) throw new Error("B站视频缓存需要 yt-dlp，仅在桌面端可用");
    if (!video.bvid) throw new Error("缺少 BVID");
    const destDir = path.join(this.dataDir, "cache", "videos");
    const id = hashString(video.id);
    onProgress?.("正在用 yt-dlp 缓存视频…", 0);
    const ffmpeg = (await resolveFfmpeg(this.settings.ffmpegPath)) || "";
    const file = await downloadVideo(this.settings.ytdlpPath, {
      url: video.url || bilibiliVideoUrl(video.bvid, video.page || 1),
      destDir,
      id,
      cookiesBrowser: this.settings.cookiesBrowser || undefined,
      cookiesFile: this.settings.cookiesFile || undefined,
      ffmpegPath: ffmpeg || undefined,
      onProgress: (p) => onProgress?.(`正在缓存：${p.percent.toFixed(0)}%`, p.percent),
    });
    video.localPath = file;
    this.store.upsertVideo(video);
    onProgress?.("缓存完成", 100);
    return file;
  }

  get dataDir(): string {
    if (isMobileRuntime()) return "";
    const adapter = this.app.vault.adapter;
    const base =
      adapter instanceof FileSystemAdapter
        ? adapter.getBasePath()
        : (adapter as unknown as { basePath?: string }).basePath || process.cwd();
    return path.join(base, this.manifest.dir || this.manifest.id, "data");
  }

  async loadSidecarTranscript(video: VideoItem): Promise<TranscriptDoc | null> {
    if (isMobileRuntime()) return this.loadVaultSidecar(video);
    const local = this.localPathFor(video);
    if (!local) return null;
    const base = local.replace(/\.[^.\\/]+$/, "");
    for (const ext of [".srt", ".vtt", ".json"]) {
      const candidate = `${base}${ext}`;
      if (!fs.existsSync(candidate)) continue;
      try {
        const raw = await fs.promises.readFile(candidate, "utf8");
        let segments = ext === ".srt" ? parseSrt(raw) : ext === ".vtt" ? parseVtt(raw) : [];
        if (ext === ".json" && !segments.length) {
          try {
            segments = parseWhisperJson(JSON.parse(raw));
          } catch {
            segments = parseBilibiliSubtitle(raw);
          }
        }
        segments = normalizeSegments(segments);
        if (!segments.length) continue;
        return {
          videoId: video.id,
          source: "sidecar",
          model: path.basename(candidate),
          segments,
          createdAt: Date.now(),
        };
      } catch {
        // try next
      }
    }
    return null;
  }

  private async loadVaultSidecar(video: VideoItem): Promise<TranscriptDoc | null> {
    if (!video.path) return null;
    const base = video.path.replace(/\.[^./]+$/, "");
    for (const ext of [".srt", ".vtt", ".json"]) {
      const candidate = this.app.vault.getAbstractFileByPath(`${base}${ext}`);
      if (!(candidate instanceof TFile)) continue;
      try {
        const raw = await this.app.vault.read(candidate);
        let segments = ext === ".srt" ? parseSrt(raw) : ext === ".vtt" ? parseVtt(raw) : [];
        if (ext === ".json" && !segments.length) {
          try {
            segments = parseWhisperJson(JSON.parse(raw));
          } catch {
            segments = parseBilibiliSubtitle(raw);
          }
        }
        segments = normalizeSegments(segments);
        if (!segments.length) continue;
        return {
          videoId: video.id,
          source: "sidecar",
          model: candidate.name,
          segments,
          createdAt: Date.now(),
        };
      } catch {
        // try next
      }
    }
    return null;
  }

  async loadBilibiliTranscript(video: VideoItem): Promise<TranscriptDoc | null> {
    this.lastTranscriptError = "";
    if (!video.bvid) return null;
    try {
      let cookie = "";
      try {
        cookie = await loadBilibiliCookies(this.settings);
      } catch (err) {
        this.lastTranscriptError = (err as Error).message;
      }
      let cid = video.cid || 0;
      let aid = video.aid || 0;
      if (!cid || !aid) {
        const meta = await fetchBilibiliMeta({ bvid: video.bvid, page: video.page || 1 });
        const page = meta.pages.find((p) => p.page === (video.page || 1)) || meta.pages[0];
        cid = cid || page?.cid || 0;
        aid = aid || meta.aid || 0;
        if (cid || aid) {
          video.cid = cid;
          video.aid = aid;
          this.store.upsertVideo(video);
        }
      }
      const doc = await fetchBilibiliSubtitle(video.bvid, cid, cookie, aid);
      if (doc) {
        doc.videoId = video.id;
        this.lastTranscriptError = "";
      }
      return doc;
    } catch (err) {
      this.lastTranscriptError = (err as Error).message || "读取 B站字幕失败";
      return null;
    }
  }
}

function isVideoPath(filePath: string): boolean {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return VIDEO_EXTENSIONS.includes(ext);
}

function isDirectMediaUrl(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return /\.(mp4|webm|mov|m4v|ogv|mkv|avi)$/.test(pathname);
  } catch {
    return /\.(mp4|webm|mov|m4v|ogv|mkv|avi)(\?|#|$)/i.test(url);
  }
}
