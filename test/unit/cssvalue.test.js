import test from 'node:test';
import assert from 'node:assert/strict';
import '../../src/shared/color.js';
import '../../src/shared/cssvalue.js';

const { color, cssvalue } = globalThis.Dimsum;
const theme = color.makeTheme();

// Default-theme landmarks, derived by hand in color.test.js:
const SURFACE = 'rgb(23, 23, 23)'; // white as a background
const EDGE = 'rgb(42, 42, 42)'; // white as a border / shadow
const INK = 'rgb(232, 232, 232)'; // black as text

const types = { '--surface': true, '--gap': false };
const mk = (extra = {}) => ({ theme, baseURL: 'https://cdn.example.com/css/site.css', varType: (n) => types[n], unknown: new Set(), ...extra });
const rw = (prop, value, c = mk()) => cssvalue.rewrite(prop, value, c);
// How a value that depends on the page shows up in our output:
//   DYN(origin)      - a conversion the browser evaluates, wrapped around `origin`
//                      (the exact formula is checked in the browser tests)
//   a plain var(--x) - first tries the converted copy we publish next to --x's definition,
//                      var(--dimsum-<b|f|e>-x, DYN(var(--x)))
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DYN = (origin) => 'okl(?:ab|ch)\\(from (?:oklab\\(from )?' + esc(origin) + ' .+ / alpha\\)';
const viaCopy = (origin) => {
  const name = /^var\(\s*--([^\s,)]+)/.exec(origin);
  return name ? 'var\\(--dimsum-[bfe]-' + esc(name[1]) + ', ' + DYN(origin) + '\\)' : DYN(origin);
};
const browserExpr = (origin) => new RegExp('^' + viaCopy(origin) + '$');
const wraps = (text, origin) => new RegExp('^' + viaCopy(origin).replace(/ \.\+ \/ alpha.*$/, ' ')).test(text);

test('converts a literal color to a literal color', () => {
  assert.equal(rw('background-color', 'rgb(255, 255, 255)'), SURFACE);
  assert.equal(rw('color', 'black'), INK);
  assert.equal(rw('border-top-color', '#fff'), EDGE);
  assert.equal(rw('outline-color', 'hsl(0 0% 100%)'), EDGE);
});

test('says "no change" for values that already fit a dark page', () => {
  assert.equal(rw('background-color', 'rgb(13, 17, 23)'), null);
  assert.equal(rw('color', 'rgb(255, 255, 255)'), null);
});

test('never touches keywords that carry no color of their own', () => {
  for (const v of ['transparent', 'currentcolor', 'currentColor', 'inherit', 'initial', 'unset', 'revert', 'revert-layer', 'Canvas', 'canvastext', 'ButtonFace', 'LinkText', '-webkit-link']) {
    assert.equal(rw('background-color', v), null, v);
    assert.equal(rw('color', v), null, v);
  }
  assert.equal(rw('caret-color', 'auto'), null);
});

test('hands a variable to the browser, wrapped in the conversion', () => {
  assert.match(rw('color', 'var(--text)'), browserExpr('var(--text)'));
  assert.match(rw('background-color', 'var(--bg, #fff)'), browserExpr('var(--bg, #fff)'));
});

test('hands colors built out of variables to the browser whole', () => {
  assert.match(rw('background-color', 'rgb(var(--r), var(--g), 0)'), browserExpr('rgb(var(--r), var(--g), 0)'));
  assert.match(rw('color', 'hsl(var(--h) 50% 40%)'), browserExpr('hsl(var(--h) 50% 40%)'));
});

test('a plain variable is read through its precomputed converted copy, with the browser as fallback', () => {
  assert.match(rw('background-color', 'var(--bg)'), new RegExp('^var\\(--dimsum-b-bg, ' + DYN('var(--bg)') + '\\)$'));
  assert.match(rw('color', 'var(--bg)'), new RegExp('^var\\(--dimsum-f-bg, ' + DYN('var(--bg)') + '\\)$'));
  assert.match(rw('border-top-color', 'var(--bg, #fff)'), new RegExp('^var\\(--dimsum-e-bg, ' + DYN('var(--bg, #fff)') + '\\)$'));
});

test('"components in a variable" (hsl(var(--x)), rgba(var(--x), a)) read a converted copy too', () => {
  assert.match(rw('background-color', 'hsl(var(--background))'), new RegExp('^var\\(--dimsum-bh-background, ' + DYN('hsl(var(--background))') + '\\)$'));
  assert.match(rw('color', 'rgb(var(--ink))'), new RegExp('^var\\(--dimsum-fr-ink, ' + DYN('rgb(var(--ink))') + '\\)$'));
  // the alpha is applied on top of the converted copy
  assert.match(rw('background-color', 'hsl(var(--background) / 0.5)'), new RegExp('^rgb\\(from var\\(--dimsum-bh-background, ' + DYN('hsl(var(--background))') + '\\) r g b / 0\\.5\\)$'));
  assert.match(rw('background-color', 'rgba(var(--rgb), var(--a))'), new RegExp('^rgb\\(from var\\(--dimsum-br-rgb, ' + DYN('rgb(var(--rgb))') + '\\) r g b / var\\(--a\\)\\)$'));
});

const copies = (name, value, c = mk()) => Object.fromEntries(cssvalue.variants(name, value, c).map((d) => [d.prop, d.value]));

test('where a variable is given a color, converted copies are published for each use', () => {
  assert.deepEqual(copies('--bg', '#fff'), { '--dimsum-b-bg': SURFACE, '--dimsum-f-bg': '#fff', '--dimsum-e-bg': EDGE });
  assert.deepEqual(copies('--ink', ' rgb(0, 0, 0) '), { '--dimsum-b-ink': 'rgb(0, 0, 0)', '--dimsum-f-ink': INK, '--dimsum-e-ink': 'rgb(0, 0, 0)' });
});

test('copies follow aliases, components and resets', () => {
  const alias = copies('--panel', 'var(--surface)');
  assert.match(alias['--dimsum-b-panel'], new RegExp('^var\\(--dimsum-b-surface, ' + DYN('var(--surface)') + '\\)$'));
  assert.equal(Object.keys(alias).length, 3);
  assert.deepEqual(copies('--background', '0 0% 100%'), { '--dimsum-bh-background': SURFACE, '--dimsum-fh-background': 'rgb(255, 255, 255)', '--dimsum-eh-background': EDGE });
  assert.deepEqual(copies('--rgb', '255, 255, 255'), { '--dimsum-br-rgb': SURFACE, '--dimsum-fr-rgb': 'rgb(255, 255, 255)', '--dimsum-er-rgb': EDGE });
  assert.deepEqual(copies('--bg', 'initial'), { '--dimsum-b-bg': 'initial', '--dimsum-f-bg': 'initial', '--dimsum-e-bg': 'initial' });
  assert.match(copies('--mix', 'color-mix(in srgb, var(--a), white)')['--dimsum-b-mix'], new RegExp('^' + DYN('color-mix(in srgb, var(--a), white)') + '$'));
});

test('no copies for things that are not colors, or for our own properties', () => {
  assert.deepEqual(copies('--gap', '4px'), {});
  assert.deepEqual(copies('--font', 'Inter, sans-serif'), {});
  assert.deepEqual(copies('--space', 'var(--gap)'), {}, 'alias of a known non-color');
  assert.deepEqual(copies('--dimsum-b-bg', '#fff'), {});
  assert.deepEqual(copies('--sizes', '1200 800 600'), {}, 'three numbers that cannot be an rgb triple');
});

test('hands color functions it cannot compute itself to the browser', () => {
  for (const v of ['color-mix(in srgb, red, white)', 'lab(90% 0 0)', 'light-dark(white, black)', 'color(display-p3 1 1 1)', 'rgb(from red r g b)']) {
    assert.match(rw('background-color', v), browserExpr(v), v);
  }
  assert.match(rw('background-color', 'oklch(0.9 0.05 200)'), /^rgb\(\d+, \d+, \d+\)$/, 'oklch literals are computed here');
});

test('converts the color now but keeps a variable alpha (utility-class pattern)', () => {
  assert.equal(rw('background-color', 'rgb(255 255 255 / var(--tw-bg-opacity))'), 'rgb(23 23 23 / var(--tw-bg-opacity))');
  assert.equal(rw('background-color', 'rgba(255, 255, 255, var(--a))'), 'rgb(23 23 23 / var(--a))');
  assert.equal(rw('color', 'rgb(0 0 0 / var(--tw-text-opacity, 1))'), 'rgb(232 232 232 / var(--tw-text-opacity, 1))');
  assert.equal(rw('background-color', 'rgb(13 17 23 / var(--o))'), null);
});

