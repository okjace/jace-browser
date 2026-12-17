/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// about:jace (a privileged chrome page) - Jace account, sync, look, WebUSB, DRM.

const { JaceAccount } = ChromeUtils.importESModule("chrome://jace/content/JaceAccount.sys.mjs");
const { JaceSync } = ChromeUtils.importESModule("chrome://jace/content/sync/JaceSync.sys.mjs");
const { JaceUSBService } = ChromeUtils.importESModule("chrome://jace/content/usb/JaceUSBService.sys.mjs");
const { JaceUpdates } = ChromeUtils.importESModule("chrome://jace/content/JaceUpdates.sys.mjs");
const { JaceProfiles } = ChromeUtils.importESModule("chrome://jace/content/JaceProfiles.sys.mjs");
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const { JaceThemes, THEMES, customTheme } = ChromeUtils.importESModule("chrome://jace/content/JaceThemes.sys.mjs");
const { JaceSearch } = ChromeUtils.importESModule("chrome://jace/content/JaceSearch.sys.mjs");
const { JaceAddonOffer } = ChromeUtils.importESModule("chrome://jace/content/sync/JaceAddonOffer.sys.mjs");

const $ = (id) => document.getElementById(id);

// One settings page: inside the browser's settings (about:preferences#jace)
// this page is embedded; opened on its own, it forwards there.
const embedded = new URLSearchParams(location.search).has("embedded");
if (embedded) {
  document.documentElement.classList.add("embedded");
  // Inside a settings category: only the sections that belong there.
  const only = new URLSearchParams(location.search).get("only");
  if (only) {
    const keep = new Set(only.split(","));
    for (const section of document.querySelectorAll("main > section")) section.hidden = !keep.has(section.id);
  }
} else if (!new URLSearchParams(location.search).has("standalone")) {
  const section = location.hash.slice(1);
  location.replace(section ? `about:preferences?jace=${encodeURIComponent(section)}#jace` : "about:preferences#jace");
}
const browserWindow = () => window.browsingContext.topChromeWindow;

const ENGINE_LABELS = {
  bookmarks: "Bookmarks",
  history: "History (last 30 days)",
  passwords: "Passwords",
  cookies: "Site sign-ins (cookies)",
  tabs: "Open tabs",
  prefs: "Settings (look and a few preferences)",
  addons: "Add-on list",
};

function notice(text, isError = false) {
  const n = $("notice");
  n.textContent = text;
  n.classList.toggle("error", isError);
  n.hidden = !text;
  if (text) n.scrollIntoView({ block: "nearest" });
}

function item(label, title, actionLabel, action) {
  const row = document.createElement("div");
  row.className = "item";
  const span = document.createElement("span");
  span.textContent = label;
  if (title) span.title = title;
  row.append(span);
  if (actionLabel) {
    const b = document.createElement("button");
    b.textContent = actionLabel;
    b.addEventListener("click", action);
    row.append(b);
  }
  return row;
}

async function busy(button, fn) {
  button.disabled = true;
  try {
    await fn();
  } catch (e) {
    notice(e.message ?? String(e), true);
  } finally {
    button.disabled = false;
  }
}

// ---------------------------------------------------------------- account

function renderAccount() {
  const profile = JaceAccount.profile;
  $("account-signed-out").hidden = !!profile;
  $("account-signed-in").hidden = !profile;
  $("sign-in").textContent = JaceAccount.signingIn ? "Finish signing in in the other tab…" : "Sign in with Jace";
  if (profile) {
    $("profile-name").textContent = profile.name;
    $("profile-handle").textContent = `@${profile.username}`;
    if (profile.picture && /^https:/.test(profile.picture)) $("avatar").src = profile.picture;
    else $("avatar").removeAttribute("src");
    $("device-name").value = JaceAccount.deviceName;
  }
}

