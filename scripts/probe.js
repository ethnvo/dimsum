// Load a URL with the extension and evaluate a snippet in the page, for debugging real sites.
//   node scripts/probe.js <url> '<js expression>' [--scheme=light|dark] [--wait=2500] [--plain] [--look] [--builds[=name]] [--var=--name,...]
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1] || fallback;
const [url, expr] = args.filter((a) => !a.startsWith('--'));
const plain = args.includes('--plain');
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimsum-probe-'));
const ctx = await chromium.launchPersistentContext(userDir, {
  channel: 'chromium',
  headless: true,
  colorScheme: opt('scheme', 'light'),
  viewport: { width: 1280, height: 900 },
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  args: plain ? [] : [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
});
try {
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'load', timeout: 45000 }).catch((e) => console.log('navigation:', e.message.split('\n')[0]));
  await page.waitForTimeout(Number(opt('wait', 2500)));
  const result = await page.evaluate(expr);
  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 1));
  const sw = plain ? null : ctx.serviceWorkers()[0];
  const ask = (msg) => sw.evaluate(async (m) => {
    const [tab] = (await chrome.tabs.query({})).filter((t) => /^https?:/.test(t.url || ''));
    return chrome.tabs.sendMessage(tab.id, m, { frameId: 0 });
  }, msg);
  // --var=--name[,--other]: what the engine takes those custom properties to hold
  const vars = args.find((a) => a.startsWith('--var='));
  if (vars && sw) for (const name of vars.slice(6).split(',')) console.log('var   ', JSON.stringify(await ask({ type: 'dimsum:var', name })));
  // --look: a fresh look at the page as the detector sees it - the verdict, and what each of
  // the window's sample points came out as (lightness, and the element that painted it)
  if (args.includes('--look') && sw) {
    const look = await ask({ type: 'dimsum:look' });
    const { points, ...rest } = look || {};
    console.log('look  ', JSON.stringify(rest));
    for (const [i, p] of (points || []).entries()) console.log(`  point ${String(i).padStart(2)} (column ${1 + (i >> 2)}, row ${1 + (i & 3)})  ${p}`);
  }
  // --builds[=filter]: what the engine built for each stylesheet (optionally only those whose name contains the filter)
  const builds = args.find((a) => a.startsWith('--builds'));
  if (builds && sw) {
    const only = builds.split('=')[1];
    for (const b of (await ask({ type: 'dimsum:builds' })) || []) if (!only || b.sheet.includes(only)) console.log(`build  ${b.sheet.padEnd(62)} ${String(b.ms).padStart(6)}ms  rules=${String(b.out).padStart(5)}  ${b.waiting ? 'WAITING ' : ''}${b.why}`);
  }
} finally {
  await ctx.close();
  fs.rmSync(userDir, { recursive: true, force: true });
}
