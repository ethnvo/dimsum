// Renders the toolbar/extension icons from one SVG drawing. Run: npm run icons
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'icons');
// A dumpling: a half-moon with pleats along the top. Also, conveniently, a moon.
const glyph = (fill) => `
  <mask id="m"><path fill="#fff" d="M3 19A13 11 0 0 1 29 19Q16 27.5 3 19Z"/>
  <path stroke="#000" stroke-width="1.7" stroke-linecap="round" fill="none" d="M7.2 10l3.6 3.8M12.4 7.6l1.5 4.8M19.6 7.6l-1.5 4.8M24.8 10l-3.6 3.8"/></mask>
  <rect width="32" height="32" fill="${fill}" mask="url(#m)"/>`;
const bare = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 3 32 26">${glyph(fill)}</svg>`;
const tile = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="#1b1b1a"/><g transform="translate(11 9.5) scale(1.31)">${glyph(fill)}</g></svg>`;
const VARIANTS = { on: '#e3b95b', native: '#86c5a4', off: '#8d8a84' };

fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [name, fill] of Object.entries(VARIANTS)) {
    for (const size of [16, 32, 48, 128]) {
      const svg = size >= 48 && name === 'on' ? tile(fill) : bare(fill);
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
      await page.screenshot({ path: path.join(OUT, `${name}-${size}.png`), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    }
  }
  console.log('icons written to', OUT);
} finally {
  await browser.close();
}