$("sign-in").addEventListener("click", (e) =>
  busy(e.target, async () => {
    await JaceAccount.signIn(browserWindow());
    notice("Signed in. Now turn on sync below.");
  }),
);
$("sign-out").addEventListener("click", (e) => busy(e.target, () => JaceAccount.signOut()));
$("refresh-profile").addEventListener("click", (e) => busy(e.target, () => JaceAccount.refreshProfile()));
$("device-name").addEventListener("change", (e) => {
  JaceAccount.deviceName = e.target.value.trim();
});

// ---------------------------------------------------------------- sync

let accountHasSync = null;

let choosingStorage = false;

async function renderSync() {
  const signedIn = JaceAccount.signedIn;
  const status = JaceSync.status;
  const storage = signedIn ? await JaceSync.storageInfo() : null;
  const hasKey = !!storage && (await JaceSync.hasKey());
  const choose = signedIn && (!storage || choosingStorage);
  $("storage-choose").hidden = !choose;
  $("storage-cancel").hidden = !storage;
  $("storage-on").hidden = !storage || choose;
  $("passphrase-form").hidden = !storage || choose || hasKey;
  $("sync-on").hidden = !hasKey || choose;

  if (!signedIn) {
    $("sync-status").textContent = "Sign in to your Jace account to use sync.";
    return;
  }
  if (storage) $("storage-where").textContent = storage.where;
  if (choose) {
    renderStorageChoices();
    $("sync-status").textContent = "";
    return;
  }
  if (!hasKey) {
    if (accountHasSync === null) {
      accountHasSync = await JaceSync.accountHasSync().catch(() => false);
    }
    $("sync-status").textContent = "";
    $("passphrase-help").textContent = accountHasSync
      ? "You already use sync on another device. Enter the same sync passphrase to sync this browser too, and you'll be signed in to the sites you use there."
      : "Pick a sync passphrase. You'll type it once on each device you add.";
    $("passphrase-confirm-row").hidden = !!accountHasSync;
    $("passphrase").setAttribute("autocomplete", accountHasSync ? "current-password" : "new-password");
    return;
  }

  const when = status.lastSync ? new Date(status.lastSync).toLocaleString() : "not yet";
  $("sync-status").textContent =
    status.state === "syncing"
      ? "Syncing…"
      : status.state === "error"
        ? `Last sync had a problem: ${status.error}`
        : `Last synced: ${when}`;

  const engines = $("engines");
  engines.replaceChildren();
  for (const name of JaceSync.ENGINE_NAMES) {
    const label = document.createElement("label");
    label.className = "toggle";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = JaceSync.engineEnabled(name);
    box.addEventListener("change", () => JaceSync.setEngineEnabled(name, box.checked));
    const text = document.createElement("span");
    text.textContent = ENGINE_LABELS[name] ?? name;
    label.append(box, text);
    engines.append(label);
  }

  const tabs = $("remote-tabs");
  const devices = await JaceSync.remoteTabs();
  tabs.replaceChildren();
  for (const d of devices) {
    const head = document.createElement("div");
    head.className = "device";
    head.textContent = `${d.device} · ${new Date(d.modified).toLocaleString()}`;
    tabs.append(head);
    for (const t of d.tabs) {
      tabs.append(item(t.title || t.url, t.url, "Open", () => browserWindow().openTrustedLinkIn(t.url, "tab")));
    }
  }
  if (!devices.length) tabs.innerHTML = '<p class="muted">None yet.</p>';

  const addonsBox = $("remote-addons");
  const mine = new Set((await AddonManager.getAllAddons()).map((a) => a.id));
  const remote = await JaceSync.remoteAddons();
  addonsBox.replaceChildren();
  for (const d of remote) {
    const missing = d.addons.filter((a) => !mine.has(a.id));
    if (!missing.length) continue;
    const head = document.createElement("div");
    head.className = "device";
    head.textContent = d.device;
    addonsBox.append(head);
    for (const a of missing) {
      addonsBox.append(
        item(a.name, a.id, "Install", async (e) => {
          const button = e.target;
          button.disabled = true;
          button.textContent = "Installing…";
          try {
            await JaceAddonOffer.installFromAMO(a);
            button.textContent = "Installed";
          } catch (err) {
            // Not on addons.mozilla.org (or offline): show its page instead.
            button.textContent = "Install";
            button.disabled = false;
            notice(`Couldn't install ${a.name}: ${err.message}`, true);
            browserWindow().openTrustedLinkIn(`https://addons.mozilla.org/firefox/addon/${encodeURIComponent(a.id)}/`, "tab");
          }
        }),
      );
    }
  }
  if (!addonsBox.children.length) {
    addonsBox.innerHTML = remote.length
      ? '<p class="muted">You have them all.</p>'
      : '<p class="muted">No other device has shared its add-ons yet. Turn on "Add-on list" and press Sync now on that device.</p>';
  }
}

