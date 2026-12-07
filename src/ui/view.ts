import { App, ItemView, Modal, Notice, Platform, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import type VideoNotePlugin from "../main";
import type { Chapter, Clip, QaRecord, TranscriptDoc, VideoItem } from "../types";
import type { VideoNoteSettings } from "../settings";
import { VideoPlayer, type AbLoopState } from "./player";
import { buildParagraphs, findSegmentIndex } from "../core/parsers";
import { formatTime, gradientFor, truncate, uid } from "../core/util";

export const VIEW_TYPE_VIDEO_NOTE = "video-note-workbench-view";

type PanelTab = "transcript" | "chapters" | "clips" | "qa";

interface PendingRoi {
  dataUrl: string;
  time: number;
  from: number;
  to: number;
  count: number;
  label?: string;
}

export class VideoNoteView extends ItemView {
  private plugin: VideoNotePlugin;
  private player: VideoPlayer | null = null;
  private playerHost!: HTMLElement;
  private floatingEl: HTMLElement | null = null;
  private floatPlaceholder: HTMLElement | null = null;
  private mainEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private topTitle!: HTMLElement;
  private topSub!: HTMLElement;
  private actionBar!: HTMLElement;
  private libraryEl!: HTMLElement;
  private libraryGrid!: HTMLElement;
  private libraryCount!: HTMLElement;
  private sideEl!: HTMLElement;
  private actionButtons = new Map<string, HTMLButtonElement>();

  private current: VideoItem | null = null;
  private transcript: TranscriptDoc | null = null;
  private chapters: Chapter[] = [];
  private clips: Clip[] = [];
  private qaRecords: QaRecord[] = [];
  private qaImages = new Map<string, string>();
  private pendingRoi: PendingRoi | null = null;
  private panelTab: PanelTab = "transcript";
  private libraryVisible = true;
  private searchQuery = "";
  private clipQuery = "";
  private qaQuestion = "";
  private busy = false;
  private busyLabel = "";
  private selectedText = "";
  private selectionBtn: HTMLButtonElement | null = null;
  private segmentEls: HTMLElement[] = [];
  private lastSegment = -1;
  private loadToken = 0;
  private lastPersist = 0;
  private asrProgress = "";
  private transcriptLoading = false;
  private roiLayer: HTMLElement | null = null;
  private abActive = false;
  private pendingAb: { a: number; b: number } | null = null;
  private lastSummary = "";

  constructor(leaf: WorkspaceLeaf, plugin: VideoNotePlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_VIDEO_NOTE;
  }

  getDisplayText(): string {
    return this.current ? `视频 · ${this.current.title}` : "视频笔记工作台";
  }

  getIcon(): string {
    return "play-square";
  }

  async onOpen(): Promise<void> {
    this.containerEl.addClass("vnp-view");
    this.contentEl.empty();
    this.contentEl.addClass("vnp-root");
    this.buildShell();
    this.renderLibrary();
    this.renderSide();
    this.updateTopbar();
    this.setStatus("");

    this.registerDomEvent(document, "keydown", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          target.closest("button, a, .modal-container"))
      ) {
        return;
      }
      if (this.app.workspace.activeLeaf !== this.leaf) return;
      if (!this.player || !this.player.isVideo) return;
      if (evt.code === "Space") {
        evt.preventDefault();
        this.player.togglePlay();
      } else if (evt.code === "ArrowLeft") {
        evt.preventDefault();
        this.player.nudge(evt.shiftKey ? -1 : -5);
      } else if (evt.code === "ArrowRight") {
        evt.preventDefault();
        this.player.nudge(evt.shiftKey ? 1 : 5);
      } else if (evt.code === "ArrowUp") {
        evt.preventDefault();
        const volume = this.player.changeVolume(0.05);
        this.setStatus(`音量 ${Math.round(volume * 100)}%`);
      } else if (evt.code === "ArrowDown") {
        evt.preventDefault();
        const volume = this.player.changeVolume(-0.05);
        this.setStatus(`音量 ${Math.round(volume * 100)}%`);
      }
    });
  }

  async onClose(): Promise<void> {
    this.closeFloating();
    this.player?.destroy();
    this.player = null;
  }

  // ---------- shell ----------

  private buildShell(): void {
    const root = this.contentEl;
    const top = root.createDiv({ cls: "vnp-topbar" });
    const brand = top.createDiv({ cls: "vnp-brand" });
    const logo = brand.createDiv({ cls: "vnp-logo" });
    setIcon(logo, "play-square");
    const titles = brand.createDiv({ cls: "vnp-brand-text" });
    titles.createDiv({ cls: "vnp-brand-name", text: "视频笔记工作台" });
    titles.createDiv({ cls: "vnp-brand-tag", text: "本地 · B站 · AI 精读" });
    this.topTitle = top.createDiv({ cls: "vnp-top-title" });
    this.topSub = top.createDiv({ cls: "vnp-top-sub" });
    const topActions = top.createDiv({ cls: "vnp-top-actions" });
    this.iconButton(topActions, "plus", "添加视频", () => this.plugin.openAddVideo());
    this.iconButton(topActions, "settings", "设置", () => this.openSettings());

    const main = root.createDiv({ cls: "vnp-main" });
    this.mainEl = main;

    const left = main.createDiv({ cls: "vnp-left" });
    this.actionBar = left.createDiv({ cls: "vnp-actions" });
    this.buildActions(this.actionBar);
    this.libraryVisible = this.plugin.settings.showLibraryByDefault;

    const stageWrap = left.createDiv({ cls: "vnp-stage-wrap" });
    this.playerHost = stageWrap.createDiv({ cls: "vnp-player-host" });
    this.playerHost.createDiv({
      cls: "vnp-placeholder",
      text: "从下方列表选择一个视频，或点「添加视频」粘贴链接 / 选择文件",
    });
    this.statusEl = stageWrap.createDiv({ cls: "vnp-status" });
    this.statusEl.hide();

    this.buildLibrary(left);

    const side = main.createDiv({ cls: "vnp-side" });
    this.sideEl = side.createDiv({ cls: "vnp-side-body" });
  }

  private buildActions(bar: HTMLElement): void {
    const add = (id: string, label: string, icon: string, handler: () => void) => {
      const btn = bar.createEl("button", { cls: "vnp-action", attr: { title: label, "aria-label": label } });
      const iconEl = btn.createSpan({ cls: "vnp-action-icon" });
      setIcon(iconEl, icon);
      btn.createSpan({ cls: "vnp-action-label", text: label });
      btn.addEventListener("click", handler);
      this.actionButtons.set(id, btn);
      return btn;
    };
    add("list", "列表", "list", () => {
      this.libraryVisible = !this.libraryVisible;
      this.renderLibrary();
    });
    add("add", "添加", "plus", () => this.plugin.openAddVideo());
    add("time", "时间点", "clock", () => void this.insertTimestamp());
    add("shot", "截图", "camera", () => void this.captureAndInsert());
    add("ab", "A/B循环", "repeat", () => this.toggleAbLoop());
    add("clip", "收藏", "bookmark", () => void this.collectCurrentFrame());
    add("ask", "识屏问答", "scan-eye", () => {
      this.panelTab = "qa";
      this.renderSide();
      this.revealSide();
      this.startRoiSelection();
    });
    add("transcript", "逐字稿", "captions", () => {
      this.panelTab = "transcript";
      this.renderSide();
      this.revealSide();
    });
    if (Platform.isMobile) {
      add("float", "浮窗", "picture-in-picture", () => this.toggleFloating());
    }
    bar.createDiv({ cls: "vnp-spacer" });
    add("note", "打开笔记", "file-text", () => {
      if (!this.current) {
        new Notice("先选择一个视频");
        return;
      }
      void this.plugin.notes.openNote(this.current);
    });
    add("settings", "设置", "settings", () => this.openSettings());
  }

  private buildLibrary(left: HTMLElement): void {
    this.libraryEl = left.createDiv({ cls: "vnp-library" });
    const head = this.libraryEl.createDiv({ cls: "vnp-lib-head" });
    const titleWrap = head.createDiv({ cls: "vnp-lib-title-wrap" });
    titleWrap.createSpan({ cls: "vnp-lib-title", text: "视频列表" });
    this.libraryCount = titleWrap.createSpan({ cls: "vnp-lib-count", text: "0" });
    const search = head.createEl("input", {
      cls: "vnp-search",
      attr: { type: "search", placeholder: "搜索标题 / 来源…" },
    });
    search.addEventListener("input", () => {
      this.searchQuery = search.value.trim().toLowerCase();
      this.renderLibraryCards();
    });
    const tools = head.createDiv({ cls: "vnp-lib-tools" });
    this.iconButton(tools, "folder-plus", "新建视频夹", () => void this.createVideoFolder());
    this.textButton(tools, "从文件夹同步", () => this.plugin.openAddVideo());
    this.textButton(tools, "添加视频", () => this.plugin.openAddVideo(), "is-primary");
    this.libraryGrid = this.libraryEl.createDiv({ cls: "vnp-lib-body" });
  }

  private iconButton(parent: HTMLElement, icon: string, label: string, handler: () => void): HTMLButtonElement {
    const btn = parent.createEl("button", { cls: "vnp-icon-btn vnp-top-icon", attr: { "aria-label": label, title: label } });
    setIcon(btn, icon);
    btn.addEventListener("click", handler);
    return btn;
  }

  private textButton(parent: HTMLElement, label: string, handler: () => void, extra = ""): HTMLButtonElement {
    const btn = parent.createEl("button", { cls: `vnp-btn ${extra}`.trim(), text: label });
    btn.addEventListener("click", handler);
    return btn;
  }

  // ---------- top / library ----------

  private updateTopbar(): void {
    const video = this.current;
    this.topTitle.setText(video ? video.title : "未选择视频");
    const videos = this.plugin.store.getLibrary().videos.length;
    this.topSub.setText(video ? this.plugin.notes.sourceLabel(video) : `共 ${videos} 个视频 · 点列表选择`);
    this.getDisplayText();
  }

  private renderLibrary(): void {
    this.libraryEl.toggleClass("is-collapsed", !this.libraryVisible);
    this.actionButtons.get("list")?.toggleClass("is-on", this.libraryVisible);
    this.libraryCount.setText(String(this.plugin.store.getLibrary().videos.length));
    this.renderLibraryCards();
  }

  private renderLibraryCards(): void {
    this.libraryGrid.empty();
    const all = this.plugin.store.getLibrary().videos;
    const filtered = this.searchQuery
      ? all.filter((v) =>
          `${v.title} ${v.subtitle || ""} ${v.group} ${v.source}`.toLowerCase().includes(this.searchQuery),
        )
      : all;
    if (!filtered.length && (this.searchQuery || (!all.length && !this.plugin.store.groups().length))) {
      const empty = this.libraryGrid.createDiv({ cls: "vnp-empty vnp-lib-empty" });
      empty.createDiv({ cls: "vnp-empty-title", text: all.length ? "没有匹配的视频" : "还没有视频" });
      empty.createDiv({
        cls: "vnp-empty-text",
        text: all.length ? "换个关键词试试" : "添加本地文件、库内视频，或粘贴 B站链接",
      });
      if (!all.length) this.textButton(empty, "添加第一个视频", () => this.plugin.openAddVideo(), "is-primary");
      return;
    }
    const groups = new Map<string, VideoItem[]>();
    for (const video of filtered) {
      const group = video.group || "未分组";
      const list = groups.get(group) || [];
      list.push(video);
      groups.set(group, list);
    }
    if (!this.searchQuery) {
      for (const group of this.plugin.store.groups()) {
        if (!groups.has(group)) groups.set(group, []);
      }
    }
    for (const [group, videos] of groups) {
      const section = this.libraryGrid.createDiv({ cls: "vnp-lib-group" });
      const head = section.createDiv({ cls: "vnp-lib-group-head" });
      const folder = head.createSpan({ cls: "vnp-lib-folder" });
      setIcon(folder, "folder");
      head.createSpan({ cls: "vnp-lib-group-name", text: group });
      head.createSpan({ cls: "vnp-lib-group-count", text: String(videos.length) });
      const grid = section.createDiv({ cls: "vnp-lib-grid" });
      if (!videos.length) {
        grid.createDiv({ cls: "vnp-lib-empty-folder", text: "空视频夹 · 添加视频时填这个名称，或把视频移进来" });
        continue;
      }
      for (const video of videos) this.renderVideoCard(grid, video);
    }
  }

  private renderVideoCard(grid: HTMLElement, video: VideoItem): void {
    const card = grid.createDiv({ cls: "vnp-video-card" });
    if (this.current?.id === video.id) card.addClass("is-current");
    card.setAttribute("title", video.title);
    const cover = card.createDiv({ cls: "vnp-cover" });
    if (video.cover) {
      cover.createEl("img", { attr: { src: video.cover, alt: video.title, loading: "lazy" } });
    } else {
      const [c1, c2] = gradientFor(video.id);
      cover.style.background = `linear-gradient(135deg, ${c1}, ${c2})`;
      cover.createDiv({ cls: "vnp-cover-initial", text: (video.title || "视").slice(0, 1) });
    }
    cover.createDiv({ cls: "vnp-cover-play" }).innerHTML =
      '<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';
    const duration = video.duration ? formatTime(video.duration) : "";
    if (duration) cover.createDiv({ cls: "vnp-duration", text: duration });
    const remove = cover.createDiv({ cls: "vnp-card-remove", text: "×" });
    remove.setAttribute("title", "从列表移除");
    remove.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.confirm(`从列表移除「${video.title}」？`, () => {
        this.plugin.store.removeVideo(video.id);
        if (this.current?.id === video.id) {
          this.current = null;
          this.player?.destroy();
          this.player = null;
          this.playerHost.empty();
          this.playerHost.createDiv({ cls: "vnp-placeholder", text: "视频已移除，从列表选择其他视频" });
          this.updateTopbar();
          this.renderSide();
        }
        this.renderLibrary();
      });
    });
    const move = cover.createDiv({ cls: "vnp-card-folder" });
    setIcon(move, "folder-input");
    move.setAttribute("title", "移动到视频夹");
    move.addEventListener("click", (evt) => {
      evt.stopPropagation();
      void this.moveVideoToFolder(video);
    });
    const info = card.createDiv({ cls: "vnp-video-info" });
    info.createDiv({ cls: "vnp-video-title", text: video.title });
    const meta = info.createDiv({ cls: "vnp-video-meta" });
    const source = meta.createSpan({ cls: `vnp-source vnp-source-${video.source}`, text: sourceShort(video) });
    if (video.subtitle) meta.createSpan({ cls: "vnp-video-sub", text: video.subtitle });
    card.addEventListener("click", () => void this.openVideo(video));
  }

  private async createVideoFolder(): Promise<void> {
    const name = await new TextPromptModal(
      this.app,
      "新建视频夹",
      "例如：机器学习公开课、待看合集",
      "",
    ).openAndWait();
    const folder = (name || "").trim();
    if (!folder) return;
    this.plugin.store.ensureGroup(folder);
    this.libraryVisible = true;
    this.renderLibrary();
    this.setStatus(`已新建视频夹「${folder}」，添加视频时填写同名即可放入`);
  }

  private async moveVideoToFolder(video: VideoItem): Promise<void> {
    const name = await new TextPromptModal(
      this.app,
      "移动到视频夹",
      "输入视频夹名称",
      video.group || "",
    ).openAndWait();
    if (name === null) return;
    const folder = name.trim() || "未分组";
    video.group = folder;
    this.plugin.store.upsertVideo(video);
    this.renderLibrary();
    this.setStatus(`已移动到「${folder}」`);
  }

  // ---------- open ----------

  refresh(): void {
    this.updateTopbar();
    this.renderLibrary();
    this.renderSide();
  }

  // ---------- floating player ----------

  private toggleFloating(): void {
    if (this.floatingEl) {
      this.closeFloating();
      return;
    }
    if (!this.player || !this.current) {
      new Notice("先选择一个视频");
      return;
    }
    this.openFloating();
  }

  private openFloating(): void {
    const player = this.player;
    const video = this.current;
    if (!player || !video) return;

    this.floatPlaceholder = this.playerHost.createDiv({ cls: "vnp-player-placeholder" });
    const overlay = document.body.createDiv({ cls: "vnp-float" });
    this.floatingEl = overlay;

    const head = overlay.createDiv({ cls: "vnp-float-head" });
    const grip = head.createDiv({ cls: "vnp-float-grip" });
    setIcon(grip, "move");
    const title = head.createSpan({ cls: "vnp-float-title", text: video.title });
    title.title = video.title;
    const tools = head.createDiv({ cls: "vnp-float-tools" });
    const back = tools.createEl("button", { cls: "vnp-float-btn", attr: { "aria-label": "回到工作台", title: "回到工作台" } });
    setIcon(back, "panel-right-open");
    back.addEventListener("click", () => void this.plugin.activateView());
    const shot = tools.createEl("button", { cls: "vnp-float-btn", attr: { "aria-label": "截图入笔记", title: "截图入笔记" } });
    setIcon(shot, "camera");
    shot.addEventListener("click", () => void this.captureAndInsert());
    const close = tools.createEl("button", { cls: "vnp-float-btn", attr: { "aria-label": "关闭浮窗", title: "关闭浮窗" } });
    setIcon(close, "x");
    close.addEventListener("click", () => this.closeFloating());

    const body = overlay.createDiv({ cls: "vnp-float-body" });
    player.el.addClass("vnp-player-floating");
    body.appendChild(player.el);

    const width = Math.min(440, Math.max(260, window.innerWidth - 24));
    overlay.style.width = `${width}px`;
    overlay.style.left = `${Math.max(12, window.innerWidth - width - 16)}px`;
    overlay.style.top = `${Math.max(12, window.innerHeight - 390)}px`;

    this.bindFloatDrag(head, overlay);
    const resize = overlay.createDiv({ cls: "vnp-float-resize", attr: { "aria-label": "拖动调整浮窗大小" } });
    this.bindFloatResize(resize, overlay);

    this.actionButtons.get("float")?.addClass("is-on");
    new Notice("浮窗已打开：切到笔记也能继续看");
  }

  private bindFloatDrag(handle: HTMLElement, overlay: HTMLElement): void {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    const move = (evt: PointerEvent) => {
      if (!dragging) return;
      const left = startLeft + (evt.clientX - startX);
      const top = startTop + (evt.clientY - startY);
      const maxLeft = Math.max(8, window.innerWidth - overlay.offsetWidth - 8);
      const maxTop = Math.max(8, window.innerHeight - 80);
      overlay.style.left = `${Math.min(maxLeft, Math.max(8, left))}px`;
      overlay.style.top = `${Math.min(maxTop, Math.max(8, top))}px`;
    };
    const up = () => {
      dragging = false;
      handle.removeClass("is-dragging");
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
    };
    handle.addEventListener("pointerdown", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (target?.closest("button")) return;
      dragging = true;
      startX = evt.clientX;
      startY = evt.clientY;
      startLeft = overlay.offsetLeft;
      startTop = overlay.offsetTop;
      handle.addClass("is-dragging");
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up, { once: true });
      evt.preventDefault();
    });
  }

  private bindFloatResize(handle: HTMLElement, overlay: HTMLElement): void {
    let resizing = false;
    let startX = 0;
    let startWidth = 0;

    const move = (evt: PointerEvent) => {
      if (!resizing) return;
      const next = startWidth + (evt.clientX - startX);
      overlay.style.width = `${Math.min(Math.max(260, next), window.innerWidth - 16)}px`;
    };
    const up = () => {
      resizing = false;
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
    };
    handle.addEventListener("pointerdown", (evt) => {
      resizing = true;
      startX = evt.clientX;
      startWidth = overlay.offsetWidth;
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up, { once: true });
      evt.preventDefault();
    });
  }

  private closeFloating(): void {
    if (!this.floatingEl) return;
    const player = this.player;
    this.floatingEl.remove();
    this.floatingEl = null;
    this.actionButtons.get("float")?.removeClass("is-on");
    if (player) {
      player.el.removeClass("vnp-player-floating");
      if (this.playerHost) this.playerHost.appendChild(player.el);
    }
    this.floatPlaceholder?.remove();
    this.floatPlaceholder = null;
  }

  async openVideo(video: VideoItem, opts: { startAt?: number; end?: number } = {}): Promise<void> {
    const token = ++this.loadToken;
    this.closeFloating();
    this.current = video;
    this.transcript = null;
    this.chapters = [];
    this.clips = this.plugin.store.getClips(video.id);
    this.qaRecords = await this.plugin.store.getQa(video.id);
    this.qaImages.clear();
    this.pendingRoi = null;
    this.selectedText = "";
    this.lastSegment = -1;
    this.panelTab = "transcript";
    this.pendingAb = opts.end && opts.startAt != null ? { a: opts.startAt, b: opts.end } : null;
    this.updateTopbar();
    this.renderLibrary();
    this.renderSide();
    this.app.workspace.requestSaveLayout();

    this.player?.destroy();
    this.player = null;
    this.playerHost.empty();
    this.playerHost.createDiv({ cls: "vnp-placeholder", text: "正在准备视频…" });
    this.setBusy("正在准备视频…");

    try {
      const source = await this.plugin.getPlaybackSource(video, (message) => {
        if (token === this.loadToken) this.setStatus(message);
      });
      if (token !== this.loadToken) return;
      this.playerHost.empty();
      const startAt = opts.startAt ?? (this.plugin.settings.resumePlayback ? video.lastTime || 0 : 0);
      const player = new VideoPlayer(this.playerHost, () => this.plugin.settings, {
        onTime: (time, duration) => this.handleTime(time, duration),
        onDuration: (duration) => {
          if (duration > 0) {
            video.duration = duration;
            this.plugin.store.setLastPlayed(video.id, player.getTime(), duration);
          }
          if (this.pendingAb) {
            player.setAbRange(this.pendingAb.a, this.pendingAb.b);
            this.pendingAb = null;
          }
        },
        onPlayState: (playing) => {
          if (!playing) this.persistPosition();
        },
        onError: (message) => {
          this.setStatus(message, "error");
          new Notice(message);
        },
        onInsertLoop: (a, b) => void this.insertLoop(a, b),
        onAbChange: (state) => {
          this.abActive = state.active;
          this.actionButtons.get("ab")?.toggleClass("is-on", state.active);
        },
      });
      this.player = player;
      player.setSource(source, startAt, true);
      if (source.note) this.setStatus(source.note);
      else this.setStatus("");
      this.setBusy("");
    } catch (err) {
      if (token !== this.loadToken) return;
      this.setBusy("");
      const message = (err as Error).message || "视频加载失败";
      this.playerHost.empty();
      const box = this.playerHost.createDiv({ cls: "vnp-empty vnp-player-error" });
      box.createDiv({ cls: "vnp-empty-title", text: "打不开这个视频" });
      box.createDiv({ cls: "vnp-empty-text", text: message });
      this.textButton(box, "打开视频笔记", () => void this.plugin.notes.openNote(video));
      this.setStatus(message, "error");
      return;
    }

    this.chapters = await this.plugin.store.getChapters(video.id);
    if (token !== this.loadToken) return;
    this.renderSide();
    void this.loadTranscript(video, token);
  }

  private handleTime(time: number, duration: number): void {
    if (!this.current) return;
    this.highlightSegment(time);
    if (duration > 0 && Date.now() - this.lastPersist > 8000) {
      this.lastPersist = Date.now();
      this.plugin.store.setLastPlayed(this.current.id, time, duration);
    }
  }

  private persistPosition(): void {
    if (!this.current || !this.player) return;
    this.plugin.store.setLastPlayed(this.current.id, this.player.getTime(), this.player.getDuration());
  }

  private highlightSegment(time: number): void {
    if (!this.transcript?.segments.length) return;
    const index = findSegmentIndex(this.transcript.segments, time);
    if (index === this.lastSegment) return;
    const prev = this.segmentEls[this.lastSegment];
    if (prev) prev.removeClass("is-active");
    this.lastSegment = index;
    const el = index >= 0 ? this.segmentEls[index] : undefined;
    if (el) {
      el.addClass("is-active");
      if (this.panelTab === "transcript") el.scrollIntoView({ block: "nearest" });
    }
    this.player?.setSubtitle(index >= 0 ? this.transcript.segments[index].text : null);
  }

  applySettings(): void {
    const settings = this.plugin.settings;
    this.contentEl.style.setProperty("--vnp-accent", settings.accentColor || "#8b7cff");
    this.player?.applySettings();
  }

  getCurrentVideo(): VideoItem | null {
    return this.current;
  }

  private setStatus(text: string, kind: "error" | "info" | "" = ""): void {
    if (!text) {
      this.statusEl.hide();
      this.statusEl.setText("");
      return;
    }
    this.statusEl.setText(text);
    this.statusEl.show();
    this.statusEl.toggleClass("is-error", kind === "error");
  }

  private setBusy(label: string): void {
    this.busy = Boolean(label);
    this.busyLabel = label;
    if (label) this.setStatus(label);
    this.renderSide();
  }

  private openSettings(): void {
    const app = this.app as unknown as {
      setting?: { open(): void; openTabById(id: string): void };
    };
    app.setting?.open();
    app.setting?.openTabById(this.plugin.manifest.id);
  }

  // ---------- side panel ----------

  private renderSide(): void {
    this.sideEl.empty();
    if (!this.current) {
      const welcome = this.sideEl.createDiv({ cls: "vnp-welcome" });
      const icon = welcome.createDiv({ cls: "vnp-welcome-icon" });
      setIcon(icon, "play-square");
      welcome.createDiv({ cls: "vnp-welcome-title", text: "把视频变成可精读的笔记" });
      welcome.createDiv({
        cls: "vnp-welcome-text",
        text: "本地视频、库内视频与 B站链接都能在这里播放。逐字稿、章节、截图、收藏与识屏问答会一起沉淀到同一篇笔记。",
      });
      const steps = welcome.createDiv({ cls: "vnp-welcome-steps" });
      for (const step of ["添加视频", "读字幕 / 转写", "截图与 A/B 精听", "AI 章节与识屏问答"]) {
        steps.createDiv({ cls: "vnp-welcome-step", text: step });
      }
      this.textButton(welcome, "添加视频", () => this.plugin.openAddVideo(), "is-primary");
      return;
    }

    const tabs = this.sideEl.createDiv({ cls: "vnp-side-tabs" });
    this.sideTab(tabs, "transcript", "逐字稿", this.transcript?.segments.length || 0);
    this.sideTab(tabs, "chapters", "AI 章节", this.chapters.length);
    this.sideTab(tabs, "clips", "收藏", this.clips.length);
    this.sideTab(tabs, "qa", "识屏问答", this.qaRecords.length);

    const panel = this.sideEl.createDiv({ cls: "vnp-panel" });
    if (this.busyLabel) {
      const busy = panel.createDiv({ cls: "vnp-busy" });
      const spinner = busy.createDiv({ cls: "vnp-spinner" });
      spinner.setText("◌");
      busy.createSpan({ text: this.busyLabel });
    }
    if (this.panelTab === "transcript") this.renderTranscriptPanel(panel);
    else if (this.panelTab === "chapters") this.renderChaptersPanel(panel);
    else if (this.panelTab === "clips") this.renderClipsPanel(panel);
    else this.renderQaPanel(panel);
  }

  private sideTab(parent: HTMLElement, id: PanelTab, label: string, count: number): void {
    const btn = parent.createEl("button", { cls: "vnp-side-tab" });
    btn.createSpan({ text: label });
    if (count) btn.createSpan({ cls: "vnp-tab-count", text: String(count) });
    if (this.panelTab === id) btn.addClass("is-active");
    btn.addEventListener("click", () => {
      this.panelTab = id;
      this.renderSide();
      this.revealSide();
    });
  }

  /** In the stacked (narrow) layout the side panel lives below the player. */
  private revealSide(): void {
    if (!this.mainEl || !this.sideEl) return;
    if (getComputedStyle(this.mainEl).flexDirection !== "column") return;
    this.sideEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  private panelButton(
    parent: HTMLElement,
    label: string,
    handler: () => void,
    primary = false,
  ): HTMLButtonElement {
    const btn = parent.createEl("button", { cls: `vnp-mini-btn${primary ? " is-primary" : ""}`, text: label });
    btn.addEventListener("click", handler);
    return btn;
  }

  private renderTranscriptPanel(panel: HTMLElement): void {
    const video = this.current as VideoItem;
    const head = panel.createDiv({ cls: "vnp-panel-head" });
    const titleWrap = head.createDiv({ cls: "vnp-panel-title-wrap" });
    titleWrap.createDiv({ cls: "vnp-panel-title", text: "转录逐字稿" });
    if (this.transcript) {
      titleWrap.createSpan({
        cls: `vnp-badge vnp-badge-${this.transcript.source}`,
        text: transcriptSourceLabel(this.transcript),
      });
    }
    const tools = head.createDiv({ cls: "vnp-panel-tools" });
    const fullBtn = this.panelButton(tools, "全文入笔记", () => void this.insertTranscriptAll());
    fullBtn.disabled = !this.transcript;
    this.selectionBtn = this.panelButton(tools, "插入选中", () => void this.insertSelection());
    this.selectionBtn.disabled = !this.selectedText;
    if (this.busyLabel && this.busyLabel.includes("转写")) {
      this.panelButton(tools, "取消", () => this.cancelTranscribe());
    } else if (this.canTranscribe()) {
      this.panelButton(tools, this.transcript ? "重新转写" : "AI 转写", () => void this.startTranscribe());
    }

    if (this.transcript) {
      const paragraphs = buildParagraphs(this.transcript.segments).length || 0;
      panel.createDiv({
        cls: "vnp-panel-meta",
        text: `${paragraphs} 个自然段 · ${this.transcript.segments.length} 句 · 点按句子直达播放 · 划词可入笔记`,
      });
    } else if (this.transcriptLoading) {
      panel.createDiv({ cls: "vnp-panel-meta", text: "正在读取字幕 / 逐字稿…" });
    } else if (this.asrProgress) {
      panel.createDiv({ cls: "vnp-panel-meta", text: this.asrProgress });
    }

    if (this.chapters.length) {
      const chips = panel.createDiv({ cls: "vnp-chapters" });
      chips.createSpan({ cls: "vnp-chip-label", text: "全部章节" });
      for (const chapter of this.chapters.slice(0, 8)) {
        const chip = chips.createEl("button", { cls: "vnp-chip" });
        chip.createSpan({ cls: "vnp-chip-time", text: formatTime(chapter.time) });
        chip.createSpan({ text: chapter.title });
        chip.addEventListener("click", () => this.seekTo(chapter.time));
      }
    }

    if (!this.transcript) {
      const empty = panel.createDiv({ cls: "vnp-empty vnp-transcript-empty" });
      empty.createDiv({ cls: "vnp-empty-title", text: "还没有逐字稿" });
      empty.createDiv({
        cls: "vnp-empty-text",
        text:
          this.plugin.lastTranscriptError ||
          "有字幕会自动加载；没有字幕时可以抽取音轨，用 AI 转写生成句级逐字稿。",
      });
      const actions = empty.createDiv({ cls: "vnp-empty-actions" });
      if (video.source === "bilibili") {
        this.panelButton(actions, "读取 B站字幕", () => void this.loadBilibiliTranscript(), true);
      }
      if (this.canTranscribe()) {
        this.panelButton(actions, "AI 语音转写", () => void this.startTranscribe(), !video.source.includes("bilibili"));
      }
      this.panelButton(actions, "打开视频笔记", () => void this.plugin.notes.openNote(video));
      return;
    }

    const list = panel.createDiv({ cls: "vnp-transcript" });
    this.segmentEls = [];
    this.lastSegment = -1;
    let index = 0;
    for (const para of buildParagraphs(this.transcript.segments)) {
      const paraEl = list.createDiv({ cls: "vnp-para" });
      for (const segment of para) {
        const line = paraEl.createDiv({ cls: "vnp-line" });
        const timeBtn = line.createEl("button", {
          cls: "vnp-line-time",
          text: formatTime(segment.start),
          attr: { title: "跳到这一句" },
        });
        const text = line.createSpan({ cls: "vnp-line-text", text: segment.text });
        text.setAttribute("title", "双击插入这一句到笔记");
        timeBtn.addEventListener("click", () => this.seekTo(segment.start));
        line.addEventListener("click", () => {
          if (window.getSelection()?.toString().trim()) return;
          this.seekTo(segment.start);
        });
        line.addEventListener("dblclick", () => void this.insertSegment(segment.start, segment.end, segment.text));
        this.segmentEls[index] = line;
        index++;
      }
    }
    list.addEventListener("mouseup", () => this.refreshSelection());
    if (this.player?.isVideo) this.highlightSegment(this.player.getTime());
  }

  private refreshSelection(): void {
    const selection = window.getSelection();
    const text = selection?.toString().trim() || "";
    if (selection?.anchorNode && !this.sideEl.contains(selection.anchorNode)) {
      this.selectedText = "";
    } else {
      this.selectedText = text;
    }
    if (this.selectionBtn) this.selectionBtn.disabled = !this.selectedText;
  }

  private async insertSelection(): Promise<void> {
    if (!this.current || !this.selectedText) return;
    const time = this.player?.getTime() || 0;
    const link = this.plugin.notes.timestampLink(this.current, time, `▶ ${formatTime(time)}`);
    await this.plugin.notes.insert(`> ${this.selectedText.replace(/\n+/g, "\n> ")}\n>\n> — ${link}`, this.current);
    new Notice("选中内容已插入笔记");
    this.selectedText = "";
    if (this.selectionBtn) this.selectionBtn.disabled = true;
  }

  private async insertSegment(start: number, end: number, text: string): Promise<void> {
    if (!this.current) return;
    const link = this.plugin.notes.timestampLink(
      this.current,
      start,
      `${formatTime(start)}-${formatTime(end)}`,
      end,
    );
    await this.plugin.notes.insert(`- ${link} ${text}`, this.current);
    new Notice("台词已插入笔记");
  }

  private async insertTranscriptAll(): Promise<void> {
    if (!this.current || !this.transcript) return;
    const lines = ["## 逐字稿", ""];
    for (const segment of this.transcript.segments) {
      lines.push(`- ${this.plugin.notes.segmentLink(this.current, segment)} ${segment.text}`);
    }
    await this.plugin.notes.insert(lines.join("\n"), this.current);
    new Notice(`已插入 ${this.transcript.segments.length} 句逐字稿`);
  }

  private async loadTranscript(video: VideoItem, token: number): Promise<void> {
    this.transcriptLoading = true;
    this.renderSide();
    try {
      let doc = await this.plugin.store.getTranscript(video.id);
      if (!doc && this.plugin.settings.autoLoadSidecar) {
        doc = await this.plugin.loadSidecarTranscript(video);
      }
      if (!doc && video.source === "bilibili") {
        doc = await this.plugin.loadBilibiliTranscript(video);
      }
      if (token !== this.loadToken) return;
      if (doc) {
        this.transcript = doc;
        this.lastSegment = -1;
        await this.plugin.store.saveTranscript(doc);
      }
    } finally {
      if (token === this.loadToken) {
        this.transcriptLoading = false;
        this.renderSide();
        if (this.player?.isVideo) this.highlightSegment(this.player.getTime());
        if (!this.transcript && this.plugin.settings.autoTranscribe && this.canTranscribe()) {
          void this.startTranscribe();
        }
      }
    }
  }

  private canTranscribe(): boolean {
    if (!this.current) return false;
    if (this.current.localPath) return true;
    return this.current.source === "local" || this.current.source === "vault";
  }

  private async loadBilibiliTranscript(): Promise<void> {
    const video = this.current;
    if (!video) return;
    this.transcriptLoading = true;
    this.setStatus("正在读取 B站字幕…");
    this.renderSide();
    try {
      const doc = await this.plugin.loadBilibiliTranscript(video);
      if (!doc) {
        new Notice(this.plugin.lastTranscriptError || "这个视频没有可用字幕，可以尝试 AI 语音转写", 9000);
        return;
      }
      this.transcript = doc;
      this.lastSegment = -1;
      await this.plugin.store.saveTranscript(doc);
      this.setStatus("");
      new Notice(`已加载 ${doc.segments.length} 句 B站字幕`);
    } finally {
      this.transcriptLoading = false;
      this.renderSide();
    }
  }

  private async startTranscribe(): Promise<void> {
    const video = this.current;
    if (!video || !this.player) return;
    if (!this.canTranscribe()) {
      new Notice("嵌入播放的视频无法抽取音轨，请先缓存为本地视频");
      return;
    }
    const duration = this.player.getDuration() || video.duration || 0;
    if (!duration) {
      new Notice("还没有读到视频时长，请等画面加载后再试");
      return;
    }
    this.busyLabel = "正在抽取音轨并转写…";
    this.asrProgress = "";
    this.renderSide();
    try {
      const doc = await this.plugin.asr.transcribe(video, duration, (progress) => {
        this.asrProgress = `${progress.message}${progress.total > 1 ? ` (${progress.done}/${progress.total})` : ""}`;
        this.setStatus(this.asrProgress);
        if (this.panelTab === "transcript") this.renderSide();
      });
      this.transcript = doc;
      this.lastSegment = -1;
      await this.plugin.store.saveTranscript(doc);
      new Notice(`转写完成：${doc.segments.length} 句`);
      this.setStatus("");
    } catch (err) {
      const message = (err as Error).message || "转写失败";
      new Notice(message, 8000);
      this.setStatus(message, "error");
    } finally {
      this.busyLabel = "";
      this.asrProgress = "";
      this.renderSide();
    }
  }

  private cancelTranscribe(): void {
    this.plugin.asr.cancel();
    this.busyLabel = "";
    this.asrProgress = "";
    this.renderSide();
    new Notice("已取消转写");
  }

  // ---------- actions ----------

  private seekTo(time: number): void {
    this.player?.seek(time);
    this.player?.play();
  }

  private async insertTimestamp(): Promise<void> {
    if (!this.current || !this.player?.isVideo) {
      new Notice("先播放一个视频");
      return;
    }
    const time = this.player.getTime();
    const segment = this.transcript?.segments[findSegmentIndex(this.transcript.segments, time)];
    const initial = segment ? truncate(segment.text, 28) : "";
    const label = await new TextPromptModal(
      this.app,
      `插入时间点 ${formatTime(time)}`,
      "给这个时间点写一句说明（可留空）",
      initial,
    ).openAndWait();
    if (label === null) return;
    const text = label.trim() ? `${formatTime(time)} ${label.trim()}` : `▶ ${formatTime(time)}`;
    await this.plugin.notes.insert(this.plugin.notes.timestampLink(this.current, time, text), this.current);
    new Notice("时间点已插入笔记");
  }

  private async insertLoop(a: number, b: number): Promise<void> {
    if (!this.current) return;
    const label = `${formatTime(a)}-${formatTime(b)} 片段`;
    await this.plugin.notes.insert(this.plugin.notes.timestampLink(this.current, a, `▶ ${label}`, b), this.current);
    new Notice("A/B 片段已插入笔记");
  }

  toggleAbLoop(): void {
    if (!this.player?.isVideo) {
      new Notice("先播放一个本地视频，A/B 循环才能在画面上工作");
      return;
    }
    this.player.toggleAbBar();
  }

  async captureAndInsert(): Promise<void> {
    const video = this.current;
    const player = this.player;
    if (!video || !player?.isVideo) {
      new Notice("当前没有可截取的画面");
      return;
    }
    try {
      const dataUrl = await player.captureFrame();
      const time = player.getTime();
      const image = await this.plugin.notes.savePng(dataUrl, video, time);
      await this.plugin.notes.insert(this.plugin.notes.screenshotMarkdown(image, video, time), video);
      new Notice("截图已插入笔记");
    } catch (err) {
      const message = (err as Error).message;
      new Notice(message, 8000);
      this.setStatus(message, "error");
    }
  }

  async collectCurrentFrame(): Promise<void> {
    const video = this.current;
    const player = this.player;
    if (!video || !player?.isVideo) {
      new Notice("当前没有可收藏的画面");
      return;
    }
    try {
      const dataUrl = await player.captureFrame();
      const time = player.getTime();
      const segment = this.transcript?.segments[findSegmentIndex(this.transcript.segments, time)];
      const defaultTitle = segment
        ? this.plugin.features.clipTitle(time, segment.text)
        : `重点片段 ${formatTime(time)}`;
      const result = await new ClipEditModal(this.app, {
        title: defaultTitle,
        note: segment?.text || "",
        tags: "重点",
      }).openAndWait();
      if (!result) return;
      const image = await this.plugin.notes.savePng(dataUrl, video, time, "收藏");
      const clip: Clip = {
        id: uid("clip"),
        videoId: video.id,
        time,
        title: result.title.trim() || defaultTitle,
        note: result.note,
        tags: result.tags
          .split(/[\s,，]+/)
          .map((tag) => tag.replace(/^#/, "").trim())
          .filter(Boolean),
        imagePath: image.path,
        createdAt: Date.now(),
      };
      this.plugin.store.addClip(clip);
      this.clips = this.plugin.store.getClips(video.id);
      this.panelTab = "clips";
      this.renderSide();
      new Notice("已收藏到视频收藏集");
      if (this.plugin.settings.ocrAuto && this.plugin.ocr.configured) void this.runClipOcr(clip, true);
    } catch (err) {
      new Notice((err as Error).message, 8000);
    }
  }

  private confirm(message: string, onConfirm: () => void): void {
    void new ConfirmModal(this.app, message).openAndWait().then((ok) => {
      if (ok) onConfirm();
    });
  }

  // ---------- chapters ----------

  private renderChaptersPanel(panel: HTMLElement): void {
    const video = this.current as VideoItem;
    const head = panel.createDiv({ cls: "vnp-panel-head" });
    const titleWrap = head.createDiv({ cls: "vnp-panel-title-wrap" });
    titleWrap.createDiv({ cls: "vnp-panel-title", text: "AI 章节导览" });
    titleWrap.createSpan({ cls: "vnp-badge", text: "基于逐字稿" });
    const tools = head.createDiv({ cls: "vnp-panel-tools" });
    const generate = this.panelButton(tools, this.chapters.length ? "重新生成" : "生成章节", () =>
      void this.generateChapters(),
    );
    generate.disabled = !this.transcript || this.busy;
    const notesBtn = this.panelButton(tools, "精读笔记", () => void this.generateNotes());
    notesBtn.disabled = !this.transcript || this.busy;
    const insertBtn = this.panelButton(tools, "插入笔记", () => void this.insertChapters());
    insertBtn.disabled = !this.chapters.length;

    if (!this.transcript) {
      this.renderMissingTranscript(panel, "生成章节前需要先有逐字稿。");
      return;
    }
    if (!this.chapters.length) {
      const empty = panel.createDiv({ cls: "vnp-empty" });
      empty.createDiv({ cls: "vnp-empty-title", text: "还没有章节" });
      empty.createDiv({
        cls: "vnp-empty-text",
        text: "AI 会按讲解内容把整段视频切成可点击的章节，每个章节都带时间戳。",
      });
      this.panelButton(empty, "生成章节导览", () => void this.generateChapters(), true);
      return;
    }
    const list = panel.createDiv({ cls: "vnp-chapters-list" });
    for (const chapter of this.chapters) {
      const row = list.createDiv({ cls: "vnp-chapter" });
      const time = row.createEl("button", { cls: "vnp-chapter-time", text: formatTime(chapter.time) });
      time.addEventListener("click", () => this.seekTo(chapter.time));
      const body = row.createDiv({ cls: "vnp-chapter-body" });
      body.createDiv({ cls: "vnp-chapter-title", text: chapter.title });
      if (chapter.summary) body.createDiv({ cls: "vnp-chapter-summary", text: chapter.summary });
      row.addEventListener("click", (evt) => {
        if ((evt.target as HTMLElement).tagName === "BUTTON") return;
        this.seekTo(chapter.time);
      });
    }
    const actions = panel.createDiv({ cls: "vnp-chapter-actions" });
    this.panelButton(actions, "AI 核心摘要", () => void this.generateSummary());
    this.panelButton(actions, "结构化精读笔记", () => void this.generateNotes());
    if (video.source === "bilibili") actions.createSpan({ cls: "vnp-muted", text: "B站字幕已自动句级对齐" });
  }

  private renderMissingTranscript(panel: HTMLElement, text: string): void {
    const empty = panel.createDiv({ cls: "vnp-empty" });
    empty.createDiv({ cls: "vnp-empty-title", text: "还没有逐字稿" });
    empty.createDiv({ cls: "vnp-empty-text", text });
    const actions = empty.createDiv({ cls: "vnp-empty-actions" });
    if (this.current?.source === "bilibili") {
      this.panelButton(actions, "读取 B站字幕", () => void this.loadBilibiliTranscript(), true);
    }
    if (this.canTranscribe()) this.panelButton(actions, "AI 语音转写", () => void this.startTranscribe());
  }

  private async generateChapters(): Promise<void> {
    const video = this.current;
    const doc = this.transcript;
    if (!video || !doc) {
      new Notice("先加载或生成逐字稿");
      return;
    }
    this.busyLabel = "正在梳理章节结构…";
    this.renderSide();
    try {
      const chapters = await this.plugin.features.chapters(video, doc);
      this.chapters = chapters;
      await this.plugin.store.saveChapters(video.id, chapters);
      new Notice(`已生成 ${chapters.length} 个章节`);
    } catch (err) {
      new Notice((err as Error).message, 8000);
    } finally {
      this.busyLabel = "";
      this.renderSide();
    }
  }

  private async generateSummary(): Promise<void> {
    const video = this.current;
    const doc = this.transcript;
    if (!video || !doc) {
      new Notice("先加载或生成逐字稿");
      return;
    }
    this.busyLabel = "正在生成核心摘要…";
    this.renderSide();
    try {
      const text = await this.plugin.features.summary(video, doc);
      this.lastSummary = text;
      new ResultModal(this.app, "AI 核心摘要", text, async () => {
        await this.plugin.notes.insert(text, video);
        new Notice("摘要已插入笔记");
      }).open();
    } catch (err) {
      new Notice((err as Error).message, 8000);
    } finally {
      this.busyLabel = "";
      this.renderSide();
    }
  }

  private async generateNotes(): Promise<void> {
    const video = this.current;
    const doc = this.transcript;
    if (!video || !doc) {
      new Notice("先加载或生成逐字稿");
      return;
    }
    this.busyLabel = "正在写结构化精读笔记…";
    this.renderSide();
    try {
      const text = await this.plugin.features.notes(video, doc);
      new ResultModal(this.app, "结构化精读笔记", text, async () => {
        await this.plugin.notes.insert(text, video);
        new Notice("精读笔记已插入");
      }).open();
    } catch (err) {
      new Notice((err as Error).message, 8000);
    } finally {
      this.busyLabel = "";
      this.renderSide();
    }
  }

  private async insertChapters(): Promise<void> {
    if (!this.current || !this.chapters.length) return;
    const lines = ["## AI 章节导览", ""];
    for (const chapter of this.chapters) {
      const link = this.plugin.notes.timestampLink(this.current, chapter.time, `▶ ${formatTime(chapter.time)}`);
      lines.push(`- ${link} **${chapter.title}**${chapter.summary ? ` — ${chapter.summary}` : ""}`);
    }
    await this.plugin.notes.insert(lines.join("\n"), this.current);
    new Notice("章节已插入笔记");
  }

  // ---------- clips ----------

  private renderClipsPanel(panel: HTMLElement): void {
    const video = this.current as VideoItem;
    const head = panel.createDiv({ cls: "vnp-panel-head" });
    const titleWrap = head.createDiv({ cls: "vnp-panel-title-wrap" });
    titleWrap.createDiv({ cls: "vnp-panel-title", text: "视频收藏集" });
    titleWrap.createSpan({ cls: "vnp-badge", text: `${this.clips.length} 张卡片` });
    const tools = head.createDiv({ cls: "vnp-panel-tools" });
    this.panelButton(tools, "收藏当前画面", () => void this.collectCurrentFrame(), true);

    const search = panel.createEl("input", {
      cls: "vnp-search vnp-clip-search",
      attr: { type: "search", placeholder: "搜索标题、笔记、OCR、标签…", value: this.clipQuery },
    });
    const cards: HTMLElement[] = [];
    search.addEventListener("input", () => {
      this.clipQuery = search.value;
      const query = search.value.trim().toLowerCase();
      for (const card of cards) {
        card.toggleClass("is-hidden", Boolean(query) && !(card.dataset.search || "").includes(query));
      }
    });

    if (!this.clips.length) {
      const empty = panel.createDiv({ cls: "vnp-empty" });
      empty.createDiv({ cls: "vnp-empty-title", text: "收藏集还是空的" });
      empty.createDiv({
        cls: "vnp-empty-text",
        text: "播放时点「收藏」，当前画面、台词与 OCR 文字会变成一张可回跳的卡片。",
      });
      this.panelButton(empty, "收藏当前画面", () => void this.collectCurrentFrame(), true);
      return;
    }

    const list = panel.createDiv({ cls: "vnp-clip-list" });
    for (const clip of this.clips) {
      const card = list.createDiv({ cls: "vnp-clip-card" });
      card.dataset.search = `${clip.title} ${clip.note} ${clip.ocrText || ""} ${clip.tags.join(" ")}`.toLowerCase();
      if (this.clipQuery.trim() && !(card.dataset.search || "").includes(this.clipQuery.trim().toLowerCase())) {
        card.addClass("is-hidden");
      }
      const thumb = card.createDiv({ cls: "vnp-clip-thumb" });
      if (clip.imagePath) {
        thumb.createEl("img", {
          attr: { src: this.app.vault.adapter.getResourcePath(clip.imagePath), alt: clip.title, loading: "lazy" },
        });
      } else {
        const [c1, c2] = gradientFor(clip.id);
        thumb.style.background = `linear-gradient(135deg, ${c1}, ${c2})`;
      }
      thumb.createSpan({ cls: "vnp-clip-time", text: formatTime(clip.time) });
      const body = card.createDiv({ cls: "vnp-clip-body" });
      const titleRow = body.createDiv({ cls: "vnp-clip-title-row" });
      titleRow.createDiv({ cls: "vnp-clip-title", text: clip.title });
      titleRow.createSpan({ cls: "vnp-clip-source", text: this.plugin.notes.sourceLabel(video) });
      if (clip.ocrText) {
        const ocr = body.createDiv({ cls: "vnp-clip-ocr" });
        ocr.createSpan({ cls: "vnp-clip-label", text: "OCR" });
        ocr.createSpan({ text: truncate(clip.ocrText, 180) });
      }
      if (clip.note) body.createDiv({ cls: "vnp-clip-note", text: truncate(clip.note, 180) });
      if (clip.tags.length) {
        const tags = body.createDiv({ cls: "vnp-tags" });
        for (const tag of clip.tags) tags.createSpan({ cls: "vnp-tag", text: `#${tag}` });
      }
      const actions = body.createDiv({ cls: "vnp-clip-actions" });
      this.panelButton(actions, "回跳", () => this.seekTo(clip.time));
      this.panelButton(actions, "OCR 识别", () => void this.runClipOcr(clip));
      this.panelButton(actions, "AI 问答", () => void this.openClipInQa(clip));
      this.panelButton(actions, "编辑", () => void this.editClip(clip));
      this.panelButton(actions, "插入笔记", () => void this.insertClip(clip));
      this.panelButton(actions, "删除", () => this.deleteClip(clip)).addClass("is-danger");
      cards.push(card);
    }
  }

  private async runClipOcr(clip: Clip, silent = false): Promise<void> {
    if (!clip.imagePath) {
      new Notice("这张卡片没有截图，无法 OCR");
      return;
    }
    this.busyLabel = "正在识别画面文字…";
    this.renderSide();
    try {
      const image = await this.imageDataUrl(clip.imagePath);
      clip.ocrText = await this.plugin.ocr.recognize(image);
      this.plugin.store.updateClip(clip);
      this.clips = this.plugin.store.getClips(clip.videoId);
      if (!silent) new Notice("OCR 识别完成");
    } catch (err) {
      new Notice((err as Error).message, 8000);
    } finally {
      this.busyLabel = "";
      this.renderSide();
    }
  }

  private async openClipInQa(clip: Clip): Promise<void> {
    if (!clip.imagePath) {
      new Notice("这张卡片没有截图");
      return;
    }
    try {
      const dataUrl = await this.imageDataUrl(clip.imagePath);
      this.pendingRoi = {
        dataUrl,
        time: clip.time,
        from: Math.max(0, clip.time - 30),
        to: clip.time + 30,
        count: this.countSegments(clip.time - 30, clip.time + 30),
      };
      this.qaQuestion = `请结合前后 30 秒台词，精讲这个片段：${clip.title}`;
      this.panelTab = "qa";
      this.renderSide();
      await this.askRoi(this.qaQuestion);
    } catch (err) {
      new Notice((err as Error).message, 8000);
    }
  }

  private async editClip(clip: Clip): Promise<void> {
    const draft = await new ClipEditModal(this.app, {
      title: clip.title,
      note: clip.note,
      tags: clip.tags.map((tag) => `#${tag}`).join(" "),
    }).openAndWait();
    if (!draft) return;
    clip.title = draft.title.trim() || clip.title;
    clip.note = draft.note;
    clip.tags = draft.tags
      .split(/[\s,，]+/)
      .map((tag) => tag.replace(/^#/, "").trim())
      .filter(Boolean);
    this.plugin.store.updateClip(clip);
    this.clips = this.plugin.store.getClips(clip.videoId);
    this.renderSide();
    new Notice("卡片已更新");
  }

  private async insertClip(clip: Clip): Promise<void> {
    if (!this.current) return;
    await this.plugin.notes.insert(this.plugin.notes.clipMarkdown(clip, this.current), this.current);
    new Notice("卡片已插入笔记");
  }

  private deleteClip(clip: Clip): void {
    this.confirm(`删除卡片「${clip.title}」？`, () => {
      this.plugin.store.removeClip(clip.id);
      this.clips = this.plugin.store.getClips(clip.videoId);
      this.renderSide();
    });
  }

  // ---------- QA ----------

  private renderQaPanel(panel: HTMLElement): void {
    const head = panel.createDiv({ cls: "vnp-panel-head" });
    const titleWrap = head.createDiv({ cls: "vnp-panel-title-wrap" });
    titleWrap.createDiv({ cls: "vnp-panel-title", text: "识屏问答" });
    titleWrap.createSpan({ cls: "vnp-badge vnp-badge-accent", text: "画面 + 前后 30 秒台词" });
    const tools = head.createDiv({ cls: "vnp-panel-tools" });
    this.panelButton(tools, "当前画面", () => void this.captureCurrentForQa(), true);
    this.panelButton(tools, "框选画面", () => this.startRoiSelection(), true);

    if (this.pendingRoi) {
      const roi = panel.createDiv({ cls: "vnp-roi-card" });
      roi.createDiv({ cls: "vnp-roi-preview" }).createEl("img", {
        attr: { src: this.pendingRoi.dataUrl, alt: "框选区域" },
      });
      const meta = roi.createDiv({ cls: "vnp-roi-meta" });
      meta.createSpan({ cls: "vnp-roi-time", text: `[${formatTime(this.pendingRoi.time)}] ${this.pendingRoi.label || "局部框选 ROI"}` });
      meta.createSpan({
        cls: "vnp-roi-lines",
        text: `提取 ${formatTime(this.pendingRoi.from)}-${formatTime(this.pendingRoi.to)} 台词（${this.pendingRoi.count} 句）`,
      });
      const chain = roi.createDiv({ cls: "vnp-model-chain" });
      chain.createSpan({ text: `识图 ${this.plugin.settings.visionModel}` });
      chain.createSpan({ cls: "vnp-chain-arrow", text: "→" });
      chain.createSpan({ text: `问答 ${this.plugin.settings.chatModel}` });
    } else {
      const hint = panel.createDiv({ cls: "vnp-roi-hint" });
      hint.createDiv({ cls: "vnp-empty-title", text: "直接截画面提问" });
      hint.createDiv({
        cls: "vnp-empty-text",
        text: "点「当前画面」截取整帧，或点「框选画面」拖一个框；AI 会同时读取画面和前后 30 秒台词，再回答问题。",
      });
    }

    const question = panel.createEl("textarea", {
      cls: "vnp-question",
      attr: { rows: "2", placeholder: "想问什么？例如：为什么要除以根号 d？" },
    });
    question.value = this.qaQuestion;
    question.addEventListener("input", () => {
      this.qaQuestion = question.value;
    });
    const templates = panel.createDiv({ cls: "vnp-templates" });
    const templateList: Array<[string, string]> = [
      ["结合台词精讲", "请结合前后台词，精讲框选内容在讲什么。"],
      ["提取 LaTeX 公式", "请提取框选画面里的公式，用 LaTeX 输出，并解释每个符号。"],
      ["提取代码 / 表格", "请提取框选画面里的代码或表格，保持结构。"],
      ["总结全片框架", "请总结整段视频的知识框架与讲解顺序。"],
    ];
    for (const [label, prompt] of templateList) {
      const btn = this.panelButton(templates, label, () => {
        this.qaQuestion = prompt;
        question.value = prompt;
        if (label === "总结全片框架" && !this.pendingRoi) {
          void this.generateSummary();
          return;
        }
        void this.askRoi(prompt);
      });
      btn.disabled = this.busy || (label !== "总结全片框架" && !this.pendingRoi);
    }
    const askRow = panel.createDiv({ cls: "vnp-ask-row" });
    const ask = this.panelButton(askRow, this.busy ? "思考中…" : "提问", () => void this.askRoi(this.qaQuestion), true);
    ask.disabled = this.busy;
    if (this.pendingRoi) {
      this.panelButton(askRow, "清空框选", () => {
        this.pendingRoi = null;
        this.renderSide();
      });
    }
    if (!this.plugin.ai.visionConfigured) {
      askRow.createSpan({ cls: "vnp-muted", text: "先在设置里填写 AI Key 与识图模型" });
    }

    if (!this.qaRecords.length) {
      const empty = panel.createDiv({ cls: "vnp-empty" });
      empty.createDiv({ cls: "vnp-empty-title", text: "还没有问答记录" });
      empty.createDiv({ cls: "vnp-empty-text", text: "识屏回答会保留时间戳和模型链，可以随时插入笔记。" });
      return;
    }
    const list = panel.createDiv({ cls: "vnp-qa-list" });
    for (const record of this.qaRecords) {
      const card = list.createDiv({ cls: "vnp-qa-card" });
      const cardHead = card.createDiv({ cls: "vnp-qa-head" });
      cardHead.createSpan({ cls: "vnp-qa-time", text: formatTime(record.time) });
      cardHead.createSpan({ cls: "vnp-qa-question", text: record.question });
      const image = this.qaImages.get(record.id);
      if (image || record.imagePath) {
        card.createEl("img", {
          cls: "vnp-qa-image",
          attr: { src: image || this.app.vault.adapter.getResourcePath(record.imagePath as string), alt: "识屏截图" },
        });
      }
      const chain = card.createDiv({ cls: "vnp-model-chain" });
      if (record.visionModel) chain.createSpan({ text: `识图 ${record.visionModel}` });
      if (record.chatModel) {
        if (record.visionModel) chain.createSpan({ cls: "vnp-chain-arrow", text: "→" });
        chain.createSpan({ text: `问答 ${record.chatModel}` });
      }
      card.createDiv({ cls: "vnp-qa-answer", text: record.answer });
      const actions = card.createDiv({ cls: "vnp-clip-actions" });
      this.panelButton(actions, "插入笔记", () => void this.insertQa(record, false));
      this.panelButton(actions, "连图入笔记", () => void this.insertQa(record, true));
      this.panelButton(actions, "收藏卡片", () => void this.collectQa(record));
      this.panelButton(actions, "复制", () => void this.copyQa(record));
      this.panelButton(actions, "删除", () => this.deleteQa(record)).addClass("is-danger");
    }
  }

  private async askRoi(question: string): Promise<void> {
    const video = this.current;
    if (!video) return;
    const prompt = question.trim() || "请结合台词讲解框选内容";
    if (!this.pendingRoi) {
      if (prompt.includes("总结")) return void (await this.generateSummary());
      new Notice("先点「框选画面」圈出要问的区域");
      return;
    }
    const doc: TranscriptDoc =
      this.transcript || { videoId: video.id, source: "manual", segments: [], createdAt: Date.now() };
    const roi = this.pendingRoi;
    this.busyLabel = "识图模型读取画面，问答模型结合台词…";
    this.renderSide();
    try {
      const result = await this.plugin.features.roi(video, doc, roi.dataUrl, prompt, roi.time);
      roi.from = result.from;
      roi.to = result.to;
      roi.count = result.count;
      const record: QaRecord = {
        id: uid("qa"),
        videoId: video.id,
        time: roi.time,
        question: prompt,
        answer: result.answer,
        visionText: result.vision,
        visionModel: this.plugin.settings.visionModel,
        chatModel: this.plugin.settings.chatModel,
        createdAt: Date.now(),
      };
      this.qaImages.set(record.id, roi.dataUrl);
      await this.plugin.store.addQa(record);
      this.qaRecords = await this.plugin.store.getQa(video.id);
      this.setStatus("");
    } catch (err) {
      const message = (err as Error).message || "识屏问答失败";
      new Notice(message, 9000);
      this.setStatus(message, "error");
    } finally {
      this.busyLabel = "";
      this.renderSide();
    }
  }

  private async saveQaImage(record: QaRecord): Promise<QaRecord> {
    if (!this.current) return record;
    const dataUrl = this.qaImages.get(record.id);
    if (!dataUrl || record.imagePath) return record;
    const image = await this.plugin.notes.savePng(dataUrl, this.current, record.time, "识屏");
    const updated = { ...record, imagePath: image.path };
    await this.plugin.store.removeQa(record.videoId, record.id);
    await this.plugin.store.addQa(updated);
    this.qaRecords = await this.plugin.store.getQa(record.videoId);
    return updated;
  }

  private async insertQa(record: QaRecord, withImage: boolean): Promise<void> {
    if (!this.current) return;
    let target = record;
    if (withImage) {
      try {
        target = await this.saveQaImage(record);
      } catch (err) {
        new Notice((err as Error).message, 8000);
        return;
      }
    }
    await this.plugin.notes.insert(this.plugin.notes.qaMarkdown(target, this.current), this.current);
    new Notice(withImage ? "问答与截图已插入笔记" : "问答已插入笔记");
  }

  private async collectQa(record: QaRecord): Promise<void> {
    const video = this.current;
    if (!video) return;
    try {
      const saved = await this.saveQaImage(record);
      const clip: Clip = {
        id: uid("clip"),
        videoId: video.id,
        time: record.time,
        title: truncate(record.question, 36),
        note: record.answer,
        tags: ["识屏"],
        imagePath: saved.imagePath,
        createdAt: Date.now(),
      };
      this.plugin.store.addClip(clip);
      this.clips = this.plugin.store.getClips(video.id);
      this.panelTab = "clips";
      this.renderSide();
      new Notice("已收藏为卡片");
    } catch (err) {
      new Notice((err as Error).message, 8000);
    }
  }

  private async copyQa(record: QaRecord): Promise<void> {
    try {
      await navigator.clipboard.writeText(record.answer);
      new Notice("回答已复制");
    } catch {
      new Notice("复制失败");
    }
  }

  private deleteQa(record: QaRecord): void {
    this.confirm("删除这条识屏问答？", () => {
      void this.plugin.store.removeQa(record.videoId, record.id).then(async () => {
        this.qaRecords = await this.plugin.store.getQa(record.videoId);
        this.qaImages.delete(record.id);
        this.renderSide();
      });
    });
  }

  // ---------- ROI ----------

  startRoiSelection(): void {
    const player = this.player;
    if (!player?.isVideo) {
      new Notice("先播放一个可截帧的本地视频");
      return;
    }
    if (this.roiLayer) return;
    const stage = player.el.querySelector(".vnp-stage") as HTMLElement | null;
    if (!stage) return;
    this.panelTab = "qa";
    this.renderSide();
    const layer = stage.createDiv({ cls: "vnp-roi-layer" });
    this.roiLayer = layer;
    const box = layer.createDiv({ cls: "vnp-roi-box" });
    box.hide();
    const bounds = stage.getBoundingClientRect();
    let startX = 0;
    let startY = 0;
    let dragging = false;
    const point = (evt: MouseEvent) => ({
      x: Math.min(Math.max(evt.clientX - bounds.left, 0), bounds.width),
      y: Math.min(Math.max(evt.clientY - bounds.top, 0), bounds.height),
    });
    const draw = (x1: number, y1: number, x2: number, y2: number) => {
      box.style.left = `${Math.min(x1, x2)}px`;
      box.style.top = `${Math.min(y1, y2)}px`;
      box.style.width = `${Math.abs(x2 - x1)}px`;
      box.style.height = `${Math.abs(y2 - y1)}px`;
    };
    const onKey = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") cleanup();
    };
    const cleanup = () => {
      layer.remove();
      this.roiLayer = null;
      window.removeEventListener("keydown", onKey, true);
    };
    layer.addEventListener("mousedown", (evt) => {
      if (evt.button !== 0) return;
      const p = point(evt);
      startX = p.x;
      startY = p.y;
      dragging = true;
      draw(startX, startY, startX, startY);
      box.show();
      evt.preventDefault();
    });
    layer.addEventListener("mousemove", (evt) => {
      if (dragging) {
        const p = point(evt);
        draw(startX, startY, p.x, p.y);
      }
    });
    layer.addEventListener("mouseup", (evt) => {
      if (!dragging) return;
      dragging = false;
      const p = point(evt);
      const left = Math.min(startX, p.x);
      const top = Math.min(startY, p.y);
      const width = Math.abs(p.x - startX);
      const height = Math.abs(p.y - startY);
      cleanup();
      if (width >= 12 && height >= 12) void this.captureRoi(left + bounds.left, top + bounds.top, width, height);
    });
    window.addEventListener("keydown", onKey, true);
    this.setStatus("拖出一个框，松开后即可提问；Esc 取消");
  }

  private async captureCurrentForQa(): Promise<void> {
    const player = this.player;
    if (!player?.isVideo) {
      new Notice("先播放一个可截帧的本地视频");
      return;
    }
    try {
      const time = player.getTime();
      const dataUrl = await player.captureFrame(1600);
      this.pendingRoi = {
        dataUrl,
        time,
        from: Math.max(0, time - 30),
        to: time + 30,
        count: this.countSegments(time - 30, time + 30),
        label: "当前画面",
      };
      this.panelTab = "qa";
      this.setStatus("已截取当前画面，输入问题或点一个模板");
      this.renderSide();
      window.setTimeout(() => {
        const input = this.sideEl.querySelector(".vnp-question") as HTMLTextAreaElement | null;
        input?.focus();
      }, 30);
    } catch (err) {
      new Notice((err as Error).message, 8000);
      this.setStatus((err as Error).message, "error");
    }
  }

  private async captureRoi(x: number, y: number, width: number, height: number): Promise<void> {
    const player = this.player;
    if (!player) return;
    try {
      const dataUrl = await player.captureSelection({ x, y, width, height }, 1600);
      const time = player.getTime();
      this.pendingRoi = {
        dataUrl,
        time,
        from: Math.max(0, time - 30),
        to: time + 30,
        count: this.countSegments(time - 30, time + 30),
        label: "局部框选 ROI",
      };
      this.panelTab = "qa";
      this.setStatus("已框选，输入问题或点一个模板");
      this.renderSide();
    } catch (err) {
      new Notice((err as Error).message, 8000);
      this.setStatus((err as Error).message, "error");
    }
  }

  private countSegments(from: number, to: number): number {
    if (!this.transcript) return 0;
    return this.transcript.segments.filter((segment) => segment.end >= from && segment.start <= to).length;
  }

  private async imageDataUrl(path: string): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error("找不到图片文件");
    const buffer = await this.app.vault.readBinary(file);
    return `data:image/png;base64,${Buffer.from(buffer).toString("base64")}`;
  }
}

function sourceShort(video: VideoItem): string {
  switch (video.source) {
    case "bilibili":
      return "B站";
    case "vault":
      return "库内";
    case "local":
      return "本地";
    default:
      return "网页";
  }
}

function transcriptSourceLabel(doc: TranscriptDoc): string {
  switch (doc.source) {
    case "bilibili":
      return "B站 AI 字幕";
    case "sidecar":
      return "本地字幕";
    case "asr":
      return "AI 语音转写";
    case "whisper":
      return "本地 Whisper";
    default:
      return "逐字稿";
  }
}

interface ClipDraft {
  title: string;
  note: string;
  tags: string;
}

class TextPromptModal extends Modal {
  private settled = false;
  private resolver: ((value: string | null) => void) | null = null;

  constructor(
    app: App,
    private heading: string,
    private placeholder: string,
    private initial = "",
    private multiline = false,
  ) {
    super(app);
  }

  openAndWait(): Promise<string | null> {
    return new Promise((resolve) => {
      this.resolver = resolve;
      this.open();
    });
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    const input = this.multiline
      ? this.contentEl.createEl("textarea", { cls: "vnp-modal-input" })
      : this.contentEl.createEl("input", { cls: "vnp-modal-input", attr: { type: "text" } });
    input.value = this.initial;
    if (input instanceof HTMLTextAreaElement) {
      input.rows = 4;
      input.placeholder = this.placeholder;
    }
    input.addEventListener("keydown", (evt) => {
      const key = (evt as KeyboardEvent).key;
      const withModifier = (evt as KeyboardEvent).ctrlKey || (evt as KeyboardEvent).metaKey;
      if (key === "Enter" && (!this.multiline || withModifier)) {
        evt.preventDefault();
        this.submit(input.value);
      }
    });
    const row = this.contentEl.createDiv({ cls: "vnp-modal-actions" });
    row.createEl("button", { cls: "vnp-btn", text: "取消" }).addEventListener("click", () => this.close());
    row.createEl("button", { cls: "vnp-btn is-primary", text: "确定" }).addEventListener("click", () =>
      this.submit(input.value),
    );
    window.setTimeout(() => {
      input.focus();
      if (input instanceof HTMLInputElement) input.select();
    }, 30);
  }

  private submit(value: string): void {
    if (this.settled) return;
    this.settled = true;
    this.resolver?.(value);
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.settled) {
      this.settled = true;
      this.resolver?.(null);
    }
  }
}

class ClipEditModal extends Modal {
  private settled = false;
  private resolver: ((value: ClipDraft | null) => void) | null = null;
  private titleInput!: HTMLInputElement;
  private noteInput!: HTMLTextAreaElement;
  private tagsInput!: HTMLInputElement;

  constructor(
    app: App,
    private draft: ClipDraft,
  ) {
    super(app);
  }

  openAndWait(): Promise<ClipDraft | null> {
    return new Promise((resolve) => {
      this.resolver = resolve;
      this.open();
    });
  }

  onOpen(): void {
    this.titleEl.setText("收藏这张卡片");
    this.contentEl.createDiv({ cls: "vnp-field-label", text: "标题" });
    this.titleInput = this.contentEl.createEl("input", { cls: "vnp-modal-input", attr: { type: "text" } });
    this.titleInput.value = this.draft.title;
    this.contentEl.createDiv({ cls: "vnp-field-label", text: "笔记" });
    this.noteInput = this.contentEl.createEl("textarea", { cls: "vnp-modal-input", attr: { rows: "4" } });
    this.noteInput.value = this.draft.note;
    this.contentEl.createDiv({ cls: "vnp-field-label", text: "标签（空格分隔）" });
    this.tagsInput = this.contentEl.createEl("input", { cls: "vnp-modal-input", attr: { type: "text" } });
    this.tagsInput.value = this.draft.tags;
    const row = this.contentEl.createDiv({ cls: "vnp-modal-actions" });
    row.createEl("button", { cls: "vnp-btn", text: "取消" }).addEventListener("click", () => this.close());
    row.createEl("button", { cls: "vnp-btn is-primary", text: "保存卡片" }).addEventListener("click", () =>
      this.submit({ title: this.titleInput.value, note: this.noteInput.value, tags: this.tagsInput.value }),
    );
    window.setTimeout(() => this.titleInput.focus(), 30);
  }

  private submit(value: ClipDraft): void {
    if (this.settled) return;
    this.settled = true;
    this.resolver?.(value);
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.settled) {
      this.settled = true;
      this.resolver?.(null);
    }
  }
}

