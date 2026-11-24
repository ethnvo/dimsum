import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, style, untilStyle, colorOf, untilColor, pixel, pixelOf, luminance, state, getStorage, setStorage, SURFACE, EDGE, INK } from './harness.js';

let server, browser, plain;
before(async () => {
  server = await serve();
  browser = await launch();
  plain = await launch({ extension: false });
});
after(async () => {
  await browser?.close();
  await plain?.close();
  await server?.close();
});

async function open(host, file, b = browser) {
  const page = await b.ctx.newPage();
  await page.goto(server.url(host, file));
  return page;
}
async function converted(host, file) {
  const page = await open(host, file);
  await untilColor(page, 'body', 'background-color', SURFACE);
  return page;
}
const WHITE = 'rgb(255, 255, 255)';

// ---- CSS variables -------------------------------------------------------------------------

test('colors that come through CSS variables are converted', async () => {
  const page = await converted('vars', 'vars.html');
  assert.equal(await colorOf(page, 'body', 'color'), INK);
  for (const sel of ['.a', '.b', '.c', '.d', '.e', '.j', '.m']) {
    assert.equal(await colorOf(page, sel, 'background-color'), SURFACE, sel);
  }
  assert.equal(await colorOf(page, '.a', 'border-top-color'), EDGE);
  assert.equal(await colorOf(page, '.h', 'color'), INK, 'fallback color of an undefined variable');
  await page.close();
});

test('a variable defined in a later stylesheet than its use is still recognised as a color', async () => {
  const page = await converted('vars', 'vars.html');
  await untilColor(page, '.g', 'background-color', SURFACE);
  await page.close();
});

test('shadows and gradients built from variables are converted', async () => {
  const page = await converted('vars', 'vars.html');
  const shadow = await style(page, '.f', 'box-shadow');
  assert.ok(!shadow.includes('255, 255, 255') && /0px 0px 0px 4px/.test(shadow), shadow);
  assert.deepEqual(await pixelOf(page, '#i'), [23, 23, 23]);
  await page.close();
});

test('a var() shorthand partly overridden by a longhand is still converted', async () => {
  const page = await converted('vars', 'vars.html');
  for (const [where, border, bg] of [['style element', '#lb1', '#lg1'], ['same-origin file', '#lb2', '#lg2'], ['other origin', '#lb3', '#lg3']]) {
    await untilColor(page, border, 'border-top-color', EDGE, { message: `${where}: border` });
    await untilColor(page, bg, 'background-color', SURFACE, { message: `${where}: background` });
    assert.equal(await style(page, border, 'border-top-width'), '2px', where);
    assert.equal(await style(page, bg, 'background-size'), 'cover', where);
  }
  await page.close();
});

test('a variable holding an image is left alone', async () => {
  const page = await converted('vars', 'vars.html');
  assert.match(await style(page, '.k', 'background-image'), /paper\.png/);
  await page.close();
});

test('variables resolve per element, and keep working when the page changes them at runtime', async () => {
  const page = await converted('vars', 'vars.html');
  assert.equal(await colorOf(page, '#rt-a', 'background-color'), 'rgb(0, 0, 0)');
  await page.evaluate(() => window.flip());
  await untilColor(page, '#a', 'background-color', 'rgb(16, 32, 48)');
  await page.close();
});

test('a color comes out the same whether it is a literal, behind a variable, or built by the browser', async () => {
  const page = await converted('agree', 'agree.html');
  const worst = await page.evaluate(() => {
    // What the eye gets: the color painted over white and over black. (Reading a translucent
    // color back directly is only accurate to 1/alpha, which would blur the comparison.)
    const pen = new OffscreenCanvas(2, 1).getContext('2d', { willReadFrequently: true });
    const resolve = (value) => {
      pen.fillStyle = '#fff';
      pen.fillRect(0, 0, 1, 1);
      pen.fillStyle = '#000';
      pen.fillRect(1, 0, 1, 1);
      pen.fillStyle = value;
      pen.fillRect(0, 0, 2, 1);
      return [...pen.getImageData(0, 0, 2, 1).data];
    };
    let worst = { diff: 0 };
    window.COLORS.forEach((c, i) => {
      const lit = getComputedStyle(document.querySelector(`.l${i}`));
      for (const [how, cls] of [['evaluated by the browser', 'v'], ['read from a precomputed copy', 'w']]) {
        const other = getComputedStyle(document.querySelector(`.${cls}${i}`));
        for (const prop of ['background-color', 'color', 'border-top-color']) {
          const a = resolve(lit.getPropertyValue(prop));
          const b = resolve(other.getPropertyValue(prop));
          const diff = Math.max(...a.map((v, k) => Math.abs(v - b[k])));
          if (diff > worst.diff) worst = { diff, color: c, prop, how, literal: a.join(','), other: b.join(',') };
        }
      }
    });
    return worst;
  });
  assert.ok(worst.diff <= 2, JSON.stringify(worst));
  await page.close();
});