function renderStorageChoices() {
  const oauth = $("storage-oauth");
  oauth.replaceChildren();
  for (const p of JaceSync.storageProviders()) {
    const b = document.createElement("button");
    b.textContent = `Connect ${p.label}`;
    b.disabled = !p.ready;
    if (!p.ready) b.title = `This build of Jace Browser isn't set up for ${p.label} yet.`;
    b.addEventListener("click", () =>
      busy(b, async () => {
        notice(`Allow Jace in the ${p.label} tab that just opened…`);
        await JaceSync.connectStorage(p.id, browserWindow());
        choosingStorage = false;
        accountHasSync = null;
        notice(`Connected ${p.label}. Now enter your sync passphrase.`);
        renderSync();
      }),
    );
    oauth.append(b);
  }
  const select = $("webdav-preset");
  if (!select.options.length) {
    for (const [id, preset] of Object.entries(JaceSync.webdavPresets())) {
      select.append(new Option(preset.label, id));
    }
    showPreset();
  }
}

function showPreset() {
  const preset = JaceSync.webdavPresets()[$("webdav-preset").value];
  $("webdav-help").textContent = `${preset.about[0].toUpperCase()}${preset.about.slice(1)}. ${preset.help}`;
  $("webdav-url").value = preset.url;
}

$("use-jace-cloud").addEventListener("click", (e) =>
  busy(e.target, async () => {
    await JaceSync.connectJaceCloud();
    choosingStorage = false;
    accountHasSync = null;
    notice("Using Jace Cloud. Now enter your sync passphrase.");
    renderSync();
  }),
);
$("webdav-preset").addEventListener("change", showPreset);
$("webdav-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  await busy(e.submitter ?? e.target.querySelector("button"), async () => {
    const label = await JaceSync.connectWebDav({
      preset: $("webdav-preset").value,
      url: $("webdav-url").value,
      username: $("webdav-user").value.trim(),
      password: $("webdav-pass").value,
    });
    $("webdav-pass").value = "";
    choosingStorage = false;
    accountHasSync = null;
    notice(`Connected ${label}. Now enter your sync passphrase.`);
  });
  renderSync();
});
$("storage-change").addEventListener("click", () => {
  choosingStorage = true;
  renderSync();
});
$("storage-cancel").addEventListener("click", () => {
  choosingStorage = false;
  renderSync();
});

$("passphrase-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pass = $("passphrase").value;
  if (!accountHasSync && pass !== $("passphrase-confirm").value) {
    notice("The two passphrases don't match.", true);
    return;
  }
  await busy(e.submitter ?? e.target.querySelector("button"), async () => {
    const { created } = await JaceSync.setPassphrase(pass);
    $("passphrase").value = $("passphrase-confirm").value = "";
    notice(created ? "Sync is on. Use the same passphrase on your other devices." : "Sync is on. Your stuff is coming over now.");
  });
  renderSync();
});

