// Color math. Everything works in OKLCH so "lightness" means what the eye sees.
// The same formulas exist twice on purpose: `transform` (JS, for literal colors, baked
// into the generated CSS) and `cssExpr` (a CSS relative-color expression the browser
// evaluates per element, for values that depend on var() and friends). They must agree.
(() => {
  const D = (globalThis.Dimsum ||= {});

  const NAMED = {};
  ('aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,beige:f5f5dc,bisque:ffe4c4,black:000000,' +
    'blanchedalmond:ffebcd,blue:0000ff,blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00,' +
    'chocolate:d2691e,coral:ff7f50,cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,cyan:00ffff,darkblue:00008b,' +
    'darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,darkgreen:006400,darkgrey:a9a9a9,darkkhaki:bdb76b,darkmagenta:8b008b,' +
    'darkolivegreen:556b2f,darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,darksalmon:e9967a,darkseagreen:8fbc8f,' +
    'darkslateblue:483d8b,darkslategray:2f4f4f,darkslategrey:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,' +
    'deepskyblue:00bfff,dimgray:696969,dimgrey:696969,dodgerblue:1e90ff,firebrick:b22222,floralwhite:fffaf0,forestgreen:228b22,' +
    'fuchsia:ff00ff,gainsboro:dcdcdc,ghostwhite:f8f8ff,gold:ffd700,goldenrod:daa520,gray:808080,green:008000,greenyellow:adff2f,' +
    'grey:808080,honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,indigo:4b0082,ivory:fffff0,khaki:f0e68c,lavender:e6e6fa,' +
    'lavenderblush:fff0f5,lawngreen:7cfc00,lemonchiffon:fffacd,lightblue:add8e6,lightcoral:f08080,lightcyan:e0ffff,' +
    'lightgoldenrodyellow:fafad2,lightgray:d3d3d3,lightgreen:90ee90,lightgrey:d3d3d3,lightpink:ffb6c1,lightsalmon:ffa07a,' +
    'lightseagreen:20b2aa,lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899,lightsteelblue:b0c4de,' +
    'lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6,magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,' +
    'mediumblue:0000cd,mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371,mediumslateblue:7b68ee,' +
    'mediumspringgreen:00fa9a,mediumturquoise:48d1cc,mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,' +
    'mistyrose:ffe4e1,moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000,olivedrab:6b8e23,' +
    'orange:ffa500,orangered:ff4500,orchid:da70d6,palegoldenrod:eee8aa,palegreen:98fb98,paleturquoise:afeeee,' +
    'palevioletred:db7093,papayawhip:ffefd5,peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd,powderblue:b0e0e6,' +
    'purple:800080,rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f,royalblue:4169e1,saddlebrown:8b4513,salmon:fa8072,' +
    'sandybrown:f4a460,seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0,skyblue:87ceeb,slateblue:6a5acd,' +
    'slategray:708090,slategrey:708090,snow:fffafa,springgreen:00ff7f,steelblue:4682b4,tan:d2b48c,teal:008080,' +
    'thistle:d8bfd8,tomato:ff6347,turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5,' +
    'yellow:ffff00,yellowgreen:9acd32')
    .split(',')
    .forEach((pair) => {
      const [name, h] = pair.split(':');
      NAMED[name] = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
    });

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

  function parseHex(s) {
    const h = s.slice(1);
    if (!/^[0-9a-f]+$/i.test(h)) return null;
    if (h.length === 3 || h.length === 4) {
      const v = [...h].map((ch) => parseInt(ch + ch, 16));
      return [v[0], v[1], v[2], h.length === 4 ? v[3] / 255 : 1];
    }
    if (h.length === 6 || h.length === 8) {
      const v = [0, 2, 4, 6].map((i) => parseInt(h.slice(i, i + 2), 16));
      return [v[0], v[1], v[2], h.length === 8 ? v[3] / 255 : 1];
    }
    return null;
  }

  // Splits "a, b, c" / "a b c / d" into [components[], alpha|undefined]; null if malformed.
  function splitArgs(inner) {
    let alpha;
    let body = inner.trim();
    const slash = body.indexOf('/');
    if (slash >= 0) {
      alpha = body.slice(slash + 1).trim();
      body = body.slice(0, slash).trim();
    }
    const parts = body.split(/\s*,\s*|\s+/).filter(Boolean);
    if (alpha === undefined && parts.length === 4) alpha = parts.pop();
    if (parts.length !== 3) return null;
    return [parts, alpha];
  }

  function parseAlpha(a) {
    if (a === undefined) return 1;
    if (a.endsWith('%')) {
      const n = a.slice(0, -1);
      return NUM.test(n) ? clamp(parseFloat(n) / 100, 0, 1) : null;
    }
    return NUM.test(a) ? clamp(parseFloat(a), 0, 1) : null;
  }

  function parseRgbFn(inner) {
    const split = splitArgs(inner);
    if (!split) return null;
    const [parts, alphaText] = split;
    const out = [];
    for (const p of parts) {
      const pct = p.endsWith('%');
      const n = pct ? p.slice(0, -1) : p;
      if (!NUM.test(n)) return null;
      out.push(clamp(pct ? (parseFloat(n) * 255) / 100 : parseFloat(n), 0, 255));
    }
    const alpha = parseAlpha(alphaText);
    if (alpha === null) return null;
    out.push(alpha);
    return out;
  }

  function parseHslFn(inner) {
    const split = splitArgs(inner);
    if (!split) return null;
    const [parts, alphaText] = split;
    const hm = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i.exec(parts[0]);
    if (!hm) return null;
    let h = parseFloat(hm[1]);
    const unit = (hm[2] || 'deg').toLowerCase();
    if (unit === 'rad') h = (h * 180) / Math.PI;
    else if (unit === 'grad') h *= 0.9;
    else if (unit === 'turn') h *= 360;
    const sl = [];
    for (const p of parts.slice(1)) {
      const n = p.endsWith('%') ? p.slice(0, -1) : p;
      if (!NUM.test(n)) return null;
      sl.push(clamp(parseFloat(n) / 100, 0, 1));
    }
    const alpha = parseAlpha(alphaText);
    if (alpha === null) return null;
    const [s, l] = sl;
    h = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255, alpha];
  }

  // oklch(L C H) / oklab(L a b): percentages are of 1 for L and of 0.4 for C, a, b.
  function parseOkFn(name, inner) {
    const split = splitArgs(inner);
    if (!split) return null;
    const [parts, alphaText] = split;
    const num = (p, full) => {
      const pct = p.endsWith('%');
      const n = pct ? p.slice(0, -1) : p;
      return NUM.test(n) ? (pct ? (parseFloat(n) / 100) * full : parseFloat(n)) : null;
    };
    const L = num(parts[0], 1);
    const alpha = parseAlpha(alphaText);
    if (L === null || alpha === null) return null;
    let C, H;
    if (name === 'oklch') {
      C = num(parts[1], 0.4);
      const hm = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i.exec(parts[2]);
      if (C === null || !hm) return null;
      H = parseFloat(hm[1]);
      const unit = (hm[2] || 'deg').toLowerCase();
      if (unit === 'rad') H = (H * 180) / Math.PI;
      else if (unit === 'grad') H *= 0.9;
      else if (unit === 'turn') H *= 360;
    } else {
      const a = num(parts[1], 0.4);
      const b = num(parts[2], 0.4);
      if (a === null || b === null) return null;
      C = Math.hypot(a, b);
      H = (Math.atan2(b, a) * 180) / Math.PI;
    }
    const [r, g, bl] = fromOklch(clamp(L, 0, 1), Math.max(0, C), H);
    return [r, g, bl, alpha];
  }

  // Parses a self-contained color literal to [r, g, b, a] (0-255, alpha 0-1).
  // Returns null for anything that needs the page to resolve (var(), currentcolor, color-mix(), ...).
  function parse(text) {
    if (typeof text !== 'string') return null;
    const s = text.trim().toLowerCase();
    if (!s) return null;
    if (s[0] === '#') return parseHex(s);
    const fn = /^(rgba?|hsla?|oklch|oklab)\((.*)\)$/s.exec(s);
    if (fn) return fn[1][0] === 'r' ? parseRgbFn(fn[2]) : fn[1][0] === 'h' ? parseHslFn(fn[2]) : parseOkFn(fn[1], fn[2]);
    const named = NAMED[s];
    return named ? named.slice() : null;
  }

  const toLinear = (v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const fromLinear = (c) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

  function toOklch(r, g, b) {
    const R = toLinear(r), G = toLinear(g), B = toLinear(b);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const Bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const C = Math.hypot(A, Bb);
    let H = (Math.atan2(Bb, A) * 180) / Math.PI;
    if (H < 0) H += 360;
    return [L, C, H];
  }

  function fromOklch(L, C, H) {
    const hr = (H * Math.PI) / 180;
    const A = C * Math.cos(hr), Bb = C * Math.sin(hr);
    const l = (L + 0.3963377774 * A + 0.2158037573 * Bb) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * Bb) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * Bb) ** 3;
    const R = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const G = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const B = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
    return [clamp(fromLinear(clamp(R, 0, 1)), 0, 255), clamp(fromLinear(clamp(G, 0, 1)), 0, 255), clamp(fromLinear(clamp(B, 0, 1)), 0, 255)];
  }

  const DEFAULT_SURFACE = 0.205;
  const DEFAULT_TEXT = 0.93;

  // surface: OKLCH lightness white backgrounds land on. text: lightness black text lands on.
  function makeTheme(opts = {}) {
    const P = clamp(Number(opts.surface ?? DEFAULT_SURFACE), 0, 0.32);
    const HI = clamp(Number(opts.text ?? DEFAULT_TEXT), 0.7, 1);
    const bg = Object.freeze({ pole: P, slope: 0.62, cap: 0.42, gain: 1 });
    const border = Object.freeze({ pole: P + 0.08, slope: 0.6, cap: 0.46, gain: 2.4 });
    return Object.freeze({
      bg,
      border,
      shadow: border, // a shadow that spreads: an edge's numbers, but see `sheer`
      glow: bg, // ...and one under text
      fg: Object.freeze({ hi: HI, slope: 0.4, chroma: 0.1 }),
      key: `${P}|${HI}`,
    });
  }

  // Backgrounds and borders: dark stays put, light folds down toward the surface.
  // Colorful ones are allowed to sit a little higher so buttons stay recognisable,
  // less so if they were very light (those carried dark text, which is about to turn light).
  function darkenL(p, l, c) {
    return Math.min(l, p.cap + clamp(c - 0.025, 0, 0.05) * p.gain - Math.max(0, l - 0.7) * 0.35, p.pole + p.slope * (1 - l) + 1.2 * c);
  }
  // Text and other foregrounds: light stays put, dark flips up; black ends brightest.
  // Colorful text gets a touch more lift: saturated blues and purples read darker than their lightness.
  function liftL(p, l, c) {
    return Math.max(l, p.hi - p.slope * l + p.chroma * c);
  }

  // A dark color you can see through is not a dark thing: over a white page it is a light
  // gray line, or a faint tint (a hover, a selected row, a column on a board). Left dark it
  // would be nothing at all over a dark page, so it is lifted the way text is, keeping its
  // alpha - the fainter it is, the more. An edge is lifted at any alpha short of solid; a
  // background only while it is faint: from there up it is a scrim, laid over a page to dim
  // it. Shadows are never lifted (a shadow that spreads is meant to be dark; kinds `shadow`
  // and `glow`), and neither is what cannot be seen at all.
  //   SHEER[kind] = [alpha where the lifting ends, how fast it sets in below that]
  const SHEER = { bg: [0.3, 10], border: [1, 2] };
  function sheer(kind, alpha) {
    const s = SHEER[kind];
    return s && alpha > 0 && alpha < 1 ? clamp((s[0] - alpha) * s[1], 0, 1) : 0;
  }

  function transform(kind, rgba, theme) {
    const [L, C, H] = toOklch(rgba[0], rgba[1], rgba[2]);
    let L2, C2;
    if (kind === 'fg') {
      L2 = liftL(theme.fg, L, C);
      C2 = Math.min(C, Math.max((C * (1 - L2)) / Math.max(1 - L, 0.001), 0.56 * (1 - L2)));
    } else {
      L2 = darkenL(theme[kind], L, C);
      const w = sheer(kind, rgba[3] ?? 1);
      if (w) L2 += Math.max(0, theme.fg.hi - theme.fg.slope * L - L) * w;
      C2 = Math.min(C, Math.max((C * L2) / Math.max(L, 0.001), 0.17 * L2));
      // (lifted, it has only the room for color that text has up there)
      if (w) C2 = Math.min(C2, Math.max((C * (1 - L2)) / Math.max(1 - L, 0.001), 0.56 * (1 - L2)));
    }
    const [r, g, b] = fromOklch(L2, C2, H);
    // No visible change at 8 bits means no change at all: callers rely on getting the input back.
    if (Math.round(r) === Math.round(rgba[0]) && Math.round(g) === Math.round(rgba[1]) && Math.round(b) === Math.round(rgba[2])) return rgba;
    return [r, g, b, rgba[3]];
  }

  const n = (v) => String(+v.toFixed(4));

  const LETTER = { bg: 'b', fg: 'f', border: 'e', shadow: 'd', glow: 't' };

  // The same transform as CSS the browser evaluates, for colors only it can resolve.
  // Chrome throws the hue away when it converts a faintly tinted gray to OKLCH (and would
  // then tint it pink), so the color first goes through OKLab with its a/b multiplied by 100:
  // inside the formulas `c` is 100x the real chroma and the hue is always well defined.
  //
  // The formulas themselves live once, in custom properties on the root (see `formulas`);
  // each use is just the short wrapper below. That keeps generated stylesheets small.
  function cssExpr(kind, origin) {
    const k = LETTER[kind];
    return `oklch(from oklab(from ${origin} l calc(a * 100) calc(b * 100) / alpha) var(--dimsum-L${k}) var(--dimsum-C${k}) h / alpha)`;
  }

  // Declarations defining --dimsum-L<k> / --dimsum-C<k> for the theme.
  function formulas(theme) {
    let out = '';
    for (const kind of ['bg', 'border', 'shadow', 'glow', 'fg']) {
      let L, C;
      if (kind === 'fg') {
        const p = theme.fg;
        L = `max(l, ${n(p.hi)} - ${n(p.slope)} * l + ${n(p.chroma / 100)} * c)`;
        C = `min(c, max(c * (1 - ${L}) / max(1 - l, 0.001), 56 * (1 - ${L})))`;
      } else {
        const p = theme[kind];
        L = `min(l, ${n(p.cap)} + clamp(0, c - 2.5, 5) * ${n(p.gain / 100)} - max(0, l - 0.7) * 0.35, ${n(p.pole)} + ${n(p.slope)} * (1 - l) + 0.012 * c)`;
        // (see `sheer`; fully transparent is not told apart here - there is nothing to see)
        if (SHEER[kind]) L = `calc(${L} + max(0, ${n(theme.fg.hi)} - ${n(theme.fg.slope + 1)} * l) * clamp(0, (${SHEER[kind][0]} - alpha) * ${SHEER[kind][1]}, 1))`;
        C = `min(c, max(c * ${L} / max(l, 0.001), 17 * ${L})${SHEER[kind] ? `, max(c * (1 - ${L}) / max(1 - l, 0.001), 56 * (1 - ${L}))` : ''})`;
      }
      out += `--dimsum-L${LETTER[kind]}:${L};--dimsum-C${LETTER[kind]}:calc(${C} / 100);`;
    }
    return out;
  }

  function format(rgba) {
    const [r, g, b] = rgba.map((v) => Math.round(v));
    const a = rgba[3];
    return a === undefined || a >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${+a.toFixed(3)})`;
  }

  D.color = { parse, toOklch, fromOklch, makeTheme, transform, cssExpr, formulas, format, NAMED, LETTER, DEFAULT_SURFACE, DEFAULT_TEXT };
})();
