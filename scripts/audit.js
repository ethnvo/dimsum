// Visits real sites with the extension loaded and looks for damage, automatically:
//   - text that was readable on the original page and is not any more
//   - text that ends up near-invisible, whatever it was before
//   - large surfaces that are still bright after conversion
//   - what is actually on the screen: every screen is screenshotted, the share of bright
//     pixels is measured, and the brightest patches are traced back to the elements there
//     (this also sees what the DOM checks cannot: pictures, frames, canvases, ::before boxes)
//   - "lost": text that stood out from what the screenshot shows behind it before, and does
//     not any more (text over photos and gradients, which the DOM checks cannot judge)
//   - "nopic": background pictures an element has on the page as the site styled it, and has
//     not with our sheets on
// Every text element is measured twice on the same page: with our stylesheets on, and with
// them switched off (ours are the adopted sheets with media "screen").
//
//   node scripts/audit.js [--scheme=dark|light] [--wait=3500] [--json=out.json] url...
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng } from '../test/e2e/harness.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1] || fallback;
const urls = args.filter((a) => !a.startsWith('--'));
const wait = Number(opt('wait', 3500));
const jsonOut = opt('json', '');

// Runs in the page.
function measure() {
  const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const parse = (text) => {
    if (!text) return null;
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(text);
    if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4]];
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = '#000';
    pen.fillStyle = text;
    pen.fillRect(0, 0, 1, 1);
    const d = pen.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const MEDIA = new Set(['img', 'video', 'canvas', 'picture', 'iframe', 'embed', 'object', 'svg']);

  const ours = [];
  const collect = (scope) => {
    for (const s of scope.adoptedStyleSheets) if (s.media.mediaText === 'screen') ours.push(s);
    for (const el of scope.querySelectorAll('*')) if (el.shadowRoot) collect(el.shadowRoot);
  };
  collect(document);

  // what is painted behind `el`: [r, g, b] or null when an image is in the way
  const backdrop = (el) => {
    for (let n = el; n; n = n.parentNode || n.host) {
      if (n.nodeType !== 1) continue;
      const cs = getComputedStyle(n);
      const bg = parse(cs.backgroundColor);
      if (bg && bg[3] >= 0.5) return bg;
      const image = cs.backgroundImage;
      if (image && image !== 'none') {
        const stops = [...image.matchAll(/rgba?\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)/g)].map((m) => parse(m[0])).filter((c) => c && c[3] >= 0.5);
        if (!stops.length) return null;
        return stops.reduce((a, c) => [a[0] + c[0] / stops.length, a[1] + c[1] / stops.length, a[2] + c[2] / stops.length], [0, 0, 0]);
      }
    }
    return /\bdark\b/.test(getComputedStyle(document.documentElement).colorScheme) ? [18, 18, 18] : [255, 255, 255];
  };

  const name = (el) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return `${el.localName}${el.id ? `#${el.id}` : ''}${cls ? `.${cls}` : ''}`;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return null;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
    // (text for screen readers only: kept in a box clipped down to nothing)
    for (let up = el.parentElement, hops = 0; up && hops < 4; up = up.parentElement, hops++) {
      const box = up.getBoundingClientRect();
      if ((box.width < 4 || box.height < 4) && getComputedStyle(up).overflow !== 'visible') return null;
    }
    return r;
  };

  // text elements
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n = walker.nextNode(); n && texts.length < 700; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || seen.has(el) || n.nodeValue.trim().length < 2 || MEDIA.has(el.localName) || el.closest('svg, script, style, noscript')) continue;
    seen.add(el);
    const r = visible(el);
    if (!r || parseFloat(getComputedStyle(el).fontSize) < 9) continue;
    // (text something else lies on top of - a sticky ad, a popup - is not there to be read)
    const top = document.elementFromPoint(Math.max(0, Math.min(innerWidth - 1, r.left + r.width / 2)), Math.max(0, Math.min(innerHeight - 1, r.top + r.height / 2)));
    if (top && top !== el && !el.contains(top) && !top.contains(el)) continue;
    texts.push({ el, text: n.nodeValue.trim().slice(0, 28), box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] });
  }
  const snap = () => texts.map(({ el }) => {
    const fg = parse(getComputedStyle(el).color);
    const bg = backdrop(el);
    return fg && bg && fg[3] >= 0.4 ? { fg: fg.slice(0, 3).map(Math.round), bg: bg.slice(0, 3).map(Math.round), ratio: contrast(fg, bg) } : null;
  });

  // Background pictures: which elements have one (by address), with our sheets on and off.
  // One that is there on the page as the site styled it and gone with our sheets on is a
  // picture we lost.
  const framed = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (framed.length >= 1500) break;
    if (visible(el)) framed.push(el);
  }
  const urlsOf = (el) => [...getComputedStyle(el).backgroundImage.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1].split('#')[0]);
  const picsAfter = framed.map(urlsOf);

  const after = snap();
  // Every rule - the page's and ours - that matches an element and speaks about its background:
  // the evidence for why a surface stayed bright (which is often gone at the next visit).
  const rulesFor = (el) => {
    const hits = [];
    const walk = (rules, where, inside) => {
      for (const r of rules) {
        if (hits.length > 24) return;
        if (r.selectorText !== undefined) {
          let ok = false;
          try {
            ok = el.matches(r.selectorText);
          } catch {
            /* a selector that only works where it stands */
          }
          if (ok) {
            const said = [];
            for (const p of r.style) if (/^background-(?:color|image)$/.test(p)) said.push(`${p}: ${r.style.getPropertyValue(p).slice(0, 100)}${r.style.getPropertyPriority(p) ? ' !important' : ''}`);
            if (said.length) hits.push(`${where}${inside} | ${r.selectorText.slice(0, 80)} { ${said.join('; ')} }`);
          }
          if (r.cssRules && r.cssRules.length) walk(r.cssRules, where, inside);
        } else if (r.cssRules) {
          walk(r.cssRules, where, `${inside} @${r.constructor.name.replace(/^CSS|Rule$/g, '')}(${String(r.name ?? r.conditionText ?? (r.media && r.media.mediaText) ?? '').slice(0, 40)})`);
        }
      }
    };
    [...document.styleSheets].forEach((sheet, i) => {
      try {
        walk(sheet.cssRules, `page#${i} ${(sheet.href || '<style>').slice(-36)}`, '');
      } catch {
        hits.push(`page#${i} unreadable ${String(sheet.href).slice(-50)}`);
      }
    });
    document.adoptedStyleSheets.forEach((sheet, i) => {
      try {
        walk(sheet.cssRules, `ours#${i}`, '');
      } catch {
        /* not ours to read */
      }
    });
    const own = el.getAttribute('style');
    if (own && /background/i.test(own)) hits.push(`style="${own.slice(0, 120)}"`);
    return hits;
  };
  // large surfaces that are still bright
  const bright = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (bright.length > 40 || MEDIA.has(el.localName) || el.closest('svg')) continue;
    const bg = parse(getComputedStyle(el).backgroundColor);
    if (!bg || bg[3] < 0.5 || lum(bg) < 0.55) continue;
    const r = visible(el);
    if (!r || r.width < 150 || r.height < 50) continue;
    // ...and actually be what is painted there, not something covered by darker children
    let showing = 0;
    for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.3], [0.8, 0.7]]) {
      const x = Math.max(0, Math.min(innerWidth - 1, r.left + r.width * fx));
      const y = Math.max(0, Math.min(innerHeight - 1, r.top + r.height * fy));
      for (const top of document.elementsFromPoint(x, y)) {
        if (MEDIA.has(top.localName)) break;
        const c = parse(getComputedStyle(top).backgroundColor);
        if (c && c[3] >= 0.5) {
          if (top === el) showing++;
          break;
        }
      }
    }
    if (showing >= 2) bright.push({ el: name(el), bg: bg.slice(0, 3).map(Math.round).join(','), box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], why: bright.length < 3 ? rulesFor(el) : [] });
  }
  // (no transitions while switching, or the "before" colors would be the first frame of a fade)
  const still = new CSSStyleSheet();
  still.replaceSync('*,*::before,*::after{transition-duration:0s !important;transition-delay:0s !important}');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];
  for (const s of ours) s.disabled = true;
  const before = snap();
  const picsBefore = framed.map(urlsOf);
  for (const s of ours) s.disabled = false;
  void getComputedStyle(document.documentElement).opacity;
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== still);

  const broke = [];
  const faint = [];
  texts.forEach((t, i) => {
    const a = after[i];
    const b = before[i];
    if (!a) return;
    const row = { el: name(t.el), text: t.text, box: t.box, after: `${a.fg} on ${a.bg} = ${a.ratio.toFixed(1)}`, before: b ? `${b.fg} on ${b.bg} = ${b.ratio.toFixed(1)}` : '?' };
    if (b && b.ratio >= 4.5 && a.ratio < 3) broke.push(row);
    else if (a.ratio < 1.8 && (!b || b.ratio >= 1.8)) faint.push(row);
  });
  // for the check against what is really on the screen (see seenContrast)
  const marks = texts.slice(0, 260).map((t, i) => {
    const fgAfter = parse(getComputedStyle(t.el).color);
    return { el: name(t.el), text: t.text, box: t.box, after: fgAfter && fgAfter[3] >= 0.4 ? fgAfter.slice(0, 3).map(Math.round) : null, before: before[i] ? before[i].fg : null, size: parseFloat(getComputedStyle(t.el).fontSize) };
  });
  const nopics = [];
  framed.forEach((el, i) => {
    // (a dark icon swapped for a light copy of itself is still there: only fewer pictures count)
    const gone = picsAfter[i].length < picsBefore[i].length ? picsBefore[i].filter((u) => !picsAfter[i].includes(u)) : [];
    if (gone.length && nopics.length < 20) nopics.push({ el: name(el), url: gone[0].slice(-70), now: getComputedStyle(el).backgroundImage.slice(0, 90), why: nopics.length < 2 ? rulesFor(el) : [] });
  });
  return { texts: texts.length, ours: ours.length, broke, faint, bright, nopics, marks };
}

