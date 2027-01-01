import { cpSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { NETWORKS } from "./networks.ts";
import { buildReport } from "./report.ts";
import type { Store } from "./store.ts";

const WEB = fileURLToPath(new URL("../web", import.meta.url));

/** Writes the whole site as static files, so any file host can serve it. */
export function buildSite(store: Store, out: string): void {
  mkdirSync(out, { recursive: true });
  cpSync(WEB, out, { recursive: true });
  for (const network of NETWORKS) {
    const report = buildReport(store, network);
    if (!report) continue;
    const dir = join(out, "data", network);
    mkdirSync(dir, { recursive: true });
    for (const [name, content] of Object.entries(report)) {
      // Renaming is atomic: a visitor never downloads half a file.
      const file = join(dir, `${name}.json`);
      writeFileSync(`${file}.tmp`, JSON.stringify(content));
      renameSync(`${file}.tmp`, file);
    }
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

/** Serves the built site on this computer only. */
export function serveSite(root: string, port: number): Promise<Server> {
  const server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url ?? "/", "http://localhost");
      // The URL parser already resolves "..", and normalize covers encoded ones.
      const path = normalize(decodeURIComponent(pathname)).replace(/\/$/, "/index.html");
      if (path.includes("..") || !(extname(path) in TYPES)) throw new Error("not found");
      const body = await readFile(join(root, path));
      response.writeHead(200, { "content-type": TYPES[extname(path)], "cache-control": "no-cache" }).end(body);
    } catch {
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
