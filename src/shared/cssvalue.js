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
  // variables that by their name hold no color anywhere inside either
  const NO_COLOR_INSIDE = /position|angle|direction|degree|opacity|alpha|duration|delay|width|size|thick|radius|weight|height|spacing|gap|font|family|easing|timing|scale|rotate|translate|skew|blur/i;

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
  const isImage = (k) => k.t === 'fn' && (k.name === 'url' || IMAGE_FNS.has(k.name));

  // "Space toggles": var(--on, A) var(--off, B), where one of the two variables is empty and the
  // other invalid, so exactly one fallback survives. It is what lightningcss writes for
  // light-dark(). When every fallback is a single color the whole thing is a color; this
  // returns those tokens with where each color sits, or null.
  function toggleColors(tokens) {
    const parts = solid(tokens);
    if (parts.length < 2) return null;
    const found = [];
    for (const k of parts) {
      if (k.name !== 'var') return null;
      const comma = k.s.indexOf(',');
      if (comma < 0) return null;
      const fallback = k.s.slice(comma + 1, -1);
      const inner = solid(scan(fallback));
      if (inner.length !== 1 || !(isColorLiteral(inner[0]) || /^(?:transparent|currentcolor)$/i.test(inner[0].s))) return null;
      found.push({ k, head: k.s.slice(0, comma + 1), pad: /^\s*/.exec(fallback)[0], color: inner[0].s });
    }
    return found;
  }

  // A relative url() means different things in different stylesheets, and one held in a custom
  // property is resolved where the property is *used*: read through var() from a stylesheet of
  // ours it would point somewhere else than it does for the page. So values that may contain
  // one are never copied and never read from our sheets.
  const ABSOLUTE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;
  function hasRelativeUrl(value) {
    if (!/url\(|image-set\(/i.test(value)) return false;
    for (const m of value.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']*))/gi)) {
      const u = (m[1] ?? m[2] ?? m[3] ?? '').trim();
      if (u && !ABSOLUTE.test(u)) return true;
    }
    if (/image-set\(/i.test(value)) {
      // bare strings in image-set() are urls too
      for (const m of value.matchAll(/(?:image-set\(|,)\s*(?:"([^"]*)"|'([^']*)')/gi)) {
        const u = (m[1] ?? m[2]).trim();
        if (u && !ABSOLUTE.test(u)) return true;
      }
    }
    return false;
  }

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
  const hasCopy = (name, ctx) => ctx.copies !== false && SAFE_NAME.test(name) && !(ctx.noCopies && ctx.noCopies.has(name));

  // A substitution token (var(), env(), ...) in a place where it stands for one color.
  function useVar(kind, k, ctx) {
    const name = varName(k);
    const live = color.cssExpr(kind, k.s);
    if (ctx.touched) ctx.touched.n++;
    return name && hasCopy(name, ctx) ? `var(${copyName(kind, name)}, ${live})` : live;
  }

  // `s` is one complete <color>. Returns its replacement, or `s` itself when nothing should change.
  // What the engine knows about every definition of a variable it has seen (see engine.varShape).
  const shapeFor = (k, ctx) => {
    const name = varName(k);
    return name && ctx.varShape ? ctx.varShape(name) : undefined;
  };
  // One thing at a time wherever it is defined, and every definition seen.
  const isSingle = (shape) => !!shape && !shape.compound && !shape.open;
  // A variable standing where an image goes, read through our converted copy of it; what it
  // names as fallback is converted on the spot. null when that cannot be done safely (see
  // hasRelativeUrl): the variable has to be one whose every definition has been seen - or one
  // that has none at all and says itself what to use instead.
  function imageVar(kind, k, ctx, depth = 0) {
    const name = varName(k);
    // (whether or not it can be read from here: the caller may want to know that whatever this
    // rule selects has a picture behind it that no stylesheet names)
    if (name && ctx.onImageVar) ctx.onImageVar(name);
    if (!name || !hasCopy(name, ctx) || hasRelativeUrl(k.s)) return null;
    const shape = shapeFor(k, ctx);
    const comma = k.s.indexOf(',');
    if (shape ? !isSingle(shape) || shape.relurl : !(comma > 0 && ctx.varShape)) return null;
    let own = k.s;
    if (comma > 0) {
      const fallback = depth < 4 ? imageValue(kind, scan(k.s.slice(comma + 1, -1)), ctx, depth + 1) : false;
      if (fallback === false) return null;
      if (fallback !== null) own = `${k.s.slice(0, comma + 1)} ${fallback.trim()})`;
    }
    if (ctx.onLoose) ctx.onLoose(name);
    if (ctx.touched) ctx.touched.n++;
    return `var(${copyName(kind, name, 'i')}, ${own})`;
  }
  // Converts a value made of images (gradients, urls, variables holding either). Returns the new
  // text, null when nothing changes, or false when the value must not be repeated in a
  // stylesheet of ours at all.
  function imageValue(kind, tokens, ctx, depth = 0) {
    let swapped = false;
    for (let i = 0; i < tokens.length; i++) {
      const k = tokens[i];
      if (!isSubst(k)) continue;
      const name = varName(k);
      if (name && ctx.varType && ctx.varType(name) === true) continue; // a color: no image either way
      const s = imageVar(kind, k, ctx, depth);
      if (s === null) return false;
      tokens[i] = { t: 'raw', s };
      swapped = true;
    }
    const res = walk(tokens, kind, ctx, false);
    return res.changed || swapped ? res.text : null;
  }
  // A variable that holds a stretch of a longer value - gradient stops, a whole border, a
  // whole background - with colors somewhere inside. Its converted copy (--dimsum-<k>s-name)
  // is only made on request: `ctx.want` is told where one is read. `guard.unsafe` is set when
  // the variable must not be read from a stylesheet of ours at all (see hasRelativeUrl).
  function seqVar(kind, k, ctx, depth, guard) {
    const name = varName(k);
    if (!name || !SAFE_NAME.test(name) || name.startsWith('--dimsum-')) return k.s;
    const comma = k.s.indexOf(',');
    // the variable as it is, with what it falls back on converted in place
    const own = () => {
      if (comma < 0 || depth > 4) return k.s;
      const text = k.s.slice(comma + 1, -1);
      const fallback = walk(scan(text), kind, ctx, false, true, depth + 1, guard);
      return fallback.changed ? `${k.s.slice(0, comma + 1)}${/^\s*/.exec(text)[0]}${fallback.text.trim()})` : k.s;
    };
    if (NO_COLOR_INSIDE.test(name)) return own();
    const shape = shapeFor(k, ctx);
    // (asked for by callers whose output is a whole value: there the variable has to be one
    // whose every definition has been seen, or one that names its own fallback)
    if (guard && (shape ? shape.relurl || shape.open : comma < 0)) {
      guard.unsafe = true;
      return k.s;
    }
    // no copy to read: it holds no color itself (a toggle, a length...), or copies are off
    if (ctx.copies === false || depth > 4 || (shape && shape.plain)) return own();
    if (ctx.noCopies && ctx.noCopies.has(name)) {
      // a registered property that does not inherit: its copy must not inherit either
      if (!ctx.isolate) return own();
      ctx.isolate(name);
    }
    if (ctx.want) ctx.want(name, 's');
    if (ctx.touched) ctx.touched.n++;
    return `var(${copyName(kind, name, 's')}, ${own()})`;
  }
  // The same for a variable that is a whole value by itself (border: var(--hairline)).
  // null when it cannot be read safely.
  function wholeVar(kind, k, ctx) {
    const guard = { unsafe: false };
    const out = seqVar(kind, k, ctx, 0, guard);
    return guard.unsafe || out === k.s ? null : out;
  }
  function convertColor(kind, s, ctx) {
    const key = `${ctx.theme.key}|${kind}|${ctx.copies === false ? 'x' : ctx.noCopies ? ctx.noCopies.size : 0}|${s}`;
    const hit = memo.get(key);
    if (hit !== undefined) {
      if (hit !== s && ctx.touched) ctx.touched.n++;
      return hit;
    }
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
      } else if (parts.length > 1 && toggleColors(parts)) {
        // each side converted where it stands
        const sides = toggleColors(parts);
        out = '';
        let at = 0;
        for (const side of sides) {
          const start = s.indexOf(side.k.s, at);
          out += `${s.slice(at, start)}${side.head}${side.pad}${convertColor(kind, side.color, ctx)})`;
          at = start + side.k.s.length;
        }
        out += s.slice(at);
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
    if (out !== s && ctx.touched) ctx.touched.n++; // ctx.touched: how many colors a call actually changed
    return out;
  }

  const KINDS = ['bg', 'fg', 'border'];
  const HSL_PARTS = /^[+-]?[\d.]+(?:deg|turn|rad|grad)?(?:\s*,\s*|\s+)[\d.]+%(?:\s*,\s*|\s+)[\d.]+%$/i;
  const RGB_PARTS = /^(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})$/;

  // The converted copies to declare wherever `name: value` is declared.
  //
  // A copy must never outlive the value it was made from: an element that redefines --x in a
  // way we cannot convert must not go on reading an inherited copy of the old --x. So every
  // declaration of --x speaks for every kind of copy --x has anywhere (ctx.families remembers
  // which: 'p' plain, 'h' hsl components, 'r' rgb components) - a converted value where it
  // can, `initial` where it cannot, which sends uses back to the live conversion.
  const WRAP = { p: '', h: 'h', r: 'r', i: 'i', s: 's' };
  function variants(name, value, ctx) {
    if (!SAFE_NAME.test(name) || name.startsWith('--dimsum-')) return [];
    const v = value.trim();
    const low = v.toLowerCase();
    const families = ctx.families || null;
    const known = families ? families.get(name) : null;
    const out = [];
    const made = new Set();
    const emit = (family, valueFor) => {
      made.add(family);
      for (const kind of KINDS) out.push({ prop: copyName(kind, name, WRAP[family]), value: valueFor(kind) });
    };

    if (WIDE.has(low)) {
      emit('p', () => low);
      if (known) for (const f of known) if (f !== 'p') emit(f, () => low);
    } else {
      const cls = classify(v);
      if (cls === 'color') {
        emit('p', (kind) => convertColor(kind, v, ctx));
      } else if (cls !== 'other') {
        // --a: var(--b): chain to whatever copies b has
        const k = solid(scan(v))[0];
        const target = cls.alias;
        const theirs = families ? families.get(target) : null;
        const componentsOnly = theirs && !theirs.has('p');
        if (!componentsOnly && substType(k, ctx) !== false) emit('p', (kind) => useVar(kind, k, ctx));
        if (theirs && SAFE_NAME.test(target)) {
          for (const f of theirs) {
            if (f === 'p' || f === 's') continue; // ('s' is made on request, further down)
            if (f === 'i') {
              emit('i', (kind) => `var(${copyName(kind, target, 'i')})`);
              continue;
            }
            const fn = f === 'h' ? 'hsl' : 'rgb';
            emit(f, (kind) => `var(${copyName(kind, target, f)}, ${color.cssExpr(kind, `${fn}(var(${target}))`)})`);
          }
        }
      } else {
        // bare components, for hsl(var(--x)) / rgb(var(--x))
        let rgba = null;
        let family = null;
        if (HSL_PARTS.test(v)) [family, rgba] = ['h', color.parse(`hsl(${v})`)];
        else {
          const m = RGB_PARTS.exec(v);
          if (m && m.slice(1).every((x) => Number(x) <= 255)) [family, rgba] = ['r', color.parse(`rgb(${v})`)];
        }
        if (rgba) emit(family, (kind) => color.format(color.transform(kind, rgba, ctx.theme)));
        else if (v.includes('(') && shapeOf(v) === 'image' && !hasRelativeUrl(v)) {
          // gradients: a converted copy per use (only if converting changes anything)
          const tokens = scan(v);
          const per = {};
          let any = false;
          for (const kind of KINDS) {
            const res = walk(tokens, kind, ctx, false);
            per[kind] = res.text;
            any ||= res.changed;
          }
          if (any) emit('i', (kind) => per[kind]);
        }
      }
    }

    // A converted copy of the whole value as a stretch of something longer, where one was asked
    // for (see seqVar). Kinds for which converting changes nothing say so with `initial`.
    const asked = ctx.wanted ? ctx.wanted.get(name) : null;
    if (asked && asked.has('s') && !made.has('s') && !WIDE.has(low) && v && !hasRelativeUrl(v)) {
      const tokens = scan(v);
      const per = {};
      let any = false;
      let unsafe = false;
      for (const kind of KINDS) {
        const guard = { unsafe: false };
        const res = walk(tokens, kind, ctx, false, true, 0, guard);
        unsafe ||= guard.unsafe;
        per[kind] = res.changed ? res.text : 'initial';
        any ||= res.changed;
      }
      if (any && !unsafe) emit('s', (kind) => per[kind]);
    }

    if (families) {
      let set = known;
      for (const f of made) {
        if (set && set.has(f)) continue;
        if (!set) families.set(name, (set = new Set()));
        set.add(f);
        if (ctx.onFamily) ctx.onFamily(name, f);
      }
      if (set) for (const f of set) if (!made.has(f)) for (const kind of KINDS) out.push({ prop: copyName(kind, name, WRAP[f]), value: 'initial' });
    }
    return out;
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
  // `all`: every variable is a color. `stretch`: a variable that is not a plain color may be
  // holding a stretch of this value with colors inside (true inside gradients, and for values
  // that are such stretches themselves).
  function walk(tokens, kind, ctx, all, stretch = false, depth = 0, guard = null) {
    let changed = false;
    let out = '';
    for (const k of tokens) {
      let s = k.s;
      if (isColorLiteral(k)) {
        s = convertColor(kind, k.s, ctx);
      } else if (k.t === 'fn') {
        if (IMAGE_FNS.has(k.name)) {
          const open = k.s.indexOf('(');
          const inner = walk(scan(k.s.slice(open + 1, -1)), kind, ctx, false, true, depth, null); // (no url can hide inside a gradient)
          if (inner.changed) s = `${k.s.slice(0, open + 1)}${inner.text})`;
        } else if (k.name === 'url') {
          s = absoluteUrl(k, ctx);
          out += s;
          continue; // an absolutized url alone is not a reason to emit anything
        } else if (isSubst(k)) {
          if (all || substType(k, ctx) === true) s = useVar(kind, k, ctx);
          else if (stretch) s = seqVar(kind, k, ctx, depth, guard);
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
    // (false: a variable stands where an image goes and cannot be read safely from a stylesheet
    // of ours - the declaration must not be repeated there at all, see hasRelativeUrl)
    if (info.mode === 'image') return imageValue(kind, tokens, ctx);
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

  // Every url(...) in a piece of CSS text, made absolute (fragment and data: urls left alone).
  const URL_TOKEN = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)"'\s][^)]*?))\s*\)/gi;
  function absolutizeUrls(text, baseURL) {
    if (!baseURL || !text.includes('url(')) return text;
    return text.replace(URL_TOKEN, (whole, dq, sq, bare) => {
      const u = (dq ?? sq ?? bare ?? '').replace(/\\(.)/g, '$1').trim();
      if (!u || u[0] === '#' || /^data:/i.test(u)) return whole;
      try {
        return `url("${new URL(u, baseURL).href.replace(/["\\]/g, '\\$&')}")`;
      } catch {
        return whole;
      }
    });
  }

  // A value that needs no conversion, ready to be repeated in one of our stylesheets (which
  // do not share the original stylesheet's base url).
  const verbatim = (value, ctx) => absolutizeUrls(value.trim(), ctx.baseURL);

  // The color (and images) a shorthand sets, as longhand declarations - converted where
  // needed, repeated as they are otherwise - so that nothing else the shorthand sets (sizes,
  // positions, widths) is ever re-emitted. Says nothing about a part it cannot be sure of.
  function shorthand(prop, value, ctx) {
    const v = value.trim();
    const out = [];
    if (!v || WIDE.has(v.toLowerCase())) return out;
    const tokens = scan(v);
    const parts = solid(tokens);

    if (COLOR_LISTS.has(prop)) {
      out.push({ prop, value: walk(tokens, 'border', ctx, true).text });
      return out;
    }

    // The whole value is one variable that holds everything at once (a whole background, a
    // whole border): repeat the shorthand through the variable's converted copy, or not at all.
    if (parts.length === 1 && isSubst(parts[0]) && (prop === 'background' || BORDER_LIKE[prop])) {
      const shape = shapeFor(parts[0], ctx);
      if (shape && shape.compound) {
        const whole = wholeVar(prop === 'background' ? ctx.kind || 'bg' : 'border', parts[0], ctx);
        if (whole) out.push({ prop, value: whole });
        return out;
      }
    }

    if (prop === 'background') {
      const layers = splitLayers(tokens);
      const last = solid(layers[layers.length - 1]);
      const lit = last.find(isColorLiteral);
      const looked = new Map(); // each variable is looked up (and counted) once
      const isColor = (k) => {
        if (!looked.has(k)) looked.set(k, substType(k, ctx) === true);
        return looked.get(k);
      };
      // A variable that is a color in some places and an image, `none` or the like in others
      // (--background is a popular name) - but only ever one thing at a time. Then the
      // shorthand still splits cleanly: where the variable is not a color our color is invalid
      // and falls back to transparent, which is what the shorthand made it; the same goes for
      // the image the other way round.
      // (A variable nobody defines but that names its own fallback counts too: the fallback
      // is then all there is.)
      const loose = (k) => {
        if (isColor(k)) return false;
        const shape = shapeFor(k, ctx);
        return shape ? isSingle(shape) : !!ctx.varShape && varName(k) !== undefined && k.s.includes(',');
      };
      if (lit) {
        out.push({ prop: 'background-color', value: convertColor('bg', lit.s, ctx) });
      } else {
        const subs = last.filter(isSubst);
        const colors = subs.filter(isColor);
        if (colors.length) out.push({ prop: 'background-color', value: useVar('bg', colors[colors.length - 1], ctx) });
        else if (!subs.length) out.push({ prop: 'background-color', value: 'transparent' }); // none given: the initial value
        else if (subs.length === 1 && loose(subs[0])) {
          if (ctx.onLoose) ctx.onLoose(varName(subs[0]));
          out.push({ prop: 'background-color', value: useVar('bg', subs[0], ctx) });
        }
      }
      // the image of every layer, unless a variable of unknown content might be holding one
      const images = [];
      for (const layer of layers) {
        const items = solid(layer);
        const image = items.find(isImage);
        const open = items.filter((k) => isSubst(k) && !isColor(k));
        if (open.length) {
          // one such variable, alone in its layer: it is the image if there is none spelled
          // out, and something harmless (a position, a size) if there is
          if (layers.length > 1 || open.length > 1 || !loose(open[0])) return out;
          if (!image) {
            const held = imageVar(ctx.kind || 'bg', open[0], ctx);
            if (held === null) return out;
            images.push(held);
            continue;
          }
        }
        images.push(!image ? 'none' : image.name === 'url' ? absoluteUrl(image, ctx) : walk([image], ctx.kind || 'bg', ctx, false).text);
      }
      out.push({ prop: 'background-image', value: images.join(', ') });
      return out;
    }

    const target = BORDER_LIKE[prop] || (prop === 'text-decoration' ? 'text-decoration-color' : prop === '-webkit-text-stroke' ? '-webkit-text-stroke-color' : null);
    if (!target) return out;
    const kind = BORDER_LIKE[prop] ? 'border' : 'fg';
    const lit = parts.find(isColorLiteral);
    if (lit) {
      out.push({ prop: target, value: convertColor(kind, lit.s, ctx) });
      return out;
    }
    const subs = parts.filter(isSubst);
    const typeOf = (k) => {
      const name = varName(k);
      if (name && NOT_A_COLOR_NAME.test(name)) return false;
      const t = name && ctx.varType ? ctx.varType(name) : undefined;
      if (t === false) {
        // a color in some places, one other thing in others: where it is not a color the
        // shorthand is invalid anyway
        const shape = shapeFor(k, ctx);
        if (isSingle(shape) && shape.color) return true;
      }
      return t;
    };
    if (subs.every((k) => typeOf(k) === false)) {
      // no color anywhere (none given, or only variables known to hold something else)
      out.push({ prop: target, value: 'currentcolor' });
      return out;
    }
    const typed = subs.filter((k) => typeOf(k) === true);
    let pick = typed[typed.length - 1];
    if (!pick && subs.length === 1 && BORDER_LIKE[prop]) {
      // "1px solid var(--x)": by convention the color comes last, after a width or style.
      const k = subs[0];
      if (typeOf(k) === undefined && parts.length > 1 && parts[parts.length - 1] === k) {
        pick = k;
        substType(k, ctx); // a guess: note it, so the answer is revisited once the type is known
      }
    }
    if (pick) out.push({ prop: target, value: useVar(kind, pick, ctx) });
    else for (const k of subs) if (typeOf(k) === undefined) substType(k, ctx);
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
    const esc = (s) => s.replace(/["\\]/g, '\\$&').replace(/[\x00-\x1f\x7f]/g, (ch) => `\\${ch.charCodeAt(0).toString(16)} `);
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
    const tokens = scan(v);
    const parts = solid(tokens);
    if (parts.length !== 1) return parts.length > 1 && v.includes('var(') && toggleColors(tokens) ? 'color' : 'other';
    const k = parts[0];
    if (k.name === 'var') {
      const name = varName(k);
      return name ? { alias: name } : 'other';
    }
    if (isColorLiteral(k)) return 'color';
    const low = v.toLowerCase();
    return low === 'transparent' || low === 'currentcolor' ? 'color' : 'other';
  }

  // The same question in more detail, for variables used where a color is only one of the
  // things that could stand there (background: var(--x)):
  //   'color' | 'image' (one image, or one per layer) | 'compound' (several things at once, a
  //   color or an image among them: a whole background, a whole border) | { alias }
  //   | 'single' (anything else: none, 4px, a position - nothing a split shorthand could lose)
  function shapeOf(value) {
    const cls = classify(value);
    if (cls !== 'other') return cls;
    const tokens = scan(value.trim());
    const parts = solid(tokens);
    if (parts.length <= 1) return parts.length && isImage(parts[0]) ? 'image' : 'single';
    const layers = splitLayers(tokens).map(solid);
    if (layers.length > 1 && layers.every((l) => l.length === 1 && (isImage(l[0]) || l[0].s.toLowerCase() === 'none'))) return 'image';
    const precious = (k) => isColorLiteral(k) || isImage(k) || isSubst(k) || (k.t === 'ident' && /^(?:transparent|currentcolor)$/i.test(k.s));
    return parts.some(precious) ? 'compound' : 'single';
  }

  // Blend modes that darken: a white-background picture "multiplied" onto a light tile melts
  // into it - and onto a dark tile (what the tile is once converted) turns black. Returns the
  // value with those modes switched to normal, or null when there is nothing to change.
  const DARKENING = /^(?:multiply|darken|color-burn)$/i;
  function blend(prop, value) {
    if (prop !== 'mix-blend-mode' && prop !== 'background-blend-mode') return null;
    const modes = value.split(',').map((m) => m.trim());
    if (!modes.some((m) => DARKENING.test(m))) return null;
    return modes.map((m) => (DARKENING.test(m) ? 'normal' : m)).join(', ');
  }

  // Takes the @import statements off a stylesheet's text (a stylesheet built from text cannot
  // have any) and says what they were: { body, imports: [{ href, media, layer, supports }] }.
  // The address may be quoted or not, inside url() or not - and may well have a semicolon in
  // it (fonts.googleapis.com/css2?family=X:ital,wght@0,400;1,700), which is why it has to be
  // read properly rather than up to the first semicolon.
  const IMPORT_STMT = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']*))\s*\)|"([^"]*)"|'([^']*)')([^;]*);/gi;
  function takeImports(text, baseURL) {
    const imports = [];
    const body = text.replace(IMPORT_STMT, (_all, a, b, c, d, e, tail) => {
      // @import url(x) layer(name) supports(cond) media-query;
      let cond = tail.trim();
      let layer = null;
      let supports = '';
      cond = cond.replace(/\bsupports\(((?:[^()]|\([^()]*\))*)\)/i, (_m, inner) => ((supports = inner), ''));
      cond = cond.replace(/\blayer\b(?:\(\s*([^)]*?)\s*\))?/i, (_m, name) => ((layer = name || ''), ''));
      try {
        imports.push({ href: new URL(a ?? b ?? c ?? d ?? e, baseURL).href, media: cond.trim(), layer, supports });
      } catch {
        /* bad url */
      }
      return '';
    });
    return { body, imports };
  }

  const shorthandsFor = (longhand) => SHORTHANDS_FOR[longhand] || [];
  const isShorthand = (prop) => prop === 'background' || prop === 'text-decoration' || prop === '-webkit-text-stroke' || prop in BORDER_LIKE || COLOR_LISTS.has(prop);

  D.cssvalue = { PROPS, rewrite, shorthand, variants, verbatim, absolutizeUrls, parseDeclarations, attrSelector, classify, shapeOf, hasRelativeUrl, takeImports, blend, shorthandsFor, isShorthand, soleUrl, scan };
})();
