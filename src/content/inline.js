// Inline styles and old-school color attributes (style="", bgcolor, <font color>, svg fill...).
// Nothing is written to the elements. For each distinct declaration found, one rule is added to
// a stylesheet of ours, selecting on the attribute text itself:
//   [style*=";background-color: rgb(255, 255, 255);"] { background-color: rgb(23, 23, 23) !important }
// so editable content, framework-managed nodes and anything that serializes the DOM stay clean.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { color, cssvalue, scopes } = D;
  const { PROPS } = cssvalue;

  const QUICK = /color|background|border|outline|shadow|fill|stroke|decoration|column-rule|blend-mode|--/i;
  const ATTRS = ['style', 'bgcolor', 'background', 'text', 'link', 'vlink', 'alink', 'color', 'fill', 'stroke'];
  const TAKES_BACKGROUND = new Set(['body', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']);
  const SELECTOR = ATTRS.map((a) => `[${a}]`).join(',');
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SVG_PAINT = new Set(['fill', 'stroke', 'stop-color', 'flood-color', 'color']);
  const MAX_RULES = 12000;
  const MAX_LIGHT = 16;

  let active = false;
  let theme = null;
  let sheet = null;
  let resetQueued = false;
  const seen = new Set(); // attribute texts already handled
  const rules = new Set(); // rule texts already in the sheet

  // (a style attribute is the page itself: relative urls in variables mean here what they mean there)
  const ctx = (kind) => ({ theme, baseURL: document.baseURI, urlSafety: 2, bases: D.engine.bases, varType: D.engine.varType, varShape: D.engine.varShape, onLoose: D.engine.onLoose, want: D.engine.want, wanted: D.engine.wanted, isolate: D.engine.isolate, noCopies: D.engine.noCopies, families: D.engine.families, onFamily: D.engine.onFamily, copies: D.engine.copiesOn(), unknown: null, tally: null, kind, touched: { n: 0 } });
  // for use inside a double-quoted CSS string: quotes, backslashes and every control character
  const quote = (s) => s.replace(/["\\]/g, '\\$&').replace(/[\x00-\x1f\x7f]/g, (ch) => `\\${ch.charCodeAt(0).toString(16)} `);

  // Past the cap new colors are simply left as they are. (Never rescan from here: a page with
  // more distinct colors than the cap would rescan forever.)
  function add(rule) {
    if (rules.has(rule) || rules.size >= MAX_RULES) return;
    rules.add(rule);
    try {
      sheet.insertRule(rule, sheet.cssRules.length);
    } catch {
      /* a selector the parser did not like: skip it */
    }
  }

  // ---- inline svg -----------------------------------------------------------------------------
  // Two things an svg's paint must respect:
  //  - a <mask> or <clipPath> is black-and-white by definition: never touch what is inside;
  //  - an svg that paints its own light backing (a chart, a QR code) is a picture whose dark
  //    marks are meant to sit on that backing: leave all of its paint alone.
  const STENCIL = ':not(mask *, clipPath *)';
  const light = new Set(); // selectors matching explicitly light fills seen in inline svgs
  const unbacked = () => `svg${light.size ? `:not(:has(${[...light].join(',')}))` : ''}`;
  // `inner` (an attribute selector) on the shapes of an svg with no light backing, or on that svg itself
  const svgPaint = (inner) => `${unbacked()} ${inner}${STENCIL},${unbacked()}${inner}`;

  function isLight(value) {
    const rgba = legacyColor(value);
    return !!rgba && rgba[3] >= 0.5 && color.toOklch(rgba[0], rgba[1], rgba[2])[0] >= 0.85;
  }
  function noteLight(selector) {
    const sel = selector + STENCIL;
    if (light.has(sel) || light.size >= MAX_LIGHT) return;
    light.add(sel);
    queueReset(); // rules written before this backing was known have to be rewritten
  }

  // An inline background image: ask what it should become; if that is not known yet, come
  // back to this attribute text when it is.
  function backgroundFix(value, text, key, inSvg, el) {
    const url = value.includes('url(') && cssvalue.soleUrl(value, document.baseURI);
    if (!url) return null;
    const fix = D.bgimages.fixFor(url, null, () => {
      if (!active) return;
      seen.delete(key);
      styleAttr(text, key, inSvg, el);
    }, el);
    return fix || null;
  }

  // `el`: an element carrying this style text (there may be more with the very same text)
  function styleAttr(text, key, inSvg, el) {
    if (!QUICK.test(text)) return;
    const clipsText = /background-clip\s*:\s*text/i.test(text);
    for (const d of cssvalue.parseDeclarations(text)) {
      if (d.important) continue; // an inline !important cannot be outranked from a stylesheet
      // (a value we had to mend: only if the element really has it - written like that in the
      // markup, the browser throws the declaration away)
      if (d.mended && !(el && el.style && el.style.getPropertyValue(d.prop))) continue;
      let out = null;
      if (d.prop.startsWith('--')) {
        // a custom property set inline needs its converted copies set on the same element
        D.engine.noteInline(d.prop, d.value);
        const copies = cssvalue.variants(d.prop, d.value, ctx());
        if (copies.length) out = copies.map((c) => `${c.prop}:${c.value} !important`).join(';');
      } else if (d.prop in PROPS) {
        let next = cssvalue.rewrite(d.prop, d.value, ctx(clipsText && d.prop === 'background-image' ? 'fg' : undefined));
        if (next === false) next = null; // nothing we may say about it: the inline style stands as it is
        if (next === null && d.prop === 'background-image') next = backgroundFix(d.value, text, key, inSvg, el);
        if (next !== null) out = `${d.prop}:${next} !important`;
      } else if (cssvalue.isShorthand(d.prop)) {
        // an inline style already outranks every stylesheet rule: only speak up if something changed
        const c = ctx(clipsText && d.prop === 'background' ? 'fg' : undefined);
        const parts = cssvalue.shorthand(d.prop, d.value, c);
        if (c.touched.n) out = parts.map((p) => `${p.prop}:${p.value} !important`).join(';');
      } else if (d.prop === 'color-scheme' && !/dark/i.test(d.value)) {
        out = 'color-scheme:dark !important';
      } else if (d.prop === 'mix-blend-mode' || d.prop === 'background-blend-mode') {
        const calm = cssvalue.blend(d.prop, d.value);
        if (calm) out = `${d.prop}:${calm} !important`;
      }
      const here = cssvalue.attrSelector('style', text, d.start, d.end);
      const paint = inSvg && SVG_PAINT.has(d.prop);
      if (paint && d.prop === 'fill' && isLight(d.value)) noteLight(here);
      if (out) add(`${paint ? svgPaint(here) : here}{${out}}`);
    }
  }

  // bgcolor="ffffff" style values: hex with or without the #, or a color name.
  function legacyColor(value) {
    const v = value.trim();
    return color.parse(v) || (/^[0-9a-f]{6}$|^[0-9a-f]{3}$/i.test(v) ? color.parse(`#${v}`) : null);
  }
  function convertLegacy(kind, value) {
    const rgba = legacyColor(value);
    if (!rgba) return null;
    const out = color.transform(kind, rgba, theme);
    return out === rgba ? null : color.format(out);
  }

  // These attributes rank below every stylesheet rule, so their replacements are written with
  // zero specificity (:where) - anything the page's CSS says still wins.
  function legacyAttr(el, name, value, key) {
    const tag = el.localName;
    const sel = `[${name}="${quote(value)}"]`;
    if (name === 'bgcolor') {
      const c = convertLegacy('bg', value);
      if (c) add(`:where(${sel}){background-color:${c}}`);
    } else if (name === 'background') {
      // <body background="tile.gif">: a picture, usually a pale texture tiled across the page
      if (!TAKES_BACKGROUND.has(tag)) return;
      let url;
      try {
        url = new URL(value.trim(), document.baseURI).href;
      } catch {
        return;
      }
      const fix = D.bgimages.fixFor(url, null, () => {
        if (!active) return;
        seen.delete(key);
        attr(el, name);
      }, el);
      if (fix) add(`:where(${tag}${sel}){background-image:${fix}}`);
    } else if (name === 'color') {
      if (tag !== 'font' && tag !== 'hr' && tag !== 'basefont') return;
      const c = convertLegacy('fg', value);
      if (c) add(`:where(${tag}${sel}){color:${c}}`);
    } else if (tag === 'body') {
      const c = convertLegacy('fg', value);
      if (!c) return;
      if (name === 'text') add(`:where(body${sel}){color:${c}}`);
      else add(`:where(body${sel}) :where(${name === 'link' ? ':link' : name === 'vlink' ? ':visited' : ':active'}){color:${c}}`);
    }
  }

  function svgAttr(name, value) {
    const here = `[${name}="${quote(value)}"]`;
    if (name === 'fill' && isLight(value)) noteLight(here);
    const next = cssvalue.rewrite(name, value, ctx());
    if (next !== null) add(`:where(${svgPaint(here)}){${name}:${next}}`);
  }

  function attr(el, name) {
    const value = el.getAttribute(name);
    if (!value) return;
    const inSvg = el.namespaceURI === SVG_NS;
    // the same text can mean different things on different elements (color on <font> vs <link>)
    const key = name === 'style' ? `${inSvg ? 'svg' : ''}|style=${value}` : `${el.localName}|${name}=${value}`;
    if (seen.has(key)) return;
    if (seen.size > 40000) seen.clear();
    seen.add(key);
    if (name === 'style') styleAttr(value, key, inSvg, el);
    else if (name === 'fill' || name === 'stroke') {
      if (inSvg) svgAttr(name, value);
    } else legacyAttr(el, name, value, key);
  }

  function element(el) {
    for (const name of ATTRS) if (el.hasAttribute(name)) attr(el, name);
  }

  function scan(node) {
    if (node.nodeType === 1) element(node);
    if (node.firstElementChild) for (const el of node.querySelectorAll(SELECTOR)) element(el);
  }

  function reset() {
    rules.clear();
    seen.clear();
    sheet.replaceSync('');
    scopes.all().forEach(scan);
  }
  function queueReset() {
    if (resetQueued) return;
    resetQueued = true;
    queueMicrotask(() => {
      resetQueued = false;
      if (active) reset();
    });
  }

  scopes.addProvider(() => (active ? [sheet] : null));
  scopes.onScope((scope) => active && scan(scope));
  scopes.onMutations((records) => {
    if (!active) return;
    for (const r of records) {
      if (r.type === 'attributes') {
        if (ATTRS.includes(r.attributeName)) attr(r.target, r.attributeName);
      } else if (r.type === 'childList') {
        for (const n of r.addedNodes) if (n.nodeType === 1) scan(n);
      }
    }
  });

  function start(nextTheme) {
    const same = theme && nextTheme.key === theme.key;
    theme = nextTheme;
    sheet ||= scopes.createSheet();
    if (active) return same ? undefined : queueReset();
    active = true;
    scopes.all().forEach(scan);
    scopes.applyAll();
  }

  function stop() {
    if (!active) return;
    active = false;
    rules.clear();
    seen.clear();
    light.clear();
    sheet.replaceSync('');
    scopes.applyAll();
  }

  D.inline = {
    start,
    stop,
    // what an attribute should become has changed for reasons outside it: look at everything again
    reconsider: () => active && queueReset(),
  };
})();
