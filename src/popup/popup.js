// The toolbar popup: what Dimsum is doing on this tab, and the handful of things worth changing.
// Everything it does is a write to chrome.storage; open pages listen and follow along live.
(async () => {
  const { color, settings: S } = globalThis.Dimsum;
  const $ = (id) => document.getElementById(id);

  const HINTS = {
    auto: 'Darkens light pages and leaves dark ones alone.',
    on: 'Darkens this site even when it already looks dark.',
    off: 'Leaves this site exactly as it is.',
  };

  // ?tab=<id> lets the popup be opened as a normal page for a given tab (used by the tests).
  const wanted = new URLSearchParams(location.search).get('tab');
  let tab = null;
  try {
    tab = wanted ? await chrome.tabs.get(Number(wanted)) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  } catch {
    /* tab is gone */
  }
  let host = null;
  try {
    const u = new URL((tab && tab.url) || '');
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'file:') host = u.host;
  } catch {
    /* not a url we can read */
  }
  const reachable = host !== null && !/^chrome\.google\.com$|^chromewebstore\.google\.com$/.test(host);
  const SITE_KEY = S.siteKey(host || '');

  const got = await chrome.storage.local.get([S.SETTINGS_KEY, SITE_KEY]);
  let settings = S.merge(got[S.SETTINGS_KEY]);
  let site = got[SITE_KEY] || {};
  let state = null; // what the page itself reports
  let asked = 0;

  const systemDark = matchMedia('(prefers-color-scheme: dark)');

  function describe() {
    if (!reachable) return ['off', "Chrome doesn't let extensions change this page."];
    if (!settings.enabled) return ['off', 'Dimsum is off everywhere.'];
    if (site.mode === 'off') return ['off', 'Dimsum is off for this site.'];
    if (settings.followSystem && !systemDark.matches) return ['off', 'Waiting for your system to go dark.'];
    if (state && state.engine === 'pdf') return ['on', 'PDF darkened by inverting it, pictures included.'];
    if (state && state.active) return ['on', 'Darkened by Dimsum.'];
    if (state && state.verdict === 'dark') return ['native', 'Already dark. Dimsum is leaving it alone.'];
    if (!state && asked > 4) return ['off', 'Reload this page to let Dimsum in.'];
    return ['idle', 'Checking this page…'];
  }

  function render() {
    const mode = site.mode || 'auto';
    const [kind, sentence] = describe();
    document.body.dataset.state = kind;
    $('site').textContent = host || 'This page';
    $('status').textContent = sentence;
    $('power').checked = settings.enabled;
    for (const input of document.querySelectorAll('input[name=mode]')) {
      input.checked = input.value === mode;
      input.disabled = !reachable || !settings.enabled;
    }
    $('hint').textContent = reachable ? HINTS[mode] : '';
    for (const id of ['surface', 'text', 'imageStrength']) $(id).value = settings[id];
    $('images').checked = settings.images;
    $('followSystem').checked = settings.followSystem;
    $('pdf').checked = settings.pdf;
    $('filter').checked = site.filter ?? S.FILTER_BY_DEFAULT.includes(host);

    const off = !settings.enabled;
    $('controls').querySelector('.here').setAttribute('aria-disabled', String(off || !reachable));
    for (const section of document.querySelectorAll('[data-needs-power]')) {
      section.setAttribute('aria-disabled', String(off));
      for (const input of section.querySelectorAll('input')) input.disabled = off || (input.id === 'filter' && !reachable);
    }
    $('imageStrength').disabled = off || !settings.images;

    // The preview is computed with the same code that converts pages.
    const theme = color.makeTheme({ surface: settings.surface, text: settings.text });
    const paint = (kind, hex) => color.format(color.transform(kind, color.parse(hex), theme));
    const preview = $('preview');
    preview.style.backgroundColor = paint('bg', '#ffffff');
    preview.style.color = paint('fg', '#000000');
    preview.style.borderColor = paint('border', '#dddddd');
    $('preview-link').style.color = paint('fg', '#0645ad');
  }

  let saveTimer = 0;
  function saveSettings(patch, soon = false) {
    settings = { ...settings, ...patch };
    render();
    clearTimeout(saveTimer);
    const write = () => chrome.storage.local.set({ [S.SETTINGS_KEY]: settings });
    if (soon) saveTimer = setTimeout(write, 90); // sliders: don't make the page redo its work on every pixel
    else write();
  }
  function saveSite(patch) {
    if (!reachable) return;
    site = { ...site, ...patch };
    render();
    chrome.storage.local.set({ [SITE_KEY]: site });
  }

  $('power').addEventListener('change', (e) => saveSettings({ enabled: e.target.checked }));
  for (const input of document.querySelectorAll('input[name=mode]')) {
    input.addEventListener('change', () => input.checked && saveSite({ mode: input.value }));
  }
  for (const id of ['surface', 'text', 'imageStrength']) {
    $(id).addEventListener('input', (e) => saveSettings({ [id]: Number(e.target.value) }, true));
  }
  $('images').addEventListener('change', (e) => saveSettings({ images: e.target.checked }));
  $('followSystem').addEventListener('change', (e) => saveSettings({ followSystem: e.target.checked }));
  $('pdf').addEventListener('change', (e) => saveSettings({ pdf: e.target.checked }));
  $('filter').addEventListener('change', (e) => saveSite({ filter: e.target.checked }));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[S.SETTINGS_KEY]) settings = S.merge(changes[S.SETTINGS_KEY].newValue);
    if (changes[SITE_KEY]) site = changes[SITE_KEY].newValue || {};
    render();
  });
  systemDark.addEventListener('change', render);

  async function ask() {
    if (!reachable || !tab) return;
    asked++;
    try {
      state = await chrome.tabs.sendMessage(tab.id, { type: 'dimsum:state' }, { frameId: 0 });
    } catch {
      state = null; // no content script there (page opened before Dimsum was installed, or a blocked page)
    }
    render();
  }

  try {
    const cmd = (await chrome.commands.getAll()).find((c) => c.name === 'toggle-site');
    const el = $('shortcut');
    if (cmd && cmd.shortcut) {
      const kbd = document.createElement('kbd');
      kbd.textContent = cmd.shortcut;
      el.append(kbd, ' switches Dimsum on or off for the site you are on.');
    } else {
      const button = document.createElement('button');
      button.textContent = 'Set a keyboard shortcut';
      button.addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
      el.append(button, ' to switch a site on or off without opening this.');
    }
  } catch {
    /* commands unavailable */
  }

  render();
  ask();
  setInterval(ask, 400);
})();