// ---- stylesheets the page cannot read -------------------------------------------------------

test('stylesheets served from another origin are converted, imports included', async () => {
  const page = await converted('xo', 'xo.html');
  assert.equal(await colorOf(page, '.xo', 'background-color'), SURFACE);
  assert.equal(await colorOf(page, '.xo', 'color'), INK);
  await untilColor(page, '.imported', 'background-color', SURFACE);
  await untilColor(page, '.imported2', 'background-color', SURFACE);
  await page.close();
});

test('a logo kept in a variable with an override nobody defines keeps showing its default, from the origin of its stylesheet', async () => {
  const page = await converted('xo', 'xo.html');
  await untilStyle(page, '.xo-url', 'background-image', (v) => v.includes('rgb(23, 23, 23)'), { message: 'the stylesheet from the other origin to be converted' });
  await page.waitForTimeout(300);
  assert.equal(await style(page, '#brand', 'background-image'), `url("${server.origin('cdn')}/gen/photo-dark.png?brand")`);
  await page.close();
});

test('relative image urls in a cross-origin stylesheet still point at that origin', async () => {
  const page = await converted('xo', 'xo.html');
  // (on a site already known to be light the page is dark at once; that stylesheet's rules
  // follow when our copy of it has arrived)
  const image = await untilStyle(page, '.xo-url', 'background-image', (v) => v.includes('rgb(23, 23, 23)'), { message: 'the gradient from the other origin to be converted' });
  assert.ok(image.includes(`${server.origin('cdn')}/gen/paper.png`), image);
  await page.close();
});

test('a strict Content-Security-Policy does not block the conversion', async () => {
  const page = await open('csp', 'light.html?csp');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.close();
});

// ---- inline styles ----------------------------------------------------------------------------

test('inline styles and legacy color attributes are converted', async () => {
  const page = await converted('inline', 'inline.html');
  assert.equal(await colorOf(page, '#a', 'background-color'), SURFACE);
  assert.equal(await colorOf(page, '#a', 'color'), INK);
  assert.equal(await colorOf(page, '#c', 'border-top-color'), EDGE);
  assert.equal(await colorOf(page, '#td', 'background-color'), SURFACE);
  assert.equal(await colorOf(page, '#font', 'color'), INK);
  assert.equal(await colorOf(page, '#rect', 'fill'), INK);
  assert.equal(await colorOf(page, '#pth', 'stroke'), INK);
  assert.equal(await colorOf(page, '#ces', 'color'), INK);
  assert.equal(await colorOf(page, '#ces', 'background-color'), SURFACE);
  await page.close();
});

test('converting an inline shorthand leaves everything else it sets alone', async () => {
  const page = await converted('inline', 'inline.html');
  assert.equal(await colorOf(page, '#b', 'background-color'), SURFACE);
  assert.match(await style(page, '#b', 'background-image'), /paper\.png/);
  assert.equal(await style(page, '#b', 'background-size'), '10px 10px');
  assert.equal(await style(page, '#b', 'background-repeat'), 'no-repeat');
  assert.equal(await style(page, '#c', 'border-top-width'), '3px');
  await page.close();
});

test('a rule for "color" never lands on an element that only set "background-color"', async () => {
  const page = await converted('inline', 'inline.html');
  assert.equal(await colorOf(page, '#only-bg', 'color'), WHITE);
  assert.equal(await colorOf(page, '#only-bg', 'background-color'), 'rgb(0, 0, 0)');
  await page.close();
});

test('inline styles set later by scripts are picked up', async () => {
  const page = await converted('inline', 'inline.html');
  await page.evaluate(() => window.later());
  await untilColor(page, '#dyn', 'background-color', SURFACE);
  await untilColor(page, '#added', 'background-color', SURFACE);
  assert.equal(await colorOf(page, '#added', 'color'), INK);
  await page.close();
});