test('converts gradient stops and keeps everything else in the gradient', () => {
  assert.equal(
    rw('background-image', 'linear-gradient(to right, rgb(255, 255, 255) 0%, rgb(0, 0, 0) 100%)'),
    `linear-gradient(to right, ${SURFACE} 0%, rgb(0, 0, 0) 100%)`,
  );
  assert.equal(
    rw('background-image', 'radial-gradient(circle at 10% 20%, white, rgba(255, 255, 255, 0) 70%)'),
    `radial-gradient(circle at 10% 20%, ${SURFACE}, rgba(23, 23, 23, 0) 70%)`,
  );
});

test('makes urls absolute when it has to re-emit them beside a converted gradient', () => {
  assert.equal(
    rw('background-image', 'linear-gradient(rgb(255, 255, 255), rgb(255, 255, 255)), url("img/z.png")'),
    `linear-gradient(${SURFACE}, ${SURFACE}), url("https://cdn.example.com/css/img/z.png")`,
  );
  assert.equal(
    rw('background-image', "url(/abs/a.png), linear-gradient(white, white)"),
    `url("https://cdn.example.com/abs/a.png"), linear-gradient(${SURFACE}, ${SURFACE})`,
  );
});

test('leaves image-only and already-dark backgrounds alone', () => {
  assert.equal(rw('background-image', 'url("a.png")'), null);
  assert.equal(rw('background-image', 'none'), null);
  assert.equal(rw('background-image', 'linear-gradient(rgb(0, 0, 0), rgb(20, 20, 20))'), null);
});

test('folds light shadow rings down and keeps dark shadows', () => {
  assert.equal(
    rw('box-shadow', 'rgb(255, 255, 255) 0px 0px 0px 2px inset, rgba(0, 0, 0, 0.2) 0px 1px 3px 0px'),
    `${EDGE} 0px 0px 0px 2px inset, rgba(0, 0, 0, 0.2) 0px 1px 3px 0px`,
  );
  assert.equal(rw('box-shadow', 'rgba(0, 0, 0, 0.2) 0px 1px 3px 0px'), null);
  assert.equal(rw('text-shadow', '0 1px 0 #fff'), `0 1px 0 ${SURFACE}`);
});

test('inside a list, only variables known to be colors are wrapped', () => {
  const c = mk();
  const out = rw('box-shadow', '0 0 0 var(--gap) #fff, 0 0 0 4px var(--surface)', c);
  assert.ok(out.startsWith(`0 0 0 var(--gap) ${EDGE}, 0 0 0 4px var(--dimsum-e-surface, okl`) && out.includes('(from var(--surface) '), out);
  assert.equal(c.unknown.size, 0);
});

test('a variable of unknown type inside a list is left alone and reported back', () => {
  const c = mk();
  assert.equal(rw('box-shadow', '0 0 0 1px var(--mystery)', c), null);
  assert.deepEqual([...c.unknown], ['--mystery']);
});

test('every look-up of an unknown variable is counted, not only the first (results that depend on one must not be cached)', () => {
  const c = mk({ tally: { miss: 0 } });
  rw('box-shadow', '0 0 0 1px var(--mystery)', c);
  rw('box-shadow', '0 0 0 1px var(--mystery)', c);
  cssvalue.shorthand('background', 'var(--mystery)', c);
  assert.equal(c.tally.miss, 3);
  cssvalue.shorthand('border', '1px solid var(--guess)', c); // converted on a guess: still a miss
  assert.equal(c.tally.miss, 4);
  assert.ok(c.unknown.has('--guess'));
});

test('svg paint: colors convert, none and url() references do not', () => {
  assert.equal(rw('fill', 'rgb(0, 0, 0)'), INK);
  assert.equal(rw('stroke', '#000'), INK);
  assert.equal(rw('fill', 'none'), null);
  assert.equal(rw('fill', 'url("#grad")'), null);
  assert.equal(rw('fill', 'context-fill'), null);
  assert.match(rw('fill', 'var(--surface)'), browserExpr('var(--surface)'));
  const c = mk();
  assert.equal(rw('fill', 'var(--mystery)', c), null);
  assert.ok(c.unknown.has('--mystery'));
});

test('scrollbar-color converts thumb and track', () => {
  assert.equal(rw('scrollbar-color', 'rgb(0, 0, 0) rgb(255, 255, 255)'), `rgb(0, 0, 0) ${SURFACE}`);
  assert.equal(rw('scrollbar-color', 'auto'), null);
});

test('a kind override lets gradient text be treated as text', () => {
  assert.equal(
    rw('background-image', 'linear-gradient(rgb(0, 0, 0), rgb(0, 0, 0))', mk({ kind: 'fg' })),
    `linear-gradient(${INK}, ${INK})`,
  );
});

test('ignores properties it does not manage', () => {
  assert.equal(rw('width', '10px'), null);
  assert.equal(rw('mask-image', 'linear-gradient(white, transparent)'), null);
});

const sh = (prop, value, c = mk()) => cssvalue.shorthand(prop, value, c);

test('border shorthand: the color is pulled out into its own longhand', () => {
  assert.deepEqual(sh('border', '1px solid #fff'), [{ prop: 'border-color', value: EDGE }]);
  assert.deepEqual(sh('border-top', '1px solid white'), [{ prop: 'border-top-color', value: EDGE }]);
  assert.deepEqual(sh('outline', 'rgb(255, 255, 255) solid 2px'), [{ prop: 'outline-color', value: EDGE }]);
  assert.deepEqual(sh('border-inline-start', '1px solid #fff'), [{ prop: 'border-inline-start-color', value: EDGE }]);
  // an unchanged color is still reported: the caller mirrors every declaration, changed or not
  assert.deepEqual(sh('border', '1px solid rgb(48, 54, 61)'), [{ prop: 'border-color', value: 'rgb(48, 54, 61)' }]);
  // no color given means the property's initial value
  assert.deepEqual(sh('border', 'none'), [{ prop: 'border-color', value: 'currentcolor' }]);
});

test('border shorthand: a trailing variable after width/style is the color', () => {
  const [d] = sh('border', '1px solid var(--line)');
  assert.equal(d.prop, 'border-color');
  assert.match(d.value, browserExpr('var(--line)'));
});

test('border shorthand: does not guess when the variable could be the width', () => {
  const c = mk();
  assert.deepEqual(sh('border', 'var(--border-width) solid', c), [{ prop: 'border-color', value: 'currentcolor' }]);
  assert.deepEqual(sh('border', 'var(--border)', c), []);
  assert.ok(c.unknown.has('--border'));
  const [d] = sh('border', 'var(--gap) solid var(--surface)');
  assert.match(d.value, browserExpr('var(--surface)'));
});

test('border-color shorthand: every part is a color', () => {
  const [d] = sh('border-color', 'var(--a) #fff');
  assert.equal(d.prop, 'border-color');
  assert.ok(wraps(d.value, 'var(--a)') && d.value.endsWith(` ${EDGE}`), d.value);
});

test('background shorthand: color and gradient come out as longhands, images are not re-emitted', () => {
  const A = 'url("https://cdn.example.com/css/a.png")';
  assert.deepEqual(sh('background', '#fff url(a.png) no-repeat'), [{ prop: 'background-color', value: SURFACE }, { prop: 'background-image', value: A }]);
  assert.deepEqual(sh('background', 'url(a.png) center / cover'), [{ prop: 'background-color', value: 'transparent' }, { prop: 'background-image', value: A }]);
  assert.deepEqual(sh('background', 'linear-gradient(#fff, #fff)'), [{ prop: 'background-color', value: 'transparent' }, { prop: 'background-image', value: `linear-gradient(${SURFACE}, ${SURFACE})` }]);
  assert.deepEqual(sh('background', 'url(a.png), linear-gradient(#fff, #fff) #fff'), [{ prop: 'background-color', value: SURFACE }, { prop: 'background-image', value: `${A}, linear-gradient(${SURFACE}, ${SURFACE})` }]);
  assert.deepEqual(sh('background', '#111'), [{ prop: 'background-color', value: '#111' }, { prop: 'background-image', value: 'none' }]);
});

