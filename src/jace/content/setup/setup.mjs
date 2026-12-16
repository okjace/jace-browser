/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// about:jace-setup: the first-run setup. Shown once (jace.setup.done), and
// again from about:jace -> "Run setup again".
//
// Outside Jace Browser (opened as a plain file, e.g. to preview the design),
// the browser APIs are stubbed so every step still works.

const inBrowser = typeof ChromeUtils !== "undefined";

const api = inBrowser ? browserApi() : previewApi();

function browserApi() {
  const { JaceAccount } = ChromeUtils.importESModule("chrome://jace/content/JaceAccount.sys.mjs");
  const { JaceSync } = ChromeUtils.importESModule("chrome://jace/content/sync/JaceSync.sys.mjs");
  const { ANIMATED_LOGO_SVG } = ChromeUtils.importESModule("chrome://jace/content/JaceSplash.sys.mjs");
  const win = () => window.browsingContext.topChromeWindow;
  return {
    logo: ANIMATED_LOGO_SVG,
    os: Services.appinfo.OS,
    getBool: (p, d) => Services.prefs.getBoolPref(p, d),
    setBool: (p, v) => Services.prefs.setBoolPref(p, v),
    getString: (p, d) => Services.prefs.getStringPref(p, d),
    setString: (p, v) => Services.prefs.setStringPref(p, v),
    getInt: (p, d) => Services.prefs.getIntPref(p, d),
    setInt: (p, v) => Services.prefs.setIntPref(p, v),
    clearPref: (p) => Services.prefs.clearUserPref(p),
    get profile() {
      return JaceAccount.profile;
    },
    signIn: () => JaceAccount.signIn(win()),
    hasKey: () => JaceSync.hasKey(),
    storageInfo: () => JaceSync.storageInfo(),
    storageProviders: () => JaceSync.storageProviders(),
    connectJaceCloud: () => JaceSync.connectJaceCloud(),
    connectStorage: (id) => JaceSync.connectStorage(id, win()),
    openSyncSettings() {
      const { JaceSettingsPane } = ChromeUtils.importESModule("chrome://jace/content/JaceSettingsPane.sys.mjs");
      win().openTrustedLinkIn(JaceSettingsPane.url("sync"), "tab");
    },
    accountHasSync: () => JaceSync.accountHasSync(),
    setPassphrase: (p) => JaceSync.setPassphrase(p),
    onAccountChange(fn) {
      const observer = { observe: fn };
      Services.obs.addObserver(observer, "jace-account-changed");
      window.addEventListener("unload", () => Services.obs.removeObserver(observer, "jace-account-changed"));
    },
    async importData() {
      const { getMigrationUtils } = ChromeUtils.importESModule("chrome://jace/content/JaceCompat.sys.mjs");
      const MigrationUtils = getMigrationUtils();
      await MigrationUtils.showMigrationWizard(win(), {
        entrypoint: MigrationUtils.MIGRATION_ENTRYPOINTS?.FIRSTRUN ?? MigrationUtils.MIGRATION_ENTRYPOINTS?.UNKNOWN,
      });
    },
    async makeDefault() {
      let shell = win().ShellService;
      if (!shell) {
        const { getShellService } = ChromeUtils.importESModule("chrome://jace/content/JaceCompat.sys.mjs");
        shell = getShellService();
      }
      await shell.setDefaultBrowser(false);
      // The Linux test copy (scripts/try.sh) has its own app entry: point the
      // system's default browser at it, not at Firefox's (fox icon).
      if (Services.appinfo.OS === "Linux") {
        try {
          const entry = Services.dirsvc.get("Home", Ci.nsIFile);
          for (const part of [".local", "share", "applications", "jace-browser-test.desktop"]) entry.append(part);
          const tool = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
          tool.initWithPath("/usr/bin/xdg-settings");
          if (entry.exists() && tool.exists()) {
            const proc = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
            proc.init(tool);
            proc.runw(true, ["set", "default-web-browser", "jace-browser-test.desktop"]);
            return true;
          }
        } catch (e) {
          console.warn("Jace: couldn't set the test copy as default", e);
        }
      }
      return shell.isDefaultBrowser(false, false);
    },
    engines() {
      const { JaceSearch } = ChromeUtils.importESModule("chrome://jace/content/JaceSearch.sys.mjs");
      return JaceSearch.engines();
    },
    engineIcon(name) {
      const { JaceSearch } = ChromeUtils.importESModule("chrome://jace/content/JaceSearch.sys.mjs");
      return JaceSearch.iconFor(name);
    },
    setEngine(name) {
      const { JaceSearch } = ChromeUtils.importESModule("chrome://jace/content/JaceSearch.sys.mjs");
      return JaceSearch.setDefault(name);
    },
    getSuggest: () => Services.prefs.getBoolPref("browser.search.suggest.enabled", true),
    setSuggest(on) {
      Services.prefs.setBoolPref("browser.search.suggest.enabled", on);
      Services.prefs.setBoolPref("browser.urlbar.suggest.searches", on);
    },
    installOffer() {
      const { JaceInstall } = ChromeUtils.importESModule("chrome://jace/content/JaceInstall.sys.mjs");
      return JaceInstall.offer;
    },
    async install(options) {
      const { JaceInstall } = ChromeUtils.importESModule("chrome://jace/content/JaceInstall.sys.mjs");
      return JaceInstall.install(options);
    },
    themes() {
      const { THEMES, JaceThemes } = ChromeUtils.importESModule("chrome://jace/content/JaceThemes.sys.mjs");
      return { list: Object.entries(THEMES).filter(([id]) => id !== "custom"), current: JaceThemes.id };
    },
    async chooseTheme(id) {
      const { JaceThemes } = ChromeUtils.importESModule("chrome://jace/content/JaceThemes.sys.mjs");
      await JaceThemes.choose(id);
    },
    finish() {
      Services.prefs.setBoolPref("jace.setup.done", true);
      // Show what you picked for startup (the Jace start page, your website,
      // or about:home when restoring tabs - there's nothing to restore yet).
      const page = Services.prefs.getIntPref("browser.startup.page", 1);
      const home = Services.prefs.getStringPref("browser.startup.homepage", "about:home").split("|")[0];
      win().openTrustedLinkIn(page === 1 && home ? home : "about:home", "current");
    },
  };
}

