// Rewrites CSS values: finds the colors inside a declaration and converts them.
// Pure string work (no DOM), shared by the stylesheet engine and the inline-style handler.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { color } = D;

  // kind: which conversion to apply. mode: how to find the colors in the value.
  //   single - the whole value is one <color>
  //   paint  - svg paint: a color, or none / url(#ref) / context-*
  //   colors - a space-separated run of colors (or keywords)
  //   list   - colors mixed with lengths and keywords (shadows)
  //   image  - gradients and urls
  const PROPS = {
    color: { kind: 'fg', mode: 'single' },
    '-webkit-text-fill-color': { kind: 'fg', mode: 'single' },
    '-webkit-text-stroke-color': { kind: 'fg', mode: 'single' },
    'caret-color': { kind: 'fg', mode: 'single' },
    'text-decoration-color': { kind: 'fg', mode: 'single' },
    'text-emphasis-color': { kind: 'fg', mode: 'single' },
    'background-color': { kind: 'bg', mode: 'single' },
    'flood-color': { kind: 'bg', mode: 'single' },
    'outline-color': { kind: 'border', mode: 'single' },
    'column-rule-color': { kind: 'border', mode: 'single' },
    fill: { kind: 'fg', mode: 'paint' },
    stroke: { kind: 'fg', mode: 'paint' },
    'background-image': { kind: 'bg', mode: 'image' },
    'border-image-source': { kind: 'border', mode: 'image' },
    'box-shadow': { kind: 'border', mode: 'list' },
    'text-shadow': { kind: 'bg', mode: 'list' },
    'scrollbar-color': { kind: 'bg', mode: 'colors' },
  };
  for (const side of ['top', 'right', 'bottom', 'left', 'block-start', 'block-end', 'inline-start', 'inline-end']) {
    PROPS[`border-${side}-color`] = { kind: 'border', mode: 'single' };
  }

  // shorthand -> the property that carries its color
  const BORDER_LIKE = { border: 'border-color', outline: 'outline-color', 'column-rule': 'column-rule-color' };
  for (const side of ['top', 'right', 'bottom', 'left', 'block', 'block-start', 'block-end', 'inline', 'inline-start', 'inline-end']) {
    BORDER_LIKE[`border-${side}`] = `border-${side}-color`;
  }
  const COLOR_LISTS = new Set(['border-color', 'border-block-color', 'border-inline-color']);

  // longhand -> shorthands that may be holding its value hostage behind a var()
  const SHORTHANDS_FOR = {
    'background-color': ['background'],
    'background-image': ['background'],
    'outline-color': ['outline'],
    'column-rule-color': ['column-rule'],
    'text-decoration-color': ['text-decoration'],
    '-webkit-text-stroke-color': ['-webkit-text-stroke'],
  };
  for (const side of ['top', 'right', 'bottom', 'left']) SHORTHANDS_FOR[`border-${side}-color`] = [`border-${side}`, 'border-color', 'border'];
  for (const axis of ['block', 'inline']) for (const end of ['start', 'end']) {
    SHORTHANDS_FOR[`border-${axis}-${end}-color`] = [`border-${axis}-${end}`, `border-${axis}-color`, `border-${axis}`];
  }

  const WIDE = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
  const COLOR_FNS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'light-dark', 'contrast-color', 'device-cmyk']);
  const IMAGE_FNS = new Set(['linear-gradient', 'radial-gradient', 'conic-gradient', 'repeating-linear-gradient', 'repeating-radial-gradient', 'repeating-conic-gradient', '-webkit-linear-gradient', '-webkit-radial-gradient', '-webkit-repeating-linear-gradient', '-webkit-repeating-radial-gradient', '-webkit-gradient', 'image-set', '-webkit-image-set', 'cross-fade', '-webkit-cross-fade', 'image', 'color-stop', 'from', 'to']);
  const SUBST_FNS = new Set(['var', 'env', 'attr', 'if']);
  const NOT_A_COLOR_NAME = /width|size|thick|style|radius|weight|height|spacing|gap|offset/i;

  const isIdentStart = (ch) => (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '-' || ch === '\\' || ch > '\x7f';
  const isIdentChar = (ch) => isIdentStart(ch) || (ch >= '0' && ch <= '9');
  const isDigit = (ch) => ch >= '0' && ch <= '9';

  // Index just past the bracket that closes the one at `open`.
  function closing(text, open) {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"' || ch === "'") {
        i = stringEnd(text, i) - 1;
      } else if (ch === '\\') {
        i++;
      } else if (ch === '(' || ch === '[' || ch === '{') {
        depth++;
      } else if (ch === ')' || ch === ']' || ch === '}') {
        if (--depth === 0) return i + 1;
      }
    }
    return text.length;
  }
  function stringEnd(text, start) {
    const q = text[start];
    for (let i = start + 1; i < text.length; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === q) return i + 1;
    }
    return text.length;
  }

  // Top-level tokens of a value. t: ws | sep | fn | hash | ident | str | num | other
  function scan(text) {
    const out = [];
    let i = 0;
    const len = text.length;
    while (i < len) {
      const ch = text[i];
      let j = i + 1;
      let t = 'other';
      let name;
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
        while (j < len && /\s/.test(text[j])) j++;
        t = 'ws';
      } else if (ch === ',' || ch === '/') {
        t = 'sep';
      } else if (ch === '"' || ch === "'") {
        j = stringEnd(text, i);
        t = 'str';
      } else if (ch === '#') {
        while (j < len && isIdentChar(text[j])) j++;
        t = 'hash';
      } else if (isDigit(ch) || ((ch === '.' || ch === '+' || ch === '-') && j < len && (isDigit(text[j]) || (text[j] === '.' && isDigit(text[j + 1] || ''))))) {
        while (j < len && (isDigit(text[j]) || text[j] === '.')) j++;
        if ((text[j] === 'e' || text[j] === 'E') && (isDigit(text[j + 1] || '') || ((text[j + 1] === '-' || text[j + 1] === '+') && isDigit(text[j + 2] || '')))) {
          j += 2;
          while (j < len && isDigit(text[j])) j++;
        }
        while (j < len && (isIdentChar(text[j]) || text[j] === '%')) j++;
        t = 'num';
      } else if (isIdentStart(ch)) {
        while (j < len && isIdentChar(text[j])) {
          if (text[j] === '\\') j++;
          j++;
        }
        if (text[j] === '(') {
          name = text.slice(i, j).toLowerCase();
          j = closing(text, j);
          t = 'fn';
        } else {
          t = 'ident';
        }
      } else if (ch === '(' || ch === '[' || ch === '{') {
        j = closing(text, i);
      }
      out.push(name ? { t, s: text.slice(i, j), name } : { t, s: text.slice(i, j) });
      i = j;
    }
    return out;
  }

  const solid = (tokens) => tokens.filter((k) => k.t !== 'ws');
  const isSubst = (k) => k.t === 'fn' && (SUBST_FNS.has(k.name) || k.name.startsWith('--'));
  const isColorLiteral = (k) => k.t === 'hash' || (k.t === 'ident' && k.s.toLowerCase() in color.NAMED) || (k.t === 'fn' && COLOR_FNS.has(k.name));
  const varName = (k) => (k.name === 'var' ? /^var\(\s*(--[^\s,)]+)/i.exec(k.s)?.[1] : undefined);

  // true / false / undefined (unknown). Unknown names are reported through ctx.unknown, and
  // every such look-up is counted in ctx.tally.miss: a result that depended on one is only
  // valid until the variable's type is learned, so callers must not cache it.
  function substType(k, ctx, depth = 0) {
    const name = varName(k);
    if (!name) return undefined;
    let t = ctx.varType ? ctx.varType(name) : undefined;
    if (t === undefined) {
      if (ctx.unknown) ctx.unknown.add(name);
      if (ctx.tally) ctx.tally.miss++;
      // Never defined anywhere we looked: then its fallback is what the page gets.
      // var(--override, var(--surface)) is as much a color as --surface is.
      const comma = k.s.indexOf(',');
      if (comma > 0 && depth < 4) {
        const parts = solid(scan(k.s.slice(comma + 1, -1)));
        if (parts.length === 1) {
          if (isColorLiteral(parts[0])) t = true;
          else if (parts[0].name === 'var') t = substType(parts[0], ctx, depth + 1) === true ? true : undefined;
        }
      }
    }
    return t;
  }

  const memo = new Map();
  const ALPHA_VAR = /^(rgba?|hsla?)\(\s*([^()]*?)\s*[,/]\s*(var\(.*\))\s*\)$/is;
  const COMPONENTS = /^(rgb|hsl)a?\(\s*var\(\s*(--[^\s,()]+)\s*\)\s*(?:[,/]\s*(.+?)\s*)?\)$/is;
  const SAFE_NAME = /^--[\w-]+$/;

  // ---- converted copies of custom properties -------------------------------------------------
  // Asking the browser to convert a color costs real time on every element that uses it. So
  // wherever a custom property is *given* a color, we publish converted copies beside it
  // (see `variants`), and a use of var(--x) reads the copy, falling back to the on-the-fly
  // conversion only when there is none:  var(--dimsum-b-x, <convert var(--x)>).
  // Copies: --dimsum-<b|f|e>-x for backgrounds / text / edges; --dimsum-<b|f|e><h|r>-x when --x
  // holds bare components meant for hsl(var(--x)) or rgb(var(--x)).

  const copyName = (kind, name, wrapper = '') => `--dimsum-${color.LETTER[kind]}${wrapper}-${name.slice(2)}`;
  const hasCopy = (name, ctx) => SAFE_NAME.test(name) && !(ctx.noCopies && ctx.noCopies.has(name));

  // A substitution token (var(), env(), ...) in a place where it stands for one color.
  function useVar(kind, k, ctx) {
    const name = varName(k);
    const live = color.cssExpr(kind, k.s);
    return name && hasCopy(name, ctx) ? `var(${copyName(kind, name)}, ${live})` : live;
  }

  // `s` is one complete <color>. Returns its replacement, or `s` itself when nothing should change.
  function convertColor(kind, s, ctx) {
    const key = `${ctx.theme.key}|${kind}|${ctx.noCopies ? ctx.noCopies.size : 0}|${s}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    let out = s;
    const rgba = color.parse(s);
    if (rgba) {
      const t = color.transform(kind, rgba, ctx.theme);
      if (t !== rgba) out = color.format(t);
    } else if (/^-?[a-z_][\w-]*$/i.test(s)) {
      // keyword: transparent, currentcolor, system colors... they follow the page on their own
    } else {
      const m = ALPHA_VAR.exec(s);
      const base = m && color.parse(`${m[1].replace(/a$/i, '')}(${m[2]})`);
      const parts = base ? null : solid(scan(s));
      const comp = base ? null : COMPONENTS.exec(s);
      if (base) {
        // literal color, variable alpha: convert now, keep the alpha
        const t = color.transform(kind, base, ctx.theme);
        if (t !== base) out = `rgb(${Math.round(t[0])} ${Math.round(t[1])} ${Math.round(t[2])} / ${m[3]})`;
      } else if (parts.length === 1 && isSubst(parts[0])) {
        out = useVar(kind, parts[0], ctx);
      } else if (comp && hasCopy(comp[2], ctx) && (!comp[3] || !scan(comp[3]).some((k) => k.t === 'sep' && k.s === ','))) {
        // hsl(var(--x)) or rgba(var(--x), a): components in a variable
        const fn = comp[1].toLowerCase();
        const opaque = `var(${copyName(kind, comp[2], fn[0])}, ${color.cssExpr(kind, `${fn}(var(${comp[2]}))`)})`;
        out = comp[3] ? `rgb(from ${opaque} r g b / ${comp[3]})` : opaque;
      } else {
        out = color.cssExpr(kind, s);
      }
    }
    if (memo.size > 20000) memo.clear();
    memo.set(key, out);
    return out;
  }

  const KINDS = ['bg', 'fg', 'border'];
  const HSL_PARTS = /^[+-]?[\d.]+(?:deg|turn|rad|grad)?(?:\s*,\s*|\s+)[\d.]+%(?:\s*,\s*|\s+)[\d.]+%$/i;
  const RGB_PARTS = /^(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})$/;

  // The converted copies to declare wherever `name: value` is declared.
  function variants(name, value, ctx) {
    if (!SAFE_NAME.test(name) || name.startsWith('--dimsum-')) return [];
    const v = value.trim();
    const low = v.toLowerCase();
    if (WIDE.has(low)) return KINDS.map((kind) => ({ prop: copyName(kind, name), value: low }));
    const cls = classify(v);
    if (cls === 'color') return KINDS.map((kind) => ({ prop: copyName(kind, name), value: convertColor(kind, v, ctx) }));
    if (cls !== 'other') {
      // --a: var(--b): chain to b's copy
      const k = solid(scan(v))[0];
      if (substType(k, ctx) === false) return [];
      return KINDS.map((kind) => ({ prop: copyName(kind, name), value: useVar(kind, k, ctx) }));
    }
    let wrapper = null;
    let rgba = null;
    if (HSL_PARTS.test(v)) [wrapper, rgba] = ['h', color.parse(`hsl(${v})`)];
    else {
      const m = RGB_PARTS.exec(v);
      if (m && m.slice(1).every((x) => Number(x) <= 255)) [wrapper, rgba] = ['r', color.parse(`rgb(${v})`)];
    }
    if (!rgba) return [];
    return KINDS.map((kind) => ({ prop: copyName(kind, name, wrapper), value: color.format(color.transform(kind, rgba, ctx.theme)) }));
  }

  // The address inside a url() token, unquoted.
  function urlText(k) {
    let u = k.s.slice(4, -1).trim();
    if ((u[0] === '"' || u[0] === "'") && u[u.length - 1] === u[0]) u = u.slice(1, -1).replace(/\\(.)/g, '$1');
    return u;
  }

  function absoluteUrl(k, ctx) {
    if (!ctx.baseURL) return k.s;
    const u = urlText(k);
    if (!u || u[0] === '#') return k.s;
    try {
      return `url("${new URL(u, ctx.baseURL).href.replace(/["\\]/g, '\\$&')}")`;
    } catch {
      return k.s;
    }
  }

  // If `value` is exactly one url(...), its absolute address; otherwise null.
  function soleUrl(value, baseURL) {
    const parts = solid(scan(value.trim()));
    if (parts.length !== 1 || parts[0].name !== 'url') return null;
    const u = urlText(parts[0]);
    if (!u || u[0] === '#') return null;
    if (/^data:/i.test(u)) return u;
    try {
      return new URL(u, baseURL).href;
    } catch {
      return null;
    }
  }

  // Converts every color in a token run. `all`: bare variables are colors by position.
  function walk(tokens, kind, ctx, all) {
    let changed = false;
    let out = '';
    for (const k of tokens) {
      let s = k.s;
      if (isColorLiteral(k)) {
        s = convertColor(kind, k.s, ctx);
      } else if (k.t === 'fn') {
        if (IMAGE_FNS.has(k.name)) {
          const open = k.s.indexOf('(');
          const inner = walk(scan(k.s.slice(open + 1, -1)), kind, ctx, false);
          if (inner.changed) s = `${k.s.slice(0, open + 1)}${inner.text})`;
        } else if (k.name === 'url') {
          s = absoluteUrl(k, ctx);
          out += s;
          continue; // an absolutized url alone is not a reason to emit anything
        } else if (isSubst(k) && (all || substType(k, ctx) === true)) {
          s = useVar(kind, k, ctx);
        }
      }
      if (s !== k.s) changed = true;
      out += s;
    }
    return { text: out, changed };
  }

  // Converts the value of a managed longhand. Returns the new value, or null for "leave it".
  function rewrite(prop, value, ctx) {
    const info = PROPS[prop];
    if (!info) return null;
    const v = value.trim();
    if (!v || WIDE.has(v.toLowerCase())) return null;
    const kind = ctx.kind || info.kind;
    if (info.mode === 'single') {
      const out = convertColor(kind, v, ctx);
      return out === v ? null : out;
    }
    if (v.length === 4 && v.toLowerCase() === 'none') return null;
    const tokens = scan(v);
    if (info.mode === 'paint') {
      const parts = solid(tokens);
      if (parts.length !== 1) return null;
      const k = parts[0];
      if (isSubst(k)) return substType(k, ctx) === true ? useVar(kind, k, ctx) : null;
      if (!isColorLiteral(k)) return null;
      const out = convertColor(kind, k.s, ctx);
      return out === k.s ? null : out;
    }
    const res = walk(tokens, kind, ctx, info.mode === 'colors');
    return res.changed ? res.text : null;
  }

  function splitLayers(tokens) {
    const layers = [[]];
    for (const k of tokens) {
      if (k.t === 'sep' && k.s === ',') layers.push([]);
      else layers[layers.length - 1].push(k);
    }
    return layers;
  }

  // Pulls the color (and gradient) out of a shorthand as longhand declarations, so nothing
  // else the shorthand sets - images, sizes, widths - is ever re-emitted.
  function shorthand(prop, value, ctx) {
    const v = value.trim();
    const out = [];
    if (!v || WIDE.has(v.toLowerCase())) return out;
    const tokens = scan(v);
    const parts = solid(tokens);

    if (COLOR_LISTS.has(prop)) {
      const res = walk(tokens, 'border', ctx, true);
      if (res.changed) out.push({ prop, value: res.text });
      return out;
    }

    if (prop === 'background') {
      const layers = splitLayers(tokens);
      const last = solid(layers[layers.length - 1]);
      const lit = last.find(isColorLiteral);
      if (lit) {
        const c = convertColor('bg', lit.s, ctx);
        if (c !== lit.s) out.push({ prop: 'background-color', value: c });
      } else {
        const subs = last.filter(isSubst).filter((k) => substType(k, ctx) === true);
        if (subs.length) out.push({ prop: 'background-color', value: useVar('bg', subs[subs.length - 1], ctx) });
      }
      if (layers.length === 1) {
        const grad = parts.find((k) => k.t === 'fn' && IMAGE_FNS.has(k.name));
        if (grad) {
          const res = walk([grad], ctx.kind || 'bg', ctx, false);
          if (res.changed) out.push({ prop: 'background-image', value: res.text });
        }
      }
      return out;
    }

    const target = BORDER_LIKE[prop] || (prop === 'text-decoration' ? 'text-decoration-color' : prop === '-webkit-text-stroke' ? '-webkit-text-stroke-color' : null);
    if (!target) return out;
    const kind = BORDER_LIKE[prop] ? 'border' : 'fg';
    const lit = parts.find(isColorLiteral);
    if (lit) {
      const c = convertColor(kind, lit.s, ctx);
      if (c !== lit.s) out.push({ prop: target, value: c });
      return out;
    }
    const subs = parts.filter(isSubst);
    if (!subs.length) return out;
    const typed = subs.filter((k) => (ctx.varType ? ctx.varType(varName(k)) : undefined) === true);
    let pick = typed[typed.length - 1];
    if (!pick && subs.length === 1 && BORDER_LIKE[prop]) {
      // "1px solid var(--x)": by convention the color comes last, after a width or style.
      const k = subs[0];
      const name = varName(k);
      const known = name && ctx.varType ? ctx.varType(name) : undefined;
      if (known === undefined && parts.length > 1 && parts[parts.length - 1] === k && !(name && NOT_A_COLOR_NAME.test(name))) {
        pick = k;
        substType(k, ctx); // a guess: note it, so the answer is revisited once the type is known
      }
    }
    if (pick) {
      out.push({ prop: target, value: useVar(kind, pick, ctx) });
    } else {
      for (const k of subs) {
        const name = varName(k);
        if (name && !NOT_A_COLOR_NAME.test(name)) substType(k, ctx);
      }
    }
    return out;
  }

  // Declarations of a style attribute, with the exact [start, end) each one occupies.
  function parseDeclarations(text) {
    const out = [];
    const len = text.length;
    let start = 0;
    let colon = -1;
    let depth = 0;
    const flush = (end) => {
      if (colon > start) {
        let prop = text.slice(start, colon).trim();
        let value = text.slice(colon + 1, end).trim();
        if (prop && value && /^[-\w\\]+$/.test(prop)) {
          if (!prop.startsWith('--')) prop = prop.toLowerCase();
          const imp = /!\s*important\s*$/i.exec(value);
          if (imp) value = value.slice(0, imp.index).trim();
          out.push({ prop, value, important: !!imp, start, end });
        }
      }
      start = end + 1;
      colon = -1;
    };
    for (let i = 0; i < len; i++) {
      const ch = text[i];
      if (ch === '"' || ch === "'") i = stringEnd(text, i) - 1;
      else if (ch === '\\') i++;
      else if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
      else if (depth === 0 && ch === ':' && colon < 0) colon = i;
      else if (depth === 0 && ch === ';') flush(i);
    }
    flush(len);
    return out;
  }

  // An attribute selector matching elements whose `attr` holds exactly the declaration at
  // [start, end) of `text` - anchored on the surrounding semicolons so "color:" can never
  // match inside "background-color:".
  function attrSelector(attr, text, start, end) {
    const esc = (s) => s.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ').replace(/\r/g, '\\d ').replace(/\f/g, '\\c ');
    const key = text.slice(start, end);
    const first = start === 0;
    const last = end >= text.length;
    if (first && last) return `[${attr}="${esc(key)}"]`;
    if (first) return `[${attr}^="${esc(key)};"]`;
    if (last) return `[${attr}$=";${esc(key)}"]`;
    return `[${attr}*=";${esc(key)};"]`;
  }

  // What a custom property's value is: 'color', 'other', or { alias: '--name' }.
  function classify(value) {
    const v = value.trim();
    if (!v) return 'other';
    const parts = solid(scan(v));
    if (parts.length !== 1) return 'other';
    const k = parts[0];
    if (k.name === 'var') {
      const name = varName(k);
      return name ? { alias: name } : 'other';
    }
    if (isColorLiteral(k)) return 'color';
    const low = v.toLowerCase();
    return low === 'transparent' || low === 'currentcolor' ? 'color' : 'other';
  }

  const shorthandsFor = (longhand) => SHORTHANDS_FOR[longhand] || [];
  const isShorthand = (prop) => prop === 'background' || prop === 'text-decoration' || prop === '-webkit-text-stroke' || prop in BORDER_LIKE || COLOR_LISTS.has(prop);

  D.cssvalue = { PROPS, rewrite, shorthand, variants, parseDeclarations, attrSelector, classify, shorthandsFor, isShorthand, soleUrl, scan };
})();