test('background shorthand: a lone variable is only wrapped once it is known to be a color', () => {
  const [d] = sh('background', 'var(--surface)');
  assert.equal(d.prop, 'background-color');
  assert.match(d.value, browserExpr('var(--surface)'));
  const c = mk();
  assert.deepEqual(sh('background', 'var(--mystery)', c), []);
  assert.ok(c.unknown.has('--mystery'));
  assert.deepEqual(sh('background', 'var(--gap)'), [], 'known not to be a color, but it could be an image: say nothing');
});

test('background shorthand: variables inside a gradient', () => {
  const d = sh('background', 'linear-gradient(var(--surface), #fff)').find((x) => x.prop === 'background-image');
  assert.ok(d.value.startsWith('linear-gradient(var(--dimsum-b-surface, okl') && d.value.includes('(from var(--surface) ') && d.value.endsWith(`, ${SURFACE})`), d.value);
});

test('text-decoration shorthand', () => {
  assert.deepEqual(sh('text-decoration', 'underline dotted black'), [{ prop: 'text-decoration-color', value: INK }]);
  assert.deepEqual(sh('text-decoration', 'underline'), [{ prop: 'text-decoration-color', value: 'currentcolor' }]);
});

test('splits a style attribute into declarations with their exact positions', () => {
  assert.deepEqual(cssvalue.parseDeclarations('color: red; background:#FFF !important;  '), [
    { prop: 'color', value: 'red', important: false, start: 0, end: 10 },
    { prop: 'background', value: '#FFF', important: true, start: 11, end: 38 },
  ]);
});

test('does not split on semicolons inside strings, urls or brackets', () => {
  const d = cssvalue.parseDeclarations('background: url("a;b.png"); --x: {a;b}; color: red');
  assert.deepEqual(d.map((x) => [x.prop, x.value]), [['background', 'url("a;b.png")'], ['--x', '{a;b}'], ['color', 'red']]);
});

test('skips junk in a style attribute', () => {
  assert.deepEqual(cssvalue.parseDeclarations(';;  ; nonsense ; COLOR : Red'), [{ prop: 'color', value: 'Red', important: false, start: 16, end: 28 }]);
  assert.deepEqual(cssvalue.parseDeclarations(''), []);
});

test('builds a selector that matches exactly one declaration of a style attribute', () => {
  assert.equal(cssvalue.attrSelector('style', 'color: red', 0, 10), '[style="color: red"]');
  assert.equal(cssvalue.attrSelector('style', 'color: red; background:#FFF', 0, 10), '[style^="color: red;"]');
  assert.equal(cssvalue.attrSelector('style', 'color: red; background:#FFF', 11, 27), '[style$="; background:#FFF"]');
  assert.equal(cssvalue.attrSelector('style', 'a:b; color: red; c:d', 4, 15), '[style*="; color: red;"]');
  assert.equal(cssvalue.attrSelector('style', 'background: url("a\\b.png")', 0, 26), '[style="background: url(\\"a\\\\b.png\\")"]');
});

test('classifies what a custom property holds', () => {
  for (const v of ['#fff', 'rgb(0 0 0 / 50%)', 'hsl(var(--h) 50% 50%)', 'red', 'color-mix(in srgb, var(--a), white)', 'transparent']) {
    assert.equal(cssvalue.classify(v), 'color', v);
  }
  for (const v of ['12px', '0 0% 100%', '255, 255, 255', '1px solid red', 'linear-gradient(red, blue)', '', 'none', 'Inter, sans-serif']) {
    assert.equal(cssvalue.classify(v), 'other', v);
  }
  assert.deepEqual(cssvalue.classify('var(--other)'), { alias: '--other' });
  assert.deepEqual(cssvalue.classify('var(--other, #fff)'), { alias: '--other' });
});

test('knows which shorthand to look at when a longhand is waiting on a variable', () => {
  assert.deepEqual(cssvalue.shorthandsFor('background-color'), ['background']);
  assert.deepEqual(cssvalue.shorthandsFor('border-top-color'), ['border-top', 'border-color', 'border']);
  assert.deepEqual(cssvalue.shorthandsFor('width'), []);
});

test('soleUrl: the absolute url of a background that is exactly one image, else null', () => {
  const base = 'https://cdn.example.com/css/site.css';
  assert.equal(cssvalue.soleUrl('url("img/a.png")', base), 'https://cdn.example.com/css/img/a.png');
  assert.equal(cssvalue.soleUrl('url(/a.png)', base), 'https://cdn.example.com/a.png');
  assert.equal(cssvalue.soleUrl('url("data:image/svg+xml,%3csvg%3e")', base), 'data:image/svg+xml,%3csvg%3e');
  assert.equal(cssvalue.soleUrl('url(a.png), url(b.png)', base), null);
  assert.equal(cssvalue.soleUrl('linear-gradient(red, blue)', base), null);
  assert.equal(cssvalue.soleUrl('none', base), null);
});

test('an undefined variable whose fallback is a color is treated as a color', () => {
  // the "optional override" pattern: background: var(--header-override, var(--surface))
  const [a] = sh('background', 'var(--mystery, var(--surface))');
  assert.equal(a.prop, 'background-color');
  assert.ok(wraps(a.value, 'var(--mystery, var(--surface))'), a.value);
  assert.equal(sh('background', 'var(--mystery, #fff)')[0].prop, 'background-color');
  assert.equal(sh('border', 'var(--mystery, 1px solid #ccc)').length, 0, 'a fallback that is not a single color proves nothing');
  assert.deepEqual(sh('background', 'var(--mystery, var(--gap))'), []);
  assert.deepEqual(sh('background', 'var(--mystery, url(a.png))'), []);
  assert.match(rw('box-shadow', '0 0 0 1px var(--mystery, #fff)'), /^0 0 0 1px var\(--dimsum-e-mystery, okl/);
});

test('...but it is still reported as unknown, so the answer is revisited if the variable turns up', () => {
  const c = mk({ tally: { miss: 0 } });
  sh('background', 'var(--mystery, #fff)', c);
  assert.ok(c.unknown.has('--mystery'));
  assert.equal(c.tally.miss, 1);
});

test('verbatim: a value that needs no conversion is passed on unchanged, with its urls made absolute', () => {
  const c = mk();
  assert.equal(cssvalue.verbatim('transparent', c), 'transparent');
  assert.equal(cssvalue.verbatim('url(img/a.png)', c), 'url("https://cdn.example.com/css/img/a.png")');
  assert.equal(cssvalue.verbatim("image-set(url('a.png') 1x, url(\"/b.png\") 2x)", c), 'image-set(url("https://cdn.example.com/css/a.png") 1x, url("https://cdn.example.com/b.png") 2x)');
  assert.equal(cssvalue.verbatim('url(#gradient)', c), 'url(#gradient)');
  assert.equal(cssvalue.verbatim('url("data:image/png;base64,AAAA")', c), 'url("data:image/png;base64,AAAA")');
});

test('a declaration that cannot be given copies resets the copies other declarations of that variable publish', () => {
  const c = mk({ families: new Map() });
  cssvalue.variants('--x', '#fff', c); // --x has plain copies somewhere
  assert.deepEqual(copies('--x', '12px', c), { '--dimsum-b-x': 'initial', '--dimsum-f-x': 'initial', '--dimsum-e-x': 'initial' });
  assert.deepEqual(copies('--x', 'Canvas', c), { '--dimsum-b-x': 'initial', '--dimsum-f-x': 'initial', '--dimsum-e-x': 'initial' });
  cssvalue.variants('--y', '0 0% 100%', c); // --y has hsl-component copies somewhere
  assert.deepEqual(copies('--y', 'var(--gap)', c), { '--dimsum-bh-y': 'initial', '--dimsum-fh-y': 'initial', '--dimsum-eh-y': 'initial' });
  assert.deepEqual(copies('--never-a-color', '12px', c), {}, 'nothing to reset where nothing was ever published');
});

test('an alias of a components variable chains to its component copies', () => {
  const c = mk({ families: new Map() });
  cssvalue.variants('--blue', '221 83% 53%', c);
  cssvalue.variants('--bg', '0 0% 100%', c);
  const out = copies('--bg', 'var(--blue)', c);
  assert.match(out['--dimsum-bh-bg'], /^var\(--dimsum-bh-blue, okl.*hsl\(var\(--blue\)\).* \/ alpha\)\)$/);
  assert.deepEqual(Object.keys(out).sort(), ['--dimsum-bh-bg', '--dimsum-eh-bg', '--dimsum-fh-bg']);
});

