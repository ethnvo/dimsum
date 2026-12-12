// Shared plumbing for the browser tests: a fixture server, a headless Chromium with the
// extension loaded from the repo, and a few small helpers.
import { chromium } from 'playwright';
import http from 'node:http';
import zlib from 'node:zlib';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES = path.join(ROOT, 'test/fixtures');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.pdf': 'application/pdf' };

// Minimal RGBA PNG encoder so image fixtures are described in code, pixel by pixel.
export function png(w, h, at) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = at(x, y);
      const o = y * (w * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const table = [...Array(256)].map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const inBox = (x, y, x0, y0, x1, y1) => x >= x0 && x < x1 && y >= y0 && y < y1;
const noise = (x, y) => ((x * 73856093) ^ (y * 19349663)) & 31;
export const IMAGES = {
  // a navy t-shirt-ish block on a pure white studio background
  'product-white.png': () => png(120, 120, (x, y) => (inBox(x, y, 35, 25, 85, 100) ? [28, 52, 140] : [255, 255, 255])),
  // a white object on a white background (only faint shading separates them)
  'product-white-on-white.png': () => png(120, 120, (x, y) => (inBox(x, y, 35, 25, 85, 100) ? [236, 236, 238] : [255, 255, 255])),
  // an ordinary mid/dark photo: noisy greens and browns edge to edge
  'photo-dark.png': () => png(120, 90, (x, y) => [40 + noise(x, y), 70 + noise(y, x), 35 + (noise(x + 7, y) >> 1)]),
  // a bright but colorful photo (sky): light, not white
  'photo-sky.png': () => png(120, 90, (x, y) => [120 + (y >> 1) + (noise(x, y) >> 2), 170 + (y >> 2), 235]),
  // black glyph on a transparent background
  'logo-dark.png': () => png(96, 48, (x, y) => (inBox(x, y, 10, 14, 86, 34) ? [12, 12, 12, 255] : [0, 0, 0, 0])),
  // a logo: a teal mark next to black lettering (thin strokes), nothing behind them
  'logo-wordmark.png': () => png(192, 72, (x, y) => {
    if (inBox(x, y, 8, 16, 48, 56)) return [22, 163, 148, 255];
    if (inBox(x, y, 64, 20, 180, 52) && (x - 64) % 12 < 5) return [14, 14, 18, 255];
    return [0, 0, 0, 0];
  }),
  // white glyph on a transparent background
  'logo-light.png': () => png(96, 48, (x, y) => (inBox(x, y, 10, 14, 86, 34) ? [250, 250, 250, 255] : [0, 0, 0, 0])),
  // colorful glyph on a transparent background
  'logo-color.png': () => png(96, 48, (x, y) => (inBox(x, y, 10, 14, 86, 34) ? [230, 60, 40, 255] : [0, 0, 0, 0])),
  // a diagram saved without a background: a pale blue panel, two blue icons, and thin black
  // outlines, arrows and lettering around them (hairlines, as a real diagram has)
  'diagram-color.png': () => png(160, 120, (x, y) => {
    const hair = (x0, y0, x1, y1) => inBox(x, y, x0, y0, x1, y1) && (x % 3 === 0 || y % 4 === 0);
    if (inBox(x, y, 20, 25, 60, 75)) return [214, 228, 255, 255];
    if (inBox(x, y, 16, 21, 64, 79) && !inBox(x, y, 18, 23, 62, 77)) return [10, 10, 10, 255]; // the panel's outline
    if (inBox(x, y, 85, 25, 100, 40) || inBox(x, y, 85, 55, 100, 70)) return [50, 108, 229, 255];
    if (hair(105, 25, 155, 41) || hair(105, 55, 150, 71) || hair(20, 90, 140, 112)) return [10, 10, 10, 255]; // lettering
    return [0, 0, 0, 0];
  }),
  // a black-and-white line drawing without a background: a white box in a black frame, hairlines
  'diagram-gray.png': () => png(160, 120, (x, y) => {
    const hair = (x0, y0, x1, y1) => inBox(x, y, x0, y0, x1, y1) && (x % 3 === 0 || y % 4 === 0);
    if (inBox(x, y, 25, 25, 65, 55)) return [255, 255, 255, 255];
    if (inBox(x, y, 21, 21, 69, 59) && !inBox(x, y, 23, 23, 67, 57)) return [0, 0, 0, 255];
    if (hair(75, 28, 150, 52) || hair(30, 70, 145, 100)) return [0, 0, 0, 255];
    return [0, 0, 0, 0];
  }),
  // a black product cut out of its photo: solid, shaded, nothing behind it
  'cutout-black.png': () => png(160, 120, (x, y) => {
    const d = Math.hypot((x - 80) / 55, (y - 60) / 40);
    if (d > 1) return [0, 0, 0, 0];
    const v = 12 + Math.round(120 * (1 - d) ** 1.5) + (noise(x, y) >> 2);
    return [v, v, v + 4, 255];
  }),
  // a black t-shirt cut out of its photo: one flat black all over but for the grain of the cloth
  'cutout-flat.png': () => png(300, 300, (x, y) => {
    if (!(inBox(x, y, 70, 40, 230, 280) || inBox(x, y, 20, 40, 280, 110))) return [0, 0, 0, 0];
    const v = 28 + (noise(x, y) >> 3);
    return [v, v, v + 2, 255];
  }),
  // a logo animation as sites ship them: fifteen frames of a black mark stacked in one tall strip
  'sprite-strip.png': () => png(60, 900, (x, y) => (inBox(x, y % 60, 12, 18, 48, 42) ? [8, 8, 8, 255] : [0, 0, 0, 0])),
  // a screenshot of a light chat app: white paper, a blue bubble with white lettering, a gray
  // one with black lettering, and lines of black lettering below
  'screenshot.png': () => png(400, 600, (x, y) => {
    const lettering = (ink, paper) => (x > 12 && y % 22 >= 6 && y % 22 < 16 && x % 70 < 52 && (x % 70) % 5 < 2 ? ink : paper);
    if (inBox(x, y, 150, 40, 390, 240)) return lettering([255, 255, 255], [11, 132, 254]);
    if (inBox(x, y, 10, 260, 250, 420)) return lettering([0, 0, 0], [233, 233, 235]);
    return y > 430 ? lettering([20, 20, 20], [255, 255, 255]) : [255, 255, 255];
  }),
  // a light paper texture, used as a tiled page background
  'paper.png': () => png(32, 32, (x, y) => { const v = 238 + (noise(x, y) >> 2); return [v, v, v - 4]; }),
};

export async function serve() {
  const cache = new Map();
  const hits = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const port = server.address().port;
    hits.push(`${req.headers.host}${url.pathname}`);
    const send = (status, type, body, extra = {}) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...extra });
      res.end(body);
    };
    const cors = url.searchParams.has('cors') ? { 'access-control-allow-origin': '*' } : {};
    // "?onlybrowser": served to a page's <link>, refused to anything else (such as the extension's worker)
    if (url.searchParams.has('onlybrowser') && req.headers['sec-fetch-dest'] !== 'style') return send(403, 'text/plain', 'no');
    if (url.pathname.startsWith('/gen/')) {
      const name = url.pathname.slice(5);
      if (!IMAGES[name]) return send(404, 'text/plain', 'no such image');
      if (!cache.has(name)) cache.set(name, IMAGES[name]());
      return send(200, 'image/png', cache.get(name), cors);
    }
    const file = path.join(FIXTURES, path.normalize(url.pathname));
    if (!file.startsWith(FIXTURES) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(404, 'text/plain', 'not found');
    const ext = path.extname(file);
    let body = fs.readFileSync(file);
    if (ext === '.html' || ext === '.css' || ext === '.js') {
      body = body.toString().replace(/\{\{(\w+)\}\}/g, (_, host) => `http://${host}.localhost:${port}`);
    }
    const headers = { ...cors };
    const delay = Number(url.searchParams.get('delay') || 0);
    if (delay) return void setTimeout(() => send(200, TYPES[ext] || 'application/octet-stream', body, headers), delay);
    // "?csp": a strict policy (no data: images). "?csp=data": the same, but data: images allowed.
    // "?csp=report": nothing enforced, but a strict policy that reports.
    const csp = url.searchParams.get('csp');
    if (csp === 'data') headers['content-security-policy'] = "default-src 'self'; style-src 'self'; img-src * data:";
    else if (csp === 'report') headers['content-security-policy-report-only'] = "default-src 'self'; img-src *";
    else if (csp !== null) headers['content-security-policy'] = "default-src 'self'; style-src 'self'; img-src *";
    send(200, TYPES[ext] || 'application/octet-stream', body, headers);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    // every name is its own origin: http://<name>.localhost:<port>
    origin: (name) => `http://${name}.localhost:${port}`,
    host: (name) => `${name}.localhost:${port}`,
    url: (name, file) => `http://${name}.localhost:${port}/${file}`,
    hits,
    close: () => new Promise((r) => server.close(r)),
  };
}

