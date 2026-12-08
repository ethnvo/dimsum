# Dimsum

Dark mode for Chrome that knows when to stay out of the way.

- **Sites that are already dark are left alone.** Dimsum looks at what a page actually
  paints - the whole page, not just the first screen, so a dark banner on top of a white
  site does not fool it. If the site has its own dark theme, nothing is touched: no
  recolored buttons, no double-darkening. It keeps watching, so flipping a site's own theme
  switch, or moving between a dark and a light screen of an app, just works.
- **Light sites are restyled, not inverted.** Every color in the site's CSS is converted on
  its own: white surfaces go dark, text goes light, brand colors keep their hue, borders
  and shadows stay subtle. Photos and video are never touched by this.
- **Bright images are tamed.** A product shot on a white background, a scanned page, a
  screenshot of a light app: the white is dimmed, more the whiter the picture is, while the
  colors in it are left alone (a green rug on white keeps its green). A screenshot of a
  light app, a document or a table is not just dimmed but turned dark: its paper becomes
  the dark surface, its lettering light, and what is in color (a blue chat bubble and the
  white words in it) stays as it was. Ordinary photos are not touched. Dark logos and line drawings on transparent backgrounds are flipped to light
  so they don't vanish; a logo with a mark in color next to black lettering keeps its
  colors and has only the lettering made light; diagrams and dark products with nothing
  behind them get a light backing instead, so their black lettering stays readable. This
  also runs on sites that are dark by themselves.
- **No white flash** on sites it has seen before.
- **The page's DOM is never modified.** No injected elements, attributes or inline styles,
  so editors, frameworks and anything that saves the page's HTML are unaffected.

## Install

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. **Load unpacked** and pick this folder

Pin the dumpling icon. Its color says what is happening on the current tab: yellow means
Dimsum darkened the page, green means the page was already dark, gray means off.

## Using it

Click the icon:

- **Auto / Always / Never** for the current site. Auto is the default.
- **Background** and **Text** sliders, with a live preview. Open pages follow as you drag.
- **Soften bright images** and how much.
- **Use simple invert on this site**: a fallback for pages the normal conversion cannot
  reach (anything drawn on a canvas, such as Google Docs, where it is on by default).
- **Darken PDFs**: inverts Chrome's PDF viewer. The paper goes dark; pictures inside the
  PDF are inverted too, and the viewer's toolbar comes out light. Turn it off if you mind.
- **Only when my system is in dark mode**.

`Alt+Shift+D` (`⌥⇧D`) flips the current site without opening the popup. Change it at
`chrome://extensions/shortcuts`.

## How it works

For each stylesheet a page has, Dimsum builds one extra stylesheet with the same selectors,
in the same `@media` / `@layer` / nesting context, holding only the converted color
declarations, and adopts it after the page's own. The site's cascade still decides which
rule wins; the winner's twin sits right behind it. (Every color declaration gets a twin,
converted or not, so a twin can never outrank a rule the original lost to.)

- Colors are converted in OKLCH, so "lightness" means what the eye sees. Dark backgrounds
  and light text pass through unchanged, which is why a half-dark page comes out right.
- Literal colors are converted ahead of time. For CSS variables, a converted copy is
  published next to each place a variable is given a color, and uses of `var(--x)` read the
  copy; anything only the browser can resolve (`color-mix()`, colors assembled from several
  variables) is wrapped in a CSS relative-color expression it evaluates per element. Either
  way design tokens that change at runtime keep working.
- Variables that hold more than one color get converted copies too: gradients, the stops
  Tailwind assembles its gradients from, a whole `border` or `background` kept in one
  variable, and the `var(--light, A) var(--dark, B)` pairs that lightningcss writes for
  `light-dark()`. What a variable falls back on (`--bg: var(--bg-override, #fff)`) counts
  as something it can hold; an override nobody defines counts for nothing. A whole
  background that leans on another variable (`--panel: var(--surface, #fff) fixed`, which
  is how Jira paints its main panel) is taken apart once that variable is known to be a color.
- A dark color you can see through is not a dark thing: over a white page, black at 14% is
  a light gray line and navy at 6% a faint tint (Jira draws every border, hover and board
  column that way). Such edges and faint backgrounds are lifted the way text is, alpha
  kept; a scrim (dark at 30% and up), a solid dark edge and any shadow with a blur stay dark.
