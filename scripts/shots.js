// Screenshot real sites with the extension loaded, for eyeballing results.
//   node scripts/shots.js [--scheme=light|dark] [--plain] [--wait=2500] [--scroll=1.6] [url ...]
// Output goes to .shots/ (gitignored). Headless, throwaway profile, closes when done.
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1] || fallback;
const scheme = opt('scheme', 'light');
const wait = Number(opt('wait', 2500));
const plain = args.includes('--plain');
const urls = args.filter((a) => !a.startsWith('--'));
if (!urls.length) urls.push('https://example.com', 'https://news.ycombinator.com', 'https://en.wikipedia.org/wiki/Dim_sum');

const out = path.join(ROOT, '.shots');
fs.mkdirSync(out, { recursive: true });
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimsum-shots-'));
const ctx = await chromium.launchPersistentContext(userDir, {
  channel: 'chromium',
  headless: true,
  colorScheme: scheme,
  viewport: { width: 1280, height: 900 },
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  args: plain ? [] : [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
});
try {
  const sw = plain ? null : ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  for (const url of urls) {
    const page = await ctx.newPage();
    const name = `${new URL(url).host.replace(/^www\./, '')}${new URL(url).pathname.replace(/\W+/g, '-').slice(0, 30)}`.replace(/-$/, '');
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)));
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 45000 });
    } catch (e) {
      console.log(`${name}: navigation: ${e.message.split('\n')[0]}`);
    }
    await page.waitForTimeout(wait);
    // --scroll=1.6: that many window heights down the page before the picture is taken
    const scroll = Number(opt('scroll', 0));
    if (scroll) {
      await page.evaluate((k) => window.scrollTo(0, innerHeight * k), scroll);
      await page.waitForTimeout(1800);
    }
    const file = path.join(out, `${name}${scroll ? `.at${scroll}` : ''}${plain ? '.plain' : ''}.${scheme}.png`);
    await page.screenshot({ path: file });
    let state = null;
    if (sw) {
      state = await sw.evaluate(async (u) => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => t.url === u) || tabs.find((t) => (t.url || '').startsWith(u.slice(0, 20)));
        try {
          return tab ? await chrome.tabs.sendMessage(tab.id, { type: 'dimsum:state' }, { frameId: 0 }) : null;
        } catch (e) {
          return { error: String(e) };
        }
      }, page.url());
    }
    console.log(`${name}: ${JSON.stringify(state)}${errors.length ? ` pageerrors=${errors.length}` : ''} -> ${file}`);
    await page.close();
  }
} finally {
  await ctx.close();
  fs.rmSync(userDir, { recursive: true, force: true });
}