test('the caller is told when a variable gains a new kind of copy (earlier declarations may need resets)', () => {
  const grown = [];
  const c = mk({ families: new Map(), onFamily: (name, family) => grown.push(`${name}:${family}`) });
  cssvalue.variants('--x', '12px', c);
  cssvalue.variants('--x', '#fff', c);
  cssvalue.variants('--x', '#000', c);
  cssvalue.variants('--x', '0 0% 100%', c);
  assert.deepEqual(grown, ['--x:p', '--x:h']);
});

test('copies can be switched off altogether', () => {
  const c = mk({ copies: false });
  assert.match(rw('color', 'var(--text)', c), new RegExp('^' + DYN('var(--text)') + '$'));
  assert.match(rw('background-color', 'hsl(var(--background))', c), new RegExp('^' + DYN('hsl(var(--background))') + '$'));
});

// ---- variables that hold different kinds of things in different places -----------------------------
// `shape` is what the engine knows about every definition of a variable it has seen:
//   color / image: some definition is one; compound: some definition is several things at once;
//   relurl: some definition has a relative url() in it; open: it leads to a variable never seen.

const shapes = {
  '--background': { color: true, image: false, compound: false, relurl: false, open: false }, // a color here, `none` there
  '--gold': { color: false, image: true, compound: false, relurl: false, open: false }, // a gradient
  '--photo': { color: false, image: true, compound: false, relurl: true, open: false }, // url(../img/a.png)
  '--everything': { color: true, image: false, compound: true, relurl: false, open: false }, // url(x) no-repeat #fff
  '--chained': { color: true, image: false, compound: false, relurl: false, open: true },
};
const loose = (extra = {}) => mk({ varType: (n) => (n in shapes ? false : types[n]), varShape: (n) => shapes[n], families: new Map(), ...extra });
const decl = (list) => Object.fromEntries(list.map((d) => [d.prop, d.value]));

test('background: var(--x), where --x is a color in some places and not in others, still gets its color converted', () => {
  const out = decl(cssvalue.shorthand('background', 'var(--background)', loose()));
  assert.match(out['background-color'], browserExpr('var(--background)'));
  // ...and the image is passed through our converted copy of it, should it be holding one
  assert.equal(out['background-image'], 'var(--dimsum-bi-background, var(--background))');
});

test('background: var(--x), where --x holds a gradient: the gradient is read from our converted copy', () => {
  const out = decl(cssvalue.shorthand('background', 'var(--gold)', loose()));
  assert.equal(out['background-image'], 'var(--dimsum-bi-gold, var(--gold))');
  assert.match(out['background-color'], browserExpr('var(--gold)'), 'invalid as a color where it is a gradient: transparent, as the shorthand had it');
});

// A relative url() held in a variable is resolved where the variable is *used*. Used from a
// stylesheet of ours it would be resolved against the page - right only when that comes to the
// same thing. `urlSafety` says how much does, for the stylesheet being converted: 2 = any
// relative url (it lives in the page's own folder), 1 = urls from the root (/img/a.png: same
// site), 0 = none. Where it does not, the variable is read through a copy made for the folder
// the url has to be resolved against (`baseTag` names it).
const elsewhere = (extra = {}) => loose({ baseTag: () => 'u1', want: () => {}, ...extra });

test('a variable that may hold a relative url() is read as it is only where that points to the same place', () => {
  // (shapes[--photo].relurl is "some relative url": a path like ../img/a.png)
  assert.equal(rw('background-image', 'var(--photo)', loose({ urlSafety: 2 })), 'var(--dimsum-bi-photo, var(--photo))');
  // elsewhere: through the copy resolved for this stylesheet's folder, and through nothing else
  assert.equal(rw('background-image', 'var(--photo)', elsewhere()), 'var(--dimsum-bu1-photo)');
  assert.equal(rw('border-image-source', 'var(--photo)', elsewhere()), 'var(--dimsum-eu1-photo)');
  const out = decl(cssvalue.shorthand('background', 'var(--photo)', elsewhere()));
  assert.equal(out['background-image'], 'var(--dimsum-bu1-photo)');
  assert.match(out['background-color'], browserExpr('var(--photo)'));
  // a url from the root is fine on the same site
  shapes['--rooted'] = { color: false, image: true, compound: false, relurl: 1, open: false };
  assert.equal(rw('background-image', 'var(--rooted)', elsewhere({ urlSafety: 1 })), 'var(--dimsum-bi-rooted, var(--rooted))');
  assert.equal(rw('background-image', 'var(--rooted)', elsewhere({ urlSafety: 0 })), 'var(--dimsum-bu1-rooted)');
});

test('a variable nobody has defined yet is repeated as it stands, and noted', () => {
  const noted = [];
  const c = loose({ onLoose: (n) => noted.push(n) });
  assert.equal(rw('background-image', 'var(--never-seen)', c), null, 'nothing to change');
  assert.deepEqual(noted, ['--never-seen'], 'so that the rule is written again once it is defined');
});

test('the copy for another folder holds the url as that folder resolves it', () => {
  const wanted = new Map([['--photo', new Set(['u1'])]]);
  const bases = new Map([['u1', 'https://shop.example/assets/css/']]);
  const out = decl(cssvalue.variants('--photo', 'url(../img/a.png)', loose({ wanted, bases, families: new Map() })));
  assert.equal(out['--dimsum-bu1-photo'], 'url("https://shop.example/assets/img/a.png")');
  // a definition that is no picture: the copy says so (and background-image falls back to none, as on the page)
  assert.equal(decl(cssvalue.variants('--photo', '#fff', loose({ wanted, bases, families: new Map([['--photo', new Set(['u1'])]]) })))['--dimsum-bu1-photo'], 'initial');
  // gradients in there are converted on the way
  const mixed = decl(cssvalue.variants('--photo', 'linear-gradient(#fff, #fff), url("pic.png")', loose({ wanted, bases, families: new Map() })));
  assert.equal(mixed['--dimsum-bu1-photo'], `linear-gradient(${SURFACE}, ${SURFACE}), url("https://shop.example/assets/css/pic.png")`);
});

test('background: var(--x) is left alone when --x leads somewhere unknown', () => {
  assert.deepEqual(cssvalue.shorthand('background', 'var(--chained)', loose()), []);
});

test('background-image: var(--x) goes through our converted copy when --x is known to hold gradients', () => {
  assert.equal(rw('background-image', 'var(--gold)', loose()), 'var(--dimsum-bi-gold, var(--gold))');
  assert.equal(rw('background-image', 'var(--gold), linear-gradient(#fff, #fff)', loose()), `var(--dimsum-bi-gold, var(--gold)), linear-gradient(${SURFACE}, ${SURFACE})`);
  // text painted with a gradient (background-clip: text) takes the text conversion
  assert.equal(rw('background-image', 'var(--gold)', loose({ kind: 'fg' })), 'var(--dimsum-fi-gold, var(--gold))');
});

test('a gradient kept in a variable gets converted copies, one per use', () => {
  const families = new Map();
  const out = decl(cssvalue.variants('--gold', 'linear-gradient(#ffffff, #000000)', loose({ families })));
  assert.equal(out['--dimsum-bi-gold'], `linear-gradient(${SURFACE}, #000000)`);
  assert.equal(out['--dimsum-fi-gold'], `linear-gradient(#ffffff, ${INK})`);
  assert.deepEqual([...families.get('--gold')], ['i']);
  // several layers
  const two = decl(cssvalue.variants('--stripes', 'linear-gradient(#fff, #fff), radial-gradient(#fff, #fff)', loose({ families: new Map() })));
  assert.equal(two['--dimsum-bi-stripes'], `linear-gradient(${SURFACE}, ${SURFACE}), radial-gradient(${SURFACE}, ${SURFACE})`);
});

test('an image with a url() in it gets no copy: only where it is used is it known what the url is relative to', () => {
  const families = new Map([['--pic', new Set(['i'])]]);
  const out = decl(cssvalue.variants('--pic', 'url(../img/a.png)', loose({ families })));
  assert.equal(out['--dimsum-bi-pic'], 'initial', 'and a copy inherited from elsewhere is switched off');
  assert.deepEqual(cssvalue.variants('--pic2', 'url(../img/a.png)', loose({ families: new Map() })), []);
});

