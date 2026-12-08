// The engine. For every stylesheet the page has, it builds one override stylesheet holding
// the same selectors (inside the same @media / @layer / nesting context) with only the
// converted color declarations, and adopts it after the page's own sheets. Because every
// override sits right behind its original with identical selector, importance and context,
// whichever rule the page's cascade picked, its converted twin wins - nothing else changes.
// The page's stylesheets themselves are never modified.
(() => {
  const D = (globalThis.Dimsum ||= {});
  const { cssvalue, scopes } = D;
  const { PROPS } = cssvalue;

  const INTERESTING = /color|background|border|outline|shadow|fill|stroke|column-rule|text-decoration|blend-mode|--/i;
  const PRINT_ONLY = /^\s*(only\s+)?print\s*$/i;
  // Always-on rules.
  //  - Text nobody gave a color would come out in the dark scheme's pure white; it gets the
  //    theme's text color instead (zero specificity: anything the page says still wins).
  //  - Svg icons that say nothing about color come out in svg's default black: they get the
  //    text color too, unless the svg has explicitly painted parts of its own (then it is a
  //    picture, and its black marks are meant to be black).
  const baseCss = (t) => {
    const ink = D.color.format(D.color.transform('fg', [0, 0, 0, 1], t));
    let registrations = '';
    for (const name of isolated) for (const letter of 'bfe') registrations += `@property --dimsum-${letter}s-${name.slice(2)}{syntax:"*";inherits:false}`;
    const defaults =
      `:where(html){color:${ink}}` +
      `:where(svg:not([fill]):not(:has([fill]:not([fill="none" i]):not([fill="currentColor" i]):not([fill="transparent" i]),[style*="fill"])))` +
      `{fill:${ink}}`;
    // Zero specificity only makes these the weakest rules among those outside any cascade
    // layer - and anything outside a layer beats everything inside one. On a page that uses
    // layers they join its lowest one, where every rule of the page still outranks them.
    return registrations + `:root{color-scheme:dark !important;${D.color.formulas(t)}}` + (lowLayer ? `@layer ${lowLayer}{${defaults}}` : defaults);
  };
  let lowLayer = null; // the first layer the page names
  const TWIN = '--dimsum-sh-';

  let active = false;
  let theme = null;
  let base = null;
  let timer = 0;
  let queued = false;
  let pendingCopies = 0;
  let spent = 0; // ms of main-thread time used building overrides, for diagnostics
  let reads = 0; // how many times a rule's text was asked of the browser, likewise
  let written = 0; // ...and how many times a rule's twin was worked out (not found in the cache)
  const keyOf = new WeakMap(); // rule -> its key in the rule cache (see genRule)
  const registered = new Set(); // properties just found to be registered as not inheriting
  let runs = 0;
  const builds = []; // recent sheet builds, for diagnostics
  let ruleCache = new Map(); // rule text -> { t: override text, defs: custom properties it declares }
  const entries = new Map(); // source sheet -> { sig, override, unknown, waiting }
  const scopeSources = new Map(); // scope -> source sheets, in cascade order
  const textSheets = new Map(); // override text -> shared sheet
  const copies = new Map(); // href -> { sheet, imports } | { state }
  const registry = new Map(); // custom property -> what its values look like
  const classMemo = new Map();
  const probed = new Set();
  const noCopies = new Set(); // custom properties that must not be read through converted copies
  const families = new Map(); // custom property -> the kinds of converted copies it has somewhere
  const declared = new Set(); // custom properties some processed rule declares
  const blind = new Set(); // hrefs of stylesheets we can only know through a fetched copy
  const grew = new Set(); // already-declared properties that gained a kind of copy: their earlier output is stale
  const looseNames = new Set(); // variables some rule's output depends on the shape of (see cssvalue)
  const reshaped = new Set(); // ...of which something new has been learned since: those rules are stale
  // Where a stylesheet lives, compared with the page: relative urls held in variables mean the
  // same from a stylesheet of ours (2: all of them, 1: those from the root, 0: none) - see
  // cssvalue.urlLevel. And a short name for each folder that needs copies resolved for it.
  const folderOf = (url) => {
    try {
      return new URL('.', url).href;
    } catch {
      return '';
    }
  };
  function urlSafetyOf(base) {
    const there = folderOf(base);
    const here = folderOf(document.baseURI);
    const page = folderOf(location.href);
    if (!there || !here) return 0;
    if (there === here && here === page) return 2;
    try {
      const o = new URL(there).origin;
      return o === new URL(here).origin && o === location.origin ? 1 : 0;
    } catch {
      return 0;
    }
  }
  const folderTags = new Map(); // folder url -> tag
  const bases = new Map(); // tag -> folder url
  function tagFor(base) {
    const folder = folderOf(base);
    let tag = folderTags.get(folder);
    if (!tag) {
      tag = `u${folderTags.size + 1}`;
      folderTags.set(folder, tag);
      bases.set(tag, folder);
    }
    return tag;
  }
  const aliasedBy = new Map(); // custom property -> the properties whose value mentions it
  const onLoose = (name) => void looseNames.add(name);
  const wanted = new Map(); // custom property -> kinds of copy that are only made on request, and were requested
  const isolated = new Set(); // registered, non-inheriting properties whose copies had to be registered alike
  // A use site asks for a copy that is only made on request: the rules that declare the
  // property (if any were written already) have to be written again.
  function want(name, family) {
    let set = wanted.get(name);
    if (!set) wanted.set(name, (set = new Set()));
    if (set.has(family)) return;
    set.add(family);
    looseNames.add(name); // the use site trusted what is known about it
    if (declared.has(name)) {
      grew.add(name);
      scheduleAll();
    }
  }
  // A registered property that does not inherit: a copy of it that did would leak into
  // descendants. Our copies of it are registered the same way.
  function isolate(name) {
    if (isolated.has(name)) return;
    isolated.add(name);
    if (base && theme) base.replaceSync(baseCss(theme));
  }
  let copiesOff = false; // some stylesheet could not be seen at all: copies might be stale, use none
  const onFamily = (name) => {
    if (declared.has(name)) grew.add(name);
  };
  // Marks a sheet's override as out of date; `why` is kept for the diagnostics in builds().
  function redo(e, why) {
    e.sig = null;
    e.why = why;
  }
  function invalidateAll() {
    ruleCache = new Map();
    for (const e of entries.values()) redo(e, 'everything');
  }
  const dirty = new Set();
  const settleListeners = [];

  // ---- what custom properties hold -------------------------------------------------------

  function noteDef(name, value) {
    let info = classMemo.get(value);
    if (info === undefined) {
      info = { shape: cssvalue.shapeOf(value), relurl: value.includes('(') ? cssvalue.urlLevel(value) : 0, refs: null, hard: false, leans: null, fallback: null };
      // --a: var(--b, something): where --b does not exist, --a holds the something
      if (typeof info.shape === 'object') {
        const v = cssvalue.uncomment(value).trim();
        const comma = v.indexOf(',');
        if (comma > 0) info.fallback = v.slice(comma + 1, v.lastIndexOf(')'));
      }
      if (info.shape === 'compound') {
        // which part is the color cannot be told without knowing a variable - for good where
        // it is not plain variables that stand in the way, otherwise until those are known
        // (`leans`, see varShape)
        if (!cssvalue.isClean(value)) {
          info.leans = cssvalue.leansOn(value);
          info.hard = !info.leans;
        }
        if (value.includes('var(')) info.refs = [...new Set([...value.matchAll(/var\(\s*(--[^\s,)]+)/g)].map((m) => m[1]))];
      }
      if (classMemo.size > 20000) classMemo.clear();
      classMemo.set(value, info);
    }
    let r = registry.get(name);
    let news = false; // learned something about what this variable holds
    if (!r) {
      registry.set(name, (r = { color: false, other: false, image: false, compound: false, hard: false, leans: null, relurl: 0, aliases: null, refs: null }));
      news = true;
    }
    const mention = (other) => {
      let up = aliasedBy.get(other);
      if (!up) aliasedBy.set(other, (up = new Set()));
      up.add(name);
      news = true;
    };
    const shape = info.shape;
    if (shape === 'color') {
      if (!r.color) news = r.color = true;
    } else if (typeof shape === 'object') {
      if (!r.aliases || !r.aliases.has(shape.alias)) {
        (r.aliases ||= new Set()).add(shape.alias);
        mention(shape.alias);
      }
    } else {
      if (!r.other) news = r.other = true;
      if (shape === 'image' && !r.image) news = r.image = true;
      if (shape === 'compound') {
        if (!r.compound) news = r.compound = true;
        if (info.hard && !r.hard) news = r.hard = true;
        if (info.leans) for (const n of info.leans) if (!r.leans || !r.leans.has(n)) news = !!(r.leans ||= new Set()).add(n);
      }
    }
    if (info.relurl > r.relurl) {
      r.relurl = info.relurl;
      news = true;
    }
    // everything else the value mentions: what those hold may be part of what this one holds
    if (info.refs) {
      for (const ref of info.refs) {
        if (r.refs && r.refs.has(ref)) continue;
        (r.refs ||= new Set()).add(ref);
        mention(ref);
      }
    }
    // rules already written on the strength of what this variable used to look like
    if (news && looseNames.size && reachesLoose(name, 0)) {
      reshaped.add(name);
      scheduleAll();
    }
    // (what it falls back on is one more thing it can hold - looked at like any definition)
    if (info.fallback !== null) noteDef(name, info.fallback);
  }
  // Is `name`, or anything defined in terms of it, one of the variables a shorthand was split around?
  function reachesLoose(name, depth) {
    if (looseNames.has(name)) return true;
    const up = depth < 6 && aliasedBy.get(name);
    if (up) for (const n of up) if (reachesLoose(n, depth + 1)) return true;
    return false;
  }

  // true: holds colors. false: holds something else (or both - not worth the risk). undefined: never seen.
  function varType(name, depth = 0) {
    const r = registry.get(name);
    if (!r) return undefined;
    if (r.color) return !r.other;
    if (r.aliases && depth < 6) {
      let any = false;
      for (const a of r.aliases) {
        const t = varType(a, depth + 1);
        if (t === false) return false;
        if (t === true) any = true;
      }
      if (any) return !r.other;
    }
    return r.other ? false : undefined;
  }

  // The finer picture, over every definition seen (and everything those lead to):
  //   color / image: some definition is one;  compound: some definition is several things at once;
  //   hard: ...and cannot be taken apart without knowing what another variable holds;
  //   relurl: some definition has a relative url() in it;  open: it leads to a variable never seen;
  //   plain: none of that - only ever a single thing that is no color and no image.
  // undefined: never seen at all.
  function varShape(name, depth = 0) {
    const r = registry.get(name);
    if (!r) return undefined;
    const out = { color: r.color, image: r.image, compound: r.compound, hard: r.hard, relurl: r.relurl, open: false, plain: false };
    // (a compound that leans on variables can be taken apart once each of them is known to
    // hold a color and nothing else, or only things no shorthand could lose)
    if (!out.hard && r.leans) {
      for (const n of r.leans) {
        if (varType(n) === true) continue;
        const s = depth < 6 ? varShape(n, depth + 1) : undefined;
        if (!s || !s.plain) out.hard = true;
      }
    }
    // a relative url, or something never seen, may hide in anything the value mentions
    if (r.refs) {
      for (const ref of r.refs) {
        const s = depth < 6 ? varShape(ref, depth + 1) : undefined;
        if (!s) continue; // (mentioned but defined nowhere: then it is its own fallback, or nothing)
        out.relurl ||= s.relurl;
        out.open ||= s.open;
      }
    }
    if (r.aliases) {
      for (const a of r.aliases) {
        const s = depth < 6 ? varShape(a, depth + 1) : undefined;
        if (!s) {
          // Defined nowhere: then it is invalid, and what it stands in for with it - it adds
          // nothing to what this variable can hold. (An override knob nobody turns is the
          // commonest thing there is: --bg: var(--card-bg), or with a default,
          // --bg: var(--card-bg, #fff) - and the default has been noted as a definition of
          // its own.) Should it be defined later, the rules leaning on it are written again.
          // Only where a stylesheet could not be seen at all may it be hiding anything.
          if (copiesOff) out.open = true;
          continue;
        }
        out.color ||= s.color;
        out.image ||= s.image;
        out.compound ||= s.compound;
        out.hard ||= s.hard;
        out.relurl ||= s.relurl;
        out.open ||= s.open;
      }
    }
    // only ever one thing, and never a color or an image: a length, a position, a keyword
    out.plain = !out.color && !out.image && !out.compound && !out.open;
    return out;
  }

  // ---- generating override text -----------------------------------------------------------

  const prio = (style, name) => (style.getPropertyPriority(name) ? ' !important' : '');

  // Icon sets paint an icon by masking a block of background-color with the icon's shape,
  // often with the shape (mask-image) in one rule and the color plus mask geometry in another.
  // A gradient mask is something else: a fade on a panel.
  function isIconMask(style) {
    const image = style.getPropertyValue('mask-image') || style.getPropertyValue('-webkit-mask-image');
    if (image) return image.includes('url(');
    return !!(style.getPropertyValue('mask-size') || style.getPropertyValue('mask-position') || style.getPropertyValue('mask-repeat') || style.getPropertyValue('-webkit-mask-size'));
  }

  function genStyle(style, ctx) {
    let out = '';
    let fromShorthands = ''; // goes first, so longhands the rule set explicitly still win
    let handled = null;
    let clip;
    let masked;
    for (let i = 0, n = style.length; i < n; i++) {
      const name = style[i];
      if (name.charCodeAt(0) === 45 && name.charCodeAt(1) === 45) {
        if (name.startsWith(TWIN)) continue;
        const value = style.getPropertyValue(name);
        noteDef(name, value);
        // publish converted copies next to every color a custom property is given
        for (const d of cssvalue.variants(name, value, ctx)) out += `${d.prop}:${d.value}${prio(style, name)};`;
        declared.add(name);
        ctx.bag.defs.add(name);
        continue;
      }
      if (name === 'color-scheme') {
        if (!/^(only\s+)?dark$/i.test(style.getPropertyValue(name).trim())) out += `color-scheme:dark${prio(style, name)};`;
        continue;
      }
      if (name === 'mix-blend-mode' || name === 'background-blend-mode') {
        const calm = cssvalue.blend(name, style.getPropertyValue(name));
        if (calm) out += `${name}:${calm}${prio(style, name)};`;
        continue;
      }
      if (!(name in PROPS)) continue;
      const value = style.getPropertyValue(name);
      if (value === '') {
        // The value is locked inside a shorthand that uses var(); read the shorthand instead
        // (or the note we left beside it in our own copy of the sheet, see addTwins).
        let found = false;
        for (const sh of cssvalue.shorthandsFor(name)) {
          const raw = style.getPropertyValue(sh) || style.getPropertyValue(TWIN + sh);
          if (!raw) continue;
          found = true;
          if (!(handled ||= new Set()).has(sh)) {
            handled.add(sh);
            for (const d of cssvalue.shorthand(sh, raw, ctx)) fromShorthands += `${d.prop}:${d.value}${prio(style, name)};`;
          }
          break;
        }
        if (!found) ctx.tally.lossy++;
        continue;
      }
      let c = ctx;
      if (name === 'background-color') {
        // An element cut out by a mask image is an icon; its background is the ink.
        if (masked === undefined) masked = isIconMask(style);
        if (masked) c = Object.create(ctx, { kind: { value: 'fg' } });
      } else if (name === 'background-image' && value !== 'none') {
        // A gradient clipped to the glyphs is the text color, not a background.
        if (clip === undefined) clip = style.getPropertyValue('background-clip') === 'text' || style.getPropertyValue('-webkit-background-clip') === 'text';
        if (clip) c = Object.create(ctx, { kind: { value: 'fg' } });
      }
      let next = cssvalue.rewrite(name, value, c);
      // (false: a value that must not be repeated in a stylesheet of ours - it would mean
      // something else there. The one exception to "every declaration is mirrored" below.)
      if (next === false) continue;
      if (next === null && name === 'background-image' && ctx.selector !== false && value.includes('url(')) {
        // a lone image: a light texture gets a dark wash, a dark icon a light copy (see bgimages.js)
        const url = cssvalue.soleUrl(value, ctx.baseURL);
        if (url) {
          const fix = D.bgimages.fixFor(url, ctx.selector, ctx.onLate);
          if (fix === undefined) ctx.tally.miss++;
          else if (fix) next = fix;
        }
      }
      // Every managed declaration is mirrored, converted or not: a twin sheet that skipped the
      // unchanged ones would let an earlier rule's twin outrank a later rule it used to lose to.
      if (next === null) next = cssvalue.verbatim(value, ctx);
      out += `${name}:${next}${prio(style, name)};`;
    }
    return fromShorthands + out;
  }

  const has = (name) => typeof globalThis[name] === 'function';
  const is = (rule, name) => has(name) && rule instanceof globalThis[name];

  // The first layer a stylesheet names is the lowest it adds (if no sheet before it named one).
  function noteLayer(ctx, name) {
    if (name && ctx.first && !ctx.first.layer) ctx.first.layer = name.split('.')[0];
  }

  function genRules(rules, ctx) {
    let out = '';
    for (let i = 0, n = rules.length; i < n; i++) out += genRule(rules[i], ctx);
    return out;
  }

  function wrap(prelude, rule, ctx) {
    const inner = genRules(rule.cssRules, ctx);
    return inner ? `${prelude}{${inner}}` : '';
  }

  function genRule(rule, ctx) {
    if (rule instanceof CSSStyleRule) {
      // (a rule with urls in it converts differently depending on where its stylesheet lives)
      // (and one that reads variables, depending on how that place compares with the page's)
      // Asking the browser for a rule's text is the costly part of looking a rule up. A sheet
      // that is being written again for reasons of our own (a variable was learned, a copy
      // gained a kind) says what it said the last time: each rule is remembered by its key.
      let key = ctx.trust ? keyOf.get(rule) : undefined;
      if (key === undefined) {
        reads++;
        const text = rule.cssText;
        key = text.includes('url(') ? `${text}\n${ctx.baseURL}` : ctx.urlSafety < 2 && text.includes('var(') ? `${text}\n${folderOf(ctx.baseURL)}` : text;
        keyOf.set(rule, key);
      }
      if (ctx.hold) ctx.hold.push(rule); // (kept, or the browser would hand out a new object for it next time)
      const hit = ruleCache.get(key);
      if (hit !== undefined) {
        if (hit.defs) for (const name of hit.defs) ctx.bag.defs.add(name);
        if (hit.uses) for (const name of hit.uses) ctx.bag.uses.add(name);
        return hit.t;
      }
      let t = '';
      let defs = null;
      let uses = null;
      if (INTERESTING.test(key)) {
        // Only cache results that did not depend on something still unsettled.
        const before = ctx.tally.miss + ctx.tally.lossy + ctx.waiting.size;
        const outer = ctx.bag;
        // what this rule (and the rules nested in it) declares, and which variables its output leans on
        ctx.bag = { defs: new Set(), uses: new Set() };
        ctx.selector = rule.selectorText;
        written++;
        const body = genStyle(rule.style, ctx);
        const kids = rule.cssRules && rule.cssRules.length ? genRules(rule.cssRules, ctx) : '';
        if (ctx.bag.defs.size) defs = [...ctx.bag.defs];
        if (ctx.bag.uses.size) uses = [...ctx.bag.uses];
        for (const name of ctx.bag.defs) outer.defs.add(name);
        for (const name of ctx.bag.uses) outer.uses.add(name);
        ctx.bag = outer;
        t = body || kids ? `${rule.selectorText}{${body}${kids}}` : '';
        if (ctx.tally.miss + ctx.tally.lossy + ctx.waiting.size !== before) return t;
      }
      if (ruleCache.size > 60000) ruleCache.clear();
      ruleCache.set(key, { t, defs, uses });
      return t;
    }
    if (rule instanceof CSSMediaRule) return PRINT_ONLY.test(rule.media.mediaText) ? '' : wrap(`@media ${rule.media.mediaText}`, rule, ctx);
    if (rule instanceof CSSSupportsRule) return wrap(`@supports ${rule.conditionText}`, rule, ctx);
    if (rule instanceof CSSKeyframesRule) return genKeyframes(rule, ctx);
    if (rule instanceof CSSImportRule) return genImport(rule, ctx);
    // A named layer can be rejoined from our sheet. An anonymous one cannot - a new anonymous
    // layer would outrank every layer of the page - so its rules are left as they are.
    if (is(rule, 'CSSLayerBlockRule')) {
      noteLayer(ctx, rule.name);
      return rule.name ? wrap(`@layer ${rule.name}`, rule, ctx) : '';
    }
    if (is(rule, 'CSSLayerStatementRule')) {
      noteLayer(ctx, rule.nameList[0]);
      return '';
    }
    if (is(rule, 'CSSContainerRule')) return wrap(`@container ${rule.conditionText}`, rule, ctx);
    if (is(rule, 'CSSStartingStyleRule')) return wrap('@starting-style', rule, ctx);
    if (is(rule, 'CSSScopeRule')) return rule.start ? wrap(`@scope (${rule.start})${rule.end ? ` to (${rule.end})` : ''}`, rule, ctx) : '';
    if (is(rule, 'CSSPropertyRule')) {
      // A registered property that does not inherit cannot have inherited copies standing in for it.
      if (rule.inherits === false && !noCopies.has(rule.name)) {
        noCopies.add(rule.name);
        registered.add(rule.name); // (what was written with it in mind is written again: see run)
        scheduleAll();
      }
      return '';
    }
    if (is(rule, 'CSSNestedDeclarations')) {
      ctx.selector = false;
      return genStyle(rule.style, ctx);
    }
    return '';
  }

  // A later @keyframes with the same name replaces the earlier one, so the copy must be complete.
  function genKeyframes(rule, ctx) {
    const key = rule.cssText;
    if (!INTERESTING.test(key)) return '';
    let any = false;
    let body = '';
    ctx.selector = false; // keyframes select nothing: no background-image lookups here
    for (const frame of rule.cssRules) {
      const extra = genStyle(frame.style, ctx);
      if (extra) any = true;
      const own = cssvalue.absolutizeUrls(frame.style.cssText, ctx.baseURL);
      body += `${frame.keyText}{${own}${own && !own.trim().endsWith(';') ? ';' : ''}${extra}}`;
    }
    return any ? `@keyframes ${CSS.escape(rule.name)}{${body}}` : '';
  }

  function genImport(rule, ctx) {
    let href;
    try {
      href = new URL(rule.href, ctx.baseURL).href;
    } catch {
      return '';
    }
    const inner = Object.create(ctx, { baseURL: { value: href }, urlSafety: { value: urlSafetyOf(href) } });
    noteLayer(ctx, rule.layerName);
    let text;
    try {
      const sheet = rule.styleSheet;
      const lossyBefore = ctx.tally.lossy;
      text = sheet ? genRules(sheet.cssRules, inner) : '';
      if (sheet && ctx.tally.lossy !== lossyBefore) text = fromCopy(href, sheet.cssRules, ctx) ?? text;
    } catch {
      blind.add(href);
      text = genCopy(href, ctx);
    }
    return importContext(text, rule.layerName, rule.supportsText, rule.media && rule.media.mediaText);
  }

  // Puts the rules of an imported sheet back inside the conditions of its @import.
  function importContext(text, layer, supports, media) {
    if (!text) return '';
    if (layer === '') return ''; // imported into an anonymous layer: see CSSLayerBlockRule above
    if (supports) text = `@supports (${supports}){${text}}`;
    if (layer) text = `@layer ${layer}{${text}}`;
    if (media && media !== 'all') text = PRINT_ONLY.test(media) ? '' : `@media ${media}{${text}}`;
    return text;
  }

  // ---- our own copies of stylesheets ---------------------------------------------------------
  // Two reasons to parse a copy of a sheet ourselves: the page may not read it (another
  // origin), or the browser can no longer tell us what it says. `border: 1px solid var(--c)`
  // followed by `border-width: 2px` leaves every border longhand "pending" with no text to
  // read back. In our copy each var() shorthand gets a custom-property twin next to it
  // (`--dimsum-sh-border: 1px solid var(--c)`), which survives.

  const SHORTHAND_DECL = /([{;]\s*)(background|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?|outline|column-rule|text-decoration|-webkit-text-stroke)(\s*:\s*)([^;{}"']*\bvar\([^;{}"']*)/gi;
  function parseCopy(text, baseURL) {
    const { body, imports } = cssvalue.takeImports(text, baseURL);
    const sheet = new CSSStyleSheet({ baseURL });
    // (comments first: a semicolon or a brace inside one would end a declaration for the pattern)
    sheet.replaceSync(cssvalue.uncomment(body).replace(SHORTHAND_DECL, (_, pre, prop, colon, value) => `${pre}${TWIN}${prop.toLowerCase()}:${value};${prop}${colon}${value}`));
    return { sheet, imports };
  }

  function requestCopy(href) {
    copies.set(href, { state: 'pending' });
    pendingCopies++;
    D.bridge
      .fetchCss(href)
      .then((text) => {
        if (typeof text !== 'string') throw new Error('no css');
        copies.set(href, parseCopy(text, href));
      })
      .catch(() => {
        copies.set(href, { state: 'failed' });
        // A stylesheet nobody can show us may redefine any variable. Converted copies would
        // then be stale without our knowing, so from here on every use is converted live.
        if (blind.has(href) && !copiesOff) {
          copiesOff = true;
          invalidateAll();
        }
      })
      .finally(() => {
        pendingCopies--;
        for (const e of entries.values()) if (e.waiting && e.waiting.has(href)) redo(e, 'copy arrived');
        scheduleAll();
      });
  }

  const ownCount = (rules) => {
    let n = 0;
    for (const r of rules) if (!(r instanceof CSSImportRule)) n++;
    return n;
  };

  // Override text for a readable sheet at `href`, generated from our copy instead of the
  // live rules. null while the copy is not there (yet), or when the page has edited the
  // live sheet since it loaded - then the live rules are the truth.
  function fromCopy(href, liveRules, ctx) {
    let c = copies.get(href);
    if (!c) {
      requestCopy(href);
      c = copies.get(href);
    }
    if (c.state === 'pending') ctx.waiting.add(href);
    if (!c.sheet || ownCount(liveRules) !== c.sheet.cssRules.length) return null;
    return genCopy(href, ctx);
  }

  // Same idea for a <style> element, whose text is right there.
  const styleCopies = new Map();
  function fromStyleText(node, liveRules, ctx) {
    const text = node.textContent;
    if (!text || !text.trim()) return null;
    let c = styleCopies.get(text);
    if (!c) {
      if (styleCopies.size >= 12) styleCopies.delete(styleCopies.keys().next().value);
      try {
        c = parseCopy(text, ctx.baseURL);
      } catch {
        return null;
      }
      styleCopies.set(text, c);
    }
    if (ownCount(liveRules) !== c.sheet.cssRules.length) return null;
    let out = '';
    for (const r of liveRules) if (r instanceof CSSImportRule) out += genImport(r, ctx);
    return out + genRules(c.sheet.cssRules, ctx);
  }

  // `chain`: the stylesheets whose imports are being followed right now. One that turns up
  // again further down its own chain is importing in a circle, and counts for nothing there
  // (as in the browser).
  function genCopy(href, ctx, chain = []) {
    if (chain.includes(href) || chain.length > 12) return '';
    let c = copies.get(href);
    if (!c) {
      requestCopy(href);
      c = copies.get(href);
    }
    if (c.state === 'pending') ctx.waiting.add(href);
    if (!c.sheet) return '';
    const inner = Object.create(ctx, { baseURL: { value: href }, urlSafety: { value: urlSafetyOf(href) } });
    let out = '';
    const deeper = [...chain, href];
    for (const imp of c.imports) {
      if (blind.has(href)) blind.add(imp.href);
      noteLayer(ctx, imp.layer);
      out += importContext(genCopy(imp.href, ctx, deeper), imp.layer, imp.supports, imp.media);
    }
    return out + genRules(c.sheet.cssRules, inner);
  }

  // ---- keeping overrides in step with the page's sheets ------------------------------------

  function sheetFor(text) {
    let s = textSheets.get(text);
    if (!s) {
      if (textSheets.size > 600) {
        const live = new Set();
        for (const e of entries.values()) if (e.override) live.add(e.override);
        for (const [k, v] of textSheets) if (!live.has(v)) textSheets.delete(k);
      }
      s = scopes.createSheet(text);
      textSheets.set(text, s);
    }
    return s;
  }

  function signature(src) {
    let rules;
    try {
      rules = src.cssRules;
    } catch {
      const c = src.href ? copies.get(src.href) : null;
      return `x|${src.href}|${src.disabled}|${src.media.mediaText}|${c ? c.state || 'ready' : 'none'}|${theme.key}`;
    }
    const n = rules.length;
    let tail = '';
    if (n) {
      const last = rules[n - 1];
      tail = last instanceof CSSStyleRule ? last.cssText : `${last.constructor.name}${last.cssRules ? last.cssRules.length : ''}`;
    }
    // @imports come first in a sheet and arrive on their own schedule
    let imports = '';
    for (let i = 0; i < n && rules[i] instanceof CSSImportRule; i++) {
      try {
        const sheet = rules[i].styleSheet;
        imports += sheet ? `i${sheet.cssRules.length}` : 'i-';
      } catch {
        imports += 'ix';
      }
    }
    return `${src.disabled}|${src.media.mediaText}|${n}|${imports}|${tail}|${theme.key}`;
  }

  function build(e, src) {
    const t0 = performance.now();
    try {
      buildNow(e, src);
    } finally {
      builds.push({ sheet: (src.href || (src.ownerNode ? `<${src.ownerNode.localName}>` : 'constructed')).slice(-60), ms: +(performance.now() - t0).toFixed(1), out: e.override ? e.override.cssRules.length : 0, waiting: !!e.waiting, why: e.why || 'sheet changed' });
      e.why = null;
      if (builds.length > 200) builds.splice(0, 100);
    }
  }

  function buildNow(e, src) {
    e.unknown = null;
    e.waiting = null; // hrefs of copies this build is still waiting for
    e.override = null;
    e.layer = null; // the first cascade layer this sheet names
    if (src.disabled) return;
    const media = src.media.mediaText;
    if (PRINT_ONLY.test(media)) return;
    const baseURL = src.href || document.baseURI;
    const ctx = { theme, baseURL, urlSafety: urlSafetyOf(baseURL), bases, varType, varShape, want, wanted, isolate, unknown: new Set(), waiting: new Set(), tally: { miss: 0, lossy: 0 }, first: { layer: null }, trust: e.same === true, hold: [], selector: null, noCopies, families, onFamily, copies: !copiesOff, bag: { defs: new Set(), uses: new Set() },
      // the folder this stylesheet lives in, by its short name
      baseTag() {
        return tagFor(this.baseURL);
      },
      // a rule's output leans on what this variable is known to hold
      onLoose(name) {
        looseNames.add(name);
        this.bag.uses.add(name);
      },
      // a picture whose address sits in a variable is painted behind whatever this rule
      // selects: what it is will only be known once it is on the page (see bgimages.watch)
      onImageVar() {
        if (typeof ctx.selector === 'string') D.bgimages.watch(ctx.selector);
      },
      // a background image was still being looked at: redo this sheet once the answer is in
      onLate: () => {
        redo(e, 'image judged');
        lateSync();
      } };
    // (unknown, waiting and tally are shared by reference with the contexts derived from this one)
    let text = '';
    let rules = null;
    try {
      rules = src.cssRules;
    } catch {
      /* not readable from here */
    }
    if (rules) {
      text = genRules(rules, ctx);
      if (ctx.tally.lossy) {
        const node = src.ownerNode;
        const better = src.href ? fromCopy(src.href, rules, ctx) : node && node.localName === 'style' ? fromStyleText(node, rules, ctx) : null;
        if (better !== null) text = better;
      }
    } else if (src.href) {
      blind.add(src.href);
      text = genCopy(src.href, ctx);
    }
    if (text && media && media !== 'all') text = `@media ${media}{${text}}`;
    if (ctx.unknown.size) e.unknown = ctx.unknown;
    e.defs = ctx.bag.defs.size ? ctx.bag.defs : null;
    e.uses = ctx.bag.uses.size ? ctx.bag.uses : null;
    e.waiting = ctx.waiting.size ? ctx.waiting : null;
    e.layer = ctx.first.layer;
    e.rules = ctx.hold;
    e.override = text ? sheetFor(text) : null;
  }

  function syncScope(scope) {
    const sources = [];
    try {
      for (const s of scope.styleSheets) sources.push(s);
      for (const s of scope.adoptedStyleSheets) if (!scopes.isOurs(s)) sources.push(s);
    } catch {
      return;
    }
    let changed = false;
    for (const src of sources) {
      let e = entries.get(src);
      if (!e) entries.set(src, (e = { sig: null, override: null, unknown: null, waiting: null, defs: null, uses: null, why: 'new sheet' }));
      const sig = signature(src);
      if (sig !== e.sig) {
        // (the same as when it was last built: then it is being built again for reasons of our own)
        e.same = sig === e.built;
        e.sig = e.built = sig;
        const before = e.override;
        build(e, src);
        if (e.override !== before) changed = true;
      }
    }
    const prev = scopeSources.get(scope);
    const sameList = prev && prev.length === sources.length && prev.every((s, i) => s === sources[i]);
    scopeSources.set(scope, sources);
    if (changed || !sameList) scopes.apply(scope);
  }

  // Variables we could not type yet: ask the root element what they resolve to, then redo
  // the sheets that were waiting on an answer.
  function settleUnknown() {
    for (let round = 0; round < 3; round++) {
      const names = new Set();
      for (const e of entries.values()) if (e.unknown) for (const n of e.unknown) names.add(n);
      if (!names.size) return;
      let cs = null;
      for (const n of names) {
        if (varType(n) !== undefined || probed.has(n)) continue;
        probed.add(n);
        cs ||= document.documentElement && getComputedStyle(document.documentElement);
        const v = cs ? cs.getPropertyValue(n).trim() : '';
        if (v) noteDef(n, v);
      }
      let again = false;
      for (const e of entries.values()) {
        if (!e.unknown) continue;
        for (const n of e.unknown) {
          if (varType(n) !== undefined) {
            redo(e, 'variable typed');
            again = true;
            break;
          }
        }
      }
      if (!again) return;
      for (const s of scopes.all()) syncScope(s);
    }
  }

  function prune() {
    if (entries.size < 200 && !dropped) return;
    dropped = false;
    const live = new Set();
    for (const list of scopeSources.values()) for (const s of list) live.add(s);
    for (const src of entries.keys()) if (!live.has(src)) entries.delete(src);
  }

  function run() {
    queued = false;
    if (!active) return;
    const t0 = performance.now();
    runs++;
    const list = [...dirty];
    dirty.clear();
    for (const s of list) syncScope(s);
    // Two reasons to write rules again that are not in the page's stylesheets themselves:
    //  - a property gained a kind of converted copy: every earlier declaration of it now has
    //    to speak for that kind too (the rules that declare it);
    //  - something new was learned about what a variable holds: whatever was written leaning
    //    on the old picture is stale (the rules that use it, or use something defined by it).
    //  - a property turned out to be registered as not inheriting: whatever was written for a
    //    rule that mentions it (defines it, reads it) was written as if copies of it could be
    //    inherited. (A rule that does not mention it by name cannot depend on it. Stylesheets
    //    register dozens at a time: one pass over the cache for all of them.)
    for (let pass = 0; (grew.size || reshaped.size || registered.size) && pass < 6; pass++) {
      if (registered.size) {
        const mentions = new RegExp([...registered].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));
        registered.clear();
        for (const key of ruleCache.keys()) if (mentions.test(key)) ruleCache.delete(key);
        for (const e of entries.values()) redo(e, 'property registered');
      }
      const names = new Set(grew);
      grew.clear();
      const shapes = new Set();
      const climb = (name, depth) => {
        if (shapes.has(name)) return;
        shapes.add(name);
        const up = depth < 6 && aliasedBy.get(name);
        if (up) for (const n of up) climb(n, depth + 1);
      };
      for (const name of reshaped) climb(name, 0);
      reshaped.clear();
      for (const [key, v] of ruleCache) {
        if ((v.defs && v.defs.some((name) => names.has(name))) || (v.uses && v.uses.some((name) => shapes.has(name)))) ruleCache.delete(key);
      }
      const touches = (set, among) => {
        if (set) for (const name of set) if (among.has(name)) return true;
        return false;
      };
      for (const e of entries.values()) {
        if (touches(e.defs, names)) redo(e, 'copies grew');
        else if (touches(e.uses, shapes)) redo(e, 'variable reshaped');
      }
      for (const s of scopes.all()) syncScope(s);
      D.inline.reconsider();
    }
    settleUnknown();
    // the page's lowest named layer, which our default rules join (see baseCss)
    let low = null;
    for (const src of scopeSources.get(document) || []) {
      const e = entries.get(src);
      if (e && e.layer) {
        low = e.layer;
        break;
      }
    }
    if (low !== lowLayer) {
      lowLayer = low;
      base.replaceSync(baseCss(theme));
    }
    prune();
    spent += performance.now() - t0;
    if (!pendingCopies) for (const cb of settleListeners.splice(0)) cb();
  }

  function schedule(scope) {
    if (!active) return;
    dirty.add(scope);
    if (!queued) {
      queued = true;
      queueMicrotask(run);
    }
  }
  const scheduleAll = () => scopes.all().forEach(schedule);

  // Image answers trickle in one by one; redo the affected sheets once per burst, not per image.
  let lateTimer = 0;
  function lateSync() {
    if (lateTimer) return;
    lateTimer = setTimeout(() => {
      lateTimer = 0;
      scheduleAll();
    }, 300);
  }

  const provider = (scope) => {
    if (!active) return null;
    const out = [base];
    const sources = scopeSources.get(scope);
    if (sources) {
      for (const src of sources) {
        const e = entries.get(src);
        if (e && e.override) out.push(e.override);
      }
    }
    return out;
  };

  // A shadow root that left the page: forget it and its stylesheets (a stylesheet leads back
  // to its <style>, and from there to the whole discarded subtree).
  let dropped = false;
  scopes.onDrop((scope) => {
    scopeSources.delete(scope);
    dirty.delete(scope);
    dropped = true;
    if (active) schedule(document);
  });

  scopes.addProvider(provider);
  scopes.onMutations((_records, scope) => schedule(scope));
  const listening = new WeakSet();
  scopes.onScope((scope) => {
    schedule(scope);
    if (listening.has(scope)) return;
    listening.add(scope);
    // stylesheet loads do not bubble, and never leave a shadow tree: listen in each scope
    scope.addEventListener('load', (ev) => {
      const t = ev.target;
      if (t && (t.nodeName === 'LINK' || t.nodeName === 'STYLE')) schedule(scope);
    }, true);
  });

  function start(nextTheme) {
    if (active) return setTheme(nextTheme);
    theme = nextTheme;
    D.bgimages.setTheme(theme);
    active = true;
    base ||= scopes.createSheet();
    base.replaceSync(baseCss(theme));
    for (const s of scopes.all()) dirty.add(s);
    run();
    timer = setInterval(scheduleAll, 1500);
  }

  function stop() {
    if (!active) return;
    active = false;
    clearInterval(timer);
    entries.clear();
    scopeSources.clear();
    textSheets.clear();
    ruleCache = new Map();
    dirty.clear();
    D.bgimages.clear();
    scopes.applyAll();
  }

  function setTheme(nextTheme) {
    const same = theme && nextTheme.key === theme.key;
    theme = nextTheme;
    if (!active || same) return;
    D.bgimages.setTheme(theme);
    base.replaceSync(baseCss(theme));
    ruleCache = new Map();
    for (const e of entries.values()) e.sig = null;
    for (const s of scopes.all()) dirty.add(s);
    run();
  }

  D.engine = {
    start,
    stop,
    setTheme,
    isActive: () => active,
    busy: () => pendingCopies > 0,
    whenSettled: (cb) => (active && (pendingCopies || queued) ? settleListeners.push(cb) : cb()),
    varType,
    varShape,
    onLoose,
    bases,
    want,
    wanted,
    isolate,
    noCopies,
    families,
    onFamily,
    copiesOn: () => !copiesOff,
    // A custom property set in a style attribute (often by script, after everything else):
    // learn its type, and redo the sheets that were waiting to know what it holds.
    noteInline(name, value) {
      noteDef(name, value);
      probed.delete(name);
      let woke = false;
      for (const e of entries.values()) {
        if (e.unknown && e.unknown.has(name)) {
          redo(e, 'variable set inline');
          woke = true;
        }
      }
      if (woke) scheduleAll();
    },
    stats: () => ({ ms: Math.round(spent), runs, sheets: entries.size, overrides: textSheets.size, reads, written }),
    builds: () => builds.slice(),
  };
})();
