import { App, Modal, Notice, setIcon } from "obsidian";
import type { BilibiliSeason, VideoItem } from "../types";
import type { VideoNoteSettings } from "../settings";
import { formatTime, sanitizeFilename } from "../core/util";
import { bilibiliVideoUrl, fetchBilibiliMeta } from "../sources/bilibili";
import {
  fetchBiliFavFolders,
  fetchBiliFavVideos,
  fetchBiliNav,
  loadBilibiliCookies,
  type BiliFavFolder,
  type BiliFavVideo,
} from "../sources/bilibili-fav";

export class BiliFavModal extends Modal {
  private bodyEl!: HTMLElement;
  private importBtn!: HTMLButtonElement;
  private importPlayBtn!: HTMLButtonElement;
  private selected = new Set<string>();
  private videos: BiliFavVideo[] = [];
  private folder: BiliFavFolder | null = null;
  private loading = false;

  constructor(
    app: App,
    private settings: VideoNoteSettings,
    private group: string,
    private onAdd: (videos: VideoItem[], play: boolean) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("vnp-add-modal", "vnp-fav-modal");
    contentEl.createEl("h2", { text: "B站收藏夹" });
    contentEl.createEl("p", {
      cls: "vnp-muted",
      text: "读取当前 cookies.txt 对应账号的收藏夹；选择后批量加入视频库。",
    });

    this.bodyEl = contentEl.createDiv({ cls: "vnp-fav-body" });
    this.bodyEl.createDiv({ cls: "vnp-muted", text: "正在读取收藏夹…" });

    const actions = contentEl.createDiv({ cls: "vnp-modal-actions" });
    const cancel = actions.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());
    this.importBtn = actions.createEl("button", { text: "导入选中" });
    this.importBtn.disabled = true;
    this.importBtn.addEventListener("click", () => this.importVideos(false));
    this.importPlayBtn = actions.createEl("button", {
      cls: "mod-cta",
      text: "导入并播放",
    });
    this.importPlayBtn.disabled = true;
    this.importPlayBtn.addEventListener("click", () => this.importVideos(true));

