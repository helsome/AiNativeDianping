import { writeFileSync } from 'node:fs';

/**
 * Minimal zero-dependency Chrome DevTools Protocol client built on Node 24 WebSocket.
 */
export class CdpClient {
  #ws;
  #nextId = 1;
  #pending = new Map();
  #closed = false;
  consoleErrors = [];
  pageErrors = [];

  constructor(wsUrl) {
    this.wsUrl = wsUrl;
  }

  async connect(timeoutMs = 10_000) {
    this.#ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP connect timeout: ${this.wsUrl}`)), timeoutMs);
      this.#ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      this.#ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${err?.message || 'unknown'}`));
      });
    });

    this.#ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id != null) {
        const entry = this.#pending.get(msg.id);
        if (!entry) return;
        this.#pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`CDP ${entry.method} failed: ${msg.error.message}`));
        } else {
          entry.resolve(msg.result ?? {});
        }
        return;
      }
      this.#handleEvent(msg);
    });

    this.#ws.addEventListener('close', () => {
      this.#closed = true;
      for (const [, entry] of this.#pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`CDP socket closed during ${entry.method}`));
      }
      this.#pending.clear();
    });

    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Log.enable');
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  }

  #handleEvent(msg) {
    if (msg.method === 'Runtime.consoleAPICalled') {
      const { type, args = [] } = msg.params || {};
      if (type === 'error') {
        const text = args.map((a) => a.value ?? a.description ?? '').join(' ').trim();
        this.consoleErrors.push({ source: 'console.error', text, ts: new Date().toISOString() });
      }
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params?.exceptionDetails;
      const text = details?.exception?.description || details?.text || 'Uncaught exception';
      this.pageErrors.push({ source: 'exceptionThrown', text, ts: new Date().toISOString() });
    } else if (msg.method === 'Log.entryAdded') {
      const entry = msg.params?.entry;
      if (entry?.level === 'error' && entry?.source !== 'network') {
        this.consoleErrors.push({ source: `log.${entry.source}`, text: entry.text || '', ts: new Date().toISOString() });
      }
    }
  }

  clearErrors() {
    this.consoleErrors = [];
    this.pageErrors = [];
  }

  send(method, params = {}, timeoutMs = 15_000) {
    if (this.#closed || !this.#ws || this.#ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP socket not open when calling ${method}`));
    }
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`CDP timeout calling ${method}`));
      }, timeoutMs);
      this.#pending.set(id, { method, resolve, reject, timer });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async setViewport({ width, height, mobile = width <= 767, deviceScaleFactor = mobile ? 2 : 1 }) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile,
    });
    await this.sleep(80);
  }

  async setColorScheme(scheme) {
    await this.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: scheme }],
    });
  }

  async navigate(url, waitReadyMs = 8_000) {
    await this.send('Page.navigate', { url });
    const deadline = Date.now() + waitReadyMs;
    while (Date.now() < deadline) {
      try {
        const state = await this.evaluate('document.readyState');
        if (state === 'complete' || state === 'interactive') {
          await this.sleep(200);
          return;
        }
      } catch {
        // page still transitioning
      }
      await this.sleep(80);
    }
    throw new Error(`Navigation did not settle within ${waitReadyMs}ms: ${url}`);
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluate exception';
      throw new Error(`Runtime.evaluate error: ${desc}`);
    }
    return res.result?.value;
  }

  async screenshot(filePath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(filePath, Buffer.from(data, 'base64'));
  }

  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  close() {
    try {
      this.#ws?.close();
    } catch {
      // ignore
    }
  }
}

export async function connectFirstPage(cdpPort) {
  const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
  if (!res.ok) {
    throw new Error(`CDP /json/list returned HTTP ${res.status}`);
  }
  const targets = await res.json();
  let pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pageTarget) {
    const created = await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' });
    if (!created.ok) {
      throw new Error(`CDP /json/new returned HTTP ${created.status}`);
    }
    pageTarget = await created.json();
  }
  const client = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await client.connect();
  return client;
}
