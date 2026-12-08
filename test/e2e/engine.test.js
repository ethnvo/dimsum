import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, waitFor, style, untilStyle, colorOf, untilColor, rgb, luminance, state, getStorage, SURFACE, EDGE, INK } from './harness.js';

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
// A light page, converted: resolves once the body background has landed on the dark surface.
async function converted(host, file = 'light.html') {
  const page = await open(host, file);
  await untilStyle(page, 'body', 'background-color', SURFACE);
  return page;
}

test('a light page turns dark: white becomes the surface, black text becomes soft white', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, 'body', 'color'), INK);
  const html = luminance(await style(page, 'html', 'background-color'));
  assert.ok(html < 0.03 && html > luminance(SURFACE), `html background luminance ${html}`);
  await page.close();
});

test('a brand-colored button keeps its color and its white label', async () => {
  const page = await converted('basic');
  const [r, g, b] = rgb(await style(page, '.btn', 'background-color'));
  assert.ok(b > r + 60 && b > g + 30, `button is no longer blue: ${[r, g, b]}`);
  const lum = luminance(await style(page, '.btn', 'background-color'));
  assert.ok(lum > 0.06 && lum < 0.2, `button luminance ${lum}`);
  assert.equal(await style(page, '.btn', 'color'), 'rgb(255, 255, 255)');
  await page.close();
});

test('borders fold down to a visible edge and dark shadows are kept', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.card', 'border-top-color'), EDGE);
  assert.match(await style(page, '.card', 'box-shadow'), /^rgba\(0, 0, 0, 0\.2\)/);
  await page.close();
});

test('secondary text stays dimmer than primary text, links stay blue, both readable', async () => {
  const page = await converted('basic');
  const muted = luminance(await style(page, '.muted', 'color'));
  assert.ok(muted < luminance(INK) && muted > 0.25, `muted luminance ${muted}`);
  const link = await style(page, 'a', 'color');
  const [r, , b] = rgb(link);
  assert.ok(b > r + 40 && luminance(link) > 0.25, `link ${link}`);
  await page.close();
});

test('gradients are converted stop by stop', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.grad', 'background-image'), `linear-gradient(${SURFACE}, ${SURFACE})`);
  await page.close();
});

test('rules inside @media and @supports are converted', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.mq', 'background-color'), SURFACE);
  assert.equal(await style(page, '.deep', 'background-color'), SURFACE);
  await page.close();
});

test("the page's own cascade decides the winner: !important, nesting and layers behave as before", async () => {
  const page = await converted('basic');
  assert.equal(await style(page, '.imp.low', 'background-color'), SURFACE, '!important rule should still win');
  assert.equal(await style(page, '.nest .inner', 'background-color'), SURFACE, 'nested rule');
  assert.equal(await style(page, '.nest .inner', 'color'), INK, 'nested rule');
  assert.equal(await style(page, '.layered', 'background-color'), SURFACE, 'layered rule');
  assert.equal(await style(page, '.layered.loser', 'background-color'), 'rgb(30, 30, 30)', 'stronger rule in the same layer');
  assert.equal(await style(page, '.layered.unlayered-wins', 'background-color'), 'rgb(30, 30, 30)', 'unlayered rule must still beat the layer');
  await page.close();
});

test('state and pseudo-element rules are converted too', async () => {
  const page = await converted('basic');
  await page.hover('.hover');
  await untilStyle(page, '.hover', 'background-color', SURFACE);
  assert.equal(await style(page, '.before', 'color', '::before'), INK);
  assert.equal(await style(page, '.before', 'background-color', '::before'), SURFACE);
  await page.close();
});

test('colors inside running keyframe animations are converted', async () => {
  const page = await converted('basic');
  await untilStyle(page, '.anim', 'background-color', SURFACE);
  await page.close();
});

test('form controls and scrollbars are told the page is dark', async () => {
  const page = await converted('basic');
  assert.equal(await style(page, 'html', 'color-scheme'), 'dark');
  assert.equal(await style(page, '.scheme', 'color-scheme'), 'dark');
  await page.close();
});

