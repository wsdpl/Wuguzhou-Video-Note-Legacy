import type { Dirent } from "fs";
import { App, Modal, Notice, SuggestModal, TFile } from "obsidian";
import { fs, isMobileRuntime, path } from "../node";
import type { BilibiliSeason, VideoItem } from "../types";
import { VIDEO_EXTENSIONS, type VideoNoteSettings } from "../settings";
import { hashString, isProbablyUrl, sanitizeFilename } from "../core/util";
import { fetchBilibiliMeta, parseBilibiliInput, bilibiliVideoUrl } from "../sources/bilibili";
import { BiliFavModal } from "./bili-fav-modal";

export interface AddVideoResult {
  videos: VideoItem[];
  play: boolean;
}

interface DraftBilibili {
  kind: "bilibili";
  bvid: string;
  title: string;
  owner: string;
  cover?: string;
  pages: Array<{ cid: number; page: number; part: string; duration: number }>;
  season?: BilibiliSeason;
}

interface DraftLocal {
  kind: "local-file" | "local-folder" | "vault";
  filePath?: string;
  vaultPath?: string;
  name: string;
  count: number;
  files: string[];
}

interface DraftUrl {
  kind: "url";
  url: string;
  name: string;
}

export class AddVideoModal extends Modal {
  private input!: HTMLInputElement;
  private previewEl!: HTMLElement;
  private groupInput!: HTMLInputElement;
  private addBtn!: HTMLButtonElement;
  private addPlayBtn!: HTMLButtonElement;
  private draft: DraftBilibili | DraftLocal | DraftUrl | null = null;
  private selectedPages = new Set<number>();
  private selectedSeason = new Set<string>();
  private detectTimer: ReturnType<typeof setTimeout> | null = null;
  private detectSeq = 0;
  private loading = false;

