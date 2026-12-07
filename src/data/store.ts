import { App, FileSystemAdapter } from "obsidian";
import { fs, isMobileRuntime, path } from "../node";
import type {
  Chapter,
  Clip,
  LibraryData,
  QaRecord,
  TranscriptDoc,
  VideoItem,
} from "../types";
import { hashString } from "../core/util";

interface StoreFile {
  version: number;
  library: LibraryData;
  clips: Clip[];
}

const LS_STORE = "vnp:store";
const LS_TRANSCRIPT = "vnp:tr:";
const LS_QA = "vnp:qa:";
const LS_CHAPTER = "vnp:ch:";

function readLocal<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Mobile storage can be full or unavailable; keep in-memory state.
  }
}

export class PluginStore {
  private baseDir = "";
  private storeFile = "";
  private transcriptsDir = "";
  private qaDir = "";
  private chaptersDir = "";
  private library: LibraryData = { version: 1, videos: [], groups: [] };
  private clips: Clip[] = [];
  private transcripts = new Map<string, TranscriptDoc>();
  private qa = new Map<string, QaRecord[]>();
  private chapters = new Map<string, Chapter[]>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;

  constructor(private app: App, pluginDir: string) {
    if (isMobileRuntime()) return;
    let base = "";
    const adapter = app.vault.adapter;
    if (adapter instanceof FileSystemAdapter) {
      base = adapter.getBasePath();
    } else {
      base = (adapter as unknown as { basePath?: string }).basePath || process.cwd();
    }
    this.baseDir = path.join(base, pluginDir, "data");
    this.storeFile = path.join(this.baseDir, "store.json");
    this.transcriptsDir = path.join(this.baseDir, "transcripts");
    this.qaDir = path.join(this.baseDir, "qa");
    this.chaptersDir = path.join(this.baseDir, "chapters");
  }

  get dataDir(): string {
    return this.baseDir;
  }