function previewApi() {
  const prefs = { "sidebar.verticalTabs": true, "jace.theme.floatingContent": true, "jace.startup.animation": true };
  let profile = null;
  const listeners = [];
  return {
    logo: globalThis.JACE_PREVIEW_LOGO ?? null,
    os: "Linux",
    getBool: (p, d) => prefs[p] ?? d,
    setBool: (p, v) => (prefs[p] = v),
    getString: (p, d) => prefs[p] ?? d,
    setString: (p, v) => (prefs[p] = v),
    getInt: (p, d) => prefs[p] ?? d,
    setInt: (p, v) => (prefs[p] = v),
    clearPref: (p) => delete prefs[p],
    get profile() {
      return profile;
    },
    async signIn() {
      profile = { name: "Jace", username: "jace", picture: null };
      listeners.forEach((f) => f());
    },
    hasKey: async () => false,
    storageInfo: async () => (prefs.storage ? { provider: prefs.storage, label: prefs.storage, where: prefs.storage } : null),
    storageProviders: () => [
      { id: "google", label: "Google Drive", ready: true },
      { id: "dropbox", label: "Dropbox", ready: true },
    ],
    connectStorage: async (id) => (prefs.storage = id),
    connectJaceCloud: async () => (prefs.storage = "Jace Cloud"),
    openSyncSettings: () => (prefs.storage = "webdav"),
    accountHasSync: async () => false,
    setPassphrase: async () => ({ created: true }),
    onAccountChange: (fn) => listeners.push(fn),
    importData: async () => {},
    makeDefault: async () => true,
    themes: () => ({
      list: [
        ["jace", { name: "Jace", accent: "#3ddc84" }],
        ["dark", { name: "Dark", bg: "#111317", accent: "#3ddc84" }],
        ["midnight", { name: "Midnight", bg: "#0c1122", accent: "#818cf8" }],
        ["rose", { name: "Rose", bg: "#fbf0f2", accent: "#e11d74" }],
      ],
      current: prefs["jace.theme.id"] ?? "jace",
    }),
    chooseTheme: async (id) => (prefs["jace.theme.id"] = id),
    installOffer: () => (globalThis.JACE_PREVIEW_INSTALL ? { os: "linux", where: "~/Applications", installed: false, options: [{ id: "desktopShortcut", label: "Add to the desktop", checked: false }] } : null),
    install: async () => ({ relaunch() {} }),
    engines: async () =>
      ["Google", "Bing", "DuckDuckGo", "Wikipedia"].map((name) => ({ name, isDefault: name === (prefs.engine ?? "Google") })),
    setEngine: async (name) => (prefs.engine = name),
    engineIcon: async () => null,
    getSuggest: () => prefs.suggest ?? true,
    setSuggest: (on) => (prefs.suggest = on),
    finish: () => {},
  };
}

