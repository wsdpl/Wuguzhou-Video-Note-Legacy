export const VIDEO_EXTENSIONS = [
  "mp4",
  "webm",
  "mov",
  "m4v",
  "mkv",
  "ogv",
  "avi",
];

export const AUDIO_EXTENSIONS = ["mp3", "wav", "m4a", "aac", "flac", "ogg"];

export type AsrProvider = "siliconflow" | "openai" | "groq" | "local-whisper";
export type OcrProvider = "vision" | "baidu" | "custom";

export interface VideoNoteSettings {
  // files
  noteFolder: string;
  screenshotFolder: string;
  // player
  defaultSpeed: number;
  subtitleFontSize: number;
  resumePlayback: boolean;
  // transcript
  asrProvider: AsrProvider;
  asrBaseUrl: string;
  asrApiKey: string;
  asrModel: string;
  asrLanguage: string;
  asrHotwords: string;
  chunkSeconds: number;
  ffmpegPath: string;
  whisperPath: string;
  whisperModel: string;
  autoLoadSidecar: boolean;
  autoTranscribe: boolean;
  // ai
  aiBaseUrl: string;
  aiApiKey: string;
  chatModel: string;
  visionBaseUrl: string;
  visionApiKey: string;
  visionModel: string;
  temperature: number;
  maxTokens: number;
  // ocr
  ocrProvider: OcrProvider;
  ocrAuto: boolean;
  ocrApiUrl: string;
  ocrApiKey: string;
  ocrSecretKey: string;
  ocrAccessToken: string;
  ocrModel: string;
  ocrLanguage: string;
  ocrParagraph: boolean;
  // sources
  ytdlpPath: string;
  cookiesBrowser: string;
  cookiesFile: string;
  biliCookie: string;
  externalFolders: string[];
  // ui
  accentColor: string;
  showLibraryByDefault: boolean;
  // updates
  updateRepo: string;
  autoCheckUpdates: boolean;
  lastUpdateCheck: number;
  // internal
  schemaVersion: number;
}

export const DEFAULT_SETTINGS: VideoNoteSettings = {
  noteFolder: "视频笔记",
  screenshotFolder: "视频笔记/截图",
  defaultSpeed: 1,
  subtitleFontSize: 17,
  resumePlayback: true,
  asrProvider: "siliconflow",
  asrBaseUrl: "https://api.siliconflow.cn/v1",
  asrApiKey: "",
  asrModel: "FunAudioLLM/SenseVoiceSmall",
  asrLanguage: "zh",
  asrHotwords: "",
  chunkSeconds: 45,
  ffmpegPath: "",
  whisperPath: "",
  whisperModel: "",
  autoLoadSidecar: true,
  autoTranscribe: false,
  aiBaseUrl: "https://api.siliconflow.cn/v1",
  aiApiKey: "",
  chatModel: "deepseek-ai/DeepSeek-V3",
  visionBaseUrl: "",
  visionApiKey: "",
  visionModel: "Qwen/Qwen2.5-VL-72B-Instruct",
  temperature: 0.4,
  maxTokens: 8192,
  ocrProvider: "vision",
  ocrAuto: false,
  ocrApiUrl: "https://aip.baidubce.com/rest/2.0/ocr/v1/pp_ocrv5",
  ocrApiKey: "",
  ocrSecretKey: "",
  ocrAccessToken: "",
  ocrModel: "",
  ocrLanguage: "CHN_ENG",
  ocrParagraph: true,
  ytdlpPath: "",
  cookiesBrowser: "",
  cookiesFile: "",
  biliCookie: "",
  externalFolders: [],
  accentColor: "#8b7cff",
  showLibraryByDefault: true,
  updateRepo: "wsdpl/wuguzhou-video-note",
  autoCheckUpdates: true,
  lastUpdateCheck: 0,
  schemaVersion: 1,
};

export const AI_PRESETS = [
  {
    label: "硅基流动（推荐，可用免费 ASR）",
    baseUrl: "https://api.siliconflow.cn/v1",
    chat: "deepseek-ai/DeepSeek-V3",
    vision: "Qwen/Qwen2.5-VL-72B-Instruct",
    visionBaseUrl: "",
  },
  {
    label: "DeepSeek 官方（v4.1 问答 + flash 多模态识图/OCR）",
    baseUrl: "https://api.deepseek.com/v1",
    chat: "deepseek-v4.1",
    vision: "deepseek-flash",
    visionBaseUrl: "https://api.deepseek.com/v1",
  },
  {
    label: "OpenAI 兼容（自定义）",
    baseUrl: "",
    chat: "",
    vision: "",
    visionBaseUrl: "",
  },
];

export function mergeSettings(raw: Partial<VideoNoteSettings> | null | undefined): VideoNoteSettings {
  const out: VideoNoteSettings = { ...DEFAULT_SETTINGS };
  if (!raw) return out;
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof VideoNoteSettings>) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(DEFAULT_SETTINGS[key])) {
      if (Array.isArray(value)) out[key] = value as never;
      continue;
    }
    if (typeof DEFAULT_SETTINGS[key] === typeof value) {
      out[key] = value as never;
    }
  }
  return out;
}