$("sync-now").addEventListener("click", (e) => busy(e.target, () => JaceSync.syncNow({ force: true })));
$("forget-device").addEventListener("click", (e) =>
  busy(e.target, async () => {
    await JaceSync.forgetDevice();
    accountHasSync = null;
  }),
);
$("reset-sync").addEventListener("click", (e) =>
  busy(e.target, async () => {
    const where = (await JaceSync.storageInfo())?.label ?? "your storage";
    if (!window.confirm(`Delete everything Jace synced to ${where}? Your other devices keep their own copies but stop syncing until you set a new passphrase.`)) {
      return;
    }
    await JaceSync.resetAccountData();
    accountHasSync = false;
    notice(`Your synced data was deleted from ${where}.`);
  }),
);

// ---------------------------------------------------------------- look & prefs

for (const box of document.querySelectorAll("input[data-pref]")) {
  const pref = box.dataset.pref;
  const read = () => (box.checked = Services.prefs.getBoolPref(pref, false));
  read();
  Services.prefs.addObserver(pref, read);
  window.addEventListener("unload", () => Services.prefs.removeObserver(pref, read));
  box.addEventListener("change", () => {
    if (pref === "sidebar.verticalTabs" && box.checked) Services.prefs.setBoolPref("sidebar.revamp", true);
    Services.prefs.setBoolPref(pref, box.checked);
    if (pref === "media.eme.enabled") renderDrm();
  });
}

$("accent").value = Services.prefs.getStringPref("jace.theme.accent", "#3ddc84");
$("accent").addEventListener("input", (e) => Services.prefs.setStringPref("jace.theme.accent", e.target.value));
$("accent-reset").addEventListener("click", () => {
  const id = JaceThemes.id;
  const accent = id === "custom" ? customTheme().accent : THEMES[id].accent;
  Services.prefs.setStringPref("jace.theme.accent", accent ?? "#3ddc84");
  $("accent").value = Services.prefs.getStringPref("jace.theme.accent", "#3ddc84");
});
Services.prefs.addObserver("jace.theme.accent", () => ($("accent").value = Services.prefs.getStringPref("jace.theme.accent", "#3ddc84")));

// Sleeping tabs
{
  const select = $("sleep-after");
  const read = () => (select.value = String(Services.prefs.getIntPref("jace.tabs.sleepAfterMinutes", 15)));
  read();
  Services.prefs.addObserver("jace.tabs.sleepAfterMinutes", read);
  window.addEventListener("unload", () => Services.prefs.removeObserver("jace.tabs.sleepAfterMinutes", read));
  select.addEventListener("change", () => Services.prefs.setIntPref("jace.tabs.sleepAfterMinutes", Number(select.value)));
}

// Themes: Jace's own, a custom one, and add-on themes from addons.mozilla.org.
function renderThemes() {
  const box = $("themes");
  box.replaceChildren();
  const addon = JaceThemes.addonThemeActive;
  for (const [id, theme] of Object.entries(THEMES)) {
    const colors = id === "custom" ? customTheme() : theme;
    const card = document.createElement("button");
    card.className = "theme-card";
    card.setAttribute("role", "radio");
    card.setAttribute("aria-checked", String(!addon && JaceThemes.id === id));
    card.title = theme.note ?? theme.name;
    const preview = document.createElement("span");
    preview.className = `theme-preview${colors.bg ? "" : " system"}`;
    if (colors.bg) {
      for (const [k, v] of Object.entries({ bg: colors.bg, card: colors.card, fg: colors.fg, accent: colors.accent })) {
        preview.style.setProperty(`--t-${k}`, v);
      }
    } else {
      preview.style.setProperty("--t-accent", colors.accent);
      preview.style.setProperty("--t-fg", "#9aa1ad");
    }
    const name = document.createElement("span");
    name.className = "theme-name";
    name.textContent = theme.name;
    card.append(preview, name);
    card.addEventListener("click", () => JaceThemes.choose(id));
    box.append(card);
  }
  const custom = customTheme();
  $("custom-theme").hidden = addon || JaceThemes.id !== "custom";
  $("custom-bg").value = custom.bg;
  $("custom-fg").value = custom.fg;
  $("custom-accent").value = custom.accent;
  $("addon-theme-note").hidden = !addon;
}
renderThemes();
const stopThemes = JaceThemes.observe(renderThemes);
window.addEventListener("unload", stopThemes);
for (const [id, key] of [["custom-bg", "bg"], ["custom-fg", "fg"], ["custom-accent", "accent"]]) {
  $(id).addEventListener("input", (e) => JaceThemes.setCustom({ [key]: e.target.value }));
}
$("more-themes").addEventListener("click", () => {
  window.browsingContext.topChromeWindow.openTrustedLinkIn("https://addons.mozilla.org/firefox/themes/", "tab");
});

