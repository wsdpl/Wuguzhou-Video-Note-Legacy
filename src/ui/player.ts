import { formatTime, clamp } from "../core/util";
import type { VideoNoteSettings } from "../settings";

export interface PlayerSource {
  kind: "video" | "iframe";
  src: string;
  degraded?: boolean;
  note?: string;
}

export interface AbLoopState {
  a: number | null;
  b: number | null;
  active: boolean;
}

export interface PlayerCallbacks {
  onTime?: (time: number, duration: number) => void;
  onDuration?: (duration: number) => void;
  onPlayState?: (playing: boolean) => void;
  onError?: (message: string) => void;
  onInsertLoop?: (a: number, b: number) => void;
  onAbChange?: (state: AbLoopState) => void;
}

interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class VideoPlayer {
  readonly el: HTMLElement;
  private stage: HTMLElement;
  private stageInner: HTMLElement;
  private subtitleEl: HTMLElement;
  private badgeEl: HTMLElement;
  private video: HTMLVideoElement | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private playBtn!: HTMLButtonElement;
  private timeEl!: HTMLElement;
  private seekBar!: HTMLInputElement;
  private ccBtn!: HTMLButtonElement;
  private speedSelect!: HTMLSelectElement;
  private fsBtn!: HTMLButtonElement;
  private abBar!: HTMLElement;
  private abLabel!: HTMLElement;
  private abA!: HTMLButtonElement;
  private abB!: HTMLButtonElement;
  private abState: AbLoopState = { a: null, b: null, active: false };
  private subtitlesOn = true;

  constructor(
    container: HTMLElement,
    private getSettings: () => VideoNoteSettings,
    private callbacks: PlayerCallbacks = {},
  ) {
    this.el = container.createDiv({ cls: "vnp-player" });
    this.stage = this.el.createDiv({ cls: "vnp-stage" });
    this.stage.tabIndex = 0;
    this.stage.setAttribute("aria-label", "视频画面：点击播放或暂停");
    this.stage.addEventListener("click", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (!this.video || !target) return;
      if (target.closest(".vnp-roi-layer, button, input, select, textarea")) return;
      this.stage.focus();
      this.togglePlay();
    });
    this.stageInner = this.stage.createDiv({ cls: "vnp-stage-inner" });
    this.subtitleEl = this.stage.createDiv({ cls: "vnp-subtitle" });
    this.badgeEl = this.stage.createDiv({ cls: "vnp-stage-badge" });
    this.badgeEl.hide();
    this.subtitleEl.hide();

    this.abBar = this.el.createDiv({ cls: "vnp-abbar" });
    this.abBar.hide();
    this.abLabel = this.abBar.createSpan({ cls: "vnp-ab-label" });
    this.abA = this.abBar.createEl("button", { cls: "vnp-ab-btn", text: "A" });
    this.abB = this.abBar.createEl("button", { cls: "vnp-ab-btn", text: "B" });
    const insert = this.abBar.createEl("button", { cls: "vnp-ab-btn ghost", text: "插入笔记" });
    const exit = this.abBar.createEl("button", { cls: "vnp-ab-btn ghost", text: "退出" });
    insert.addEventListener("click", () => {
      if (this.abState.a != null && this.abState.b != null) {
        this.callbacks.onInsertLoop?.(this.abState.a, this.abState.b);
      }
    });
    exit.addEventListener("click", () => this.clearAbLoop());
    this.abA.addEventListener("click", () => this.setAbA());
    this.abB.addEventListener("click", () => this.setAbB());

    const controls = this.el.createDiv({ cls: "vnp-controls" });
    this.playBtn = controls.createEl("button", { cls: "vnp-icon-btn vnp-play", attr: { "aria-label": "播放/暂停" } });
    this.playBtn.innerHTML = playIcon();
    this.playBtn.addEventListener("click", () => this.togglePlay());
    this.timeEl = controls.createSpan({ cls: "vnp-time", text: "00:00 / 00:00" });
    this.seekBar = controls.createEl("input", {
      cls: "vnp-seek",
      attr: { type: "range", min: "0", max: "1000", step: "0.1", value: "0" },
    });
    this.seekBar.addEventListener("input", () => {
      if (!this.video) return;
      const duration = this.video.duration || 0;
      if (duration > 0) this.video.currentTime = (Number(this.seekBar.value) / 1000) * duration;
    });
    this.ccBtn = controls.createEl("button", { cls: "vnp-icon-btn vnp-cc is-on", text: "CC" });
    this.ccBtn.addEventListener("click", () => this.toggleSubtitles());
    this.speedSelect = controls.createEl("select", { cls: "vnp-speed", attr: { "aria-label": "播放速度" } });
    for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
      const label = rate % 1 ? `${rate.toFixed(2).replace(/0$/, "")}x` : `${rate}x`;
      const option = this.speedSelect.createEl("option", { text: label });
      option.value = String(rate);
    }
    this.speedSelect.value = String(this.getSettings().defaultSpeed || 1);
    this.speedSelect.addEventListener("change", () => this.setRate(Number(this.speedSelect.value)));
    this.fsBtn = controls.createEl("button", { cls: "vnp-icon-btn", attr: { "aria-label": "全屏" } });
    this.fsBtn.innerHTML = fullscreenIcon();
    this.fsBtn.addEventListener("click", () => void this.toggleFullscreen());
    this.applySettings();
  }

  applySettings(): void {
    const settings = this.getSettings();
    this.el.style.setProperty("--vnp-subtitle-size", `${settings.subtitleFontSize || 17}px`);
    if (this.video) this.video.playbackRate = settings.defaultSpeed || 1;
    this.speedSelect.value = String(settings.defaultSpeed || 1);
  }

  setSource(source: PlayerSource, startAt = 0, autoplay = false): void {
    this.resetMedia();
    if (source.kind === "iframe") {
      this.iframe = this.stageInner.createEl("iframe", {
        cls: "vnp-iframe",
        attr: {
          src: source.src,
          allow: "autoplay; fullscreen; picture-in-picture",
          allowfullscreen: "true",
          frameborder: "0",
          scrolling: "no",
        },
      });
      this.badgeEl.setText(source.note || "嵌入播放模式");
      this.badgeEl.show();
      this.setControlsEnabled(false);
      this.timeEl.setText("嵌入播放");
      return;
    }
    this.badgeEl.hide();
    this.setControlsEnabled(true);
    const video = this.stageInner.createEl("video", {
      cls: "vnp-video",
      attr: { playsinline: "true", preload: "metadata", crossorigin: "anonymous" },
    });
    this.video = video;
    video.addEventListener("loadedmetadata", () => {
      const duration = video.duration || 0;
      this.callbacks.onDuration?.(duration);
      if (startAt > 0 && startAt < duration) video.currentTime = startAt;
      this.updateTime();
    });
    video.addEventListener("timeupdate", () => this.onTimeUpdate());
    video.addEventListener("seeked", () => this.updateTime());
    video.addEventListener("play", () => {
      this.playBtn.innerHTML = pauseIcon();
      this.callbacks.onPlayState?.(true);
    });
    video.addEventListener("pause", () => {
      this.playBtn.innerHTML = playIcon();
      this.callbacks.onPlayState?.(false);
    });
    video.addEventListener("ended", () => {
      this.playBtn.innerHTML = playIcon();
      this.callbacks.onPlayState?.(false);
    });
    video.addEventListener("error", () => {
      const message = mediaErrorMessage(video.error);
      this.callbacks.onError?.(message);
    });
    video.src = source.src;
    video.playbackRate = this.getSettings().defaultSpeed || 1;
    if (autoplay) {
      void video.play().catch(() => {
        // Autoplay may be blocked; user can press play.
      });
    }
  }

  private onTimeUpdate(): void {
    if (!this.video) return;
    const time = this.video.currentTime;
    const duration = this.video.duration || 0;
    this.updateTime();
    this.callbacks.onTime?.(time, duration);
    if (
      this.abState.active &&
      this.abState.a != null &&
      this.abState.b != null &&
      time >= this.abState.b - 0.04
    ) {
      this.video.currentTime = this.abState.a;
      if (this.video.paused) void this.video.play();
    }
  }

  private updateTime(): void {
    if (!this.video) return;
    const duration = this.video.duration || 0;
    const time = this.video.currentTime || 0;
    this.timeEl.setText(`${formatTime(time)} / ${formatTime(duration)}`);
    if (duration > 0) this.seekBar.value = String((time / duration) * 1000);
  }

  togglePlay(): void {
    if (!this.video) return;
    if (this.video.paused) void this.video.play();
    else this.video.pause();
  }

  play(): void {
    if (this.video) void this.video.play().catch(() => undefined);
  }

  pause(): void {
    this.video?.pause();
  }

  seek(time: number): void {
    if (!this.video) return;
    const duration = this.video.duration || 0;
    this.video.currentTime = clamp(time, 0, duration || time);
    this.updateTime();
  }

  nudge(delta: number): void {
    if (!this.video) return;
    this.seek((this.video.currentTime || 0) + delta);
  }

  getTime(): number {
    return this.video?.currentTime || 0;
  }

  getDuration(): number {
    return this.video?.duration || 0;
  }

  get isVideo(): boolean {
    return Boolean(this.video);
  }

  get isPlaying(): boolean {
    return Boolean(this.video && !this.video.paused);
  }

  setRate(rate: number): void {
    if (this.video) this.video.playbackRate = rate;
    this.speedSelect.value = String(rate);
  }

  getVolume(): number {
    return this.video?.volume ?? 1;
  }

  setVolume(volume: number): number {
    if (!this.video) return 1;
    const next = clamp(volume, 0, 1);
    this.video.volume = next;
    this.video.muted = next === 0;
    return next;
  }

  changeVolume(delta: number): number {
    return this.setVolume(this.getVolume() + delta);
  }

  toggleSubtitles(): void {
    this.subtitlesOn = !this.subtitlesOn;
    this.ccBtn.toggleClass("is-on", this.subtitlesOn);
    if (!this.subtitlesOn) this.subtitleEl.hide();
    else if (this.subtitleEl.getText()) this.subtitleEl.show();
  }

  setSubtitle(text: string | null): void {
    const clean = (text || "").trim();
    if (!clean) {
      this.subtitleEl.setText("");
      this.subtitleEl.hide();
      return;
    }
    this.subtitleEl.setText(clean);
    if (this.subtitlesOn) this.subtitleEl.show();
  }

  // ---------- A/B loop ----------

  setAbA(): void {
    if (!this.video) return;
    const time = this.video.currentTime;
    this.abState.a = time;
    if (this.abState.b != null && this.abState.b <= time) this.abState.b = null;
    this.abState.active = this.abState.a != null && this.abState.b != null;
    this.renderAb();
  }

  setAbB(): void {
    if (!this.video) return;
    const time = this.video.currentTime;
    this.abState.b = time;
    if (this.abState.a != null && this.abState.a >= time) this.abState.a = null;
    this.abState.active = this.abState.a != null && this.abState.b != null;
    this.renderAb();
  }

  showAbBar(): void {
    this.abBar.show();
    this.renderAb();
  }

  toggleAbBar(): void {
    if (this.abBar.isShown()) this.abBar.hide();
    else this.showAbBar();
  }

  clearAbLoop(): void {
    this.abState = { a: null, b: null, active: false };
    this.abBar.hide();
    this.callbacks.onAbChange?.({ ...this.abState });
  }

  getAbState(): AbLoopState {
    return { ...this.abState };
  }

  setAbRange(a: number, b: number): void {
    this.abState = { a, b, active: true };
    this.showAbBar();
    this.seek(a);
  }

  private renderAb(): void {
    const { a, b, active } = this.abState;
    this.abLabel.setText(
      active && a != null && b != null
        ? `循环 ${formatTime(a)}-${formatTime(b)}`
        : a != null && b != null
          ? `片段 ${formatTime(a)}-${formatTime(b)}`
          : "A/B 精听：播放到位置按 A，再按 B",
    );
    this.abA.setText(a != null ? `A ${formatTime(a)}` : "A 起点");
    this.abB.setText(b != null ? `B ${formatTime(b)}` : "B 终点");
    this.abA.toggleClass("is-set", a != null);
    this.abB.toggleClass("is-set", b != null);
    this.callbacks.onAbChange?.({ a, b, active });
  }

  onAbStateChange(cb: (state: AbLoopState) => void): void {
    this.callbacks.onAbChange = cb;
  }

  // ---------- capture ----------

  async captureFrame(maxWidth = 0): Promise<string> {
    const video = this.video;
    if (!video) throw new Error("当前是嵌入播放模式，无法截取画面");
    if (!video.videoWidth || !video.videoHeight) throw new Error("画面还没有准备好，请稍等一秒再试");
    const width = video.videoWidth;
    const height = video.videoHeight;
    const scale = maxWidth > 0 && width > maxWidth ? maxWidth / width : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建画布");
    try {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    } catch (err) {
      throw new Error(
        `截图失败（可能是跨域污染画布）：${(err as Error).message}。请使用本地缓存视频，或在设置中启用 yt-dlp 缓存。`,
      );
    }
  }

  async captureSelection(rect: SelectionRect, maxWidth = 1600): Promise<string> {
    const video = this.video;
    if (!video || !video.videoWidth) throw new Error("画面还没有准备好");
    const videoRect = video.getBoundingClientRect();
    const intrinsicW = video.videoWidth;
    const intrinsicH = video.videoHeight;
    const scale = Math.min(videoRect.width / intrinsicW, videoRect.height / intrinsicH);
    const contentW = intrinsicW * scale;
    const contentH = intrinsicH * scale;
    const offsetX = videoRect.left + (videoRect.width - contentW) / 2;
    const offsetY = videoRect.top + (videoRect.height - contentH) / 2;

    const left = Math.max(rect.x, offsetX);
    const top = Math.max(rect.y, offsetY);
    const right = Math.min(rect.x + rect.width, offsetX + contentW);
    const bottom = Math.min(rect.y + rect.height, offsetY + contentH);
    if (right - left < 8 || bottom - top < 8) throw new Error("框选区域太小，请重新框选");

    const sx = (left - offsetX) / scale;
    const sy = (top - offsetY) / scale;
    const sw = (right - left) / scale;
    const sh = (bottom - top) / scale;
    const outScale = Math.min(1, maxWidth / sw);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(sw * outScale));
    canvas.height = Math.max(1, Math.round(sh * outScale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建画布");
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  }

  // ---------- misc ----------

  private toggleFullscreen(): Promise<void> {
    if (document.fullscreenElement) return document.exitFullscreen();
    return this.el.requestFullscreen().catch(() => undefined);
  }

  private setControlsEnabled(enabled: boolean): void {
    this.seekBar.disabled = !enabled;
    this.playBtn.disabled = !enabled;
    this.ccBtn.disabled = !enabled;
    this.speedSelect.disabled = !enabled;
  }

  private resetMedia(): void {
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute("src");
      this.video.load();
      this.video.remove();
      this.video = null;
    }
    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
    this.stageInner.empty();
    this.subtitleEl.hide();
    this.setAbRangeInternalEmpty();
  }

  private setAbRangeInternalEmpty(): void {
    this.abState = { a: null, b: null, active: false };
    this.abBar.hide();
  }

  destroy(): void {
    this.resetMedia();
    this.el.remove();
  }
}

function playIcon(): string {
  return '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';
}

function pauseIcon(): string {
  return '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
}

function fullscreenIcon(): string {
  return '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4 9V4h5v2H6v3H4zm11-5h5v5h-2V6h-3V4zM4 15h2v3h3v2H4v-5zm16 0v5h-5v-2h3v-3h2z"/></svg>';
}

function mediaErrorMessage(error: MediaError | null): string {
  if (!error) return "视频加载失败";
  switch (error.code) {
    case MediaError.MEDIA_ERR_ABORTED:
      return "视频加载被中断";
    case MediaError.MEDIA_ERR_NETWORK:
      return "视频网络读取失败（本地媒体服务可能已停止）";
    case MediaError.MEDIA_ERR_DECODE:
      return "视频解码失败，可能是格式不受支持（建议 MP4/H.264）";
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return "无法播放该视频格式，建议转成 MP4/H.264";
    default:
      return "视频播放出错";
  }
}