class ConfirmModal extends Modal {
  private settled = false;
  private resolver: ((value: boolean) => void) | null = null;

  constructor(
    app: App,
    private message: string,
  ) {
    super(app);
  }

  openAndWait(): Promise<boolean> {
    return new Promise((resolve) => {
      this.resolver = resolve;
      this.open();
    });
  }

  onOpen(): void {
    this.titleEl.setText("确认");
    this.contentEl.createDiv({ cls: "vnp-modal-text", text: this.message });
    const row = this.contentEl.createDiv({ cls: "vnp-modal-actions" });
    row.createEl("button", { cls: "vnp-btn", text: "取消" }).addEventListener("click", () => this.close());
    row.createEl("button", { cls: "vnp-btn is-danger", text: "确认" }).addEventListener("click", () =>
      this.submit(true),
    );
  }

  private submit(value: boolean): void {
    if (this.settled) return;
    this.settled = true;
    this.resolver?.(value);
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.settled) {
      this.settled = true;
      this.resolver?.(false);
    }
  }
}

class ResultModal extends Modal {
  constructor(
    app: App,
    private heading: string,
    private text: string,
    private onInsert: () => Promise<void> | void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    this.contentEl.createDiv({ cls: "vnp-result-text", text: this.text });
    const row = this.contentEl.createDiv({ cls: "vnp-modal-actions" });
    row.createEl("button", { cls: "vnp-btn", text: "复制" }).addEventListener("click", () => {
      void navigator.clipboard.writeText(this.text);
    });
    row.createEl("button", { cls: "vnp-btn is-primary", text: "插入笔记" }).addEventListener("click", () => {
      void Promise.resolve(this.onInsert()).then(() => this.close());
    });
    row.createEl("button", { cls: "vnp-btn", text: "关闭" }).addEventListener("click", () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}


