// A contact sheet: many sites, converted, side by side in one picture - for looking over a
// lot of pages at a glance.
//   node scripts/sheet.js [--scheme=light|dark] [--wait=4000] [--cols=4] [--name=sheet] [--scroll=0] url...
// Output: .shots/<name>.png (each site 400px wide, its address underneath).
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1] || fallback;
const urls = args.filter((a) => !a.startsWith('--'));
const cols = Number(opt('cols', 4));
const scroll = Number(opt('scroll', 0));
const out = path.join(ROOT, '.shots');
fs.mkdirSync(out, { recursive: true });

const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimsum-sheet-'));
const ctx = await chromium.launchPersistentContext(userDir, {
  channel: 'chromium',
  headless: true,
  colorScheme: opt('scheme', 'light'),
  viewport: { width: 1280, height: 900 },
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
});
try {
  const shots = [];
  for (const url of urls) {
    const page = await ctx.newPage();
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 40000 }).catch(() => {});
      await page.waitForTimeout(Number(opt('wait', 4000)));
      if (scroll) {
        await page.evaluate((k) => window.scrollTo(0, innerHeight * k), scroll);
        await page.waitForTimeout(1500);
      }
      shots.push({ url, data: (await page.screenshot({ type: 'jpeg', quality: 80 })).toString('base64') });
    } catch (e) {
      console.log(`${url}: ${e.message.split('\n')[0]}`);
    }
    await page.close();
  }
  const sheet = await ctx.newPage();
  await sheet.setViewportSize({ width: cols * 410 + 10, height: 900 });
  await sheet.setContent(`<!doctype html><style>body{margin:0;padding:5px;background:#555;display:grid;grid-template-columns:repeat(${cols},400px);gap:10px;font:11px/1.2 system-ui;color:#fff}figure{margin:0}img{width:400px;display:block}figcaption{padding:2px 0 4px;white-space:nowrap;overflow:hidden}</style>${shots.map((s) => `<figure><img src="data:image/jpeg;base64,${s.data}"><figcaption>${new URL(s.url).host.replace(/^www\./, '')}${new URL(s.url).pathname.slice(0, 30)}</figcaption></figure>`).join('')}`);
  await sheet.waitForTimeout(300);
  const file = path.join(out, `${opt('name', 'sheet')}.png`);
  await sheet.screenshot({ path: file, fullPage: true });
  console.log(file);
} finally {
  await ctx.close();
  fs.rmSync(userDir, { recursive: true, force: true });
}
