// How well does the detector guess what is below the fold without scrolling there?
// For each page: ask the extension for its estimate of the rest of the page from the top,
// then actually scroll through the page and look, and print both.
//   node scripts/restcheck.js [--scheme=dark|light] [--wait=3500] url...
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1] || fallback;
const urls = args.filter((a) => !a.startsWith('--'));

// Runs in the page: what the 16 sample points of one screen look like, by asking the browser.
function lookHere() {
  const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const parse = (text) => {
    pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = text; pen.fillRect(0, 0, 1, 1);
    const d = pen.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const MEDIA = new Set(['img', 'video', 'canvas', 'picture', 'iframe', 'embed', 'object', 'svg', 'image']);
  const ours = document.adoptedStyleSheets.filter((s) => s.media.mediaText === 'screen' && !s.disabled);
  // (no transitions while switching, or the colors read would be the first frame of a fade)
  const still = new CSSStyleSheet();
  still.replaceSync('*,*::before,*::after{transition-duration:0s !important;transition-delay:0s !important}');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];
  for (const s of ours) s.disabled = true;
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  let behind = /\bdark\b/.test(scheme) ? [18, 18, 18] : [255, 255, 255];
  for (const el of [document.body, document.documentElement]) {
    const c = parse(getComputedStyle(el).backgroundColor);
    if (c[3] >= 0.5) { behind = c; break; }
  }
  const out = { dark: 0, light: 0, known: 0 };
  for (const fx of [0.12, 0.37, 0.63, 0.88]) {
    for (const fy of [0.1, 0.35, 0.6, 0.85]) {
      let color = null;
      let media = false;
      for (const el of document.elementsFromPoint(innerWidth * fx, innerHeight * fy)) {
        if (el.closest('[style*="position: fixed"]')) continue;
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed' || cs.position === 'sticky') continue; // not part of "the rest of the page"
        if (MEDIA.has(el.localName) || /url\(/.test(cs.backgroundImage)) { media = true; break; }
        const c = parse(cs.backgroundColor);
        if (c[3] >= 0.5) { color = c; break; }
      }
      if (media) continue;
      color ||= behind;
      const lum = (0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]) / 255;
      out.known++;
      if (lum < 0.2) out.dark++;
      else if (lum > 0.45) out.light++;
    }
  }
  for (const s of ours) s.disabled = false;
  void getComputedStyle(document.documentElement).opacity;
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== still);
  return out;
}

const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimsum-rest-'));
const ctx = await chromium.launchPersistentContext(userDir, {
  channel: 'chromium',
  headless: true,
  colorScheme: opt('scheme', 'dark'),
  viewport: { width: 1280, height: 900 },
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
});
try {
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  const pct = (o) => (o && o.known ? `${String(Math.round((o.dark / o.known) * 100)).padStart(3)}% dark of ${String(o.known).padStart(3)}` : '        none      ');
  for (const url of urls) {
    const page = await ctx.newPage();
    const host = new URL(url).host.replace(/^www\./, '').padEnd(26);
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 40000 }).catch(() => {});
      await page.waitForTimeout(Number(opt('wait', 3500)));
      const ask = (type) => sw.evaluate(async ([u, t]) => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((x) => x.url === u) || tabs.find((x) => (x.url || '').startsWith(u.slice(0, 18)));
        try { return tab ? await chrome.tabs.sendMessage(tab.id, { type: t }, { frameId: 0 }) : null; } catch { return null; }
      }, [page.url(), type]);
      const state = await ask('dimsum:state');
      const guess = await ask('dimsum:look');
      const truth = { dark: 0, light: 0, known: 0 };
      const h = 900;
      const height = await page.evaluate(() => (document.scrollingElement || document.documentElement).scrollHeight);
      const screens = Math.min(14, Math.floor(height / h) - 1);
      for (let k = 1; k <= screens; k++) {
        await page.evaluate((y) => window.scrollTo(0, y), k * h);
        await page.waitForTimeout(120);
        const here = await page.evaluate(lookHere);
        for (const key of ['dark', 'light', 'known']) truth[key] += here[key];
      }
      console.log(`${host} ${state ? (state.active ? 'converted ' : 'left alone') : 'no state  '}  window ${pct(guess && guess.view)}   rest: guessed ${pct(guess && guess.rest)} (${guess && guess.rest ? guess.rest.screens.toFixed(1) : '-'} screens, look ${guess ? guess.took : '-'}ms)   scrolled ${pct(truth)}`);
    } catch (e) {
      console.log(`${host} ERROR ${e.message.split('\n')[0].slice(0, 100)}`);
    }
    await page.close();
  }
} finally {
  await ctx.close();
  fs.rmSync(userDir, { recursive: true, force: true });
}
