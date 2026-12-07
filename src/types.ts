export type SourceKind = "vault" | "local" | "bilibili" | "url";

export interface VideoItem {
  id: string;
  title: string;
  subtitle?: string;
  source: SourceKind;
  /** Vault-relative path for source === "vault" */
  path?: string;
  /** Absolute local path for source === "local" */
  filePath?: string;
  /** Original page URL */
  url?: string;
  /** Remote thumbnail (Bilibili cover etc.) */
  cover?: string;
  bvid?: string;
  aid?: number;
  cid?: number;
  page?: number;
  duration?: number;
  group: string;
  addedAt: number;
  /** Cached local file (e.g. yt-dlp output) */
  localPath?: string;
  tags?: string[];
  lastPlayed?: number;
  lastTime?: number;
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export type TranscriptSource =
  | "bilibili"
  | "sidecar"
  | "asr"
  | "whisper"
  | "manual";

export interface TranscriptDoc {
  videoId: string;
  source: TranscriptSource;
  language?: string;
  model?: string;
  segments: TranscriptSegment[];
  createdAt: number;
}

export interface Chapter {
  time: number;
  title: string;
  summary?: string;
}

export interface SummaryDoc {
  summary: string;
  chapters: Chapter[];
  notes?: string;
  createdAt: number;
}

export interface Clip {
  id: string;
  videoId: string;
  /** seconds */
  time: number;
  title: string;
  note: string;
  tags: string[];
  imagePath?: string;
  ocrText?: string;
  createdAt: number;
}

export interface QaRecord {
  id: string;
  videoId: string;
  time: number;
  question: string;
  answer: string;
  imagePath?: string;
  /** vision model's raw description */
  visionText?: string;
  visionModel?: string;
  chatModel?: string;
  createdAt: number;
}

export interface LibraryData {
  version: number;
  videos: VideoItem[];
  groups: string[];
}

export interface StoreData {
  version: number;
  library: LibraryData;
}

export interface BilibiliPage {
  cid: number;
  page: number;
  part: string;
  duration: number;
}

export interface BilibiliEpisode {
  bvid: string;
  cid: number;
  page: number;
  title: string;
  duration: number;
  cover?: string;
  section?: string;
}

export interface BilibiliSeason {
  id: number;
  title: string;
  episodes: BilibiliEpisode[];
}

export interface BilibiliMeta {
  bvid: string;
  aid: number;
  title: string;
  desc: string;
  owner: string;
  cover?: string;
  pages: BilibiliPage[];
  duration: number;
  season?: BilibiliSeason;
}