// Runs in the page: switch our sheets off (true) or back on (false) without any fading in between.
function oursOff(off) {
  if (off) {
    const still = new CSSStyleSheet();
    still.replaceSync('*,*::before,*::after{transition-duration:0s !important;transition-delay:0s !important;animation-play-state:paused !important}');
    window.__still = still;
    window.__ours = [];
    const collect = (scope) => {
      for (const s of scope.adoptedStyleSheets) if (s.media.mediaText === 'screen' && !s.disabled) window.__ours.push(s);
      for (const el of scope.querySelectorAll('*')) if (el.shadowRoot) collect(el.shadowRoot);
    };
    collect(document);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];
    for (const s of window.__ours) s.disabled = true;
  } else {
    for (const s of window.__ours || []) s.disabled = false;
    void getComputedStyle(document.documentElement).opacity;
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== window.__still);
  }
}

// Bright patches of a screenshot: the screen is cut into cells, a cell is "bright" when most
// of its pixels are, and neighbouring bright cells are reported by what sits in their middle.
const CELL = 40;
function brightCells(png) {
  const cells = [];
  let brightPixels = 0;
  let pixels = 0;
  for (let cy = 0; cy + CELL <= png.h; cy += CELL) {
    for (let cx = 0; cx + CELL <= png.w; cx += CELL) {
      let n = 0;
      let total = 0;
      for (let y = cy; y < cy + CELL; y += 4) {
        for (let x = cx; x < cx + CELL; x += 4) {
          const [r, g, b] = png.at(x, y);
          total++;
          if (0.2126 * r + 0.7152 * g + 0.0722 * b > 190) n++;
        }
      }
      pixels += total;
      brightPixels += n;
      if (n / total > 0.7) cells.push([cx + CELL / 2, cy + CELL / 2]);
    }
  }
  return { cells, share: brightPixels / pixels };
}
// What a text of color `fg` looks like against what the screenshot shows in its box: the
// contrast with the commonest shade there other than the text's own (the background, under
// whatever it is made of: a color, a gradient, a photo, a canvas).
const lin8 = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lumOf = ([r, g, b]) => 0.2126 * lin8(r) + 0.7152 * lin8(g) + 0.0722 * lin8(b);
function seenContrast(png, box, fg) {
  const [x0, y0, w, h] = box;
  const x1 = Math.min(png.w, x0 + Math.min(w, 400));
  const y1 = Math.min(png.h, y0 + Math.min(h, 60));
  if (x0 < 0 || y0 < 0 || x1 - x0 < 6 || y1 - y0 < 6) return null;
  const hist = new Array(32).fill(0);
  const sums = new Array(32).fill(0);
  let n = 0;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const p = png.at(x, y);
      // leave out pixels close to the text's own color: what is left is the background
      if (Math.abs(p[0] - fg[0]) + Math.abs(p[1] - fg[1]) + Math.abs(p[2] - fg[2]) < 60) continue;
      const l = lumOf(p);
      const bin = Math.min(31, Math.floor(Math.sqrt(l) * 32));
      hist[bin]++;
      sums[bin] += l;
      n++;
    }
  }
  if (n < 12) return null; // nothing but text-colored pixels: the text IS the color of its background
  let best = 0;
  for (let i = 1; i < 32; i++) if (hist[i] > hist[best]) best = i;
  const bg = sums[best] / hist[best];
  const t = lumOf(fg);
  return { ratio: (Math.max(t, bg) + 0.05) / (Math.min(t, bg) + 0.05), bg };
}