test('--a: var(--b) chains to the gradient copies of --b', () => {
  const families = new Map([['--gold', new Set(['i'])]]);
  const out = decl(cssvalue.variants('--badge', 'var(--gold)', loose({ families })));
  assert.equal(out['--dimsum-bi-badge'], 'var(--dimsum-bi-gold)');
  assert.equal(out['--dimsum-fi-badge'], 'var(--dimsum-fi-gold)');
});

test('border: 1px solid var(--x) picks --x as the color when it is one in some places', () => {
  const out = decl(cssvalue.shorthand('border', '1px solid var(--background)', loose()));
  assert.match(out['border-color'], browserExpr('var(--background)'));
});

test('what a value looks like: color, image, single, compound, alias', () => {
  const s = cssvalue.shapeOf;
  assert.equal(s('#fff'), 'color');
  assert.equal(s('transparent'), 'color');
  assert.equal(s('linear-gradient(#fff, #000)'), 'image');
  assert.equal(s('url(a.png)'), 'image');
  assert.equal(s('linear-gradient(#fff, #000), url(a.png)'), 'image');
  assert.equal(s('none'), 'single');
  assert.equal(s('4px'), 'single');
  assert.equal(s('url(a.png) no-repeat #fff'), 'compound');
  assert.equal(s('1px solid #ccc'), 'compound');
  assert.equal(s('var(--img) center / cover'), 'compound');
  // several things, but none that a split shorthand could lose: no color, no image
  assert.equal(s('210 40% 98%'), 'single');
  assert.equal(s('center / cover no-repeat'), 'single');
  assert.equal(s('tokens.$colour-interactive-primary-bg-default'), 'single', 'leftover preprocessor text (ikea.com)');
  assert.deepEqual(s('var(--b)'), { alias: '--b' });
  assert.equal(cssvalue.hasRelativeUrl('url(../a.png)'), true);
  assert.equal(cssvalue.hasRelativeUrl('linear-gradient(#fff, #000), url("img/a.png")'), true);
  assert.equal(cssvalue.hasRelativeUrl('url(https://x.example/a.png)'), false);
  assert.equal(cssvalue.hasRelativeUrl('url("data:image/png;base64,AAAA")'), false);
  assert.equal(cssvalue.hasRelativeUrl('url(//cdn.example/a.png)'), false);
  assert.equal(cssvalue.hasRelativeUrl('url(#gradient)'), false);
  assert.equal(cssvalue.hasRelativeUrl('linear-gradient(#fff, #000)'), false);
});

// ---- var(--x, fallback): what the fallback says is converted too ------------------------------------

