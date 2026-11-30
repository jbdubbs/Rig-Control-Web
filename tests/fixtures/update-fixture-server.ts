import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

// Local stand-in for GitHub's `releases/latest` endpoint (#139). server/updateCheck.ts reads
// RCW_UPDATE_CHECK_URL (set in playwright.config.ts's webServer.env), pointed here, so e2e never
// touches the real API. The check runs in the server process, so a browser page.route can't mock it.
//
// It starts out reporting the running version (no update). A spec raises it with `setLatestTag`,
// which POSTs here because this server lives in the global-setup process, not the test worker's.
export const UPDATE_FIXTURE_PORT = 3180;
export const UPDATE_FIXTURE_URL = `http://127.0.0.1:${UPDATE_FIXTURE_PORT}/releases/latest`;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const CURRENT_VERSION: string = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf-8'),
).version;

const RELEASE_BASE = 'https://github.com/jbdubbs/Rig-Control-Web/releases/tag/';
let latestTag = `v${CURRENT_VERSION}`;
let serverInstance: http.Server | null = null;

export function startUpdateFixtureServer(): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/releases/latest') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ tag_name: latestTag, html_url: `${RELEASE_BASE}${latestTag}` }));
      } else if (url.pathname === '/set-latest' && req.method === 'POST') {
        latestTag = url.searchParams.get('tag') ?? `v${CURRENT_VERSION}`;
        res.writeHead(204);
        res.end();
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    server.once('error', reject);
    server.listen(UPDATE_FIXTURE_PORT, '127.0.0.1', () => {
      serverInstance = server;
      resolve();
    });
  });
}

export function stopUpdateFixtureServer(): Promise<void> {
  return new Promise((resolve) => {
    if (!serverInstance) { resolve(); return; }
    const s = serverInstance;
    serverInstance = null;
    s.close(() => resolve());
  });
}

/** Sets the release the fixture reports as latest (e.g. "v1.99.0"); omit to go back to the running version. */
export async function setLatestTag(tag?: string): Promise<void> {
  const q = tag ? `?tag=${encodeURIComponent(tag)}` : '';
  const res = await fetch(`http://127.0.0.1:${UPDATE_FIXTURE_PORT}/set-latest${q}`, { method: 'POST' });
  if (!res.ok) throw new Error(`update fixture set-latest failed: HTTP ${res.status}`);
}