const $ = (id) => document.getElementById(id);
// The Install step only when there's something to install (see JaceInstall).
const installOffer = (() => {
  try {
    return api.installOffer();
  } catch (e) {
    console.warn("Jace setup: install", e);
    return null;
  }
})();
if (!installOffer) document.querySelector('[data-step="install"]')?.remove();

const steps = [...document.querySelectorAll(".step")];
let index = 0;

// ------------------------------------------------------------------ navigation

const dots = $("dots");
for (let i = 0; i < steps.length; i++) dots.append(document.createElement("i"));

function show(i, back = false) {
  index = Math.max(0, Math.min(steps.length - 1, i));
  steps.forEach((s, n) => {
    s.classList.toggle("active", n === index);
    s.classList.toggle("back", n === index && back);
  });
  [...dots.children].forEach((d, n) => d.classList.toggle("on", n === index));
  dots.hidden = index === 0 || index === steps.length - 1;
  const step = steps[index];
  if (step.dataset.step === "done") burst();
  step.querySelector("button.primary, button")?.focus({ preventScroll: true });
  history.replaceState(null, "", `#${step.dataset.step}`);
}

document.addEventListener("click", (e) => {
  if (e.target.closest("[data-next]")) show(index + 1);
  else if (e.target.closest("[data-back]")) show(index - 1, true);
});
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input")) return;
  if (e.key === "ArrowRight" && index > 0 && index < steps.length - 1) show(index + 1);
  if (e.key === "ArrowLeft" && index > 0) show(index - 1, true);
});

// ------------------------------------------------------------------ logo

let logoCount = 0;
function placeLogo(el) {
  if (!api.logo) {
    el.innerHTML = '<svg class="jace-logo" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#3ddc84"/></svg>';
    return;
  }
  // Each copy needs its own gradient id, or the second logo loses its color.
  const markup = api.logo.replaceAll("jace-logo-g", `jace-logo-g${++logoCount}`);
  el.replaceChildren(new DOMParser().parseFromString(markup, "image/svg+xml").documentElement);
}
placeLogo($("hero-logo"));
placeLogo($("done-logo"));

// ------------------------------------------------------------------ tabs

const tabChoices = document.querySelectorAll("[data-tabs]");
function renderTabs() {
  const vertical = api.getBool("sidebar.verticalTabs", true);
  tabChoices.forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.tabs === "vertical") === vertical)));
  // The tab style only matters for vertical tabs.
  $("tab-style").hidden = !vertical;
}
tabChoices.forEach((b) =>
  b.addEventListener("click", () => {
    const vertical = b.dataset.tabs === "vertical";
    if (vertical) api.setBool("sidebar.revamp", true);
    api.setBool("sidebar.verticalTabs", vertical);
    renderTabs();
  }),
);

/** A row of buttons that sets one string pref. */
function segmented(id, attr, pref, fallback) {
  const buttons = document.querySelectorAll(`#${id} [data-${attr}]`);
  const render = () => {
    const value = api.getString(pref, fallback);
    buttons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset[attr] === value)));
  };
  buttons.forEach((b) =>
    b.addEventListener("click", () => {
      api.setString(pref, b.dataset[attr]);
      render();
    }),
  );
  render();
}
segmented("tab-style", "style", "jace.tabs.verticalStyle", "full");
segmented("window-controls", "controls", "jace.windowControls.style", "system");
$("controls-system").textContent = api.os === "Linux" ? "GNOME" : api.os === "WINNT" ? "Windows" : "Match my system";
// macOS keeps its own window buttons.
$("window-controls-row").hidden = api.os === "Darwin";

renderTabs();

// ------------------------------------------------------------------ look