test('background: var(--x, <gradient>): the gradient given as fallback is converted', () => {
  const light = 'linear-gradient(#ffffff 40%, #ffffff)';
  const dark = `linear-gradient(${SURFACE} 40%, ${SURFACE})`;
  // --background is known (a color in some places): its copy first, then itself, then the converted fallback
  const known = decl(cssvalue.shorthand('background', `var(--background, ${light})`, loose()));
  assert.equal(known['background-image'], `var(--dimsum-bi-background, var(--background, ${dark}))`);
  // a variable nobody defines anywhere: the fallback is all there is
  const never = decl(cssvalue.shorthand('background', `var(--never-defined, ${light})`, loose()));
  assert.equal(never['background-image'], `var(--dimsum-bi-never-defined, var(--never-defined, ${dark}))`);
  assert.match(never['background-color'], /^var\(--dimsum-b-never-defined, okl/);
  assert.equal(rw('background-image', `var(--never-defined, ${light})`, loose()), `var(--dimsum-bi-never-defined, var(--never-defined, ${dark}))`);
});

test('a fallback that is itself a variable is followed', () => {
  assert.equal(rw('background-image', 'var(--never-defined, var(--gold))', loose()), 'var(--dimsum-bi-never-defined, var(--never-defined, var(--dimsum-bi-gold, var(--gold))))');
  // one that may hold a relative url: through its copy for this folder
  assert.equal(rw('background-image', 'var(--never-defined, var(--photo))', elsewhere()), 'var(--dimsum-bi-never-defined, var(--never-defined, var(--dimsum-bu1-photo)))');
  // a relative url written right there is resolved right there
  assert.equal(rw('background-image', 'var(--never-defined, url(img/a.png))', loose()), 'var(--dimsum-bi-never-defined, var(--never-defined, url("https://cdn.example.com/css/img/a.png")))');
});

test('a variable nobody defines, with no fallback, is still left alone', () => {
  assert.deepEqual(cssvalue.shorthand('background', 'var(--never-defined)', loose()), []);
  assert.equal(rw('background-image', 'var(--never-defined)', loose()), null);
});

// ---- variables that hold a stretch of a longer value (gradient stops, a whole border) ----------------
// Such a variable gets a converted copy too (--dimsum-<b|f|e>s-name), but only once something
// asks for it: `want` is called where one is read, `wanted` says which have been asked for.

for (const name of ['--tw-gradient-from', '--tw-gradient-to']) shapes[name] = { color: true, image: false, compound: true, relurl: false, open: false };
const seq = (extra = {}) => {
  const asked = [];
  const wanted = new Map();
  const want = (name, family) => { asked.push(`${name}:${family}`); if (!wanted.has(name)) wanted.set(name, new Set()); wanted.get(name).add(family); };
  return { asked, wanted, ctx: loose({ want, wanted, ...extra }) };
};

test('a variable inside a gradient that is not a plain color is read through its converted copy, and asked for', () => {
  const t = seq();
  assert.equal(rw('background-image', 'linear-gradient(to right, var(--tw-gradient-stops))', t.ctx), 'linear-gradient(to right, var(--dimsum-bs-tw-gradient-stops, var(--tw-gradient-stops)))');
  assert.deepEqual(t.asked, ['--tw-gradient-stops:s']);
  // a plain color in there is converted as ever; a variable that by its name holds no color is left alone
  const u = seq();
  const out = rw('background-image', 'linear-gradient(var(--angle-position), var(--surface), #fff)', u.ctx);
  assert.ok(out.startsWith('linear-gradient(var(--angle-position), var(--dimsum-b-surface, okl'), out);
  assert.ok(out.endsWith(`, ${SURFACE})`), out);
  assert.deepEqual(u.asked, []);
});

test('once asked for, a stretch of a value gets its converted copy where it is defined (tailwind 3 gradients)', () => {
  const t = seq();
  t.ctx.want('--tw-gradient-from', 's');
  t.ctx.want('--tw-gradient-stops', 's');
  t.asked.length = 0;
  const from = decl(cssvalue.variants('--tw-gradient-from', '#fff var(--tw-gradient-from-position)', t.ctx));
  assert.equal(from['--dimsum-bs-tw-gradient-from'], `${SURFACE} var(--tw-gradient-from-position)`);
  assert.equal(from['--dimsum-fs-tw-gradient-from'], 'initial', 'where converting changes nothing (white as text stays white) the copy says so: read the original');
  const stops = decl(cssvalue.variants('--tw-gradient-stops', 'var(--tw-gradient-from), #ffffff 50%, var(--tw-gradient-to)', t.ctx));
  assert.equal(stops['--dimsum-bs-tw-gradient-stops'], `var(--dimsum-bs-tw-gradient-from, var(--tw-gradient-from)), ${SURFACE} 50%, var(--dimsum-bs-tw-gradient-to, var(--tw-gradient-to))`);
  assert.deepEqual([...new Set(t.asked)], ['--tw-gradient-from:s', '--tw-gradient-to:s'], 'and asks for the ones it is made of');
});

test('nobody asked: no copy', () => {
  const t = seq();
  assert.deepEqual(cssvalue.variants('--tw-gradient-from', '#fff var(--tw-gradient-from-position)', t.ctx), []);
});

test('a stretch given as the fallback of another variable is converted in place (tailwind 4 gradients)', () => {
  const t = seq();
  t.ctx.want('--tw-gradient-stops', 's');
  const v4 = 'var(--tw-gradient-via-stops, var(--tw-gradient-position), var(--surface) var(--tw-gradient-from-position), #fff var(--tw-gradient-to-position))';
  const out = decl(cssvalue.variants('--tw-gradient-stops', v4, t.ctx))['--dimsum-bs-tw-gradient-stops'];
  assert.ok(out.startsWith('var(--dimsum-bs-tw-gradient-via-stops, var(--tw-gradient-via-stops, var(--tw-gradient-position), var(--dimsum-b-surface, okl'), out);
  assert.ok(out.endsWith(`var(--tw-gradient-from-position), ${SURFACE} var(--tw-gradient-to-position)))`), out);
});

test('a stretch with a relative url in it gets no copy', () => {
  const t = seq();
  t.ctx.want('--hero', 's');
  assert.deepEqual(cssvalue.variants('--hero', 'url(img/a.png) no-repeat #fff', t.ctx), []);
  const abs = decl(cssvalue.variants('--hero', 'url(https://x.example/a.png) no-repeat #fff', t.ctx));
  assert.equal(abs['--dimsum-bs-hero'], `url("https://x.example/a.png") no-repeat ${SURFACE}`);
});

// A whole border or background kept in one variable. The shorthand itself is never repeated in
// our stylesheet (that would reset widths, styles, positions the page set elsewhere): only its
// color, and for a background its images, are set - read from copies that hold just that part
// (--dimsum-<k>c-name, --dimsum-<k>m-name), made where the variable is defined.

test('background: var(--x), where --x holds a whole background: only its color and its images are set, from copies of those parts', () => {
  const t = seq();
  assert.deepEqual(cssvalue.shorthand('background', 'var(--everything)', t.ctx), [
    { prop: 'background-color', value: 'var(--dimsum-bc-everything)' },
    { prop: 'background-image', value: 'var(--dimsum-bm-everything)' },
  ]);
  assert.deepEqual([...new Set(t.asked)], ['--everything:c', '--everything:m']);
  // a relative url may be in there: the images are left to the page, the color is still ours
  shapes['--everything-rel'] = { color: true, image: false, compound: true, relurl: true, open: false };
  assert.deepEqual(cssvalue.shorthand('background', 'var(--everything-rel)', seq().ctx), [{ prop: 'background-color', value: 'var(--dimsum-bc-everything-rel)' }]);
  // it leads somewhere unknown, or one of its definitions cannot be taken apart: hands off
  shapes['--everything-open'] = { color: true, image: false, compound: true, relurl: false, open: true };
  shapes['--everything-hard'] = { color: true, image: false, compound: true, relurl: false, open: false, hard: true };
  assert.deepEqual(cssvalue.shorthand('background', 'var(--everything-open)', seq().ctx), []);
  assert.deepEqual(cssvalue.shorthand('background', 'var(--everything-hard)', seq().ctx), []);
});

test('border: var(--x), where --x holds a whole border: only the color is set - and not to the text color', () => {
  shapes['--hairline'] = { color: true, image: false, compound: true, relurl: false, open: false };
  const t = seq();
  assert.deepEqual(cssvalue.shorthand('border', 'var(--hairline)', t.ctx), [{ prop: 'border-color', value: 'var(--dimsum-ec-hairline)' }]);
  assert.deepEqual(cssvalue.shorthand('border-bottom', 'var(--hairline)', seq().ctx), [{ prop: 'border-bottom-color', value: 'var(--dimsum-ec-hairline)' }]);
  assert.deepEqual(cssvalue.shorthand('outline', 'var(--hairline)', seq().ctx), [{ prop: 'outline-color', value: 'var(--dimsum-ec-hairline)' }]);
  shapes['--hairline-hard'] = { color: true, image: false, compound: true, relurl: false, open: false, hard: true };
  assert.deepEqual(cssvalue.shorthand('border', 'var(--hairline-hard)', seq().ctx), []);
});

test('the parts are copied where the variable is defined, once asked for', () => {
  const t = seq();
  t.ctx.want('--hairline', 'c');
  const hair = decl(cssvalue.variants('--hairline', '1px solid #ffffff', t.ctx));
  assert.equal(hair['--dimsum-ec-hairline'], EDGE, 'as a border');
  assert.equal(hair['--dimsum-bc-hairline'], SURFACE, 'as a background');
  // no color in it: the copy holds what the shorthand gave instead (the initial value)
  assert.equal(decl(cssvalue.variants('--hairline', '2px dashed', t.ctx))['--dimsum-ec-hairline'], 'currentcolor');
  assert.equal(decl(cssvalue.variants('--hairline', 'none', t.ctx))['--dimsum-ec-hairline'], 'currentcolor');
  // just a color: that is its color
  assert.equal(decl(cssvalue.variants('--hairline', '#ffffff', t.ctx))['--dimsum-ec-hairline'], EDGE);

  const u = seq();
  u.ctx.want('--panel', 'c');
  u.ctx.want('--panel', 'm');
  const panel = decl(cssvalue.variants('--panel', '#fff linear-gradient(#fff, #fff) no-repeat', u.ctx));
  assert.equal(panel['--dimsum-bc-panel'], SURFACE);
  assert.equal(panel['--dimsum-bm-panel'], `linear-gradient(${SURFACE}, ${SURFACE})`);
  const flat = decl(cssvalue.variants('--panel', '#ffffff', u.ctx));
  assert.equal(flat['--dimsum-bc-panel'], SURFACE);
  assert.equal(flat['--dimsum-bm-panel'], 'none');
  const pic = decl(cssvalue.variants('--panel', 'url(https://x.example/a.png) center / cover', u.ctx));
  assert.equal(pic['--dimsum-bc-panel'], 'transparent');
  assert.equal(pic['--dimsum-bm-panel'], 'url("https://x.example/a.png")');
});

test('a value is clean when it can be taken apart without knowing what a variable holds', () => {
  assert.equal(cssvalue.isClean('1px solid #ccc'), true);
  assert.equal(cssvalue.isClean('#fff linear-gradient(var(--a), #eee) no-repeat'), true, 'variables inside a gradient are that gradient\'s business');
  assert.equal(cssvalue.isClean('1px solid var(--line)'), false);
  assert.equal(cssvalue.isClean('var(--img) center / cover'), false);
});

test('--a: var(--b), where --b holds a stretch of a value: the copy of --a reads the copy of --b', () => {
  shapes['--stops'] = { color: false, image: false, compound: true, relurl: false, open: false };
  const t = seq({ families: new Map([['--stops', new Set(['s'])]]) });
  t.ctx.want('--mine', 's');
  const out = decl(cssvalue.variants('--mine', 'var(--stops)', t.ctx));
  assert.equal(out['--dimsum-bs-mine'], 'var(--dimsum-bs-stops, var(--stops))');
  // and with a fallback, as Tailwind 4 writes it
  t.ctx.want('--mine2', 's');
  const v4 = decl(cssvalue.variants('--mine2', 'var(--stops, to right, #fff 0%, #fff 100%)', t.ctx));
  assert.equal(v4['--dimsum-bs-mine2'], `var(--dimsum-bs-stops, var(--stops, to right, ${SURFACE} 0%, ${SURFACE} 100%))`);
});

// ---- "space toggles": var(--on, A) var(--off, B), of which exactly one survives ----------------------
// (what lightningcss writes for light-dark(); one of the two variables is empty, the other invalid)

const TOGGLE = 'var(--lightningcss-light,#fff)var(--lightningcss-dark,#141413)';

test('a pair of toggles with a color each is a color', () => {
  assert.equal(cssvalue.classify(TOGGLE), 'color');
  assert.equal(cssvalue.shapeOf(TOGGLE), 'color');
  assert.equal(cssvalue.classify('var(--lightningcss-light, #fff) var(--lightningcss-dark, 4px)'), 'other', 'not when one of them holds something else');
  assert.equal(cssvalue.classify('var(--a, #fff) var(--b)'), 'other', 'nor when one has nothing to fall back on');
});

test('each side of a toggle is converted where it stands', () => {
  assert.equal(rw('background-color', TOGGLE), `var(--lightningcss-light,${SURFACE})var(--lightningcss-dark,#141413)`);
  assert.equal(rw('color', 'var(--lightningcss-light, #000) var(--lightningcss-dark, #fff)'), `var(--lightningcss-light, ${INK}) var(--lightningcss-dark, #fff)`);
  assert.equal(rw('color', 'var(--lightningcss-light, #fff) var(--lightningcss-dark, #fff)'), null, 'nothing to change');
  const out = decl(cssvalue.variants('--surface', TOGGLE, loose({ families: new Map() })));
  assert.equal(out['--dimsum-b-surface'], `var(--lightningcss-light,${SURFACE})var(--lightningcss-dark,#141413)`);
  assert.equal(out['--dimsum-f-surface'], `var(--lightningcss-light,#fff)var(--lightningcss-dark,${color.format(color.transform('fg', color.parse('#141413'), theme))})`);
});

test('a toggle holding something longer has its fallbacks converted too, though the toggle variables hold no color themselves', () => {
  shapes['--lightningcss-light'] = { color: false, image: false, compound: false, relurl: false, open: false, plain: true };
  shapes['--lightningcss-dark'] = { color: false, image: false, compound: false, relurl: false, open: false, plain: true };
  const t = seq();
  t.ctx.want('--ring', 's');
  const out = decl(cssvalue.variants('--ring', 'var(--lightningcss-light, 0 0 0 1px #ffffff) var(--lightningcss-dark, 0 0 0 1px #000000)', t.ctx));
  assert.equal(out['--dimsum-es-ring'], `var(--lightningcss-light, 0 0 0 1px ${EDGE}) var(--lightningcss-dark, 0 0 0 1px #000000)`);
});

// ---- @import statements at the top of a stylesheet's text -------------------------------------------

test('@import statements are taken off the text, whatever their address looks like', () => {
  const base = 'https://cdn.example.com/css/site.css';
  const fonts = 'https://fonts.googleapis.com/css2?family=Hepta+Slab:wght@1..900&family=Montserrat:ital,wght@0,100..900;1,100..900&display=swap';
  const r = cssvalue.takeImports(`@import url("${fonts}");.a{color:red}`, base);
  assert.equal(r.body, '.a{color:red}');
  assert.deepEqual(r.imports, [{ href: fonts, media: '', layer: null, supports: '' }]);
  // every way of writing one
  const all = cssvalue.takeImports(`@import url(a.css);@import url( 'b.css?x=1;y=2' ) screen and (min-width: 600px);@import "c.css" layer(base) supports(display: grid) print;@import 'd.css' layer;.b{}`, base);
  assert.equal(all.body, '.b{}');
  assert.deepEqual(all.imports, [
    { href: 'https://cdn.example.com/css/a.css', media: '', layer: null, supports: '' },
    { href: 'https://cdn.example.com/css/b.css?x=1;y=2', media: 'screen and (min-width: 600px)', layer: null, supports: '' },
    { href: 'https://cdn.example.com/css/c.css', media: 'print', layer: 'base', supports: 'display: grid' },
    { href: 'https://cdn.example.com/css/d.css', media: '', layer: '', supports: '' },
  ]);
});

test('blend modes that darken are switched off; others are left alone', () => {
  assert.equal(cssvalue.blend('mix-blend-mode', 'multiply'), 'normal');
  assert.equal(cssvalue.blend('mix-blend-mode', 'Darken'), 'normal');
  assert.equal(cssvalue.blend('mix-blend-mode', 'color-burn'), 'normal');
  assert.equal(cssvalue.blend('mix-blend-mode', 'screen'), null);
  assert.equal(cssvalue.blend('mix-blend-mode', 'normal'), null);
  assert.equal(cssvalue.blend('mix-blend-mode', 'var(--mode)'), null);
  assert.equal(cssvalue.blend('background-blend-mode', 'multiply, screen'), 'normal, screen');
  assert.equal(cssvalue.blend('color', 'multiply'), null);
});

// ---- comments ---------------------------------------------------------------------------------------
// For anything with a var() in it, and for custom properties, the browser hands back the text as
// the author wrote it - comments included. A bracket or a semicolon inside one is not the real thing.

const balanced = (s) => {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"' || s[i] === "'") {
      const q = s[i];
      for (i++; i < s.length && s[i] !== q; i++) if (s[i] === '\\') i++;
    } else if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth < 0) return false;
  }
  return depth === 0;
};
const clean = (s) => balanced(s) && !s.includes('/*') && !s.includes('*/');