    void this.loadFolders();
  }

  private async loadFolders(): Promise<void> {
    this.loading = true;
    this.selected.clear();
    this.videos = [];
    this.folder = null;
    this.updateButtons();
    try {
      const cookie = loadBilibiliCookies(this.settings);
      const nav = await fetchBiliNav(cookie);
      const folders = await fetchBiliFavFolders(nav.mid, cookie);
      if (!folders.length) {
        this.renderMessage("这个账号还没有收藏夹。");
        return;
      }
      this.bodyEl.empty();
      const head = this.bodyEl.createDiv({ cls: "vnp-fav-head" });
      head.createSpan({
        cls: "vnp-fav-user",
        text: `${nav.uname || "B站账号"} · ${folders.length} 个收藏夹`,
      });
      const list = this.bodyEl.createDiv({ cls: "vnp-fav-folders" });
      for (const folder of folders) {
        const card = list.createDiv({ cls: "vnp-fav-folder" });
        if (folder.cover) {
          const img = card.createEl("img", {
            cls: "vnp-fav-cover",
            attr: { src: folder.cover, referrerpolicy: "no-referrer", loading: "lazy" },
          });
          img.addEventListener("error", () => img.remove());
        }
        const info = card.createDiv({ cls: "vnp-fav-folder-info" });
        info.createDiv({ cls: "vnp-fav-folder-title", text: folder.title });
        info.createDiv({
          cls: "vnp-muted",
          text: `${folder.mediaCount} 个视频`,
        });
        const arrow = card.createSpan({ cls: "vnp-fav-arrow" });
        setIcon(arrow, "chevron-right");
        card.addEventListener("click", () => void this.loadVideos(folder));
      }
    } catch (err) {
      this.renderMessage((err as Error).message || "读取收藏夹失败", true);
    } finally {
      this.loading = false;
      this.updateButtons();
    }
  }

  private async loadVideos(folder: BiliFavFolder): Promise<void> {
    this.loading = true;
    this.folder = folder;
    this.selected.clear();
    this.videos = [];
    this.updateButtons();
    this.bodyEl.empty();
    this.bodyEl.createDiv({ cls: "vnp-muted", text: `正在读取「${folder.title}」…` });
    try {
      const cookie = loadBilibiliCookies(this.settings);
      const videos = await fetchBiliFavVideos(folder.id, cookie);
      this.videos = videos;
      for (const video of videos) this.selected.add(video.bvid);
      this.renderVideos();
    } catch (err) {
      this.renderMessage((err as Error).message || "读取收藏夹视频失败", true);
    } finally {
      this.loading = false;
      this.updateButtons();
    }
  }

  private renderVideos(): void {
    this.bodyEl.empty();
    const head = this.bodyEl.createDiv({ cls: "vnp-fav-head" });
    const back = head.createEl("button", { cls: "vnp-link-btn", text: "← 收藏夹" });
    back.addEventListener("click", () => void this.loadFolders());
    head.createSpan({ cls: "vnp-fav-user", text: this.folder?.title || "" });
    const tools = head.createDiv({ cls: "vnp-fav-tools" });
    const all = tools.createEl("button", { cls: "vnp-link-btn", text: "全选" });
    all.addEventListener("click", () => {
      for (const video of this.videos) this.selected.add(video.bvid);
      this.renderVideos();
      this.updateButtons();
    });
    const none = tools.createEl("button", { cls: "vnp-link-btn", text: "清空" });
    none.addEventListener("click", () => {
      this.selected.clear();
      this.renderVideos();
      this.updateButtons();
    });

    if (!this.videos.length) {
      this.bodyEl.createDiv({ cls: "vnp-muted", text: "这个收藏夹里没有视频。" });
      return;
    }

    const list = this.bodyEl.createDiv({ cls: "vnp-fav-videos" });
    for (const video of this.videos) {
      const row = list.createEl("label", { cls: "vnp-fav-video" });
      const checkbox = row.createEl("input", { attr: { type: "checkbox" } });
      checkbox.checked = this.selected.has(video.bvid);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) this.selected.add(video.bvid);
        else this.selected.delete(video.bvid);
        this.updateButtons();
      });
      if (video.cover) {
        const img = row.createEl("img", {
          cls: "vnp-fav-thumb",
          attr: { src: video.cover, referrerpolicy: "no-referrer", loading: "lazy" },
        });
        img.addEventListener("error", () => img.remove());
      }
      const info = row.createDiv({ cls: "vnp-fav-video-info" });
      info.createDiv({ cls: "vnp-fav-video-title", text: video.title });
      info.createDiv({
        cls: "vnp-muted",
        text: `${formatTime(video.duration)}${video.upper ? ` · ${video.upper}` : ""}`,
      });
    }
  }

  private renderMessage(message: string, error = false): void {
    this.bodyEl.empty();
    const box = this.bodyEl.createDiv({ cls: "vnp-fav-message" });
    box.createDiv({ cls: error ? "vnp-warn" : "vnp-muted", text: message });
    if (error) {
      box.createDiv({
        cls: "vnp-muted",
        text: "请检查 设置 → B站与视频源 → cookies.txt 路径，确认文件是 Netscape 格式且包含登录 Cookie。",
      });
    }
  }

  private updateButtons(): void {
    const disabled = this.loading || !this.selected.size;
    this.importBtn.disabled = disabled;
    this.importPlayBtn.disabled = disabled;
    this.importBtn.setText(`导入选中${this.selected.size ? ` (${this.selected.size})` : ""}`);
    this.importPlayBtn.setText(
      `导入并播放${this.selected.size ? ` (${this.selected.size})` : ""}`,
    );
  }

  private async importVideos(play: boolean): Promise<void> {
    if (!this.selected.size) {
      new Notice("先选择要导入的视频");
      return;
    }
    const chosen = this.videos.filter((video) => this.selected.has(video.bvid));
    this.loading = true;
    this.updateButtons();
    try {
      const metas = await mapLimit(chosen, 4, (video) =>
        fetchBilibiliMeta({ bvid: video.bvid, page: 1 }).catch(() => null),
      );
      const singles: BiliFavVideo[] = [];
      const seasons: SeasonEntry[] = [];
      metas.forEach((meta, index) => {
        const season = meta?.season;
        if (season && season.episodes.length > 1) seasons.push({ video: chosen[index], season });
        else singles.push(chosen[index]);
      });

      if (seasons.length) {
        this.loading = false;
        this.updateButtons();
        new BiliSeasonPickModal(this.app, seasons, (keys) => {
          const videos = this.buildItems(singles, seasons, keys);
          this.close();
          this.onAdd(videos, play);
        }).open();
        return;
      }

      const videos = this.buildItems(singles, [], new Set());
      this.close();
      this.onAdd(videos, play);
    } catch (err) {
      new Notice((err as Error).message || "读取合集分集失败", 8000);
    } finally {
      this.loading = false;
      this.updateButtons();
    }
  }

  private buildItems(
    singles: BiliFavVideo[],
    seasons: SeasonEntry[],
    selectedKeys: Set<string>,
  ): VideoItem[] {
    const now = Date.now();
    const group = this.group.trim() || "B站收藏夹";
    const folder = this.folder?.title || "B站收藏夹";
    const videos: VideoItem[] = [];
    for (const video of singles) {
      videos.push({
        id: `bili:${video.bvid}:p1`,
        title: sanitizeFilename(video.title),
        subtitle: `B站收藏夹 · ${folder}`,
        source: "bilibili",
        cover: video.cover,
        url: bilibiliVideoUrl(video.bvid, 1),
        bvid: video.bvid,
        page: 1,
        duration: video.duration,
        group,
        addedAt: now,
        tags: ["B站", folder],
      });
    }
    for (const entry of seasons) {
      const season = entry.season;
      const seasonGroup =
        group === "视频收藏" || group === "B站收藏夹" ? season.title : group;
      season.episodes.forEach((ep, index) => {
        if (!selectedKeys.has(`${ep.bvid}:${ep.page}`)) return;
        videos.push({
          id: `bili:${ep.bvid}:p${ep.page}`,
          title: sanitizeFilename(ep.title),
          subtitle: `B站合集 · ${season.title} · 第${index + 1}集`,
          source: "bilibili",
          cover: ep.cover || entry.video.cover,
          url: bilibiliVideoUrl(ep.bvid, ep.page),
          bvid: ep.bvid,
          cid: ep.cid,
          page: ep.page,
          duration: ep.duration,
          group: seasonGroup,
          addedAt: now,
          tags: ["B站", folder, season.title],
        });
      });
    }
    return videos;
  }
}