const ACCENTS = [
  ["Jace green", "#3ddc84"],
  ["Ocean", "#38bdf8"],
  ["Violet", "#a78bfa"],
  ["Pink", "#f472b6"],
  ["Sunset", "#fb923c"],
  ["Red", "#f87171"],
  ["Gold", "#facc15"],
  ["Mint", "#2dd4bf"],
];

function setAccent(color) {
  api.setString("jace.theme.accent", color);
  document.documentElement.style.setProperty("--accent", color);
  for (const s of document.querySelectorAll(".swatch")) {
    s.setAttribute("aria-pressed", String(s.dataset.color === color));
  }
}

function renderThemes() {
  const { list, current } = api.themes();
  const box = $("themes");
  box.replaceChildren();
  for (const [id, theme] of list) {
    const chip = document.createElement("button");
    chip.className = "theme-chip";
    chip.setAttribute("role", "radio");
    chip.setAttribute("aria-checked", String(id === current));
    const dot = document.createElement("i");
    dot.className = `theme-dot${theme.bg ? "" : " system"}`;
    if (theme.bg) dot.style.setProperty("--t-bg", theme.bg);
    dot.style.setProperty("--t-accent", theme.accent);
    chip.append(dot, theme.name);
    chip.addEventListener("click", async () => {
      await api.chooseTheme(id);
      if (theme.accent) setAccent(theme.accent);
      renderThemes();
    });
    box.append(chip);
  }
}
renderThemes();

for (const [name, color] of ACCENTS) {
  const b = document.createElement("button");
  b.className = "swatch";
  b.title = name;
  b.setAttribute("aria-label", name);
  b.dataset.color = color;
  b.style.setProperty("--c", color);
  b.addEventListener("click", () => setAccent(color));
  $("swatches").append(b);
}
setAccent(api.getString("jace.theme.accent", "#3ddc84"));

for (const [id, pref, fallback] of [
  ["compact", "jace.theme.compact", false],
  ["floating", "jace.theme.floatingContent", true],
  ["animation", "jace.startup.animation", true],
]) {
  const box = $(id);
  box.checked = api.getBool(pref, fallback);
  box.addEventListener("change", () => api.setBool(pref, box.checked));
}

// ------------------------------------------------------------------ startup

const JACE_HOME = "chrome://jace/content/newtab/newtab.html";

function startChoice() {
  const page = api.getInt("browser.startup.page", 1);
  if (page === 3) return "restore";
  const home = api.getString("browser.startup.homepage", "");
  return !home || home === "about:home" || home === JACE_HOME ? "jace" : "site";
}

function setStart(choice) {
  if (choice === "restore") {
    api.setInt("browser.startup.page", 3);
  } else {
    api.setInt("browser.startup.page", 1);
    if (choice === "jace") api.clearPref("browser.startup.homepage");
    else saveStartUrl();
  }
  renderStart(choice);
}

function saveStartUrl() {
  let url = $("start-url").value.trim();
  if (!url) return;
  if (!/^[a-z]+:/i.test(url)) url = `https://${url}`;
  try {
    new URL(url);
    api.setString("browser.startup.homepage", url);
  } catch {}
}

function renderStart(choice = startChoice()) {
  for (const b of document.querySelectorAll(".start-choice")) {
    b.setAttribute("aria-pressed", String(b.dataset.start === choice));
  }
  $("start-url").hidden = choice !== "site";
  if (choice === "site") {
    const home = api.getString("browser.startup.homepage", "");
    if (home && home !== "about:home" && home !== JACE_HOME && !$("start-url").value) $("start-url").value = home;
    $("start-url").focus();
  }
}

for (const b of document.querySelectorAll(".start-choice")) {
  b.addEventListener("click", () => setStart(b.dataset.start));
}
$("start-url").addEventListener("change", saveStartUrl);
$("start-url").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    saveStartUrl();
    document.querySelector('[data-step="start"] [data-next]').click();
  }
});
renderStart();

// ------------------------------------------------------------------ search

