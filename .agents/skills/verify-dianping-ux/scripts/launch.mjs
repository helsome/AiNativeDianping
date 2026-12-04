#!/usr/bin/env node
import { createServer } from 'node:http';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(SCRIPT_PATH, '../../../../..');
const DEFAULT_CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEFAULT_SERVE_DIR = join(REPO_ROOT, 'docs', 'demo');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

if (process.argv[2] === '--serve-only') {
  const rootDir = resolve(process.argv[3] || DEFAULT_SERVE_DIR);
  const portFile = process.argv[4];
  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const relPath = decodeURIComponent(reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname).replace(/^\/+/, '');
    const targetPath = resolve(rootDir, relPath);
    if (!targetPath.startsWith(rootDir + '/') && targetPath !== rootDir) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    if (!existsSync(targetPath) || statSync(targetPath).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const contentType = MIME_TYPES[extname(targetPath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' });
    res.end(readFileSync(targetPath));
  });
  server.listen(0, '127.0.0.1', () => {
    const addr = server.address();
    if (portFile) writeFileSync(portFile, String(addr.port), 'utf8');
    console.log(`Static demo server listening on http://127.0.0.1:${addr.port} serving ${rootDir}`);
  });
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('SIGINT', () => server.close(() => process.exit(0)));
} else {
  await runLaunch();
}

function parseArgs(argv) {
  let runDir = '';
  let url = process.env.DIANPING_UX_URL || '';
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) {
      url = argv[++i];
    } else if (!a.startsWith('--') && !runDir) {
      runDir = a;
    }
  }
  if (!runDir) {
    console.error('Usage: node .agents/skills/verify-dianping-ux/scripts/launch.mjs <run-dir> [--url <external-url>]');
    process.exit(1);
  }
  return { runDir: resolve(REPO_ROOT, runDir), externalUrl: url.trim() };
}

function safeKill(pid) {
  if (!pid || typeof pid !== 'number') return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // ignore
  }
}

async function waitForFileContent(filePath, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      const content = readFileSync(filePath, 'utf8').trim();
      if (content) return content;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

async function waitForChromeWs(logPath, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(logPath)) {
      const content = readFileSync(logPath, 'utf8');
      const m = content.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/[^\s]+)/);
      if (m) return { browserWsUrl: m[1], cdpPort: Number(m[2]) };
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  const tail = existsSync(logPath) ? readFileSync(logPath, 'utf8').slice(-400) : '(no log)';
  throw new Error(`Chrome failed to report CDP endpoint within ${timeoutMs}ms. Log: ${tail}`);
}

async function runLaunch() {
  const { runDir, externalUrl } = parseArgs(process.argv);
  if (!existsSync(DEFAULT_CHROME_BIN)) {
    console.error(`Chrome binary not found at: ${DEFAULT_CHROME_BIN}`);
    process.exit(1);
  }
  if (existsSync(join(runDir, 'run-metadata.json'))) {
    console.error(`Run directory already initialized: ${runDir}. Use a fresh run directory or clean up first.`);
    process.exit(1);
  }
  mkdirSync(runDir, { recursive: true });
  mkdirSync(join(runDir, 'screenshots'), { recursive: true });

  const profileDir = `/tmp/dianping-ux-chrome-${Date.now()}-${process.pid}`;
  mkdirSync(profileDir, { recursive: true });

  let serverPid = null;
  let chromePid = null;

  try {
    let baseUrl = externalUrl;
    if (!baseUrl) {
      if (!existsSync(join(DEFAULT_SERVE_DIR, 'index.html'))) {
        throw new Error(`Missing demo HTML at ${join(DEFAULT_SERVE_DIR, 'index.html')}`);
      }
      const portFile = join(runDir, 'server.port');
      const serverLog = openSync(join(runDir, 'server.log'), 'a');
      const srv = spawn(process.execPath, [SCRIPT_PATH, '--serve-only', DEFAULT_SERVE_DIR, portFile], {
        detached: true,
        stdio: ['ignore', serverLog, serverLog],
      });
      srv.unref();
      serverPid = srv.pid;
      const port = Number(await waitForFileContent(portFile, 8_000));
      baseUrl = `http://127.0.0.1:${port}`;
    } else {
      baseUrl = baseUrl.replace(/\/+$/, '');
    }

    const res = await fetch(baseUrl);
    const body = await res.text();
    if (!res.ok || (!body.includes('附近') && !body.includes('AiNativeDianping'))) {
      throw new Error(`Target URL check failed: ${baseUrl} -> HTTP ${res.status}`);
    }

    const chromeLogPath = join(runDir, 'chrome.log');
    const chromeLogFd = openSync(chromeLogPath, 'a');
    const chrome = spawn(
      DEFAULT_CHROME_BIN,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1280,800',
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDir}`,
        'about:blank',
      ],
      {
        detached: true,
        stdio: ['ignore', chromeLogFd, chromeLogFd],
      },
    );
    chrome.unref();
    chromePid = chrome.pid;

    const { browserWsUrl, cdpPort } = await waitForChromeWs(chromeLogPath, 15_000);
    const verRes = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
    if (!verRes.ok) {
      throw new Error(`CDP /json/version returned HTTP ${verRes.status}`);
    }
    const verJson = await verRes.json();

    const metadata = {
      runDir,
      startedAt: new Date().toISOString(),
      baseUrl,
      externalTarget: Boolean(externalUrl),
      serveDir: externalUrl ? null : DEFAULT_SERVE_DIR,
      serverPid,
      chromePid,
      cdpPort,
      browserWsUrl,
      chromeVersion: verJson.Browser || 'unknown',
      userDataDir: profileDir,
    };

    writeFileSync(join(runDir, 'run-metadata.json'), JSON.stringify(metadata, null, 2) + '\n', 'utf8');
    writeFileSync(
      join(runDir, 'launch.txt'),
      [
        `status=ready`,
        `started_at=${metadata.startedAt}`,
        `base_url=${metadata.baseUrl}`,
        `external_target=${metadata.externalTarget}`,
        `chrome_pid=${metadata.chromePid}`,
        `server_pid=${metadata.serverPid ?? 'none'}`,
        `cdp_port=${metadata.cdpPort}`,
        `chrome_version=${metadata.chromeVersion}`,
      ].join('\n') + '\n',
      'utf8',
    );
    console.log(`Launched verify-dianping-ux instance: url=${baseUrl}, cdpPort=${cdpPort}, chromePid=${chromePid}`);
  } catch (err) {
    safeKill(chromePid);
    safeKill(serverPid);
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    console.error(`Launch failed: ${err?.message || err}`);
    process.exit(1);
  }
}