- A shadow with no blur and a spread wider than any box (`box-shadow: 0 0 0 100vmax #fff`,
  the trick that carries a block's background to the edges of the window) is converted as
  the surface it is, not as an edge.
- Whether a page is already dark is judged from what it paints: every layer at a spread of
  points on screen, the rest of the document row by row, shadow roots included, and a
  backdrop pinned to the window (`position: fixed`, also as `body::before`) counted for the
  whole page.
- On a converted page that look means switching Dimsum's stylesheets off for a moment.
  While they are off, transition durations are forced to zero and styles are settled before
  and after, so the page neither flickers nor hears about transitions it never asked for;
  a color fade of the page's own that is under way is waited for. And such a look needs a
  reason: the site switched themes, what made it look light is gone, it navigated - or the
  page changed color wholesale right after a click or a key, which is how theme switches
  that leave no other trace (a class on a wrapper, a rule added by script) get noticed.
- A relative `url()` kept in a CSS variable means whatever the stylesheet *using* it makes
  of it. Where that would differ from Dimsum's own stylesheets, the variable is read through
  a copy made for that stylesheet's folder, addresses already resolved.
- Inline styles and old color attributes get rules keyed on the attribute text itself
  (`[style*=";background-color: rgb(255, 255, 255);"]`), images get rules keyed on their
  `src`.
- Dimming the white of a picture without dulling its colors takes an SVG filter. It lives
  in a `data:` URL, so nothing is added to the page - but a site's Content-Security-Policy
  may forbid `data:` images, and trying anyway would only send the site a violation
  report. The worker therefore reads the CSP headers each page arrives with (it observes
  them; it cannot change requests), and where `data:` is not allowed, or not known to be,
  plain `brightness()` is used instead.
- A thumbnail cannot tell a screenshot from a product on a white backdrop: both are mostly
  white. A picture found glaring therefore gets a second look, at three strips of it in the
  size it was made in. Flat fills with lines of lettering on them make a screenshot; shading
  and grain (a photo, a scan) or ink from top to bottom (a comic) do not, and those are
  dimmed as before. Turning one dark needs the same kind of SVG filter as dimming does, so
  where a page forbids `data:` images a screenshot is dimmed too.
- Stylesheets and images on other origins are fetched by the background worker, without
  cookies. Stylesheets are read as text. Images come back as a handful of statistics; the one
  exception is a dark icon used as a CSS background, which comes back as a recolored
  copy. A public page cannot make the worker fetch anything from your private network.

Nothing leaves your machine. The only things stored are your settings, a per-site
dark/light note, and one `dimsum` key in each site's local storage (so the next visit can
start dark before settings load).

## Known limits

- Content drawn on a `<canvas>` or inside a plugin cannot be recolored; use simple invert.
- Charts keep their light-theme colors: ones drawn by script read their colors from
  JavaScript, and an inline SVG that paints its own white backing is left alone on purpose
  (its dark marks are meant to sit on that white).
- Text over a bright photo is handled by darkening the photo, which is safe but not pretty.
- Maps and other canvases stay bright (see simple invert), as do ads in frames.
- Logos whose dark parts are in color (navy lettering, say) keep them, readable or not;
  only black and dark gray ink is lifted.
- Rules inside an anonymous `@layer` are not converted (there is no way to rejoin such a layer).
- A theme switch that leaves no trace on `<html>` or `<body>` and happens with nobody
  clicking or typing (on a timer, say) is only noticed at the next routine look, minutes later.
- A stylesheet whose rules are edited in place by script, without rules being added or
  removed, is not re-read.
- Where a site's own `!important` rule overrides an inline style, the inline color can win.
- `chrome://` pages and the Chrome Web Store are off limits to all extensions.

## Development

No build step: the folder is the extension.

```
npm install
npx playwright install chromium
npm test            # unit tests: color math, CSS value rewriting, image classification
npm run test:e2e    # browser tests against the fixture pages, headless
node scripts/shots.js --scheme=dark https://example.com   # screenshot real sites into .shots/
node scripts/audit.js url...                               # look for damage on real sites: lost text, bright surfaces
                                                           # (with the rules behind them), lost background pictures
node scripts/timeline.js <url>                             # what Dimsum decided, moment by moment
node scripts/restcheck.js url...                           # the below-the-fold guess against the truth
node scripts/probe.js <url> '<js>' [--var=--x] [--builds]  # evaluate something on a converted page
node scripts/probe.js <url> 1 --look                       # what each of the detector's sample points saw
node scripts/bench.js                                      # main-thread cost on a heavy synthetic page
npm run icons       # regenerate icons/
```

Layout: `src/shared` is pure logic (also runs under Node), `src/content` runs in pages,
`src/background.js` is the worker, `src/popup` the toolbar popup.