let engineTries = 0;
async function renderEngines() {
  const box = $("engines");
  let engines = [];
  let error = null;
  try {
    engines = await api.engines();
  } catch (e) {
    error = e;
    console.error("Jace setup: search engines", e);
  }
  box.replaceChildren();
  if (!engines.length) {
    const note = document.createElement("p");
    note.className = "small";
    note.textContent = engineTries < 5 ? "Loading search engines…" : `Couldn't load the search engines${error ? ` (${error.message ?? error})` : ""}. You can pick one later in Settings.`;
    box.append(note);
    if (engineTries++ < 5) setTimeout(renderEngines, 1500);
    return;
  }
  for (const engine of engines) {
    const b = document.createElement("button");
    b.className = "engine";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(engine.isDefault));
    b.append(engineIconNode(engine, api.engineIcon));
    b.append(engine.name);
    b.addEventListener("click", async () => {
      await api.setEngine(engine.name);
      renderEngines();
    });
    box.append(b);
  }
}
renderEngines();
$("suggest").checked = api.getSuggest();
$("suggest").addEventListener("change", (e) => api.setSuggest(e.target.checked));

// ------------------------------------------------------------------ install

if (installOffer) {
  const mac = installOffer.os === "mac";
  placeLogo($("install-logo"));
  $("install-folder").textContent = mac ? "Applications" : "Apps menu";
  $("install-title").textContent = installOffer.installed ? "Update the installed Jace Browser" : "Install Jace Browser";
  $("install-lead").textContent = mac
    ? `You opened Jace Browser from the download. Install it in ${installOffer.where} so it's always there, with no "damaged app" warnings.`
    : `You're running Jace Browser from the download. Install it to ${installOffer.where}, your applications menu and app center, so it's always there.`;
  for (const o of installOffer.options) {
    const label = document.createElement("label");
    label.className = "switch";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.id = `install-${o.id}`;
    box.checked = o.checked;
    const track = document.createElement("span");
    track.className = "track";
    label.append(box, track, ` ${o.label}`);
    $("install-options").append(label);
  }
  $("install-now").addEventListener("click", async (e) => {
    const button = e.target;
    button.disabled = true;
    button.textContent = "Installing…";
    $("install-result").textContent = "";
    const options = Object.fromEntries(installOffer.options.map((o) => [o.id, $(`install-${o.id}`).checked]));
    try {
      const done = await api.install(options);
      document.querySelector('[data-step="install"]').classList.add("install-done");
      $("install-result").textContent = "Installed. Starting the installed Jace Browser…";
      button.textContent = "Installed";
      // The installed copy opens (setup continues there) and this one closes.
      setTimeout(() => done.relaunch(), 1200);
    } catch (err) {
      button.disabled = false;
      button.textContent = "Try again";
      $("install-result").textContent = `Couldn't install: ${err.message ?? err}`;
    }
  });
}

// ------------------------------------------------------------------ import

$("import").addEventListener("click", async (e) => {
  e.target.disabled = true;
  try {
    await api.importData();
    $("import-result").textContent = "Done? Hit Continue. You can import again later from the Bookmarks menu.";
    document.querySelector('[data-step="import"] [data-next]').textContent = "Continue";
  } catch (err) {
    $("import-result").textContent = `Couldn't open the import window: ${err.message ?? err}`;
  } finally {
    e.target.disabled = false;
  }
});

// ------------------------------------------------------------------ account

let accountHasSync = null;

async function renderAccount() {
  const profile = api.profile;
  $("account-out").hidden = !!profile;
  $("account-in").hidden = !profile;
  if (!profile) return;
  $("name").textContent = profile.name;
  $("handle").textContent = `@${profile.username}`;
  if (profile.picture && /^https:/.test(profile.picture)) $("avatar").src = profile.picture;
  const storage = await api.storageInfo();
  const hasKey = !!storage && (await api.hasKey());
  $("storage-pick").hidden = !!storage;
  $("passphrase-form").hidden = !storage || hasKey;
  $("sync-on").hidden = !hasKey;
  $("account-next").textContent = hasKey ? "Continue" : "Skip sync";
  if (!storage) {
    renderStorageButtons();
    return;
  }
  if (!hasKey) {
    accountHasSync ??= await api.accountHasSync().catch(() => false);
    $("passphrase-help").textContent = accountHasSync
      ? "Enter the sync passphrase you use on your other devices. You'll be signed in to your sites here too."
      : "Pick a sync passphrase. It encrypts your data so only your devices can read it; you'll type it once on each new device.";
    $("passphrase2").hidden = !!accountHasSync;
  }
}