interface SeasonEntry {
  video: BiliFavVideo;
  season: BilibiliSeason;
}

class BiliSeasonPickModal extends Modal {
  private selected = new Set<string>();
  private confirmBtn!: HTMLButtonElement;

  constructor(
    app: App,
    private entries: SeasonEntry[],
    private onConfirm: (keys: Set<string>) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("vnp-add-modal", "vnp-fav-modal", "vnp-season-modal");
    contentEl.createEl("h2", { text: "选择合集分集" });
    contentEl.createEl("p", {
      cls: "vnp-muted",
      text: "选中的视频属于 B站合集；默认全选，可取消不想导入的分集。",
    });
    const body = contentEl.createDiv({ cls: "vnp-fav-body" });

    for (const entry of this.entries) {
      const season = entry.season;
      for (const ep of season.episodes) this.selected.add(`${ep.bvid}:${ep.page}`);
      const box = body.createDiv({ cls: "vnp-season-box" });
      const head = box.createDiv({ cls: "vnp-fav-head" });
      head.createSpan({
        cls: "vnp-fav-user",
        text: `合集《${season.title}》· ${season.episodes.length} 集`,
      });
      const tools = head.createDiv({ cls: "vnp-fav-tools" });
      const all = tools.createEl("button", { cls: "vnp-link-btn", text: "全选" });
      all.addEventListener("click", () => {
        for (const ep of season.episodes) this.selected.add(`${ep.bvid}:${ep.page}`);
        this.renderList(list, season);
        this.update();
      });
      const none = tools.createEl("button", { cls: "vnp-link-btn", text: "清空" });
      none.addEventListener("click", () => {
        for (const ep of season.episodes) this.selected.delete(`${ep.bvid}:${ep.page}`);
        this.renderList(list, season);
        this.update();
      });
      const list = box.createDiv({ cls: "vnp-page-list" });
      this.renderList(list, season);
    }

    const actions = contentEl.createDiv({ cls: "vnp-modal-actions" });
    const cancel = actions.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());
    this.confirmBtn = actions.createEl("button", { cls: "mod-cta", text: "导入选中" });
    this.confirmBtn.addEventListener("click", () => {
      if (!this.selected.size) return;
      const keys = new Set(this.selected);
      this.close();
      this.onConfirm(keys);
    });
    this.update();
  }

  private renderList(list: HTMLElement, season: BilibiliSeason): void {
    list.empty();
    season.episodes.forEach((ep) => {
      const key = `${ep.bvid}:${ep.page}`;
      const item = list.createEl("label", { cls: "vnp-page-item" });
      const checkbox = item.createEl("input", { attr: { type: "checkbox" } });
      checkbox.checked = this.selected.has(key);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) this.selected.add(key);
        else this.selected.delete(key);
        this.update();
      });
      item.createSpan({ cls: "vnp-page-title", text: ep.title });
      item.createSpan({ cls: "vnp-page-dur", text: formatTime(ep.duration) });
    });
  }

  private update(): void {
    if (!this.confirmBtn) return;
    this.confirmBtn.disabled = !this.selected.size;
    this.confirmBtn.setText(`导入选中 (${this.selected.size})`);
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}
