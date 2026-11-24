// Inline styles and old-school color attributes (style="", bgcolor, <font color>, svg fill...).
// Nothing is written to the elements. For each distinct declaration found, one rule is added to
// a stylesheet of ours, selecting on the attribute text itself:
//   [style*=";background-color: rgb(255, 255, 255);"] { background-color: rgb(23, 23, 23) !important }
// so editable content, framework-managed nodes and anything that serializes the DOM stay clean.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { color, cssvalue, scopes } = D;
  const { PROPS } = cssvalue;

  const QUICK = /color|background|border|outline|shadow|fill|stroke|decoration|column-rule|--/i;
  const ATTRS = ['style', 'bgcolor', 'text', 'link', 'vlink', 'alink', 'color', 'fill', 'stroke'];
  const SELECTOR = ATTRS.map((a) => `[${a}]`).join(',');
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAX_RULES = 4000;

  let active = false;
  let theme = null;
  let sheet = null;
  const seen = new Set(); // "attr=value" strings already handled
  const rules = new Set(); // rule texts already in the sheet

  const ctx = (kind) => ({ theme, baseURL: document.baseURI, varType: D.engine.varType, noCopies: D.engine.noCopies, families: D.engine.families, onFamily: D.engine.onFamily, copies: D.engine.copiesOn(), unknown: null, tally: null, kind, touched: { n: 0 } });
  const quote = (s) => s.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ');

  function add(rule) {
    if (rules.has(rule)) return;
    if (rules.size >= MAX_RULES) return reset();
    rules.add(rule);
    try {
      sheet.insertRule(rule, sheet.cssRules.length);
    } catch {
      /* a selector the parser did not like: skip it */
    }
  }

  // An inline background image: ask what it should become; if that is not known yet, come
  // back to this attribute text when it is.
  function backgroundFix(value, text) {
    const url = value.includes('url(') && cssvalue.soleUrl(value, document.baseURI);
    if (!url) return null;
    const fix = D.bgimages.fixFor(url, null, () => {
      if (!active) return;
      seen.delete(`style=${text}`);
      styleAttr(text);
    });
    return fix || null;
  }

  function styleAttr(text) {
    if (!QUICK.test(text)) return;
    const clipsText = /background-clip\s*:\s*text/i.test(text);
    for (const d of cssvalue.parseDeclarations(text)) {
      if (d.important) continue; // an inline !important cannot be outranked from a stylesheet
      let out = null;
      if (d.prop.startsWith('--')) {
        // a custom property set inline needs its converted copies set on the same element
        D.engine.noteInline(d.prop, d.value);
        const copies = cssvalue.variants(d.prop, d.value, ctx());
        if (copies.length) out = copies.map((c) => `${c.prop}:${c.value} !important`).join(';');
      } else if (d.prop in PROPS) {
        let next = cssvalue.rewrite(d.prop, d.value, ctx(clipsText && d.prop === 'background-image' ? 'fg' : undefined));
        if (next === null && d.prop === 'background-image') next = backgroundFix(d.value, text);
        if (next !== null) out = `${d.prop}:${next} !important`;
      } else if (cssvalue.isShorthand(d.prop)) {
        // an inline style already outranks every stylesheet rule: only speak up if something changed
        const c = ctx(clipsText && d.prop === 'background' ? 'fg' : undefined);
        const parts = cssvalue.shorthand(d.prop, d.value, c);
        if (c.touched.n) out = parts.map((p) => `${p.prop}:${p.value} !important`).join(';');
      } else if (d.prop === 'color-scheme' && !/dark/i.test(d.value)) {
        out = 'color-scheme:dark !important';
      }
      if (out) add(`${cssvalue.attrSelector('style', text, d.start, d.end)}{${out}}`);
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
  function legacyAttr(el, name, value) {
    const tag = el.localName;
    const sel = `[${name}="${quote(value)}"]`;
    if (name === 'bgcolor') {
      const c = convertLegacy('bg', value);
      if (c) add(`:where(${sel}){background-color:${c}}`);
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
    const next = cssvalue.rewrite(name, value, ctx());
    if (next !== null) add(`:where([${name}="${quote(value)}"]){${name}:${next}}`);
  }

  function attr(el, name) {
    const value = el.getAttribute(name);
    if (!value) return;
    const key = `${name}=${value}`;
    if (seen.has(key)) return;
    if (seen.size > 40000) seen.clear();
    seen.add(key);
    if (name === 'style') styleAttr(value);
    else if (name === 'fill' || name === 'stroke') {
      if (el.namespaceURI === SVG_NS) svgAttr(name, value);
    } else legacyAttr(el, name, value);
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
    queueMicrotask(() => active && scopes.all().forEach(scan));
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
    if (active) return same ? undefined : reset();
    active = true;
    scopes.all().forEach(scan);
    scopes.applyAll();
  }

  function stop() {
    if (!active) return;
    active = false;
    rules.clear();
    seen.clear();
    sheet.replaceSync('');
    scopes.applyAll();
  }

  D.inline = { start, stop };
})();