function renderStorageButtons() {
  const box = $("storage-buttons");
  box.replaceChildren();
  const add = (label, fn, disabled = false) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.disabled = disabled;
    b.addEventListener("click", async () => {
      b.disabled = true;
      $("account-error").textContent = "";
      try {
        await fn();
        accountHasSync = null;
        await renderAccount();
      } catch (err) {
        $("account-error").textContent = err.message ?? String(err);
      } finally {
        b.disabled = disabled;
      }
    });
    box.append(b);
  };
  add("Jace Cloud", () => api.connectJaceCloud());
  // The privacy-minded ones need an address and app password: set up in Settings.
  add("Koofr, pCloud, Nextcloud…", async () => api.openSyncSettings());
  for (const p of api.storageProviders()) add(p.label, () => api.connectStorage(p.id), !p.ready);
}

// Coming back from Settings (WebDAV set up there): show the next step.
window.addEventListener("focus", () => renderAccount().catch(() => {}));

$("sign-in").addEventListener("click", async (e) => {
  e.target.disabled = true;
  $("account-error").textContent = "";
  try {
    await api.signIn();
  } catch (err) {
    $("account-error").textContent = err.message ?? String(err);
  } finally {
    e.target.disabled = false;
  }
});

$("passphrase-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("account-error").textContent = "";
  const pass = $("passphrase").value;
  if (!accountHasSync && pass !== $("passphrase2").value) {
    $("account-error").textContent = "The two passphrases don't match.";
    return;
  }
  const button = e.target.querySelector("button");
  button.disabled = true;
  try {
    await api.setPassphrase(pass);
    $("passphrase").value = $("passphrase2").value = "";
    await renderAccount();
    $("sync-on").hidden = false;
    $("passphrase-form").hidden = true;
  } catch (err) {
    $("account-error").textContent = err.message ?? String(err);
  } finally {
    button.disabled = false;
  }
});

api.onAccountChange(() => renderAccount());
renderAccount();

// ------------------------------------------------------------------ default browser

$("make-default").addEventListener("click", async (e) => {
  e.target.disabled = true;
  try {
    const ok = await api.makeDefault();
    $("default-result").textContent = ok
      ? "Jace Browser is your default browser."
      : "Finish in the window your system opened, then hit Continue.";
    document.querySelector('[data-step="default"] [data-next]').textContent = "Continue";
  } catch (err) {
    $("default-result").textContent = `Couldn't change it: ${err.message ?? err}`;
  } finally {
    e.target.disabled = false;
  }
});

// ------------------------------------------------------------------ done

function burst() {
  const box = $("burst");
  box.replaceChildren();
  const colors = ACCENTS.map(([, c]) => c);
  for (let i = 0; i < 70; i++) {
    const p = document.createElement("i");
    const angle = Math.random() * Math.PI * 2;
    const dist = 140 + Math.random() * 260;
    p.style.setProperty("--c", colors[i % colors.length]);
    p.style.setProperty("--x", `${Math.cos(angle) * dist}px`);
    p.style.setProperty("--y", `${Math.sin(angle) * dist + 120}px`);
    p.style.setProperty("--r", `${Math.random() * 720 - 360}deg`);
    p.style.setProperty("--d", `${Math.random() * 180}ms`);
    box.append(p);
  }
}

$("finish").addEventListener("click", () => api.finish());

// ------------------------------------------------------------------ start

const start = steps.findIndex((s) => `#${s.dataset.step}` === location.hash);
show(start > 0 ? start : 0);

/** An engine's icon: the picture, or its first letter until the picture loads. */
function engineIconNode(engine, loadIcon) {
  const show = (src) => {
    const img = document.createElement("img");
    img.alt = "";
    img.src = src;
    img.addEventListener("error", () => img.replaceWith(letter()));
    return img;
  };
  const letter = () => {
    const span = document.createElement("span");
    span.className = "engine-letter";
    span.textContent = (engine.name || "?").charAt(0).toUpperCase();
    return span;
  };
  if (engine.icon) return show(engine.icon);
  const node = letter();
  loadIcon?.(engine.name)
    ?.then((src) => src && node.isConnected && node.replaceWith(show(src)))
    .catch(() => {});
  return node;
}