// Runs in the page: what is at each of those points?
function whatIsAt(points) {
  const name = (el) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return `${el.localName}${el.id ? `#${el.id}` : ''}${cls ? `.${cls}` : ''}`;
  };
  const MEDIA = new Set(['img', 'video', 'canvas', 'picture', 'iframe', 'embed', 'object', 'svg']);
  const tally = new Map();
  for (const [x, y] of points) {
    let found = null;
    let why = '';
    for (const el of document.elementsFromPoint(x, y)) {
      if (MEDIA.has(el.localName)) { found = el; why = el.localName; break; }
      const cs = getComputedStyle(el);
      if (cs.backgroundImage !== 'none') { found = el; why = /url\(/.test(cs.backgroundImage) ? 'bg picture' : 'gradient'; break; }
      const m = /rgba?\(([^)]+)\)/.exec(cs.backgroundColor);
      const parts = m ? m[1].split(/[ ,/]+/).map(Number) : null;
      if (parts && (parts.length < 4 || parts[3] >= 0.5)) { found = el; why = `bg ${parts.slice(0, 3).join(',')}`; break; }
      for (const pseudo of ['::before', '::after']) {
        const ps = getComputedStyle(el, pseudo);
        if (ps.content !== 'none' && (ps.backgroundImage !== 'none' || !/rgba\(.*, 0\)$|transparent/.test(ps.backgroundColor))) { found = el; why = `${pseudo} ${ps.backgroundImage !== 'none' ? 'image' : ps.backgroundColor}`; break; }
      }
      if (found) break;
    }
    const key = found ? `${why.padEnd(12)} ${name(found)}` : 'nothing (page canvas)';
    tally.set(key, (tally.get(key) || 0) + 1);
  }
  return [...tally].sort((a, b) => b[1] - a[1]).slice(0, 6);
}