  constructor(
    app: App,
    private settings: VideoNoteSettings,
    private groups: string[],
    private onAdd: (result: AddVideoResult) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("vnp-add-modal");
    contentEl.createEl("h2", { text: "添加视频" });
    contentEl.createEl("p", {
      cls: "vnp-muted",
      text: "粘贴链接、分享口令或路径（B站 / 抖音 / AList / 直链 / 本地视频与文件夹）",
    });

    this.input = contentEl.createEl("input", {
      cls: "vnp-add-input",
      attr: {
        type: "text",
        placeholder: "例：https://www.bilibili.com/video/BV...、抖音分享链接、AList 直链，或 D:\\Videos\\课程",
      },
    });
    this.input.addEventListener("input", () => this.scheduleDetect());
    this.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") void this.submit(true);
    });

    const quick = contentEl.createDiv({ cls: "vnp-quick-grid" });
    if (!isMobileRuntime()) {
      this.quickCard(quick, "🎬", "电脑文件", "选择本地视频", () => this.pickFile());
      this.quickCard(quick, "📁", "本地文件夹", "整个文件夹生成列表", () => this.pickFolder());
    }
    this.quickCard(quick, "🗂", "库内视频", "Vault 内的视频", () => this.pickVaultVideo());
    this.quickCard(
      quick,
      "⭐",
      "B站收藏夹",
      isMobileRuntime() ? "粘贴 Cookie 后导入" : "选择我的收藏夹导入",
      () => {
        const group = this.groupInput?.value.trim() || "视频收藏";
        new BiliFavModal(this.app, this.settings, group, (videos, play) => {
          this.close();
          this.onAdd({ videos, play });
        }).open();
      },
    );
    this.quickCard(quick, "☁️", "网页 / 抖音", "AList、抖音、直链", () => {
      this.input.value = "";
      this.input.placeholder = "粘贴抖音分享链接、AList 直链或任意网页视频地址";
      this.input.focus();
    });

    this.previewEl = contentEl.createDiv({ cls: "vnp-add-preview" });
    this.previewEl.createDiv({ cls: "vnp-muted", text: "识别结果会显示在这里" });

    const groupRow = contentEl.createDiv({ cls: "vnp-group-row" });
    groupRow.createSpan({ cls: "vnp-muted", text: "视频夹：" });
    this.groupInput = groupRow.createEl("input", {
      cls: "vnp-group-input",
      attr: { type: "text", list: "vnp-group-list", placeholder: "视频夹名称（可新建）" },
    });
    this.groupInput.value = this.groups[0] || "视频收藏";
    const datalist = groupRow.createEl("datalist", { attr: { id: "vnp-group-list" } });
    for (const group of this.groups) datalist.createEl("option", { attr: { value: group } });

    const actions = contentEl.createDiv({ cls: "vnp-modal-actions" });
    const cancel = actions.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());
    this.addBtn = actions.createEl("button", { text: "仅添加" });
    this.addBtn.addEventListener("click", () => void this.submit(false));
    this.addPlayBtn = actions.createEl("button", { cls: "mod-cta", text: "添加并播放" });
    this.addPlayBtn.addEventListener("click", () => void this.submit(true));

    window.setTimeout(() => this.input.focus(), 50);
  }

  onClose(): void {
    this.contentEl.empty();
    if (this.detectTimer) clearTimeout(this.detectTimer);
  }

  private quickCard(
    parent: HTMLElement,
    icon: string,
    title: string,
    subtitle: string,
    onClick: () => void,
  ): void {
    const card = parent.createDiv({ cls: "vnp-quick-card" });
    card.createSpan({ cls: "vnp-quick-icon", text: icon });
    card.createDiv({ cls: "vnp-quick-title", text: title });
    card.createDiv({ cls: "vnp-quick-sub", text: subtitle });
    card.addEventListener("click", onClick);
  }

  private scheduleDetect(): void {
    if (this.detectTimer) clearTimeout(this.detectTimer);
    this.detectTimer = setTimeout(() => void this.detect(), 450);
  }

  private async detect(): Promise<void> {
    const raw = this.input.value.trim().replace(/^["']|["']$/g, "");
    this.draft = null;
    this.selectedPages.clear();
    this.selectedSeason.clear();
    if (!raw) {
      this.renderPreviewPlaceholder("识别结果会显示在这里");
      return;
    }
    this.renderPreviewPlaceholder("正在识别…");
    const seq = ++this.detectSeq;

    const bili = parseBilibiliInput(raw);
    if (bili) {
      try {
        const meta = await fetchBilibiliMeta(bili);
        if (seq !== this.detectSeq) return;
        this.draft = {
          kind: "bilibili",
          bvid: meta.bvid,
          title: meta.title,
          owner: meta.owner,
          cover: meta.cover,
          pages: meta.pages,
          season: meta.season,
        };
        if (meta.season?.episodes.length) {
          for (const ep of meta.season.episodes) {
            this.selectedSeason.add(`${ep.bvid}:${ep.page}`);
          }
        } else {
          const requested = meta.pages.find((p) => p.page === bili.page) || meta.pages[0];
          this.selectedPages.add(requested.page);
        }
        this.renderBilibili();
      } catch (err) {
        if (seq !== this.detectSeq) return;
        this.renderPreviewPlaceholder(`B站识别失败：${(err as Error).message}`);
      }
      return;
    }

    const vaultFile = this.app.vault.getAbstractFileByPath(raw.replace(/^\/+/, ""));
    if (vaultFile instanceof TFile && isVideo(raw)) {
      this.draft = {
        kind: "vault",
        vaultPath: vaultFile.path,
        name: vaultFile.basename,
        count: 1,
        files: [vaultFile.path],
      };
      this.renderSimple();
      return;
    }

    if (isMobileRuntime() && (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith("\\\\") || raw.startsWith("/"))) {
      this.renderPreviewPlaceholder("移动端不支持本地绝对路径；请把视频放进 vault，或用「库内视频」添加");
      return;
    }

    if (!isMobileRuntime() && (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith("\\\\") || raw.startsWith("/"))) {
      try {
        const stat = await fs.promises.stat(raw);
        if (stat.isDirectory()) {
          const files = await scanFolder(raw);
          this.draft = {
            kind: "local-folder",
            filePath: raw,
            name: path.basename(raw),
            count: files.length,
            files,
          };
          this.renderSimple();
        } else if (stat.isFile() && isVideo(raw)) {
          this.draft = {
            kind: "local-file",
            filePath: raw,
            name: path.basename(raw, path.extname(raw)),
            count: 1,
            files: [raw],
          };
          this.renderSimple();
        } else {
          this.renderPreviewPlaceholder("这个路径不是视频文件，也不是文件夹");
        }
      } catch {
        this.renderPreviewPlaceholder("找不到这个本地路径（可以点下方「电脑文件」选择）");
      }
      return;
    }

    if (isProbablyUrl(raw)) {
      this.draft = {
        kind: "url",
        url: raw,
        name: urlTitle(raw),
      };
      this.renderUrl();
      return;
    }

    this.renderPreviewPlaceholder("暂时只认识 B站/抖音链接、普通网页/AList 直链、本地绝对路径和库内路径");
  }

  private renderPreviewPlaceholder(text: string): void {
    this.previewEl.empty();
    this.previewEl.createDiv({ cls: "vnp-muted", text });
    this.updateButtons();
  }

  private renderBilibili(): void {
    const draft = this.draft as DraftBilibili;
    this.previewEl.empty();
    const row = this.previewEl.createDiv({ cls: "vnp-bili-row" });
    if (draft.cover) {
      const img = row.createEl("img", { cls: "vnp-bili-cover", attr: { src: draft.cover, referrerpolicy: "no-referrer" } });
      img.addEventListener("error", () => img.remove());
    }
    const info = row.createDiv({ cls: "vnp-bili-info" });
    info.createDiv({ cls: "vnp-bili-title", text: draft.title });
    const kindText = draft.season
      ? `合集《${draft.season.title}》· ${draft.season.episodes.length} 集`
      : draft.pages.length > 1
        ? `分 P · ${draft.pages.length} 集`
        : "单集";
    info.createDiv({
      cls: "vnp-muted",
      text: `${draft.owner || "B站"} · ${kindText} · 1080P 优先`,
    });
    const badge = info.createSpan({ cls: "vnp-bili-badge", text: draft.season ? "B站合集" : "B站视频" });
    badge.title = "将优先用 yt-dlp 缓存为本地视频，以便截帧与识屏；未安装时使用嵌入播放";

    if (draft.season?.episodes.length) {
      const season = draft.season;
      const head = this.previewEl.createDiv({ cls: "vnp-page-head" });
      head.createSpan({ text: `选集（已选 ${this.selectedSeason.size}/${season.episodes.length}）` });
      const all = head.createEl("button", { cls: "vnp-link-btn", text: "全选" });
      all.addEventListener("click", () => {
        for (const ep of season.episodes) this.selectedSeason.add(`${ep.bvid}:${ep.page}`);
        this.renderBilibili();
      });
      const none = head.createEl("button", { cls: "vnp-link-btn", text: "清空" });
      none.addEventListener("click", () => {
        this.selectedSeason.clear();
        this.renderBilibili();
      });
      const list = this.previewEl.createDiv({ cls: "vnp-page-list" });
      for (const ep of season.episodes) {
        const key = `${ep.bvid}:${ep.page}`;
        const item = list.createEl("label", { cls: "vnp-page-item" });
        const checkbox = item.createEl("input", { attr: { type: "checkbox" } });
        checkbox.checked = this.selectedSeason.has(key);
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) this.selectedSeason.add(key);
          else this.selectedSeason.delete(key);
          this.updateButtons();
        });
        item.createSpan({ cls: "vnp-page-title", text: ep.title });
        item.createSpan({ cls: "vnp-page-dur", text: formatDuration(ep.duration) });
      }
    } else if (draft.pages.length > 1) {
      const head = this.previewEl.createDiv({ cls: "vnp-page-head" });
      head.createSpan({ text: `分 P（已选 ${this.selectedPages.size}/${draft.pages.length}）` });
      const all = head.createEl("button", { cls: "vnp-link-btn", text: "全选" });
      all.addEventListener("click", () => {
        draft.pages.forEach((p) => this.selectedPages.add(p.page));
        this.renderBilibili();
      });
      const none = head.createEl("button", { cls: "vnp-link-btn", text: "清空" });
      none.addEventListener("click", () => {
        this.selectedPages.clear();
        this.renderBilibili();
      });
      const list = this.previewEl.createDiv({ cls: "vnp-page-list" });
      for (const page of draft.pages) {
        const item = list.createEl("label", { cls: "vnp-page-item" });
        const checkbox = item.createEl("input", { attr: { type: "checkbox" } });
        checkbox.checked = this.selectedPages.has(page.page);
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) this.selectedPages.add(page.page);
          else this.selectedPages.delete(page.page);
          this.updateButtons();
        });
        item.createSpan({ cls: "vnp-page-title", text: `P${page.page} ${page.part}` });
        item.createSpan({ cls: "vnp-page-dur", text: formatDuration(page.duration) });
      }
    }
    this.updateButtons();
  }

  private renderUrl(): void {
    const draft = this.draft as DraftUrl;
    this.previewEl.empty();
    const card = this.previewEl.createDiv({ cls: "vnp-simple-card" });
    card.createDiv({ cls: "vnp-simple-title", text: draft.name });
    card.createDiv({
      cls: "vnp-muted",
      text: "网页 / 直链 · 有 yt-dlp 时优先缓存为本地视频，缓存失败则嵌入播放",
    });
    const urlLine = card.createDiv({ cls: "vnp-muted vnp-url-line", text: draft.url });
    urlLine.title = draft.url;
    this.updateButtons();
  }

  private renderSimple(): void {
    const draft = this.draft as DraftLocal;
    this.previewEl.empty();
    const card = this.previewEl.createDiv({ cls: "vnp-simple-card" });
    card.createDiv({ cls: "vnp-simple-title", text: draft.name });
    card.createDiv({
      cls: "vnp-muted",
      text:
        draft.kind === "local-folder"
          ? `本地文件夹 · 发现 ${draft.count} 个视频，将按文件名排序生成列表`
          : draft.kind === "vault"
            ? `库内视频 · ${draft.vaultPath}`
            : `本地文件 · ${draft.filePath}`,
    });
    if (draft.kind === "local-folder" && draft.count > 80) {
      card.createDiv({ cls: "vnp-warn", text: "视频较多，仅添加前 80 个" });
    }
    this.updateButtons();
  }

  private updateButtons(): void {
    const biliCount =
      this.draft?.kind === "bilibili"
        ? this.draft.season?.episodes.length
          ? this.selectedSeason.size
          : this.selectedPages.size
        : 0;
    const hasDraft =
      this.draft != null && (this.draft.kind !== "bilibili" || biliCount > 0);
    const disabled = !hasDraft || this.loading;
    this.addBtn.disabled = disabled;
    this.addPlayBtn.disabled = disabled;
    if (this.draft?.kind === "bilibili") {
      this.addBtn.setText(`仅添加${biliCount > 1 ? ` (${biliCount})` : ""}`);
      this.addPlayBtn.setText("添加并播放");
    } else {
      this.addBtn.setText("仅添加");
      this.addPlayBtn.setText("添加并播放");
    }
  }

  private async submit(play: boolean): Promise<void> {
    if (!this.draft || this.loading) return;
    const group = this.groupInput.value.trim() || "视频收藏";
    const now = Date.now();
    const videos: VideoItem[] = [];

    if (this.draft.kind === "bilibili") {
      const draft = this.draft;
      if (draft.season?.episodes.length) {
        const season = draft.season;
        const seasonGroup = group === "视频收藏" ? season.title : group;
        for (let i = 0; i < season.episodes.length; i += 1) {
          const ep = season.episodes[i];
          if (!this.selectedSeason.has(`${ep.bvid}:${ep.page}`)) continue;
          videos.push({
            id: `bili:${ep.bvid}:p${ep.page}`,
            title: ep.title,
            subtitle: `B站合集 · ${season.title} · 第${i + 1}集`,
            source: "bilibili",
            cover: ep.cover || draft.cover,
            url: bilibiliVideoUrl(ep.bvid, ep.page),
            bvid: ep.bvid,
            cid: ep.cid,
            page: ep.page,
            duration: ep.duration,
            group: seasonGroup,
            addedAt: now,
            tags: ["B站", season.title],
          });
        }
      } else {
        const pages = draft.pages.filter((p) => this.selectedPages.has(p.page));
        for (const page of pages) {
          videos.push({
            id: `bili:${draft.bvid}:p${page.page}`,
            title: draft.pages.length > 1 ? `P${page.page} ${page.part}` : draft.title,
            subtitle: `${draft.owner || "B站"} · ${draft.pages.length > 1 ? `P${page.page}` : "单集"}`,
            source: "bilibili",
            cover: draft.cover,
            url: bilibiliVideoUrl(draft.bvid, page.page),
            bvid: draft.bvid,
            cid: page.cid,
            page: page.page,
            duration: page.duration,
            group,
            addedAt: now,
            tags: ["B站"],
          });
        }
      }
    } else if (this.draft.kind === "url") {
      const draft = this.draft;
      videos.push({
        id: `url:${hashString(draft.url)}`,
        title: sanitizeFilename(draft.name),
        subtitle: "网页 / 直链",
        source: "url",
        url: draft.url,
        group,
        addedAt: now,
      });
    } else {
      const draft = this.draft;
      const files = draft.kind === "local-folder" ? draft.files.slice(0, 80) : draft.files;
      for (const file of files) {
        if (draft.kind === "vault") {
          videos.push({
            id: `vault:${hashString(file)}`,
            title: sanitizeFilename(path.basename(file, path.extname(file))),
            subtitle: "库内视频",
            source: "vault",
            path: file,
            group,
            addedAt: now,
          });
        } else {
          videos.push({
            id: `local:${hashString(file.toLowerCase())}`,
            title: sanitizeFilename(path.basename(file, path.extname(file))),
            subtitle: path.basename(path.dirname(file)),
            source: "local",
            filePath: file,
            group,
            addedAt: now,
          });
        }
      }
    }

    if (!videos.length) {
      new Notice("没有可添加的视频");
      return;
    }
    this.loading = true;
    this.updateButtons();
    try {
      this.onAdd({ videos, play });
      this.close();
    } finally {
      this.loading = false;
    }
  }

  private pickFile(): void {
    if (isMobileRuntime()) {
      new Notice("移动端不支持读取本地绝对路径；请用「库内视频」");
      return;
    }
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "video/*";
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      const filePath = filePathFrom(file);
      if (!filePath) {
        new Notice("无法读取这个文件的本地路径，请直接把绝对路径粘贴到输入框");
        return;
      }
      this.input.value = filePath;
      this.scheduleDetect();
    });
    input.click();
  }

  private pickFolder(): void {
    if (isMobileRuntime()) {
      new Notice("移动端不支持读取本地文件夹；请用「库内视频」");
      return;
    }
    const input = document.createElement("input");
    input.type = "file";
    input.setAttribute("webkitdirectory", "");
    input.setAttribute("multiple", "");
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      let folder = filePathFrom(file);
      if (!folder) {
        new Notice("无法读取这个文件夹的本地路径，请直接把绝对路径粘贴到输入框");
        return;
      }
      if (file.webkitRelativePath) {
        const suffix = file.webkitRelativePath.split("/")[0];
        folder = folder.replace(new RegExp(`${escapeRegExp(suffix)}.*$`), suffix);
      }
      this.input.value = folder;
      this.scheduleDetect();
    });
    input.click();
  }

  private pickVaultVideo(): void {
    new VaultVideoModal(this.app, (file) => {
      this.input.value = file.path;
      this.scheduleDetect();
    }).open();
  }
}

