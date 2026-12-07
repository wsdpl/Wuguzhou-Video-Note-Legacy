import type { IncomingMessage, Server, ServerResponse } from "http";
import { crypto, fs, http, isMobileRuntime, path } from "../node";

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".ogv": "video/ogg",
  ".avi": "video/x-msvideo",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/**
 * A tiny loopback HTTP server used to feed local media to the <video> element.
 * The app:// protocol is a different origin, which taints canvases; serving the
 * same bytes over http://127.0.0.1 with CORS lets us capture frames reliably.
 * Only explicitly registered files are reachable, via unguessable ids.
 */
export class MediaServer {
  private server: Server | null = null;
  private port = 0;
  private starting: Promise<number> | null = null;
  private entries = new Map<string, { file: string; mime: string }>();
  private byPath = new Map<string, string>();

  get running(): boolean {
    return this.server !== null;
  }

  async ensure(): Promise<number> {
    if (isMobileRuntime()) {
      throw new Error("移动端不支持本地媒体服务，请使用库内视频或网页嵌入");
    }
    if (this.server && this.port) return this.port;
    if (this.starting) return this.starting;
    this.starting = new Promise<number>((resolve, reject) => {
      const server = http.createServer((req, res) => this.handle(req, res));
      server.on("error", (err) => {
        this.server = null;
        this.port = 0;
        this.starting = null;
        reject(err);
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          reject(new Error("无法启动本地媒体服务"));
          return;
        }
        this.server = server;
        this.port = address.port;
        this.starting = null;
        resolve(this.port);
      });
    });
    return this.starting;
  }

  async urlFor(filePath: string): Promise<string> {
    const port = await this.ensure();
    const absolute = path.resolve(filePath);
    let key = absolute;
    try {
      key = await fs.promises.realpath(absolute);
    } catch {
      // keep resolved path; handler will return 404 if missing
    }
    let id = this.byPath.get(key);
    if (!id) {
      id = crypto.randomBytes(12).toString("hex");
      this.byPath.set(key, id);
      this.entries.set(id, { file: key, mime: MIME[path.extname(key).toLowerCase()] || "application/octet-stream" });
    }
    return `http://127.0.0.1:${port}/m/${id}`;
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type, If-Range");
    res.setHeader("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "no-cache");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");
    const m = url.pathname.match(/^\/m\/([a-f0-9]+)$/);
    if (!m) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const entry = this.entries.get(m[1]);
    if (!entry) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    fs.stat(entry.file, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const total = stat.size;
      const range = this.parseRange(req.headers.range, total);
      if (range === "invalid") {
        res.setHeader("Content-Range", `bytes */${total}`);
        res.writeHead(416);
        res.end();
        return;
      }

      res.setHeader("Content-Type", entry.mime);
      if (!range) {
        res.setHeader("Content-Length", String(total));
        res.writeHead(200);
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        const stream = fs.createReadStream(entry.file);
        stream.on("error", () => res.destroy());
        stream.pipe(res);
        return;
      }

      const { start, end } = range;
      res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
      res.setHeader("Content-Length", String(end - start + 1));
      res.writeHead(206);
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const stream = fs.createReadStream(entry.file, { start, end });
      stream.on("error", () => res.destroy());
      stream.pipe(res);
    });
  }

  private parseRange(
    header: string | undefined,
    total: number,
  ): { start: number; end: number } | "invalid" | null {
    if (!header) return null;
    const m = header.match(/^bytes=(\d*)-(\d*)$/);
    if (!m) return "invalid";
    const startRaw = m[1];
    const endRaw = m[2];
    if (!startRaw && !endRaw) return "invalid";
    let start: number;
    let end: number;
    if (!startRaw) {
      // suffix: last N bytes
      const suffix = parseInt(endRaw || "0", 10);
      if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = parseInt(startRaw, 10);
      end = endRaw ? parseInt(endRaw, 10) : total - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total) {
      return "invalid";
    }
    if (end >= total) end = total - 1;
    if (end < start) return "invalid";
    return { start, end };
  }

  stop(): void {
    if (this.server) {
      this.server.close();
      this.server = null;
      this.port = 0;
    }
    this.starting = null;
    this.entries.clear();
    this.byPath.clear();
  }
}
