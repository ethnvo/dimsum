// Watches one page over time with the extension loaded: what Dimsum decided and what a few
// elements look like, sampled every so often from the moment navigation starts.
//   node scripts/timeline.js <url> [--scheme=dark|light] [--for=12000] [--every=400] [--scroll=1.6@4000] [--shots] [selector ...]
// Each selector is reported as "color / background-color"; with --shots a screenshot is kept
// per sample in .shots/timeline/.
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1] || fallback;
const [url, ...selectors] = args.filter((a) => !a.startsWith('--'));
const total = Number(opt('for', 12000));
const every = Number(opt('every', 400));
const shots = args.includes('--shots');
const scroll = opt('scroll', ''); // "<screens>@<ms>"
const out = path.join(ROOT, '.shots', 'timeline');
if (shots) fs.mkdirSync(out, { recursive: true });

const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimsum-timeline-'));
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
  const page = await ctx.newPage();
  const started = Date.now();
  page.goto(url, { waitUntil: 'commit', timeout: 45000 }).catch((e) => console.log('navigation:', e.message.split('\n')[0]));
  let scrolled = false;
  let n = 0;
  while (Date.now() - started < total) {
    const t = Date.now() - started;
    if (scroll && !scrolled && t >= Number(scroll.split('@')[1])) {
      scrolled = true;
      await page.evaluate((k) => window.scrollTo(0, innerHeight * k), Number(scroll.split('@')[0])).catch(() => {});
    }
    const state = await sw.evaluate(async () => {
      const [tab] = (await chrome.tabs.query({})).filter((x) => /^https?:/.test(x.url || ''));
      try {
        const s = tab ? await chrome.tabs.sendMessage(tab.id, { type: 'dimsum:state' }, { frameId: 0 }) : null;
        const share = (o) => (o && o.known ? `${Math.round((o.dark / o.known) * 100)}%/${o.known}` : '-');
        const look = s && s.look ? `looks=${s.look.n} win=${share(s.look.view)} rest=${share(s.look.rest)}` : '';
        return s ? `${s.active ? 'ON ' : 'off'} ${String(s.verdict).padEnd(5)} ${String(s.stats ? `${s.stats.ms}ms` : '').padEnd(6)} ${look}` : 'no answer';
      } catch (e) {
        return 'no answer';
      }
    }).catch(() => 'worker gone');
    const seen = await page.evaluate((sels) => ({
      ready: document.readyState,
      sheets: document.styleSheets.length,
      ours: document.adoptedStyleSheets.filter((s) => s.media.mediaText === 'screen').length,
      body: document.body ? getComputedStyle(document.body).backgroundColor : '-',
      html: getComputedStyle(document.documentElement).backgroundColor,
      els: sels.map((s) => { const el = document.querySelector(s); if (!el) return 'missing'; const cs = getComputedStyle(el); return `${cs.color} / ${cs.backgroundColor}`; }),
    }), selectors).catch(() => null);
    if (shots) await page.screenshot({ path: path.join(out, `${String(n).padStart(3, '0')}-${t}ms.png`) }).catch(() => {});
    console.log(`${String(t).padStart(6)}ms  ${state.padEnd(52)} ${seen ? `${seen.ready.padEnd(11)} sheets=${String(seen.sheets).padStart(3)} ours=${String(seen.ours).padStart(3)} html=${seen.html} body=${seen.body}  ${seen.els.join('  |  ')}` : 'page busy'}`);
    n++;
    await page.waitForTimeout(every);
  }
} finally {
  await ctx.close();
  fs.rmSync(userDir, { recursive: true, force: true });
}