function urlTitle(raw: string): string {
  try {
    const url = new URL(raw);
    const last = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "");
    const clean = last.replace(/\.(mp4|webm|mov|m3u8|html?)$/i, "").replace(/[_-]+/g, " ").trim();
    return clean || url.hostname;
  } catch {
    return raw.slice(0, 60);
  }
}

function filePathFrom(file: File): string {
  const legacy = (file as File & { path?: string }).path;
  if (legacy) return legacy;
  try {
    const globalWindow = window as unknown as {
      require?: (id: string) => unknown;
    };
    const loader =
      globalWindow.require || (typeof require === "function" ? require : undefined);
    const electron = loader?.("electron") as
      | { webUtils?: { getPathForFile?: (file: File) => string } }
      | undefined;
    return electron?.webUtils?.getPathForFile?.(file) || "";
  } catch {
    return "";
  }
}

class VaultVideoModal extends SuggestModal<TFile> {
  constructor(app: App, private onPick: (file: TFile) => void) {
    super(app);
    this.setPlaceholder("搜索库内视频…");
  }

  getSuggestions(query: string): TFile[] {
    const q = query.toLowerCase();
    return this.app.vault
      .getFiles()
      .filter((file) => isVideo(file.path))
      .filter((file) => !q || file.path.toLowerCase().includes(q))
      .slice(0, 50);
  }

  renderSuggestion(file: TFile, el: HTMLElement): void {
    el.createDiv({ text: file.basename });
    el.createDiv({ cls: "vnp-muted", text: file.path });
  }

  onChooseSuggestion(file: TFile): void {
    this.onPick(file);
  }
}

function isVideo(filePath: string): boolean {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return VIDEO_EXTENSIONS.includes(ext);
}

async function scanFolder(folder: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4 || out.length > 200) return;
    let entries: Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
    for (const entry of entries) {
      if (out.length > 200) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.isFile() && isVideo(full)) out.push(full);
    }
  };
  await walk(folder, 0);
  return out;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