const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimsum-audit-'));
const ctx = await chromium.launchPersistentContext(userDir, {
  channel: 'chromium',
  headless: true,
  colorScheme: opt('scheme', 'dark'),
  viewport: { width: 1280, height: 900 },
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
});
const report = [];
try {
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  for (const url of urls) {
    const page = await ctx.newPage();
    const row = { url };
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 40000 }).catch((e) => (row.nav = e.message.split('\n')[0].slice(0, 80)));
      await page.waitForTimeout(wait);
      row.state = await sw.evaluate(async (u) => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => t.url === u) || tabs.find((t) => (t.url || '').startsWith(u.slice(0, 18)));
        try {
          const s = tab ? await chrome.tabs.sendMessage(tab.id, { type: 'dimsum:state' }, { frameId: 0 }) : null;
          return s ? { active: s.active, verdict: s.verdict, ms: s.stats ? s.stats.ms : 0 } : null;
        } catch {
          return null;
        }
      }, page.url());
      // the top of the page, then two more screens further down
      const parts = [];
      const glare = [];
      const patches = new Map();
      const unreadable = [];
      for (const screen of [0, 1.6, 3.5]) {
        const scrolled = await page.evaluate((k) => { window.scrollTo(0, innerHeight * k); return scrollY; }, screen);
        if (screen && scrolled < 200) break;
        if (screen) await page.waitForTimeout(900);
        parts.push(await page.evaluate(measure));
        // what is actually on the screen
        const png = decodePng(await page.screenshot({ type: 'png' }));
        // ...and what was there before we touched it: text that could be read then and cannot now
        const part = parts[parts.length - 1];
        if (row.state && row.state.active && part.marks.length) {
          await page.evaluate(oursOff, true);
          const orig = decodePng(await page.screenshot({ type: 'png' }));
          await page.evaluate(oursOff, false);
          for (const m of part.marks) {
            if (!m.after || !m.before || m.size < 11) continue;
            const now = seenContrast(png, m.box, m.after);
            const was = seenContrast(orig, m.box, m.before);
            if (now && was && was.ratio >= 3.5 && now.ratio < 1.9) unreadable.push({ el: m.el, text: m.text, was: was.ratio.toFixed(1), now: now.ratio.toFixed(1), fg: m.after.join(','), on: Math.round(Math.sqrt(now.bg) * 255) });
          }
        }
        const shot = brightCells(png);
        glare.push(shot.share);
        if (shot.cells.length) for (const [what, n] of await page.evaluate(whatIsAt, shot.cells)) patches.set(what, (patches.get(what) || 0) + n);
      }
      row.glare = glare.length ? glare.reduce((a, b) => a + b, 0) / glare.length : 0;
      row.worst = glare.length ? Math.max(...glare) : 0;
      row.patches = [...patches].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([what, n]) => ({ what, cells: n }));
      row.unreadable = unreadable;
      row.texts = parts.reduce((n, p) => n + p.texts, 0);
      row.ours = parts[0].ours;
      for (const key of ['broke', 'faint', 'bright', 'nopics']) {
        const seen = new Set();
        row[key] = parts.flatMap((p) => p[key] || []).filter((x) => { const k = `${x.el}|${x.after || x.bg || x.url}`; return seen.has(k) ? false : seen.add(k); });
      }
    } catch (e) {
      row.error = e.message.split('\n')[0].slice(0, 120);
    }
    report.push(row);
    const host = new URL(url).host.replace(/^www\./, '');
    console.log(`${host.padEnd(30)} ${row.state ? (row.state.active ? `converted ${String(row.state.ms).padStart(4)}ms` : `left alone (${row.state.verdict})`) : 'no state'.padEnd(16)}  texts=${String(row.texts ?? '-').padStart(3)} broke=${row.broke?.length ?? '-'} faint=${row.faint?.length ?? '-'} lost=${row.unreadable?.length ?? '-'} bright=${row.bright?.length ?? '-'} nopic=${row.nopics?.length ?? '-'}  screen ${row.glare === undefined ? '-' : `${String(Math.round(row.glare * 100)).padStart(2)}% bright (worst ${Math.round(row.worst * 100)}%)`}${row.error ? `  ERROR ${row.error}` : ''}`);
    if (row.worst > 0.08) for (const p of row.patches || []) console.log(`      glare  ${String(p.cells).padStart(3)} cells  ${p.what.slice(0, 80)}`);
    for (const u of (row.unreadable || []).slice(0, 5)) console.log(`      lost   ${u.el.slice(0, 44).padEnd(44)} "${u.text}"  contrast ${u.was} -> ${u.now}  (text ${u.fg} on about ${u.on})`);
    for (const b of (row.broke || []).slice(0, 4)) console.log(`      broke  ${b.el.slice(0, 44).padEnd(44)} "${b.text}"  ${b.before}  ->  ${b.after}`);
    for (const b of (row.faint || []).slice(0, 3)) console.log(`      faint  ${b.el.slice(0, 44).padEnd(44)} "${b.text}"  ${b.before}  ->  ${b.after}`);
    for (const b of (row.bright || []).slice(0, 3)) {
      console.log(`      bright ${b.el.slice(0, 44).padEnd(44)} ${b.bg}  box ${b.box}`);
      for (const line of b.why || []) console.log(`             ${line}`);
    }
    for (const b of (row.nopics || []).slice(0, 4)) {
      console.log(`      nopic  ${b.el.slice(0, 44).padEnd(44)} lost ...${b.url}  now: ${b.now}`);
      for (const line of b.why || []) console.log(`             ${line}`);
    }
    await page.close();
  }
} finally {
  await ctx.close();
  fs.rmSync(userDir, { recursive: true, force: true });
}
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(report, null, 1));