  async init(): Promise<void> {
    if (isMobileRuntime()) {
      const parsed = readLocal<Partial<StoreFile>>(LS_STORE);
      if (parsed?.library && Array.isArray(parsed.library.videos)) {
        this.library = {
          version: 1,
          videos: parsed.library.videos,
          groups: Array.isArray(parsed.library.groups) ? parsed.library.groups : [],
        };
      }
      if (Array.isArray(parsed?.clips)) this.clips = parsed.clips;
      return;
    }
    await fs.promises.mkdir(this.baseDir, { recursive: true });
    await fs.promises.mkdir(this.transcriptsDir, { recursive: true });
    await fs.promises.mkdir(this.qaDir, { recursive: true });
    await fs.promises.mkdir(this.chaptersDir, { recursive: true });
    try {
      const raw = await fs.promises.readFile(this.storeFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoreFile>;
      if (parsed.library && Array.isArray(parsed.library.videos)) {
        this.library = {
          version: 1,
          videos: parsed.library.videos,
          groups: Array.isArray(parsed.library.groups) ? parsed.library.groups : [],
        };
      }
      if (Array.isArray(parsed.clips)) this.clips = parsed.clips;
    } catch {
      // First run.
    }
  }

  // ---------- library ----------

  getLibrary(): LibraryData {
    return this.library;
  }

  getVideo(id: string): VideoItem | undefined {
    return this.library.videos.find((v) => v.id === id);
  }

  upsertVideo(video: VideoItem): VideoItem {
    const idx = this.library.videos.findIndex((v) => v.id === video.id);
    if (idx >= 0) {
      this.library.videos[idx] = { ...this.library.videos[idx], ...video };
    } else {
      this.library.videos.push(video);
    }
    this.ensureGroup(video.group);
    this.scheduleSave();
    return idx >= 0 ? this.library.videos[idx] : video;
  }

  upsertVideos(videos: VideoItem[]): void {
    for (const video of videos) {
      const idx = this.library.videos.findIndex((v) => v.id === video.id);
      if (idx >= 0) this.library.videos[idx] = { ...this.library.videos[idx], ...video };
      else this.library.videos.push(video);
      this.ensureGroup(video.group);
    }
    this.scheduleSave();
  }

  removeVideo(id: string): void {
    this.library.videos = this.library.videos.filter((v) => v.id !== id);
    this.scheduleSave();
  }

  setLastPlayed(id: string, time: number, duration?: number): void {
    const video = this.getVideo(id);
    if (!video) return;
    video.lastPlayed = Date.now();
    video.lastTime = time;
    if (duration && Number.isFinite(duration)) video.duration = duration;
    this.scheduleSave();
  }

  ensureGroup(group: string): void {
    if (group && !this.library.groups.includes(group)) {
      this.library.groups.push(group);
      this.scheduleSave();
    }
  }

  groups(): string[] {
    return Array.from(this.library.groups);
  }

  // ---------- clips ----------

  getClips(videoId?: string): Clip[] {
    const list = videoId ? this.clips.filter((c) => c.videoId === videoId) : this.clips;
    return [...list].sort((a, b) => b.createdAt - a.createdAt);
  }

  getClip(id: string): Clip | undefined {
    return this.clips.find((c) => c.id === id);
  }

  addClip(clip: Clip): void {
    this.clips.push(clip);
    this.scheduleSave();
  }

  updateClip(clip: Clip): void {
    const idx = this.clips.findIndex((c) => c.id === clip.id);
    if (idx >= 0) this.clips[idx] = clip;
    this.scheduleSave();
  }

  removeClip(id: string): void {
    this.clips = this.clips.filter((c) => c.id !== id);
    this.scheduleSave();
  }

  // ---------- transcripts ----------

  private transcriptPath(videoId: string): string {
    return path.join(this.transcriptsDir, `${hashString(videoId)}.json`);
  }

  async getTranscript(videoId: string): Promise<TranscriptDoc | null> {
    const cached = this.transcripts.get(videoId);
    if (cached) return cached;
    try {
      const doc = isMobileRuntime()
        ? readLocal<TranscriptDoc>(LS_TRANSCRIPT + hashString(videoId))
        : (JSON.parse(
            await fs.promises.readFile(this.transcriptPath(videoId), "utf8"),
          ) as TranscriptDoc);
      if (doc && Array.isArray(doc.segments)) {
        this.transcripts.set(videoId, doc);
        return doc;
      }
    } catch {
      // no transcript yet
    }
    return null;
  }

  async saveTranscript(doc: TranscriptDoc): Promise<void> {
    this.transcripts.set(doc.videoId, doc);
    if (isMobileRuntime()) {
      writeLocal(LS_TRANSCRIPT + hashString(doc.videoId), doc);
      return;
    }
    const file = this.transcriptPath(doc.videoId);
    const tmp = `${file}.tmp`;
    await fs.promises.mkdir(this.transcriptsDir, { recursive: true });
    await fs.promises.writeFile(tmp, JSON.stringify(doc), "utf8");
    await fs.promises.rename(tmp, file);
  }

  async deleteTranscript(videoId: string): Promise<void> {
    this.transcripts.delete(videoId);
    if (isMobileRuntime()) {
      try {
        localStorage.removeItem(LS_TRANSCRIPT + hashString(videoId));
      } catch {
        // ignore
      }
      return;
    }
    try {
      await fs.promises.unlink(this.transcriptPath(videoId));
    } catch {
      // ignore
    }
  }

  // ---------- QA history ----------

  private qaPath(videoId: string): string {
    return path.join(this.qaDir, `${hashString(videoId)}.json`);
  }

  async getQa(videoId: string): Promise<QaRecord[]> {
    const cached = this.qa.get(videoId);
    if (cached) return cached;
    try {
      const arr = isMobileRuntime()
        ? readLocal<QaRecord[]>(LS_QA + hashString(videoId))
        : (JSON.parse(await fs.promises.readFile(this.qaPath(videoId), "utf8")) as QaRecord[]);
      if (Array.isArray(arr)) {
        this.qa.set(videoId, arr);
        return arr;
      }
    } catch {
      // none
    }
    return [];
  }

  async addQa(record: QaRecord): Promise<void> {
    const list = await this.getQa(record.videoId);
    list.unshift(record);
    if (list.length > 60) list.length = 60;
    this.qa.set(record.videoId, list);
    await this.writeQa(record.videoId, list);
  }

  async removeQa(videoId: string, id: string): Promise<void> {
    const list = (await this.getQa(videoId)).filter((r) => r.id !== id);
    this.qa.set(videoId, list);
    await this.writeQa(videoId, list);
  }

  private async writeQa(videoId: string, list: QaRecord[]): Promise<void> {
    if (isMobileRuntime()) {
      writeLocal(LS_QA + hashString(videoId), list);
      return;
    }
    const file = this.qaPath(videoId);
    const tmp = `${file}.tmp`;
    await fs.promises.mkdir(this.qaDir, { recursive: true });
    await fs.promises.writeFile(tmp, JSON.stringify(list), "utf8");
    await fs.promises.rename(tmp, file);
  }

  // ---------- chapters ----------

  private chaptersPath(videoId: string): string {
    return path.join(this.chaptersDir, `${hashString(videoId)}.json`);
  }

  async getChapters(videoId: string): Promise<Chapter[]> {
    const cached = this.chapters.get(videoId);
    if (cached) return cached;
    try {
      const arr = isMobileRuntime()
        ? readLocal<Chapter[]>(LS_CHAPTER + hashString(videoId))
        : (JSON.parse(
            await fs.promises.readFile(this.chaptersPath(videoId), "utf8"),
          ) as Chapter[]);
      if (Array.isArray(arr)) {
        this.chapters.set(videoId, arr);
        return arr;
      }
    } catch {
      // none
    }
    return [];
  }

  async saveChapters(videoId: string, chapters: Chapter[]): Promise<void> {
    this.chapters.set(videoId, chapters);
    if (isMobileRuntime()) {
      writeLocal(LS_CHAPTER + hashString(videoId), chapters);
      return;
    }
    const file = this.chaptersPath(videoId);
    const tmp = `${file}.tmp`;
    await fs.promises.mkdir(this.chaptersDir, { recursive: true });
    await fs.promises.writeFile(tmp, JSON.stringify(chapters), "utf8");
    await fs.promises.rename(tmp, file);
  }

  // ---------- persistence ----------

  private scheduleSave(): void {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, 500);
  }

  async flush(): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    const payload: StoreFile = {
      version: 1,
      library: this.library,
      clips: this.clips,
    };
    if (isMobileRuntime()) {
      writeLocal(LS_STORE, payload);
      return;
    }
    await fs.promises.mkdir(this.baseDir, { recursive: true });
    const tmp = `${this.storeFile}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(payload), "utf8");
    await fs.promises.rename(tmp, this.storeFile);
  }

  async destroy(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.flush();
  }
}