for (const [group, pref, fallback] of [
  ["tab-style", "jace.tabs.verticalStyle", "full"],
  ["window-controls", "jace.windowControls.style", "system"],
]) {
  const radios = document.querySelectorAll(`input[name="${group}"]`);
  const read = () => {
    const value = Services.prefs.getStringPref(pref, fallback);
    radios.forEach((r) => (r.checked = r.value === value));
  };
  read();
  Services.prefs.addObserver(pref, read);
  window.addEventListener("unload", () => Services.prefs.removeObserver(pref, read));
  radios.forEach((r) => r.addEventListener("change", () => r.checked && Services.prefs.setStringPref(pref, r.value)));
}

// ---------------------------------------------------------------- profiles

function renderProfiles() {
  const list = $("profile-list");
  list.replaceChildren();
  for (const p of JaceProfiles.list()) {
    const label = p.current ? `${p.name} (this window)` : p.running ? `${p.name} (open)` : p.name;
    list.append(
      item(label, null, p.current ? null : "Open", () => {
        try {
          JaceProfiles.open(p.name);
        } catch (e) {
          notice(e.message, true);
        }
      }),
    );
  }
}

$("new-profile").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await JaceProfiles.create($("new-profile-name").value);
    $("new-profile-name").value = "";
    renderProfiles();
  } catch (err) {
    notice(err.message, true);
  }
});
renderProfiles();

// ---------------------------------------------------------------- WebUSB

async function renderUsb() {
  $("usb-helper").textContent = JaceUSBService.helperInstalled()
    ? "The USB helper is installed."
    : "The USB helper is missing from this build, so WebUSB can't reach devices.";
  const perms = await JaceUSBService.allPermissions();
  const list = $("usb-permissions");
  list.replaceChildren();
  for (const [origin, devices] of Object.entries(perms)) {
    for (const d of devices) {
      list.append(
        item(`${origin} — ${d.label}`, d.key, "Remove", async () => {
          await JaceUSBService.revoke(origin, d.key);
          renderUsb();
        }),
      );
    }
  }
  if (!list.children.length) list.innerHTML = '<p class="muted">None.</p>';
}

// ---------------------------------------------------------------- DRM

async function renderDrm() {
  const addon = await AddonManager.getAddonByID("gmp-widevinecdm").catch(() => null);
  let text;
  if (!Services.prefs.getBoolPref("media.eme.enabled", false)) {
    text = "DRM is off.";
  } else if (addon?.version && addon.version !== "null") {
    text = `Widevine ${addon.version} is installed${addon.isActive ? "" : " but turned off in Add-ons → Plugins"}.`;
  } else if (addon) {
    text = "Widevine will download the first time a site needs it.";
  } else {
    text = "Widevine isn't available in this build.";
  }
  $("widevine").textContent = text;
}

$("widevine-check").addEventListener("click", (e) =>
  busy(e.target, async () => {
    const { GMPInstallManager } = ChromeUtils.importESModule("resource://gre/modules/GMPInstallManager.sys.mjs");
    const result = await new GMPInstallManager().simpleCheckAndInstall();
    notice(result?.status === "nothing-new-to-install" ? "Widevine is up to date." : "Widevine checked; it's downloading if it was missing.");
    setTimeout(renderDrm, 3000);
  }),
);