test('an inline-styled page keeps its exact DOM, editable content included', async () => {
  const page = await converted('inline', 'inline.html');
  const reference = await open('inline', 'inline.html', plain);
  await page.evaluate(() => window.later());
  await reference.evaluate(() => window.later());
  await untilColor(page, '#added', 'background-color', SURFACE);
  assert.equal(await page.evaluate(() => document.documentElement.outerHTML), await reference.evaluate(() => document.documentElement.outerHTML));
  await page.close();
  await reference.close();
});

test('a color attribute on an element where it means something else does not hide the same value elsewhere', async () => {
  const page = await converted('attrs', 'attrs.html');
  await untilColor(page, '#font', 'color', INK);
  await page.close();
});

test('svg masks keep their black and white', async () => {
  const page = await converted('attrs', 'attrs.html');
  await untilColor(page, '#icon-shape', 'fill', INK); // the page has been processed
  assert.equal(await colorOf(page, '#hole', 'fill'), 'rgb(0, 0, 0)');
  const [r, g, b] = await pixelOf(page, '#masked'); // the centre is the hole: the page shows through
  assert.ok(r < 60 && g < 60 && b < 60, `hole shows ${[r, g, b]}`);
  await page.close();
});

test('an inline svg with its own white backing keeps its dark marks; a bare dark icon still turns light', async () => {
  const page = await converted('attrs', 'attrs.html');
  await untilColor(page, '#icon-shape', 'fill', INK);
  assert.equal(await colorOf(page, '#label', 'fill'), 'rgb(0, 0, 0)');
  assert.equal(await colorOf(page, '#line', 'stroke'), 'rgb(51, 51, 51)');
  assert.equal(await colorOf(page, '#label-styled', 'fill'), 'rgb(42, 63, 95)');
  await page.close();
});

// ---- shadow DOM ---------------------------------------------------------------------------------

test('styles inside shadow roots are converted: open, nested, closed, shared adopted sheets', async () => {
  const page = await converted('shadow', 'shadow.html');
  await untilColor(page, 'x-open >>> .s', 'background-color', SURFACE);
  assert.equal(await colorOf(page, 'x-open >>> .s', 'color'), INK);
  await untilColor(page, 'x-open >>> x-inner >>> .s', 'background-color', SURFACE);
  await untilColor(page, 'x-adopted >>> .s', 'background-color', SURFACE);
  assert.equal(await colorOf(page, 'x-adopted', 'border-top-color'), EDGE);
  assert.equal(await colorOf(page, '.adopted-doc', 'background-color'), SURFACE);
  await waitFor(() => page.evaluate(() => getComputedStyle(window.__closed.querySelector('.s')).backgroundColor === 'rgb(23, 23, 23)'), { message: 'closed shadow root to be converted' });
  await untilColor(page, 'x-open >>> .in', 'background-color', SURFACE);
  await page.close();
});

test('late arrivals are picked up: css-in-js rules, late custom elements, late shadow roots', async () => {
  const page = await converted('shadow', 'shadow.html');
  await page.evaluate(() => window.later());
  await untilColor(page, '.cij', 'background-color', SURFACE);
  await untilColor(page, 'x-late >>> .s', 'background-color', SURFACE);
  await untilColor(page, '#plain-host >>> .s', 'background-color', SURFACE);
  await page.close();
});

test('survives the page replacing its adopted stylesheets', async () => {
  const page = await converted('shadow', 'shadow.html');
  await page.evaluate(() => window.reassign());
  await untilColor(page, '.adopted-doc', 'color', INK);
  assert.equal(await colorOf(page, '.adopted-doc', 'background-color'), SURFACE);
  assert.equal(await colorOf(page, 'body', 'background-color'), SURFACE);
  await page.close();
});

// ---- staying out of the way -----------------------------------------------------------------------

test("steps back when the site switches to its own dark theme, returns when it switches back", async () => {
  const page = await converted('toggle', 'toggle.html');
  assert.equal(await colorOf(page, '.cta', 'background-color'), 'rgb(0, 0, 0)');
  await page.evaluate(() => window.toggleTheme());
  await waitFor(async () => (await state(browser, 'toggle.localhost'))?.active === false, { message: 'the engine to step back' });
  assert.equal(await colorOf(page, '.cta', 'background-color'), WHITE);
  assert.equal(await colorOf(page, 'body', 'background-color'), 'rgb(17, 17, 17)');
  await page.evaluate(() => window.toggleTheme());
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.close();
});