test('a comment inside a value is not taken for part of it, brackets and all', () => {
  const c = () => mk({ varType: () => true });
  const g = rw('background-image', 'linear-gradient(/* b) */ var(--surface), #eee)', c());
  assert.ok(g && clean(g), g);
  assert.match(g, /^linear-gradient\(\s*var\(--dimsum-b-surface, /);
  const parts = cssvalue.shorthand('background', 'var(--surface) linear-gradient(/* a) */ #fff, #eee)', c());
  assert.ok(parts.length >= 2);
  for (const p of parts) assert.ok(clean(p.value), `${p.prop}: ${p.value}`);
  for (const p of cssvalue.variants('--g', 'linear-gradient(/* 1) top */ #fff, #eee)', mk({ families: new Map() }))) assert.ok(clean(p.value), `${p.prop}: ${p.value}`);
  // one that was never closed must not swallow whatever is written after it
  const open = rw('color', 'var(--surface) /* never closed', c());
  assert.ok(open && clean(open), open);
  assert.ok(clean(cssvalue.verbatim('url(a.png) /* ; } */', mk())));
});

test('...but what only looks like a comment is left alone: inside a string, inside a bare url', () => {
  assert.equal(cssvalue.verbatim('url(https://x.example/a/*b*/c.png)', mk()), 'url("https://x.example/a/*b*/c.png")');
  assert.equal(cssvalue.verbatim('"/* not one */"', mk()), '"/* not one */"');
  assert.equal(cssvalue.shapeOf('#fff /* the page color */'), 'color');
  assert.equal(cssvalue.classify('/* brand */ #fff'), 'color');
});

test('a style attribute with a comment in it: the declarations around the comment are still found', () => {
  const text = 'color: red /* ; background: blue } */; border-color: #fff';
  const found = cssvalue.parseDeclarations(text);
  assert.deepEqual(found.map((d) => d.prop), ['color', 'border-color']);
  assert.equal(text.slice(found[1].start, found[1].end).trim(), 'border-color: #fff');
});

// ---- pictures inside image-set() ----------------------------------------------------------------------

test('addresses inside image-set() are made absolute too - also the ones written as bare strings', () => {
  // (the browser only leaves bare strings in place where a var() keeps it from parsing the value)
  const out = rw('background-image', 'image-set("img/a.png" 1x, var(--never-seen) 2x)', loose());
  assert.equal(out, 'image-set(url("https://cdn.example.com/css/img/a.png") 1x, var(--never-seen) 2x)');
  assert.equal(rw('background-image', '-webkit-image-set(url(img/a.png) 1x)', loose()), '-webkit-image-set(url("https://cdn.example.com/css/img/a.png") 1x)');
  // a type() is no address
  assert.match(rw('background-image', 'image-set("a.avif" type("image/avif"), var(--never-seen))', loose()), /type\("image\/avif"\)/);
});

test('a variable inside image-set() is a picture like any other: read through the copy that fits this stylesheet', () => {
  assert.equal(rw('background-image', 'image-set(var(--photo) 1x)', loose({ urlSafety: 2 })), 'image-set(var(--dimsum-bi-photo, var(--photo)) 1x)');
  assert.equal(rw('background-image', 'image-set(var(--photo) 1x)', elsewhere()), 'image-set(var(--dimsum-bu1-photo) 1x)');
  // and the copy made for another folder resolves bare strings the way that folder does
  const wanted = new Map([['--set', new Set(['u1'])]]);
  const bases = new Map([['u1', 'https://shop.example/assets/css/']]);
  const out = decl(cssvalue.variants('--set', 'image-set("../img/a.png" 1x)', loose({ wanted, bases, families: new Map() })));
  assert.equal(out['--dimsum-bu1-set'], 'image-set(url("https://shop.example/assets/img/a.png") 1x)');
});

// ---- @import: only where it can stand -----------------------------------------------------------------

test('@import is only read at the top of a stylesheet - not out of comments, strings or later rules', () => {
  const base = 'https://cdn.example.com/css/site.css';
  const text = '/* @import url(old.css); */ @charset "utf-8"; @layer reset, base;\n@import url(a.css);\n/* note */ @import "b.css" layer(base);\n.a::after{content:"@import url(c.css);"} @import url(d.css); .b{color:red}';
  const r = cssvalue.takeImports(text, base);
  assert.deepEqual(r.imports.map((i) => i.href), ['https://cdn.example.com/css/a.css', 'https://cdn.example.com/css/b.css']);
  assert.match(r.body, /@layer reset, base;/);
  assert.match(r.body, /content:"@import url\(c\.css\);"/);
  assert.doesNotMatch(r.body, /@import url\(a\.css\)|@import "b\.css"/);
});

test('...and a stylesheet full of unfinished @imports is given up on quickly', () => {
  const text = '@import url(a.css) '.repeat(20000);
  const t0 = performance.now();
  const r = cssvalue.takeImports(text, 'https://cdn.example.com/css/site.css');
  assert.ok(performance.now() - t0 < 200, `took ${Math.round(performance.now() - t0)} ms`);
  assert.ok(r.imports.length <= 1);
});

test('...and so is a bare string a variable inside image-set() falls back on', () => {
  // (a variable that names its own fallback is read through our copy first, as everywhere)
  assert.equal(rw('background-image', 'image-set(var(--never-seen, "img/b.png") 2x)', loose()), 'image-set(var(--dimsum-bi-never-seen, var(--never-seen, url("https://cdn.example.com/css/img/b.png"))) 2x)');
});

// ---- shadows that are really backgrounds ---------------------------------------------------------------
// "Full bleed": box-shadow: 0 0 0 100vmax <background color> next to a clip-path, to carry a
// block's background out to the edges of the window. Such a shadow is a surface, not an edge.

test('a shadow with no blur and a huge spread is a surface: it gets the background treatment', () => {
  assert.equal(rw('box-shadow', '0 0 0 100vmax #fff'), `0 0 0 100vmax ${SURFACE}`);
  assert.equal(rw('box-shadow', '0 0 0 100vw #ffffff'), `0 0 0 100vw ${SURFACE}`);
  assert.equal(rw('box-shadow', 'rgb(255, 255, 255) 0px 0px 0px 2000px'), `${SURFACE} 0px 0px 0px 2000px`);
  assert.equal(rw('box-shadow', 'inset 0 0 0 9999px #fff'), `inset 0 0 0 9999px ${SURFACE}`);
  // each shadow of a list is looked at by itself
  assert.equal(rw('box-shadow', '0 0 0 100vmax #fff, 0 0 0 1px #fff'), `0 0 0 100vmax ${SURFACE}, 0 0 0 1px ${EDGE}`);
});

test('...while an ordinary ring, a blurred glow or a merely large shadow stays an edge', () => {
  assert.equal(rw('box-shadow', '0 0 0 1px #fff'), `0 0 0 1px ${EDGE}`);
  assert.equal(rw('box-shadow', '0 0 0 12px #fff'), `0 0 0 12px ${EDGE}`);
  assert.equal(rw('box-shadow', '0 0 40px 100vmax #fff'), `0 0 40px 100vmax ${EDGE}`);
});

test('a variable in a shadow that is a color in some places and one other thing elsewhere is converted as the color it is', () => {
  // (--background: a color here, `none` there - see `shapes`)
  const noted = [];
  const ring = rw('box-shadow', '0 0 0 3px var(--background)', loose({ onLoose: (n) => noted.push(n) }));
  assert.match(ring, new RegExp('^0 0 0 3px ' + viaCopy('var(--background)').replace('[bfe]', 'e') + '$'));
  assert.deepEqual(noted, ['--background'], 'noted, so the rule is written again should more be learned about it');
  // ...and as a surface where the shadow is one
  const bleed = rw('box-shadow', '0 0 0 100vw var(--background)', loose());
  assert.match(bleed, new RegExp('^0 0 0 100vw ' + viaCopy('var(--background)').replace('[bfe]', 'b') + '$'));
  // a variable holding a whole shadow, or more than one thing, is still left alone
  assert.equal(rw('box-shadow', 'var(--everything)', loose()), null);
  assert.equal(rw('box-shadow', '0 0 0 1px var(--everything)', loose()), null);
});

// ---- --a: var(--b, fallback): the copies made on request carry the fallback along ------------------------
// An override knob with a default: --logo: var(--logo-override, url(logo.svg)). Where nobody sets
// the override, the default is all there is - also for the copies read from a stylesheet of ours.

test('the copy of an override-with-default made for another folder falls back on the default, resolved for that folder', () => {
  const wanted = new Map([['--logo', new Set(['u1'])]]);
  const bases = new Map([['u1', 'https://shop.example/assets/css/']]);
  const out = decl(cssvalue.variants('--logo', 'var(--logo-override, url(../img/a.png))', loose({ wanted, bases, families: new Map() })));
  assert.equal(out['--dimsum-bu1-logo'], 'var(--dimsum-bu1-logo-override, url("https://shop.example/assets/img/a.png"))');
});

test('...so do the color and the images it gives a background, and a gradient it defaults to', () => {
  const wanted = new Map([['--panel', new Set(['c', 'm'])]]);
  // (a stylesheet in the page's own folder: its relative addresses mean the same in ours)
  const out = decl(cssvalue.variants('--panel', 'var(--panel-override, #fff url(x.png) no-repeat)', loose({ wanted, families: new Map(), urlSafety: 2 })));
  assert.equal(out['--dimsum-bc-panel'], `var(--dimsum-bc-panel-override, ${SURFACE})`);
  assert.equal(out['--dimsum-bm-panel'], 'var(--dimsum-bm-panel-override, url("https://cdn.example.com/css/x.png"))');
  const g = decl(cssvalue.variants('--sheen', 'var(--sheen-override, linear-gradient(#fff, #fff))', loose({ families: new Map() })));
  assert.equal(g['--dimsum-bi-sheen'], `var(--dimsum-bi-sheen-override, linear-gradient(${SURFACE}, ${SURFACE}))`);
});

// ---- a style attribute that ends in the middle of a value ------------------------------------------------

test('a bracket left open at the end of a style attribute is closed there, as the browser does', () => {
  // (seen in the wild: style="color: var(--code-purple;" - the browser reads var(--code-purple))
  const found = cssvalue.parseDeclarations('font-weight: bold; color: var(--code-purple;');
  assert.deepEqual(found.map((d) => [d.prop, d.value]), [['font-weight', 'bold'], ['color', 'var(--code-purple)']]);
  assert.deepEqual(found.map((d) => !!d.mended), [false, true], 'and it is said which value was mended');
  assert.deepEqual(cssvalue.parseDeclarations('color: rgb(10, 20, 30').map((d) => d.value), ['rgb(10, 20, 30)']);
  assert.deepEqual(cssvalue.parseDeclarations('background: linear-gradient(red, rgb(0, 0, 255').map((d) => d.value), ['linear-gradient(red, rgb(0, 0, 255))']);
  // nothing changes for a value that is whole
  assert.deepEqual(cssvalue.parseDeclarations('color: var(--a); margin: 0').map((d) => d.value), ['var(--a)', '0']);
});

// Jira: border: var(--ds-border-width, 1px) solid transparent, on every tab.
test('border shorthand: transparent next to a variable that is not a color stays transparent', () => {
  const c = mk({ varType: (n) => (n === '--w' ? false : undefined) });
  assert.deepEqual(sh('border', 'var(--w, 1px) solid transparent', c), [{ prop: 'border-color', value: 'transparent' }]);
  assert.deepEqual(sh('outline', 'var(--w) solid currentColor', c), [{ prop: 'outline-color', value: 'currentColor' }]);
});

test('a see-through dark edge is lifted, drawn as a border or as a shadow without blur; a shadow that spreads is not', () => {
  const light = (v) => /rgba\((2\d\d), (2\d\d), (2\d\d), 0\.14\)/.test(v);
  assert.ok(light(rw('border-top-color', 'rgba(11, 18, 14, 0.14)')), rw('border-top-color', 'rgba(11, 18, 14, 0.14)'));
  assert.ok(light(rw('box-shadow', '0 0 0 1px rgba(11, 18, 14, 0.14)')));
  assert.ok(light(rw('box-shadow', 'inset 0 -1px rgba(11, 18, 14, 0.14)')));
  assert.equal(rw('box-shadow', '0 1px 3px rgba(11, 18, 14, 0.14)'), null);
  assert.equal(rw('box-shadow', '0 1px var(--blur) rgba(11, 18, 14, 0.14)'), null);
  assert.equal(rw('text-shadow', '0 1px 2px rgba(0, 0, 0, 0.2)'), null);
  // a color in a variable: the edge reads its copy, the shadow has the browser work it out
  assert.match(rw('box-shadow', '0 0 0 1px var(--surface)'), /var\(--dimsum-e-surface, /);
  assert.match(rw('box-shadow', '0 2px 8px var(--surface)'), /^0 2px 8px oklch\(from .*var\(--dimsum-Ld\)/);
});