test('printing keeps the original light colors', async () => {
  const page = await converted('basic');
  await page.emulateMedia({ media: 'print' });
  assert.equal(await style(page, 'body', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await style(page, 'body', 'color'), 'rgb(0, 0, 0)');
  await page.close();
});

test("the page's DOM is left exactly as the site wrote it", async () => {
  const page = await converted('basic');
  const reference = await open('basic', 'light.html', plain);
  assert.equal(await page.evaluate(() => document.documentElement.outerHTML), await reference.evaluate(() => document.documentElement.outerHTML));
  await page.close();
  await reference.close();
});

test('an already-dark page is left exactly as it is, light accents included', async () => {
  const page = await open('native', 'dark.html');
  await waitFor(async () => (await state(browser, 'native.localhost'))?.verdict === 'dark', { message: 'the page to be judged dark' });
  await page.waitForTimeout(300);
  assert.equal(await style(page, 'body', 'background-color'), 'rgb(13, 17, 23)');
  assert.equal(await style(page, 'body', 'color'), 'rgb(230, 237, 243)');
  assert.equal(await style(page, '.cta', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await style(page, '.cta', 'color'), 'rgb(0, 0, 0)');
  assert.equal(await style(page, '.badge', 'background-color'), 'rgb(246, 248, 250)');
  assert.equal(await style(page, '.inline-light', 'background-color'), 'rgb(255, 255, 255)');
  assert.equal(await style(page, 'html', 'color-scheme'), 'normal');
  const st = await state(browser, 'native.localhost');
  assert.equal(st.active, false);
  await page.close();
});

test('what it learned about a site is remembered for the next visit', async () => {
  const dark = await open('memo-dark', 'dark.html');
  const light = await open('memo-light', 'light.html');
  const port = new URL(server.origin('x')).port;
  await waitFor(async () => {
    const s = await getStorage(browser, [`v:memo-dark.localhost:${port}`, `v:memo-light.localhost:${port}`]);
    return s[`v:memo-dark.localhost:${port}`]?.v === 'dark' && s[`v:memo-light.localhost:${port}`]?.v === 'light';
  }, { timeout: 8000, message: 'both verdicts to be stored' });
  await dark.close();
  await light.close();
});

// ---- variables that hold different kinds of things in different places -----------------------------

test('a variable that is a color here and something else there is still converted where it is a color', async () => {
  const page = await open('varmix', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#pill', 'background-color', (c) => c && luminance(c) < 0.05, { message: 'the pill to go dark' });
  assert.ok(luminance(await colorOf(page, '#pill', 'color')) > 0.5, 'with light text on it');
  // where the same variable is `none` or a picture, nothing is lost
  assert.equal(await colorOf(page, '#ghost', 'background-color'), 'rgba(0, 0, 0, 0)');
  assert.match(await style(page, '#hero', 'background-image'), /^linear-gradient\(rgb\(16, 20, 24\)/);
  await page.close();
});

test('a gradient kept in a variable is converted: no dark-turned-light text on a still-bright badge', async () => {
  const page = await open('vargrad', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  for (const id of ['#badge', '#badge2']) {
    await untilStyle(page, id, 'background-image', (v) => v && !v.includes('rgb(255, 229, 0)'), { message: `${id}: the gold gradient to be converted` });
    const stops = [...(await style(page, id, 'background-image')).matchAll(/rgba?\([^)]*\)|oklch\([^)]*\)/g)].map((m) => m[0]);
    assert.equal(stops.length, 2, `two stops in ${await style(page, id, 'background-image')}`);
    const text = luminance(await colorOf(page, id, 'color'));
    for (const stop of stops) {
      const bg = luminance(await page.evaluate((c) => { const x = new OffscreenCanvas(1, 1).getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return `rgb(${d[0]}, ${d[1]}, ${d[2]})`; }, stop));
      assert.ok((Math.max(text, bg) + 0.05) / (Math.min(text, bg) + 0.05) >= 3, `${id}: text is readable on ${stop}`);
    }
  }
  await untilStyle(page, '#sheet', 'background-image', (v) => v && !v.includes('rgb(255, 255, 255)'), { message: 'the paper gradient to be converted' });
  await page.close();
});

test('a variable holding a whole background, relative picture and all: its color is converted, its picture stays the page\'s', async () => {
  const page = await open('varwhole', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#whole', 'background-color', (c) => c && luminance(c) < 0.05, { message: 'the color part to be converted' });
  assert.match(await style(page, '#whole', 'background-image'), /paper\.png/);
  assert.equal(await style(page, '#whole', 'background-repeat'), 'repeat');
  // the light texture is still painted there, and the words on it are light now: it gets a dark wash
  await untilStyle(page, '#whole', 'box-shadow', (v) => /inset/.test(v), { timeout: 8000, message: 'a wash over the texture' });
  await page.close();
});

test('a border whose color sits in a variable that is `none` elsewhere is converted', async () => {
  const page = await open('varline', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#framed', 'border-top-color', (c) => c && luminance(c) < 0.2);
  await page.close();
});

test('a picture whose relative url sits in a variable still loads from next to its own stylesheet', async () => {
  const page = await open('varurl', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(400);
  const base = server.url('varurl', 'sub/');
  assert.equal(await style(page, '#rel-image', 'background-image'), `url("${base}pic.png")`);
  assert.equal(await style(page, '#rel-short', 'background-image'), `url("${base}img/pic.png")`);
  assert.equal(await style(page, '#rel-border', 'border-image-source'), `url("${base}pic.png")`);
  await page.close();
});

test('when a variable later turns out to hold several things at once, what was built around it is built again', async () => {
  const page = await open('varlate', 'varmix.html');
  await untilColor(page, '#late', 'background-color', (c) => c && luminance(c) < 0.05, { message: 'the pill to go dark at first' });
  assert.equal(await style(page, '#late', 'background-image'), 'none');
  await page.evaluate(() => window.addLate());
  // the picture the variable now carries must show (the earlier output said "no image here")
  await untilStyle(page, '#late', 'background-image', (v) => /paper\.png/.test(v), { message: 'its picture to be back as the page has it' });
  assert.ok(luminance(await colorOf(page, '#late', 'background-color')) < 0.05, 'and its color is still converted');
  await page.close();
});

test('a gradient given as the fallback of a variable nobody defines is converted', async () => {
  const page = await open('varfallback', 'varmix.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  const image = await untilStyle(page, '#fallback', 'background-image', (v) => v && /gradient/.test(v) && !/rgb\(255, 255, 255\)/.test(v), { message: 'the white gradient to be converted' });
  const stops = await page.evaluate((text) => [...text.matchAll(/rgba?\([^)]*\)|color\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)/g)].map((m) => { const x = new OffscreenCanvas(1, 1).getContext('2d'); x.fillStyle = m[0]; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return `rgb(${d[0]}, ${d[1]}, ${d[2]})`; }), image);
  assert.ok(stops.length >= 2, image);
  for (const stop of stops) assert.ok(luminance(stop) < 0.08, `a dark stop, not ${stop} (in ${image})`);
  await page.close();
});

// ---- gradients and other values assembled from variables --------------------------------------------

// every color mentioned in a computed value, as rgb()
const colorsIn = (page, text) => page.evaluate((t) => [...t.matchAll(/rgba?\([^)]*\)|color\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)/g)].map((m) => {
  const x = new OffscreenCanvas(1, 1).getContext('2d');
  x.fillStyle = m[0];
  x.fillRect(0, 0, 1, 1);
  const d = x.getImageData(0, 0, 1, 1).data;
  return d[3] < 8 ? 'transparent' : `rgb(${d[0]}, ${d[1]}, ${d[2]})`;
}), text);

test('gradients built the Tailwind way, from variables holding their stops, are converted', async () => {
  const page = await open('twgrad', 'gradients.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  for (const id of ['#tw3', '#tw3via', '#tw4']) {
    const image = await untilStyle(page, id, 'background-image', (v) => v && /gradient/.test(v) && !/rgb\(255, 255, 255\)|color\(srgb 1 1 1\)/.test(v), { message: `${id}: its white stop to be converted` });
    const stops = (await colorsIn(page, image)).filter((c) => c !== 'transparent');
    assert.ok(stops.length >= 2, `${id}: ${image}`);
    for (const stop of stops) assert.ok(luminance(stop) < 0.1, `${id}: a dark stop, not ${stop} (in ${image})`);
  }
  await page.close();
});

test('...and a gradient element inside one that only sets the colors still gets none, as on the page itself', async () => {
  const plainPage = await open('twgrad-plain', 'gradients.html', plain);
  const before = await style(plainPage, '#tw4inner', 'background-image');
  await plainPage.close();
  const page = await open('twgrad-leak', 'gradients.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilStyle(page, '#tw4', 'background-image', (v) => v && !/rgb\(255, 255, 255\)|color\(srgb 1 1 1\)/.test(v));
  assert.equal(await style(page, '#tw4inner', 'background-image'), before);
  await page.close();
});

test('a whole border or a whole background kept in one variable is converted', async () => {
  const page = await open('wholevar', 'gradients.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#ruled', 'border-top-color', (c) => c && luminance(c) < 0.1, { message: 'the border to go dark' });
  assert.equal(await style(page, '#ruled', 'border-top-width'), '2px');
  await untilColor(page, '#underlined', 'border-bottom-color', (c) => c && luminance(c) < 0.1);
  assert.equal(await style(page, '#underlined', 'border-top-style'), 'none');
  await untilColor(page, '#panel', 'background-color', (c) => c && luminance(c) < 0.05, { message: 'the panel to go dark' });
  assert.match(await style(page, '#panel', 'background-image'), /^url\("data:image\/gif/);
  await page.close();
});

test('colors written as light/dark toggles (lightningcss) are converted like any other color', async () => {
  const page = await open('toggles', 'toggles.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#card', 'background-color', SURFACE);
  await untilColor(page, '#card', 'border-top-color', (c) => c && luminance(c) < 0.1, { message: 'the border to go dark' });
  assert.ok(luminance(await colorOf(page, '#card', 'color')) > 0.5, 'text is light');
  await untilColor(page, '#direct', 'background-color', (c) => c && luminance(c) < 0.05);
  assert.ok(luminance(await colorOf(page, '#direct', 'color')) > 0.5);
  await page.close();
});

test('converting a border or background kept whole in a variable changes its colors and nothing else the page set', async () => {
  const page = await open('shreset', 'shorthand-reset.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#b', 'border-top-color', (c) => c && luminance(c) < 0.1, { message: 'the border color to be converted' });
  const got = (sel, prop) => style(page, sel, prop);
  assert.equal(await got('#a', 'border-bottom-style'), 'none');
  assert.equal(await got('#a', 'border-top-style'), 'solid');
  assert.equal(await got('#b', 'border-top-width'), '5px');
  assert.equal(await got('#c', 'border-left-width'), '8px');
  assert.equal(await got('#c', 'border-top-style'), 'dashed');
  assert.equal(await got('#d', 'background-size'), '50px 50px');
  assert.equal(await got('#d', 'background-repeat'), 'repeat-x');
  assert.equal(await got('#e', 'background-position'), '100% 100%');
  assert.equal(await got('#e', 'background-size'), '10px 10px');
  assert.equal(await got('#f', 'border-top-style'), 'none');
  assert.equal(await got('#f', 'border-bottom-style'), 'solid');
  // and the colors did change
  for (const sel of ['#a', '#c', '#f']) assert.ok(luminance(await colorOf(page, sel, sel === '#f' ? 'border-bottom-color' : 'border-top-color')) < 0.1, `${sel}: border converted`);
  assert.ok(luminance(await colorOf(page, '#d', 'background-color')) < 0.05, 'panel color converted');
  assert.doesNotMatch(await got('#d', 'background-image'), /rgb\(255, 255, 255\)/, 'panel gradient converted');
  await page.close();
});

// ---- pictures named by variables must survive the rules around them ----------------------------------

test('a picture named by a variable is not lost to another rule of the same element that paints a plain background', async () => {
  const page = await open('varpic', 'varpic.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#plain-a', 'background-color', SURFACE);
  for (const id of ['#hero', '#pic', '#media']) {
    await untilStyle(page, id, 'background-image', (v) => /photo-dark\.png/.test(v), { message: `${id}: its picture to be there` });
  }
  // a relative address is still resolved next to its stylesheet
  await untilStyle(page, '#rel', 'background-image', (v) => v === `url("${server.url('varpic', 'sub/pic.png')}")`, { message: '#rel: the picture next to the stylesheet' });
  await page.close();
});

test('a variable that is a color by default and a gradient on some elements keeps its gradient there', async () => {
  const page = await open('varlatepic', 'varpic.html');
  await untilColor(page, '#plain-a', 'background-color', SURFACE);
  for (const id of ['#late-in-sheet', '#late-inline']) {
    await untilStyle(page, id, 'background-image', (v) => /gradient/.test(v), { message: `${id}: its gradient to be there` });
  }
  await page.evaluate(() => window.setLater());
  await untilStyle(page, '#late-script', 'background-image', (v) => /gradient/.test(v), { message: '#late-script: the gradient set by script to show' });
  assert.equal(await style(page, '#plain-a', 'background-image'), 'none');
  await page.close();
});

test('a gradient in a variable is converted even when the variable is only defined after it is used', async () => {
  const page = await open('varafter', 'varpic.html');
  await untilColor(page, '#plain-a', 'background-color', SURFACE);
  await untilStyle(page, '#g', 'background-image', (v) => /gradient/.test(v) && !/rgb\(255, 255, 255\)/.test(v), { message: 'the white gradient to be converted' });
  await page.close();
});

// ---- text the browser hands back as written ------------------------------------------------------------

test('comments inside values do not cut the converted rules short', async () => {
  const page = await open('comments', 'comments.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#after', 'background-color', SURFACE, { message: 'the rule after the commented ones to be converted' });
  assert.ok(luminance(await colorOf(page, '#after', 'color')) > 0.5, 'its text too');
  for (const id of ['#a', '#b', '#c']) {
    await untilStyle(page, id, 'background-image', (v) => /gradient/.test(v) && !/rgb\(255, 255, 255\)/.test(v), { message: `${id}: its gradient to be converted` });
  }
  assert.ok(luminance(await colorOf(page, '#a', 'background-color')) < 0.05, '#a: the color next to the gradient');
  assert.ok(luminance(await colorOf(page, '#d', 'border-top-color')) < 0.1, '#d: the border');
  assert.equal(await style(page, '#d', 'border-top-width'), '3px');
  await untilColor(page, '#inline', 'background-color', SURFACE);
  assert.ok(luminance(await colorOf(page, '#inline', 'color')) > 0.5, 'the attribute: its text too');
  // a color a script set without closing its bracket: the browser takes it (and writes the
  // attribute as "color: var(--ink;"): a dark purple, to be made readable
  assert.equal(await page.evaluate(() => document.getElementById('typo-set').getAttribute('style')), 'color: var(--ink;');
  const purple = await untilColor(page, '#typo-set', 'color', (c) => c && luminance(c) > 0.25, { message: 'the color set by script to be converted' });
  const [r, , b] = purple.match(/\d+/g).map(Number);
  assert.ok(b > r + 30, `still purple: ${purple}`);
  // written in the markup: one that simply ends is closed by the browser too; one with a stray
  // semicolon inside is thrown away by it, and nothing is put in its place
  assert.equal(await colorOf(page, '#typo-open', 'color'), purple);
  assert.equal(await colorOf(page, '#typo', 'color'), await colorOf(page, 'body', 'color'));
  await page.close();
});

test('addresses inside image-set() still lead to the picture next to their stylesheet', async () => {
  const page = await open('imageset', 'imageset.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  const pic = server.url('imageset', 'sub/pic.png');
  for (const id of ['#viavar', '#inside', '#strings']) {
    await untilStyle(page, id, 'background-image', (v) => v.includes(`url("${pic}")`), { message: `${id}: the picture next to the stylesheet` });
    assert.doesNotMatch(await style(page, id, 'background-image'), /localhost:\d+\/pic\.png/, `${id}: nothing resolved against the page instead`);
  }
  await page.close();
});

test('stylesheets on another origin that import each other in a circle are converted once, without going round', async () => {
  const page = await open('xocycle', 'xo-cycle.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await untilColor(page, '#from-a', 'background-color', SURFACE);
  await untilColor(page, '#from-b', 'background-color', SURFACE);
  await page.close();
});

test('a text color given to the root inside a cascade layer is the page\'s say, not ours', async () => {
  const page = await open('layeredink', 'layered-ink.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  const [r, , b] = (await colorOf(page, '#words', 'color')).match(/\d+/g).map(Number);
  assert.ok(b > r + 40, `still blue: ${await colorOf(page, '#words', 'color')}`);
  // the same for an icon the page paints from inside a layer
  const [ir, ig] = (await colorOf(page, '#icon-shape', 'fill')).match(/\d+/g).map(Number);
  assert.ok(ir > ig + 40, `still red: ${await colorOf(page, '#icon-shape', 'fill')}`);
  // ...while one nobody painted still gets a light fill instead of black
  assert.equal(await colorOf(page, '#plain-shape', 'fill'), INK);
  await page.close();
});

test('background: var(--x) is converted even when one definition of --x points at an override nobody ever sets', async () => {
  const page = await open('overridevars', 'override-vars.html');
  await untilColor(page, 'body', 'background-color', (c) => c && luminance(c) < 0.05);
  await untilColor(page, '#card', 'background-color', SURFACE, { message: 'the white card to go dark' });
  assert.ok(luminance(await colorOf(page, '#card', 'color')) > 0.4, 'its words are light');
  // a container that sets nothing stays see-through, as on the page
  assert.equal(await colorOf(page, '#bare', 'background-color'), 'rgba(0, 0, 0, 0)');
  // set later by script: a color for one, a whole background (picture and all) for another
  await page.evaluate(() => window.setLater());
  await untilColor(page, '#late', 'background-color', SURFACE, { message: 'the card colored by script to go dark' });
  await untilStyle(page, '#shot', 'background-image', (v) => /photo-dark\.png/.test(v), { message: 'the picture given by script to be there' });
  await untilColor(page, '#shot', 'background-color', SURFACE, { message: 'the color that came with the picture to go dark' });
  assert.equal(await style(page, '#shot', 'background-size'), '30px 30px', 'and nothing else about the background is touched');
  await page.close();
});

test('...and when the override comes with a default, the default is what gets converted', async () => {
  const page = await open('overridedefault', 'override-vars.html');
  await untilColor(page, 'body', 'background-color', (c) => c && luminance(c) < 0.05);
  await untilColor(page, '#footer', 'background-color', (c) => c && luminance(c) < 0.05, { message: 'the light gray footer to go dark' });
  assert.ok(luminance(await colorOf(page, '#footer', 'color')) > 0.3, 'its words are light');
  await page.close();
  // where somebody did set the override, that is the color (a dark navy is fine as it is)
  const own = await open('overrideown', 'override-vars.html?own');
  await untilColor(own, '#footer', 'background-color', (c) => c && luminance(c) < 0.05);
  const [r, , b] = (await colorOf(own, '#footer-own', 'background-color')).match(/\d+/g).map(Number);
  assert.ok(b > r + 40 && b < 160, `still navy: ${await colorOf(own, '#footer-own', 'background-color')}`);
  await own.close();
});

test('a background carried to the edges of the window by a shadow goes dark with the block it belongs to', async () => {
  const page = await open('fullbleed', 'fullbleed.html');
  await untilColor(page, 'body', 'background-color', (c) => c && luminance(c) < 0.05);
  for (const id of ['#block', '#literal']) {
    await untilColor(page, id, 'background-color', SURFACE, { message: `${id}: the block itself` });
    const shadow = await untilStyle(page, id, 'box-shadow', (v) => !/rgb\(255, 255, 255\)/.test(v), { message: `${id}: its shadow to be converted` });
    assert.ok(shadow.startsWith(SURFACE), `${id}: the shadow is the very color of the block: ${shadow}`);
  }
  // an ordinary ring is still an edge
  assert.ok((await style(page, '#ring', 'box-shadow')).startsWith(EDGE), await style(page, '#ring', 'box-shadow'));
  await page.close();
});

// ---- cost ---------------------------------------------------------------------------------------------

test('writing a stylesheet again because of something learned elsewhere does not read its rules again', async () => {
  const page = await open('bigtokens', 'big-tokens.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(600);
  const before = (await state(browser, 'bigtokens.localhost')).stats;
  assert.ok(before.reads >= 300, `the rules were read once: ${before.reads}`);
  // a variable is given its value on an element: the rule that uses it has to be written again
  await page.evaluate(() => window.nameIt());
  await untilColor(page, '#card', 'background-color', SURFACE, { message: 'the card to go dark once its background is named' });
  const after = (await state(browser, 'bigtokens.localhost')).stats;
  assert.ok(after.reads - before.reads <= 10, `${after.reads - before.reads} rules read again for one variable`);
  // ...but a stylesheet that did change is read afresh, and what it now says is followed
  await page.evaluate(() => window.addRule());
  await untilColor(page, '#item', 'background-color', (c) => c && c !== SURFACE && luminance(c) < 0.1, { message: 'the rule added by script to take effect, converted' });
  await page.close();
});

test('a property registered late makes only the rules that mention it be written again, not every rule on the page', async () => {
  const page = await open('bigtokens2', 'big-tokens.html');
  await untilColor(page, 'body', 'background-color', SURFACE);
  await page.waitForTimeout(600);
  const before = (await state(browser, 'bigtokens2.localhost')).stats;
  assert.ok(before.written >= 300, `every rule was written once: ${before.written}`);
  await page.evaluate(() => window.registerLate());
  await waitFor(async () => (await state(browser, 'bigtokens2.localhost')).stats.sheets > before.sheets, { message: 'the late stylesheet to be taken in' });
  await page.waitForTimeout(400);
  const after = (await state(browser, 'bigtokens2.localhost')).stats;
  assert.ok(after.written - before.written <= 10, `${after.written - before.written} rules written again because one property was registered`);
  await page.close();
});

// Jira. Its tokens draw every border, hover and board column in dark colors you can see
// through, and its main panel is painted from an inline style that reads a variable holding
// a whole background - "var(--ds-surface, #FFFFFF) fixed" - defined by a stylesheet that a
// script adds later.
test('a whole background kept in a variable that leans on a color variable is converted, wherever and whenever it is defined', async () => {
  const page = await converted('sheer', 'sheer.html');
  await untilColor(page, '#late', 'background-color', SURFACE, { message: 'the panel whose variable was there from the start' });
  await page.waitForFunction(() => document.documentElement.dataset.defined === '1');
  await untilColor(page, '#main', 'background-color', SURFACE, { message: 'the panel whose variable was defined later' });
  await page.close();
});

test('dark edges and tints you can see through are lifted; scrims and real shadows stay dark; a transparent border stays transparent', async () => {
  const page = await converted('sheer2', 'sheer.html');
  const alpha = (c) => rgb(c)[3] ?? 1;
  for (const [id, prop] of [['#card', 'border-top-color'], ['#lit', 'border-top-color'], ['#column', 'background-color']]) {
    const c = await untilColor(page, id, prop, (v) => v && luminance(v) > 0.4, { message: `${id}: ${prop} to be lifted` });
    assert.ok(alpha(c) < 0.2, `${id} keeps its alpha: ${c}`);
  }
  assert.equal(await colorOf(page, '#card', 'border-top-color'), await colorOf(page, '#lit', 'border-top-color'), 'the same from a token as spelled out');
  // (the color a shadow came out with, as the browser paints it)
  const shadowOf = (id) => page.evaluate((sel) => {
    const pen = new OffscreenCanvas(1, 1).getContext('2d');
    pen.fillStyle = /^[a-z]+\([^)]*\)/.exec(getComputedStyle(document.querySelector(sel)).boxShadow)[0];
    pen.fillRect(0, 0, 1, 1);
    const d = pen.getImageData(0, 0, 1, 1).data;
    return `rgba(${d[0]}, ${d[1]}, ${d[2]}, ${+(d[3] / 255).toFixed(2)})`;
  }, id);
  const ring = await shadowOf('#ring');
  assert.ok(luminance(ring) > 0.4, `a ring drawn with a shadow is an edge: ${ring}`);
  const drop = await shadowOf('#drop');
  assert.ok(luminance(drop) < 0.02, `a shadow that spreads stays dark: ${drop}`);
  const scrim = await colorOf(page, '#scrim', 'background-color');
  assert.ok(luminance(scrim) < 0.02, `a scrim stays dark: ${scrim}`);
  assert.equal(alpha(await colorOf(page, '#tab', 'border-top-color')), 0, 'the border nobody is meant to see');
  await page.close();
});
