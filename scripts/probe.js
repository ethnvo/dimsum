// Load a URL with the extension and evaluate a snippet in the page, for debugging real sites.
//   node scripts/probe.js <url> '<js expression>' [--scheme=light|dark] [--wait=2500] [--plain]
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
} finally {
  await ctx.close();
  fs.rmSync(userDir, { recursive: true, force: true });
}