// ---------------------------------------------------------------- about

$("versions").textContent = `Jace Browser ${JaceUpdates.currentVersion}, based on Firefox ${Services.appinfo.version}.`;
if (JaceUpdates.managedByJaceOS) {
  // Jace OS updates Jace Browser: no own updater here, its button opens Jace OS's.
  $("check-updates").textContent = "Check for updates in Jace OS";
  document.querySelector('#about [data-pref="jace.update.auto"]')?.closest("label")?.setAttribute("hidden", "");
}
$("check-updates").addEventListener("click", (e) =>
  busy(e.target, async () => {
    if (JaceUpdates.managedByJaceOS) {
      $("update-result").textContent = JaceUpdates.openJaceOSUpdates()
        ? "Opened Jace OS's updates."
        : "Jace OS updates Jace Browser: open Settings, then Updates.";
      return;
    }
    const result = await JaceUpdates.check(browserWindow());
    $("update-result").textContent = !result
      ? "You have the newest version."
      : result.ready
        ? `Version ${result.latest} is downloaded and installs when you quit (or use "Restart to update" in the bar at the top).`
        : `Version ${result.latest} is available (see the bar at the top of the window).`;
  }),
);

$("update-kind").textContent = JaceUpdates.managedByJaceOS
  ? "Jace OS keeps Jace Browser up to date (Settings, then Updates)."
  : JaceUpdates.installKind
  ? ""
  : "This copy can't replace itself (the portable .zip or .tar.xz), so updates open the download instead.";
$("run-setup").addEventListener("click", () => {
  const { jacePageURL } = ChromeUtils.importESModule("chrome://jace/content/JaceCompat.sys.mjs");
  browserWindow().openTrustedLinkIn(jacePageURL("jace-setup"), "tab");
});

// ---------------------------------------------------------------- live updates

function renderAll() {
  renderAccount();
  renderSync().catch((e) => notice(e.message, true));
}

const observer = { observe: () => renderAll() };
Services.obs.addObserver(observer, "jace-account-changed");
Services.obs.addObserver(observer, "jace-sync-status");
window.addEventListener("unload", () => {
  Services.obs.removeObserver(observer, "jace-account-changed");
  Services.obs.removeObserver(observer, "jace-sync-status");
});

if (location.hash === "#signed-in") notice("You're signed in to Jace. You can close the sign-in tab.");
if (location.hash === "#sign-in-failed") notice("Signing in to Jace didn't work. Try again.", true);
if (location.hash === "#welcome") notice("Welcome to Jace Browser! Sign in with Jace to bring over your stuff from your other devices.");

renderAll();
renderUsb();
renderDrm();

// ---------------------------------------------------------------- search

async function renderEngines() {
  const box = $("search-engines");
  let engines = [];
  try {
    engines = await JaceSearch.engines();
  } catch (e) {
    console.warn("Jace: search engines", e);
  }
  box.replaceChildren();
  if (!engines.length) {
    const note = document.createElement("p");
    note.className = "muted";
    note.textContent = "Loading search engines…";
    box.append(note);
    setTimeout(renderEngines, 1500);
    return;
  }
  for (const engine of engines) {
    const b = document.createElement("button");
    b.className = "engine-option";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(engine.isDefault));
    b.append(engineIconNode(engine, (name) => JaceSearch.iconFor(name)));
    b.append(engine.name);
    b.addEventListener("click", () => JaceSearch.setDefault(engine.name).then(renderEngines));
    box.append(b);
  }
}
renderEngines();
window.addEventListener("unload", JaceSearch.onChange(renderEngines));
$("search-suggest").checked = JaceSearch.suggestionsOn;
$("search-suggest").addEventListener("change", (e) => (JaceSearch.suggestionsOn = e.target.checked));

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