test('a stale memory of a site is corrected in both directions', async () => {
  await setStorage(browser, { [`v:${server.host('stale-dark')}`]: { v: 'light', t: 1 }, [`v:${server.host('stale-light')}`]: { v: 'dark', t: 1 } });
  const dark = await open('stale-dark', 'dark.html');
  await waitFor(async () => (await state(browser, 'stale-dark.localhost'))?.verdict === 'dark', { message: 'the dark page to be re-judged' });
  await untilColor(dark, '.cta', 'background-color', WHITE);
  assert.equal(await colorOf(dark, 'body', 'background-color'), 'rgb(13, 17, 23)');
  const light = await open('stale-light', 'light.html');
  await untilColor(light, 'body', 'background-color', SURFACE);
  await waitFor(async () => {
    const s = await getStorage(browser, [`v:${server.host('stale-dark')}`, `v:${server.host('stale-light')}`]);
    return s[`v:${server.host('stale-dark')}`].v === 'dark' && s[`v:${server.host('stale-light')}`].v === 'light';
  }, { timeout: 8000, message: 'memories to be corrected' });
  await dark.close();
  await light.close();
});

test('"never on this site" leaves the page alone - live, without a reload', async () => {
  const page = await converted('siteoff', 'light.html');
  await setStorage(browser, { [`s:${server.host('siteoff')}`]: { mode: 'off' } });
  await untilColor(page, 'body', 'background-color', WHITE);
  assert.equal(await style(page, 'html', 'color-scheme'), 'normal');
  assert.equal(await page.evaluate(() => document.adoptedStyleSheets.length), 0);
  await setStorage(browser, { [`s:${server.host('siteoff')}`]: { mode: 'auto' } });
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.close();
});

test('"always on this site" converts even a page that is already dark', async () => {
  await setStorage(browser, { [`s:${server.host('siteon')}`]: { mode: 'on' } });
  const page = await open('siteon', 'dark.html');
  await untilColor(page, '.cta', 'background-color', SURFACE);
  assert.equal(await colorOf(page, 'body', 'background-color'), 'rgb(13, 17, 23)');
  await page.close();
});

test('the master switch turns everything off and back on', async () => {
  const page = await converted('master', 'light.html');
  try {
    await setStorage(browser, { settings: { enabled: false } });
    await untilColor(page, 'body', 'background-color', WHITE);
    const fresh = await open('master2', 'light.html');
    await fresh.waitForTimeout(700);
    assert.equal(await colorOf(fresh, 'body', 'background-color'), WHITE);
    await fresh.close();
  } finally {
    await setStorage(browser, { settings: { enabled: true } });
  }
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.close();
});

test('the background and text settings take effect immediately', async () => {
  const page = await converted('sliders', 'light.html');
  try {
    await setStorage(browser, { settings: { surface: 0.14, text: 0.8 } });
    await untilColor(page, 'body', 'background-color', (c) => c && luminance(c) < luminance(SURFACE) * 0.7);
    await untilColor(page, 'body', 'color', (c) => c && luminance(c) < luminance(INK) * 0.8);
  } finally {
    await setStorage(browser, { settings: {} });
  }
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.close();
});

test('follow-system mode stays out of the way while the system is light', async () => {
  const page = await converted('system', 'light.html');
  try {
    await setStorage(browser, { settings: { followSystem: true } });
    await untilColor(page, 'body', 'background-color', WHITE);
    await page.emulateMedia({ colorScheme: 'dark' });
    await untilColor(page, 'body', 'background-color', SURFACE);
  } finally {
    await setStorage(browser, { settings: {} });
  }
  await page.close();
});

test('an @import whose address has a semicolon in it (Google Fonts) does not cost the rest of a cross-origin stylesheet', async () => {
  const page = await open('xofonts', 'xo-fonts.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '.xo', 'background-color', SURFACE);
  await untilColor(page, '.imported', 'background-color', SURFACE);
  await page.close();
});

test('a tiled background picture given in a background="" attribute is darkened along with everything else', async () => {
  const page = await open('legacybg', 'legacy-bg.html');
  await untilColor(page, '#words', 'color', INK);
  for (const sel of ['body', '#cell']) await untilStyle(page, sel, 'background-image', (v) => /gradient/.test(v) && /paper\.png/.test(v), { message: `${sel}: its paper texture to get a dark wash` });
  // what the reader sees behind the words is dark now
  const box = await page.locator('#para').boundingBox();
  const [r, g, b] = await pixel(page, box.x + box.width - 4, box.y + box.height - 2);
  assert.ok(r < 70 && g < 70 && b < 70, `behind the text: ${[r, g, b]}`);
  await page.close();
});
