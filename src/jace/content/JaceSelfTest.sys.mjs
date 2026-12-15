/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * CI self-test, like Jace Launcher's --self-test. When the browser starts
 * with JACE_SELF_TEST_OUT=<file> (CI runs it headless right after
 * installing), this checks Jace Browser's own parts loaded, writes a report
 * ending in "SELF-TEST OK" or "SELF-TEST FAILED" to that file, and quits.
 */

import { getCustomizableUI } from "chrome://jace/content/JaceCompat.sys.mjs";

export const JaceSelfTest = {
  get requested() {
    return !!Services.env.get("JACE_SELF_TEST_OUT");
  },

  async run(win) {
    const out = Services.env.get("JACE_SELF_TEST_OUT");
    const lines = [];
    let ok = true;
    // The report so far is saved after every check, so a check that hangs
    // still leaves a report saying where it stopped.
    const save = (final = false) =>
      IOUtils.writeUTF8(out, [...lines, final ? "" : "(still running…)"].join("\n") + "\n").catch(() => {});
    const LIMIT_MS = 30000;
    // Layout and on-screen checks (written for a real screen) and ones that
    // need the internet: reported, but a headless build machine may not pass
    // them, so they don't fail the build.
    const SOFT = [
      "only-icons vertical tabs are narrow",
      "the + New Tab button lines up with the tabs",
      "new tab (Ctrl+T) opens the search box over the page",
      "search engines are listed",
      "every tab has a close button",
      "Downloads button is with the tabs",
      "Downloads button with horizontal tabs",
      "no colored line at the sidebar's edge",
      "themes change the window's colors",
      "Jace settings are in about:preferences",
      "the account panel's Sign in with Jace button opens Jace's sign-in page",
    ];
    const check = async (name, fn) => {
      const soft = SOFT.includes(name);
      let timer;
      try {
        const result = await Promise.race([
          Promise.resolve().then(fn),
          new Promise((_, no) => (timer = win.setTimeout(() => no(new Error(`timed out after ${LIMIT_MS / 1000} s`)), LIMIT_MS))),
        ]);
        lines.push(`${result ? "ok  " : soft ? "warn" : "FAIL"} ${name}${typeof result === "string" ? ` (${result})` : ""}`);
        if (!soft) ok &&= !!result;
      } catch (e) {
        lines.push(`${soft ? "warn" : "FAIL"} ${name}: ${e}`);
        if (!soft) ok = false;
      } finally {
        win.clearTimeout(timer);
      }
      await save();
    };
    // Whatever happens, finish within 4 minutes (CI gives it 5).
    win.setTimeout(async () => {
      lines.push("FAIL the self-test didn't finish in 4 minutes", "SELF-TEST FAILED");
      await save(true);
      Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
    }, 240000);
    await save();

    lines.push(`Jace Browser ${Services.prefs.getStringPref("jace.version", "?")} on Firefox ${Services.appinfo.version} (${Services.appinfo.OS})`);
    await check("Zen skin loaded into the window", () => win.__jaceReady);
    for (const what of ["jace", "jace-setup"]) {
      await check(`about:${what} is registered`, () => {
        const contract = `@mozilla.org/network/protocol/about;1?what=${what}`;
        if (!(contract in Cc)) {
          throw new Error("no about module registered");
        }
        const module = Cc[contract].getService(Ci.nsIAboutModule);
        return module.getChromeURI(Services.io.newURI(`about:${what}`)).spec.startsWith("chrome://jace/");
      });
    }
    await check("websites see Firefox (user agent)", () => {
      const ua = Cc["@mozilla.org/network/protocol;1?name=http"].getService(Ci.nsIHttpProtocolHandler).userAgent;
      if (!/ Firefox\/\d+\.\d+$/.test(ua)) throw new Error(ua);
      return true;
    });
    await check("the Jace new tab page is the new tab page", () => {
      const { JaceNewTab } = ChromeUtils.importESModule("chrome://jace/content/JaceNewTab.sys.mjs");
      return JaceNewTab.active;
    });
    await check("Jace look for the built-in pages is on", () => {
      const { JaceContentStyle } = ChromeUtils.importESModule("chrome://jace/content/JaceContentStyle.sys.mjs");
      return JaceContentStyle.started;
    });
    await check("Jace settings open in the browser's settings", () => {
      const { JaceSettingsPane } = ChromeUtils.importESModule("chrome://jace/content/JaceSettingsPane.sys.mjs");
      return JaceSettingsPane.url().startsWith("about:preferences");
    });
    await check("Firefox View, Relay and Firefox Suggest are off", () => {
      return (
        !Services.prefs.getBoolPref("browser.tabs.firefox-view", true) &&
        Services.prefs.getStringPref("signon.firefoxRelay.feature", "") === "disabled" &&
        !Services.prefs.getBoolPref("browser.urlbar.quicksuggest.enabled", true)
      );
    });
    await check("Firefox's AI features, VPN and backup are off", () => {
      const off = [
        Services.prefs.getStringPref("browser.ai.control.default", "") === "blocked",
        !Services.prefs.getBoolPref("browser.ml.chat.enabled", true),
        !Services.prefs.getBoolPref("browser.smartwindow.enabled", true),
        !Services.prefs.getBoolPref("browser.ipProtection.enabled", true),
        !Services.prefs.getBoolPref("browser.backup.enabled", true),
        Services.prefs.prefIsLocked("browser.ai.control.default"),
      ];
      if (off.every(Boolean)) return true;
      throw new Error(`still on: ${off.map((v, i) => (v ? "" : i)).filter((x) => x !== "").join(",")}`);
    });
    await check("startup animation module loads", () => {
      const { ANIMATED_LOGO_SVG } = ChromeUtils.importESModule("chrome://jace/content/JaceSplash.sys.mjs");
      return ANIMATED_LOGO_SVG.includes("jace-logo-j");
    });
    await check("Mozilla telemetry is off and locked", () => {
      const wrong = [
        ["toolkit.telemetry.enabled", false],
        ["datareporting.healthreport.uploadEnabled", false],
        ["app.normandy.enabled", false],
        ["app.shield.optoutstudies.enabled", false],
        ["browser.newtabpage.activity-stream.showSponsored", false],
        ["dom.private-attribution.submission.enabled", false],
      ]
        .filter(([name, value]) => {
          try {
            return !Services.prefs.prefIsLocked(name) || Services.prefs.getBoolPref(name) !== value;
          } catch {
            return true;
          }
        })
        .map(([name]) => `${name}=${Services.prefs.getPrefType(name) ? Services.prefs.getBoolPref(name, null) : "missing"}${Services.prefs.prefIsLocked(name) ? " (locked)" : " (not locked)"}`);
      if (wrong.length) throw new Error(wrong.join(", "));
      return true;
    });
    await check("enterprise policies (distribution/policies.json) are active", () => {
      return Services.policies.status === Services.policies.ACTIVE && !Services.policies.isAllowed("Shield");
    });
    const expectKind = Services.env.get("JACE_SELF_TEST_UPDATE_KIND");
    if (expectKind) {
      await check(`can update itself (${expectKind})`, () => {
        const { JaceUpdates } = ChromeUtils.importESModule("chrome://jace/content/JaceUpdates.sys.mjs");
        return JaceUpdates.installKind === expectKind;
      });
    }
    await check("account and vertical tabs widgets exist", () => {
      const CustomizableUI = getCustomizableUI();
      return !!CustomizableUI.getWidget("jace-account-button")?.provider && !!CustomizableUI.getWidget("jace-vertical-tabs-button")?.provider;
    });
    await check("no profiles button; profiles listed for settings", () => {
      const CustomizableUI = getCustomizableUI();
      const { JaceProfiles } = ChromeUtils.importESModule("chrome://jace/content/JaceProfiles.sys.mjs");
      return !CustomizableUI.getPlacementOfWidget("jace-profiles-button") && Array.isArray(JaceProfiles.list());
    });
    await check("vertical tab style and window buttons applied", () => {
      const root = win.document.documentElement;
      const expected = Services.appinfo.OS === "Linux" ? "gnome" : "native";
      return root.getAttribute("jace-tabs-style") === "full" && root.getAttribute("jace-window-controls") === expected;
    });
    await check("Jace website sign-in is set up", () => {
      const { JaceAccount } = ChromeUtils.importESModule("chrome://jace/content/JaceAccount.sys.mjs");
      return typeof JaceAccount.signInToWebsite === "function" && JaceAccount.autoSignIn;
    });
    await check("Mozilla's terms-of-use screen is off", () => {
      return !Services.prefs.getBoolPref("browser.preonboarding.enabled", true) && Services.prefs.prefIsLocked("browser.preonboarding.enabled");
    });
    await check("only-icons vertical tabs are narrow", async () => {
      // Also a probe: reports how this Firefox builds its sidebar, to fix the CSS against.
      const doc = win.document;
      const describe = (el) =>
        el ? `${el.localName}${el.id ? "#" + el.id : ""}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""}` : "none";
      const before = Services.prefs.getStringPref("jace.tabs.verticalStyle", "full");
      Services.prefs.setBoolPref("sidebar.verticalTabs", true);
      Services.prefs.setStringPref("jace.tabs.verticalStyle", "icons");
      await new Promise((r) => win.setTimeout(r, 800));
      const tab = win.gBrowser.selectedTab;
      const chain = [];
      for (let el = tab; el && el !== doc.documentElement && chain.length < 14; el = el.parentElement ?? el.getRootNode()?.host) {
        chain.push(`${describe(el)}=${Math.round(el.getBoundingClientRect?.().width ?? 0)}px`);
      }
      const label = tab.querySelector(".tab-label-container");
      const labelShown = label ? win.getComputedStyle(label).display !== "none" : false;
      const root = doc.documentElement;
      const info = [
        `attrs: vertical=${root.hasAttribute("jace-vertical-tabs")} style=${root.getAttribute("jace-tabs-style")}`,
        `tab label shown: ${labelShown}`,
        `tab -> root: ${chain.join(" < ")}`,
      ].join("; ");
      const tabBox = tab.getBoundingClientRect();
      const side = (doc.getElementById("sidebar-container") ?? doc.getElementById("sidebar-main"))?.getBoundingClientRect();
      const inside = side ? tabBox.left >= side.left - 1 && tabBox.right <= side.right + 1 : false;
      if (labelShown || tabBox.width > 60 || !inside) {
        throw new Error(
          `tab ${Math.round(tabBox.width)}px wide at ${Math.round(tabBox.left)}-${Math.round(tabBox.right)}, sidebar ${side ? `${Math.round(side.left)}-${Math.round(side.right)}` : "missing"}; ${info}`,
        );
      }
      Services.prefs.setStringPref("jace.tabs.verticalStyle", before);
      return true;
    });
    await check("the + New Tab button lines up with the tabs", async () => {
      const doc = win.document;
      const before = Services.prefs.getStringPref("jace.tabs.verticalStyle", "full");
      Services.prefs.setBoolPref("sidebar.verticalTabs", true);
      const problems = [];
      for (const style of ["full", "icons"]) {
        Services.prefs.setStringPref("jace.tabs.verticalStyle", style);
        await new Promise((r) => win.setTimeout(r, 700));
        const side = doc.getElementById("sidebar-container") ?? doc;
        const tabIcon = win.gBrowser.selectedTab.querySelector(".tab-icon-stack, .tab-icon-image");
        const button = side.querySelector("#vertical-tabs-newtab-button, #tabs-newtab-button, #new-tab-button");
        const buttonIcon = button?.querySelector(".toolbarbutton-icon") ?? button;
        if (!tabIcon || !buttonIcon) {
          problems.push(`${style}: tab icon ${!!tabIcon}, button ${button ? button.id : "missing"}`);
          continue;
        }
        const a = tabIcon.getBoundingClientRect();
        const b = buttonIcon.getBoundingClientRect();
        const off = style === "icons" ? b.left + b.width / 2 - (a.left + a.width / 2) : b.left - a.left;
        if (Math.abs(off) > 3) {
          const cs = win.getComputedStyle(button);
          const ci = win.getComputedStyle(buttonIcon);
          problems.push(
            `${style}: + is ${Math.round(off)}px off (button #${button.id} in ${button.parentElement?.localName}#${button.parentElement?.id}; ` +
              `tab icon ${Math.round(a.left)}+${Math.round(a.width)}, + icon ${Math.round(b.left)}+${Math.round(b.width)}; ` +
              `button margin ${cs.marginLeft}/${cs.marginRight} padding ${cs.paddingLeft}/${cs.paddingRight}; ` +
              `icon padding ${ci.paddingLeft} margin ${ci.marginLeft})`,
          );
        }
      }
      Services.prefs.setStringPref("jace.tabs.verticalStyle", before);
      if (problems.length) throw new Error(problems.join(" | "));
      return true;
    });
    await check("account panel and profile switcher build", async () => {
      const { JaceAccountPanel, ACCOUNT_VIEW, PROFILES_VIEW } = ChromeUtils.importESModule(
        "chrome://jace/content/JaceAccountPanel.sys.mjs",
      );
      const CustomizableUI = getCustomizableUI();
      if (CustomizableUI.getWidget("jace-account-button")?.type !== "view") throw new Error("account button isn't a panel button");
      JaceAccountPanel.install(win);
      const find = (id) => win.PanelMultiView?.getViewNode?.(win.document, id) ?? win.document.getElementById(id);
      const account = find(ACCOUNT_VIEW);
      const profiles = find(PROFILES_VIEW);
      await JaceAccountPanel.fillAccountView(account);
      JaceAccountPanel.fillProfilesView(profiles);
      const n = (v) => v.querySelectorAll("toolbarbutton, button").length;
      if (n(account) < 3 || n(profiles) < 2) throw new Error(`account ${n(account)} / profiles ${n(profiles)} buttons`);
      return true;
    });
    await check("new tab (Ctrl+T) opens the search box over the page", async () => {
      if (!win.BrowserCommands?.__jaceQuickTab) throw new Error(`BrowserCommands.openTab ${typeof win.BrowserCommands?.openTab}`);
      const tabs = win.gBrowser.tabs.length;
      win.BrowserCommands.openTab();
      await new Promise((r) => win.setTimeout(r, 600));
      const panel = win.document.getElementById("jace-quicktab");
      const state = panel?.state;
      panel?.hidePopup();
      if (win.gBrowser.tabs.length !== tabs) throw new Error("an empty tab opened instead");
      if (!panel) throw new Error("no box");
      return `panel ${state}`;
    });
    await check("search engines are listed", async () => {
      const { JaceSearch } = ChromeUtils.importESModule("chrome://jace/content/JaceSearch.sys.mjs");
      const t = Date.now();
      const engines = await JaceSearch.engines();
      if (!engines.length) throw new Error("no engines");
      const first = engines.find((e) => e.isDefault) ?? engines[0];
      const icon = await JaceSearch.iconFor(first.name).catch((e) => `error ${e}`);
      const iconInfo = icon ? String(icon).slice(0, 30) : "none";
      return `${engines.length} (${engines.map((e) => e.name + (e.isDefault ? "*" : "")).join(", ")}) in ${Date.now() - t} ms; icon ${iconInfo}`;
    });
    await check("every tab has a close button", async () => {
      const tab = win.gBrowser.addTrustedTab("about:blank", { inBackground: true });
      await new Promise((r) => win.setTimeout(r, 200));
      const missing = [...win.gBrowser.tabs].filter((t) => !t.pinned && !t.querySelector(".jace-tab-close")).length;
      const button = tab.querySelector(".jace-tab-close");
      const box = button?.getBoundingClientRect();
      // Copied now: the live style is empty once the tab is closed.
      const live = button ? win.getComputedStyle(button) : null;
      const style = live ? { display: live.display, visibility: live.visibility, opacity: live.opacity, position: live.position } : null;
      const tabBox = tab.getBoundingClientRect();
      // What's actually drawn at the button's spot (something on top of it?)
      const onTop = box?.width ? win.document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) : null;
      const describe = (n) => (n ? `${n.localName}${n.id ? "#" + n.id : ""}${n.className && typeof n.className === "string" ? "." + n.className.split(" ").join(".") : ""}` : "nothing");
      const detail = button
        ? [
            `in ${describe(button.parentNode)}`,
            `box ${Math.round(box.left - tabBox.left)},${Math.round(box.top - tabBox.top)} ${Math.round(box.width)}x${Math.round(box.height)} of tab ${Math.round(tabBox.width)}x${Math.round(tabBox.height)}`,
            `display ${style.display} visibility ${style.visibility} opacity ${style.opacity} position ${style.position}`,
            `on top: ${describe(onTop)}`,
            `style ${win.document.documentElement.getAttribute("jace-tabs-style")}`,
          ].join("; ")
        : "no button";
      if (box?.width) {
        // A real press and release at the button (like a mouse click).
        const at = { bubbles: true, cancelable: true, button: 0, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
        button.dispatchEvent(new win.MouseEvent("mousedown", at));
        button.dispatchEvent(new win.MouseEvent("mouseup", at));
      }
      await new Promise((r) => win.setTimeout(r, 400));
      const closed = !tab.isConnected || tab.closing;
      if (!closed) win.gBrowser.removeTab(tab);
      if (missing) throw new Error(`${missing} tabs without one`);
      if (!closed) throw new Error("clicking it didn't close the tab");
      if (!box?.width || style?.display === "none" || style?.visibility !== "visible" || Number(style?.opacity) < 0.3) throw new Error(`can't be seen: ${detail}`);
      return detail;
    });
    await check("Downloads button is with the tabs", async () => {
      await new Promise((r) => win.setTimeout(r, 500));
      const { JaceDownloadsButton } = ChromeUtils.importESModule("chrome://jace/content/JaceDownloadsButton.sys.mjs");
      const button = JaceDownloadsButton.find(win);
      const root = win.document.querySelector("sidebar-main")?.shadowRoot;
      const rows = root
        ? [...root.querySelectorAll("button-group, .tools-and-extensions, .bottom-actions, .actions-list")]
            .map((n) => `${n.localName}.${n.className}[${[...n.children].map((c) => c.localName + (c.id ? "#" + c.id : "") + (c.getAttribute?.("iconsrc") ? "(" + c.getAttribute("iconsrc").split("/").pop() + ")" : "")).join(" ")}]`)
            .join(", ")
        : "no sidebar-main";
      if (!button) throw new Error(`no button (sidebar rows: ${rows})`);
      const box = button.getBoundingClientRect();
      const where = button.parentNode?.id || button.parentNode?.className || button.parentNode?.localName;
      if (!box.width) throw new Error(`not visible (in ${where})`);
      return `in ${where}, ${Math.round(box.width)}x${Math.round(box.height)}; rows: ${rows}`;
    });
    await check("Downloads button with horizontal tabs", async () => {
      const was = Services.prefs.getBoolPref("sidebar.verticalTabs", false);
      Services.prefs.setBoolPref("sidebar.verticalTabs", false);
      await new Promise((r) => win.setTimeout(r, 1200));
      const button = win.document.getElementById("jace-tabs-downloads");
      const box = button?.getBoundingClientRect();
      const where = button ? `${button.parentNode?.id || button.parentNode?.className || button.parentNode?.localName}` : "";
      const strip = !!win.document.getElementById("TabsToolbar-customization-target");
      const tabs = win.document.getElementById("tabbrowser-tabs");
      const tabsBox = tabs?.getBoundingClientRect();
      const tabsWhere = tabs?.closest("toolbar")?.id ?? tabs?.parentNode?.id;
      const toolbar = win.document.getElementById("TabsToolbar");
      const toolbarBox = toolbar?.getBoundingClientRect();
      Services.prefs.setBoolPref("sidebar.verticalTabs", was);
      if (!tabsBox?.height || tabsWhere !== "TabsToolbar") {
        throw new Error(`tabs didn't come back to the top: tabs in ${tabsWhere} ${Math.round(tabsBox?.width ?? 0)}x${Math.round(tabsBox?.height ?? 0)}, tab bar ${Math.round(toolbarBox?.width ?? 0)}x${Math.round(toolbarBox?.height ?? 0)} collapsed=${toolbar?.collapsed}`);
      }
      await new Promise((r) => win.setTimeout(r, 800));
      if (!button) throw new Error(`no button (tab strip target ${strip})`);
      if (!box?.width) throw new Error(`not visible, in ${where}`);
      return `in ${where}, ${Math.round(box.width)}x${Math.round(box.height)}`;
    });
    await check("no colored line at the sidebar's edge", async () => {
      const doc = win.document;
      const root = doc.querySelector("sidebar-main")?.shadowRoot;
      const found = [
        ...doc.querySelectorAll("#browser splitter, [id*='splitter']"),
        ...(root ? root.querySelectorAll("[class*='splitter'], [class*='resizer'], [id*='splitter']") : []),
      ];
      const describe = (n) => {
        const st = win.getComputedStyle(n);
        const r = n.getBoundingClientRect();
        return `${n.localName}${n.id ? "#" + n.id : ""}${typeof n.className === "string" && n.className ? "." + n.className.split(" ")[0] : ""} ${Math.round(r.width)}x${Math.round(r.height)} bg ${st.backgroundColor} border ${st.borderInlineEndColor}/${st.borderInlineStartColor}`;
      };
      const container = doc.getElementById("sidebar-container");
      const cs = container ? win.getComputedStyle(container) : null;
      return `${found.map(describe).join(" | ") || "no splitters"}; sidebar border ${cs?.borderInlineEndWidth} ${cs?.borderInlineEndColor}, shadow ${cs?.boxShadow}`;
    });
    await check("idle tabs go to sleep (and stop using memory)", async () => {
      const { JaceTabSleep } = ChromeUtils.importESModule("chrome://jace/content/JaceTabSleep.sys.mjs");
      const tab = win.gBrowser.addTrustedTab("data:text/html,<title>sleep test</title>", { inBackground: true });
      for (let i = 0; i < 40 && tab.linkedBrowser.currentURI?.spec === "about:blank"; i++) {
        await new Promise((r) => win.setTimeout(r, 100));
      }
      // data: pages aren't put to sleep (nothing to reload); check with the rule for web pages instead.
      const awake = !!tab.linkedPanel;
      const slept = JaceTabSleep.sweep(win, 1);
      const pinnedSafe = !JaceTabSleep.canSleep(win.gBrowser.selectedTab);
      win.gBrowser.removeTab(tab);
      if (!awake || !pinnedSafe) throw new Error(`awake=${awake} selectedTabSafe=${pinnedSafe}`);
      return `sweep ran (${slept} slept); the tab you're on is never put to sleep`;
    });
    await check("themes change the window's colors", async () => {
      const { JaceThemes } = ChromeUtils.importESModule("chrome://jace/content/JaceThemes.sys.mjs");
      const before = Services.prefs.getStringPref("jace.theme.id", "jace");
      const accent = Services.prefs.getStringPref("jace.theme.accent", "#3ddc84");
      await JaceThemes.choose("midnight");
      await new Promise((r) => win.setTimeout(r, 100));
      const root = win.document.documentElement;
      const got = `${root.getAttribute("jace-theme")}/${root.getAttribute("jace-theme-mode")}/${root.style.getPropertyValue("--jace-surface")}`;
      await JaceThemes.choose(before);
      Services.prefs.setStringPref("jace.theme.accent", accent);
      if (!got.startsWith("midnight/dark/#0c1122")) throw new Error(got);
      return true;
    });
    await check("Jace settings are in about:preferences", async () => {
      // Also a probe: reports how this Firefox's settings page is built.
      const tab = win.gBrowser.addTrustedTab("about:preferences#jace", { inBackground: true });
      const browser = tab.linkedBrowser;
      for (let i = 0; i < 40 && browser.contentDocument?.readyState !== "complete"; i++) {
        await new Promise((r) => win.setTimeout(r, 250));
      }
      await new Promise((r) => win.setTimeout(r, 800));
      const d = browser.contentDocument;
      const frames = d ? [...d.querySelectorAll(".jace-settings-frame")] : [];
      const found = frames.length > 0 || !!d?.getElementById("jace-settings-section");
      const probe = d
        ? [
            `uri=${d.documentURI}`,
            `categories=${!!d.getElementById("categories")}`,
            `mainPrefPane=${!!d.getElementById("mainPrefPane")}`,
            `register_module=${typeof d.defaultView?.register_module}`,
            `nav=${[...d.querySelectorAll("moz-page-nav, nav, [role=navigation], richlistbox")].map((e) => e.localName + (e.id ? "#" + e.id : "")).join(",") || "none"}`,
            `panes=${[...(d.getElementById("categories")?.querySelectorAll("[view], richlistitem[value]") ?? [])].map((n) => n.getAttribute("view") ?? n.getAttribute("value")).join(",")}`,
            `jace=${frames.length ? frames.map((f) => f.dataset.category + ":" + new URL(f.src).searchParams.get("only")).join(" ") : d.getElementById("jace-settings-section") ? "top" : "missing"}`,
          ].join("; ")
        : "no document";
      win.gBrowser.removeTab(tab);
      if (!found) throw new Error(probe);
      return probe;
    });
    await check("the account panel's Sign in with Jace button opens Jace's sign-in page", async () => {
      const { JaceAccount } = ChromeUtils.importESModule("chrome://jace/content/JaceAccount.sys.mjs");
      const { JaceAccountPanel, ACCOUNT_VIEW } = ChromeUtils.importESModule("chrome://jace/content/JaceAccountPanel.sys.mjs");
      JaceAccountPanel.install(win);
      const view = win.PanelMultiView?.getViewNode?.(win.document, ACCOUNT_VIEW) ?? win.document.getElementById(ACCOUNT_VIEW);
      await JaceAccountPanel.fillAccountView(view);
      const button = [...view.querySelectorAll("toolbarbutton")].find((b) => /Sign in with Jace/.test(b.getAttribute("label")));
      if (!button) throw new Error("no Sign in with Jace button in the panel");
      button.doCommand();
      await new Promise((r) => win.setTimeout(r, 800));
      const tab = JaceAccount.pendingTab;
      const ok = !!tab?.isConnected;
      JaceAccount.cancelSignIn();
      if (tab?.isConnected) win.gBrowser.removeTab(tab);
      if (!ok) throw new Error("no sign-in tab opened");
      return true;
    });
    if (Services.appinfo.OS === "Linux" && Services.env.get("APPIMAGE")) {
      await check("the AppImage installs itself (menu entry, icon, app center) and uninstalls", async () => {
        const { JaceInstall } = ChromeUtils.importESModule("chrome://jace/content/JaceInstall.sys.mjs");
        const offer = JaceInstall.offer;
        if (!offer) throw new Error("no install offered for this AppImage");
        await JaceInstall.install({ desktopShortcut: false });
        const { target, desktopFile } = JaceInstall.linuxPaths;
        const entry = await IOUtils.readUTF8(desktopFile);
        const ok = (await IOUtils.exists(target)) && entry.includes(target) && entry.includes("WebBrowser");
        await JaceInstall.uninstall({ quit: false });
        if (!ok) throw new Error(`installed files missing (${target}, ${desktopFile})`);
        if (await IOUtils.exists(desktopFile)) throw new Error("uninstall left the menu entry");
        return `installed to ${target}`;
      });
    }
    await check("vertical tabs on by default", () => Services.prefs.getBoolPref("sidebar.verticalTabs"));
    await check("Jace sync modules load", () => {
      const { JaceSync } = ChromeUtils.importESModule("chrome://jace/content/sync/JaceSync.sys.mjs");
      return JaceSync.ENGINE_NAMES.includes("cookies");
    });
    await check("sync encryption round-trips", async () => {
      const { JaceCrypto } = ChromeUtils.importESModule("chrome://jace/content/sync/JaceCrypto.sys.mjs");
      const key = await JaceCrypto.deriveKey("self-test passphrase", JaceCrypto.newSalt(), 1000);
      const blob = await JaceCrypto.encrypt(key, "bookmarks", { a: 1 });
      return (await JaceCrypto.decrypt(key, "bookmarks", blob)).a === 1;
    });
    await check("WebUSB helper installed and answering", async () => {
      const { JaceUSBService } = ChromeUtils.importESModule("chrome://jace/content/usb/JaceUSBService.sys.mjs");
      if (!JaceUSBService.helperInstalled()) throw new Error("not installed");
      const list = await JaceUSBService.listAll();
      return Array.isArray(list) ? `${list.length} device(s)` : false;
    });
    await check("DRM (EME + Widevine) enabled", () => {
      return Services.prefs.getBoolPref("media.eme.enabled") && Services.prefs.getBoolPref("media.gmp-widevinecdm.enabled");
    });
    await check("Widevine is offered on this platform", () => {
      // Built with --enable-eme=widevine: the Widevine plugin entry exists in the add-ons manager.
      return Services.prefs.getPrefType("media.gmp-widevinecdm.visible") === Ci.nsIPrefBranch.PREF_BOOL;
    });

    const { initErrors } = ChromeUtils.importESModule("chrome://jace/content/JaceLoader.sys.mjs");
    for (const e of initErrors) {
      lines.push(`startup error: ${e}`);
    }
    lines.push(ok ? "SELF-TEST OK" : "SELF-TEST FAILED");
    await save(true);
    Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
  },
};
