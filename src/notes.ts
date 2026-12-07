import { App, MarkdownView, TFile, normalizePath } from "obsidian";
import type { Clip, QaRecord, TranscriptSegment, VideoItem } from "./types";
import type { VideoNoteSettings } from "./settings";
import { formatTime, sanitizeFilename } from "./core/util";

function posixDirname(filePath: string): string {
  const index = filePath.lastIndexOf("/");
  return index <= 0 ? "." : filePath.slice(0, index);
}

function posixBasename(filePath: string): string {
  const index = filePath.lastIndexOf("/");
  return index < 0 ? filePath : filePath.slice(index + 1);
}

export interface SavedImage {
  path: string;
  link: string;
}

export class NoteService {
  constructor(
    private app: App,
    private getSettings: () => VideoNoteSettings,
  ) {}

  notePath(video: VideoItem): string {
    const folder = this.getSettings().noteFolder.replace(/^\/+|\/+$/g, "") || "视频笔记";
    return normalizePath(`${folder}/${sanitizeFilename(video.title)}.md`);
  }

  async noteFor(video: VideoItem): Promise<TFile> {
    const filePath = this.notePath(video);
    const existing = this.app.vault.getAbstractFileByPath(filePath);
    if (existing instanceof TFile) return existing;

    const folder = posixDirname(filePath);
    await this.ensureFolder(folder === "." ? "" : folder);
    const sourceLine = this.sourceLabel(video);
    const body = [
      "---",
      `title: "${video.title.replace(/"/g, '\\"')}"`,
      `source: "${sourceLine.replace(/"/g, '\\"')}"`,
      "type: video-note",
      "tags:",
      "  - 视频笔记",
      `created: ${new Date().toISOString()}`,
      "---",
      "",
      `# ${video.title}`,
      "",
      `> [!info] 来源`,
      `> ${sourceLine}`,
      video.url ? `> ${video.url}` : "> ",
      "",
      "## 笔记",
      "",
    ].join("\n");
    return this.app.vault.create(filePath, body);
  }

  /** Insert at the cursor of the active Markdown note, else append to the video note. */
  async insert(text: string, video: VideoItem | null, preferCursor = true): Promise<void> {
    const trimmed = text.replace(/\s+$/, "");
    if (!trimmed) return;
    if (preferCursor) {
      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (view?.editor) {
        const cursor = view.editor.getCursor();
        const line = view.editor.getLine(cursor.line);
        const prefix = line.trim().length ? "\n" : "";
        view.editor.replaceSelection(`${prefix}${trimmed}\n`);
        return;
      }
    }
    if (!video) return;
    const file = await this.noteFor(video);
    await this.app.vault.append(file, `\n${trimmed}\n`);
  }

  async openNote(video: VideoItem): Promise<void> {
    const file = await this.noteFor(video);
    await this.app.workspace.getLeaf(true).openFile(file);
  }

  async savePng(dataUrl: string, video: VideoItem, time: number, label?: string): Promise<SavedImage> {
    const folder = (this.getSettings().screenshotFolder || "视频笔记/截图").replace(/^\/+|\/+$/g, "");
    await this.ensureFolder(folder);
    const stamp = formatTime(time).replace(/:/g, "-");
    const base = sanitizeFilename(`截图 ${stamp}${label ? ` ${label}` : ""}`, "截图");
    let filePath = normalizePath(`${folder}/${base}.png`);
    let counter = 2;
    while (this.app.vault.getAbstractFileByPath(filePath)) {
      filePath = normalizePath(`${folder}/${base}-${counter}.png`);
      counter++;
    }
    const base64 = dataUrl.replace(/^data:image\/[a-z+]+;base64,/i, "");
    const buffer = Buffer.from(base64, "base64");
    const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    await this.app.vault.createBinary(filePath, arrayBuffer as ArrayBuffer);
    return { path: filePath, link: `![[${filePath}]]` };
  }

  timestampLink(video: VideoItem, time: number, label?: string, end?: number): string {
    let uri = `obsidian://video-note?video=${encodeURIComponent(video.id)}&t=${Math.max(0, Math.round(time * 10) / 10)}`;
    if (end && end > time) uri += `&end=${Math.round(end * 10) / 10}`;
    const text = (label || `▶ ${formatTime(time)}`).replace(/\]/g, "\\]");
    return `[${text}](${uri})`;
  }

  segmentLink(video: VideoItem, segment: TranscriptSegment): string {
    const label = `${formatTime(segment.start)}-${formatTime(segment.end)}`;
    return this.timestampLink(video, segment.start, label, segment.end);
  }

  screenshotMarkdown(image: SavedImage, video: VideoItem, time: number, title?: string): string {
    return `${image.link}\n> ${this.timestampLink(video, time, `▶ ${formatTime(time)}`)}${title ? ` · ${title}` : ""}`;
  }

  clipMarkdown(clip: Clip, video: VideoItem): string {
    const tags = clip.tags.length ? ` ${clip.tags.map((t) => (t.startsWith("#") ? t : `#${t}`)).join(" ")}` : "";
    const lines = [
      `### ${clip.title}`,
      `> ${this.timestampLink(video, clip.time)} · ${this.sourceLabel(video)}${tags}`,
    ];
    if (clip.imagePath) lines.push(`![[${clip.imagePath}]]`);
    if (clip.note.trim()) lines.push("", clip.note.trim());
    if (clip.ocrText?.trim()) {
      lines.push("", "**OCR**", "", clip.ocrText.trim());
    }
    return lines.join("\n");
  }

  qaMarkdown(record: QaRecord, video: VideoItem): string {
    const chain = [record.visionModel, record.chatModel].filter(Boolean).join(" → ");
    const lines = [
      `### ${record.question || "识屏问答"}`,
      `> ${this.timestampLink(video, record.time)}${chain ? ` · ${chain}` : ""}`,
    ];
    if (record.imagePath) lines.push(`![[${record.imagePath}]]`);
    lines.push("", record.answer.trim());
    return lines.join("\n");
  }

  sourceLabel(video: VideoItem): string {
    switch (video.source) {
      case "bilibili":
        return `B站${video.subtitle ? ` · ${video.subtitle}` : ""}`;
      case "vault":
        return `库内视频${video.path ? ` · ${video.path}` : ""}`;
      case "local":
        return `本地文件${video.filePath ? ` · ${posixBasename(video.filePath)}` : ""}`;
      default:
        return "网络视频";
    }
  }

  async ensureFolder(folder: string): Promise<void> {
    if (!folder || folder === "." || folder === "/") return;
    const normalized = normalizePath(folder);
    if (this.app.vault.getAbstractFileByPath(normalized)) return;
    const parent = posixDirname(normalized);
    if (parent && parent !== "." && parent !== normalized) {
      await this.ensureFolder(parent);
    }
    try {
      await this.app.vault.createFolder(normalized);
    } catch (err) {
      if (!/exists/i.test((err as Error).message)) throw err;
    }
  }
}
