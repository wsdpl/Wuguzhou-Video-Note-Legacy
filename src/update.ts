import { App, Notice, Platform, requestUrl } from "obsidian";
import type { PluginManifest } from "obsidian";
import type VideoNotePlugin from "./main";
import type { VideoNoteSettings } from "./settings";

interface GithubRelease {
  tag_name?: string;
  name?: string;
  html_url?: string;
  body?: string;
  assets?: Array<{ name: string; browser_download_url: string; size: number }>;
}

const ASSETS = ["main.js", "styles.css", "manifest.json"] as const;
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;

function normalizeVersion(value: string): number[] {
  return value
    .replace(/^v/i, "")
    .split(/[.+-]/)
    .map((part) => parseInt(part, 10) || 0);
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const a = normalizeVersion(candidate);
  const b = normalizeVersion(current);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return false;
}

/**
 * Checks GitHub Releases and, when a newer version exists, downloads the
 * release assets next to the plugin. Works on desktop and mobile: on mobile the
 * files are written through the vault adapter into .obsidian/plugins, then the
 * user only needs to restart Obsidian.
 */
export class UpdateService {
  private checking = false;

  constructor(
    private app: App,
    private plugin: VideoNotePlugin,
    private manifest: PluginManifest,
  ) {}

  get currentVersion(): string {
    return this.manifest.version;
  }

  get repo(): string {
    return this.plugin.settings.updateRepo
      .trim()
      .replace(/^https?:\/\/github\.com\//i, "")
      .replace(/\/+$/, "");
  }

  get releaseUrl(): string {
    return `https://github.com/${this.repo || "wsdpl/wuguzhou-video-note"}/releases`;
  }

  async check(manual = false): Promise<void> {
    const settings = this.plugin.settings as VideoNoteSettings;
    if (!settings.updateRepo.trim()) {
      if (manual) new Notice("请先在设置里填写 GitHub 仓库（owner/repo）");
      return;
    }
    if (this.checking) return;
    if (!manual && !settings.autoCheckUpdates) return;
    if (!manual && Date.now() - (settings.lastUpdateCheck || 0) < CHECK_INTERVAL) return;

    this.checking = true;
    try {
      const response = await requestUrl({
        url: `https://api.github.com/repos/${this.repo}/releases/latest`,
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "wuguzhou-video-note",
        },
        throw: false,
      });
      if (response.status === 404) {
        if (manual) new Notice("这个仓库还没有发布 Release");
        return;
      }
      if (response.status !== 200) {
        if (manual) new Notice(`检查更新失败（HTTP ${response.status}）`);
        return;
      }
      const release = response.json as GithubRelease;
      const latest = (release.tag_name || release.name || "").trim();
      settings.lastUpdateCheck = Date.now();
      await this.plugin.saveSettings();

      if (!latest || !isNewerVersion(latest, this.currentVersion)) {
        if (manual) new Notice(`已是最新版本 v${this.currentVersion}`);
        return;
      }

      const assets = release.assets || [];
      const found = ASSETS.map((name) => assets.find((asset) => asset.name === name));
      if (found.some((asset) => !asset)) {
        if (manual) new Notice(`v${latest} 已发布，但 Release 缺少 main.js/styles.css/manifest.json`);
        return;
      }

      const files: Record<string, ArrayBuffer> = {};
      for (let i = 0; i < ASSETS.length; i += 1) {
        const asset = found[i]!;
        const download = await requestUrl({
          url: asset.browser_download_url,
          headers: { "User-Agent": "wuguzhou-video-note" },
          throw: false,
        });
        if (download.status !== 200) {
          throw new Error(`下载 ${ASSETS[i]} 失败（HTTP ${download.status}）`);
        }
        files[ASSETS[i]] = download.arrayBuffer;
      }

      const manifestText = new TextDecoder().decode(files["manifest.json"]);
      let nextManifest: PluginManifest;
      try {
        nextManifest = JSON.parse(manifestText) as PluginManifest;
      } catch {
        throw new Error("下载的 manifest.json 不是有效 JSON");
      }
      if (!nextManifest.version || nextManifest.id !== this.manifest.id) {
        throw new Error("下载的 manifest 与当前插件不匹配");
      }

      await this.install(files);
      new Notice(
        `Wuguzhou Video Not 已更新到 v${nextManifest.version}，重启 Obsidian 后生效`,
        10000,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      new Notice(`检查更新失败：${message}`, 9000);
      if (manual) console.error("[video-note] update failed", err);
    } finally {
      this.checking = false;
    }
  }

  private pluginDir(): string {
    return this.manifest.dir || `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
  }

  private async install(files: Record<string, ArrayBuffer>): Promise<void> {
    if (!Platform.isMobile) {
      const { fs, path } = await import("./node");
      const adapter = this.app.vault.adapter as unknown as { getBasePath?: () => string };
      const base = adapter.getBasePath?.();
      if (!base) throw new Error("无法定位插件目录");
      const dir = path.join(base, this.pluginDir());
      await fs.promises.mkdir(dir, { recursive: true });
      for (const name of ASSETS) {
        const target = path.join(dir, name);
        const tmp = `${target}.tmp`;
        await fs.promises.writeFile(tmp, Buffer.from(files[name]));
        await fs.promises.rename(tmp, target);
      }
      return;
    }

    const dir = this.pluginDir();
    await this.app.vault.adapter.mkdir(dir).catch(() => undefined);
    for (const name of ASSETS) {
      await this.app.vault.adapter.writeBinary(`${dir}/${name}`, files[name]);
    }
  }
}