export async function launch({ colorScheme = 'light', extension = true } = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimsum-e2e-'));
  const ctx = await chromium.launchPersistentContext(userDir, {
    channel: 'chromium',
    headless: true,
    colorScheme,
    viewport: { width: 1000, height: 700 },
    args: extension ? [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`] : [],
  });
  let sw = null;
  let extId = null;
  if (extension) {
    sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
    extId = new URL(sw.url()).host;
  }
  return {
    ctx,
    sw,
    extId,
    worker: () => ctx.serviceWorkers()[0] || ctx.waitForEvent('serviceworker', { timeout: 15000 }),
    async close() {
      await ctx.close();
      fs.rmSync(userDir, { recursive: true, force: true });
    },
  };
}

export async function waitFor(fn, { timeout = 5000, interval = 40, message = 'condition' } = {}) {
  const start = Date.now();
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${message}; last value: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
    await new Promise((r) => setTimeout(r, interval));
  }
}

// Computed style of the first element matching `selector` (piercing open shadow roots with " >>> ").
export function style(page, selector, prop, pseudo = null) {
  return page.evaluate(([sel, p, ps]) => {
    let scope = document;
    let el = null;
    for (const part of sel.split(' >>> ')) {
      el = scope.querySelector(part);
      if (!el) return null;
      scope = el.shadowRoot || el;
    }
    return getComputedStyle(el, ps).getPropertyValue(p);
  }, [selector, prop, pseudo]);
}

export const untilStyle = (page, selector, prop, want, opts = {}) =>
  waitFor(async () => {
    const got = await style(page, selector, prop, opts.pseudo);
    return (typeof want === 'function' ? want(got) : got === want) ? got || true : (await Promise.reject(new Error(`${selector} ${prop} = ${got}`)));
  }, { message: `${selector} { ${prop} } to be ${typeof want === 'function' ? 'acceptable' : want}`, ...opts });

// Like style(), but for colors: resolved to "rgb(r, g, b)" whatever syntax the browser reports
// (values computed by the browser come back as oklch(...)).
export function colorOf(page, selector, prop, pseudo = null) {
  return page.evaluate(([sel, p, ps]) => {
    let scope = document;
    let el = null;
    for (const part of sel.split(' >>> ')) {
      el = scope.querySelector(part);
      if (!el) return null;
      scope = el.shadowRoot || el;
    }
    const pen = new OffscreenCanvas(1, 1).getContext('2d');
    pen.fillStyle = getComputedStyle(el, ps).getPropertyValue(p);
    pen.fillRect(0, 0, 1, 1);
    const d = pen.getImageData(0, 0, 1, 1).data;
    return d[3] === 255 ? `rgb(${d[0]}, ${d[1]}, ${d[2]})` : `rgba(${d[0]}, ${d[1]}, ${d[2]}, ${+(d[3] / 255).toFixed(2)})`;
  }, [selector, prop, pseudo]);
}

export const untilColor = (page, selector, prop, want, opts = {}) =>
  waitFor(async () => {
    const got = await colorOf(page, selector, prop, opts.pseudo);
    return (typeof want === 'function' ? want(got) : got === want) ? got || true : (await Promise.reject(new Error(`${selector} ${prop} = ${got}`)));
  }, { message: `${selector} { ${prop} } to be ${typeof want === 'function' ? 'acceptable' : want}`, ...opts });

// Decodes an 8-bit RGB/RGBA PNG (what screenshots are) so tests can look at real pixels.
export function decodePng(buf) {
  let pos = 8;
  let w, h, bpp;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bpp = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (data[8] !== 8 || !bpp) throw new Error('unsupported png');
    } else if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
      let r = v;
      if (f === 1) r = v + a;
      else if (f === 2) r = v + b;
      else if (f === 3) r = v + ((a + b) >> 1);
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      out[y * stride + x] = r & 255;
    }
  }
  return { w, h, at: (x, y) => [out[y * stride + x * bpp], out[y * stride + x * bpp + 1], out[y * stride + x * bpp + 2]] };
}

// The color actually painted at a viewport point.
export async function pixel(page, x, y) {
  const shot = decodePng(await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } }));
  return shot.at(0, 0);
}
export async function pixelOf(page, selector) {
  const box = await page.locator(selector).first().boundingBox();
  return pixel(page, box.x + box.width / 2, box.y + box.height / 2);
}

// "rgb(1, 2, 3)" / "rgba(1, 2, 3, 0.5)" -> [1, 2, 3, a]
export function rgb(text) {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/.exec(text || '');
  if (!m) throw new Error(`not an rgb color: ${text}`);
  return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
}
const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export const luminance = (text) => { const [r, g, b] = rgb(text); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); };

// What the extension reports for the tab showing `urlPart`.
export async function state(browser, urlPart) {
  const sw = await browser.worker();
  return sw.evaluate(async (part) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => (t.url || '').includes(part));
    if (!tab) return null;
    try {
      return await chrome.tabs.sendMessage(tab.id, { type: 'dimsum:state' }, { frameId: 0 });
    } catch (e) {
      return { error: String(e) };
    }
  }, urlPart);
}

export async function setStorage(browser, items) {
  const sw = await browser.worker();
  await sw.evaluate((x) => chrome.storage.local.set(x), items);
}
export async function getStorage(browser, keys = null) {
  const sw = await browser.worker();
  return sw.evaluate((k) => chrome.storage.local.get(k), keys);
}

// The landmarks every test leans on (default theme; hand-derived in test/unit/color.test.js).
export const SURFACE = 'rgb(23, 23, 23)';
export const EDGE = 'rgb(42, 42, 42)';
export const INK = 'rgb(232, 232, 232)';
