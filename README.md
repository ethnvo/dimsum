# Dimsum

Dark mode for Chrome that knows when to stay out of the way.

- **Sites that are already dark are left alone.** Dimsum looks at what a page actually
  paints. If the site has its own dark theme, nothing is touched: no recolored buttons, no
  double-darkening. It keeps watching, so flipping a site's own theme switch just works.
- **Light sites are restyled, not inverted.** Every color in the site's CSS is converted on
  its own: white surfaces go dark, text goes light, brand colors keep their hue, borders
  and shadows stay subtle. Photos and video are never touched by this.
- **Bright images are tamed.** A product shot on a white background, a scanned page, a
  screenshot of a light app: dimmed, more the whiter it is. Ordinary photos are not. Dark
  logos and icons on transparent backgrounds are flipped to light so they don't vanish.
  This also runs on sites that are dark by themselves.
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
- Inline styles and old color attributes get rules keyed on the attribute text itself
  (`[style*=";background-color: rgb(255, 255, 255);"]`), images get rules keyed on their
  `src`.
- Stylesheets and images on other origins are fetched by the background worker, without
  cookies. Stylesheets are read as text. Images come back as a handful of statistics; the one
  exception is a small dark icon used as a CSS background, which comes back as a recolored
  copy. A public page cannot make the worker fetch anything from your private network.

Nothing leaves your machine. The only things stored are your settings, a per-site
dark/light note, and one `dimsum` key in each site's local storage (so the next visit can
start dark before settings load).

## Known limits

- Content drawn on a `<canvas>` or inside a plugin cannot be recolored; use simple invert.
- Charts keep their light-theme colors: ones drawn by script read their colors from
  JavaScript, and an inline SVG that paints its own white backing is left alone on purpose
  (its dark marks are meant to sit on that white).
- Text over a bright photo is handled by dimming the photo hard, which is safe but not pretty.
- Rules inside an anonymous `@layer` are not converted (there is no way to rejoin such a layer).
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
node scripts/probe.js <url> '<js>'                         # evaluate something on a converted page
node scripts/bench.js                                      # main-thread cost on a heavy synthetic page
npm run icons       # regenerate icons/
```

Layout: `src/shared` is pure logic (also runs under Node), `src/content` runs in pages,
`src/background.js` is the worker, `src/popup` the toolbar popup.
