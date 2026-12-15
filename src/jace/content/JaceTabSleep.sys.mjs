/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Sleeping tabs: a tab you haven't looked at for a while
 * (jace.tabs.sleepAfterMinutes, default 15; 0 = never) is unloaded, so it
 * stops using memory. It stays in the tab strip, dimmed, and loads again
 * when you click it, scrolled back to where you were.
 *
 * Never put to sleep: the tab you're on, pinned tabs, tabs playing sound,
 * using your camera, microphone or screen, and pages that would warn you
 * about losing what you typed (Firefox asks the page first).
 */

const PREF = "jace.tabs.sleepAfterMinutes";
const CHECK_EVERY_MS = 60 * 1000;

function sleepAfterMs() {
  const minutes = Services.prefs.getIntPref(PREF, 15);
  return minutes > 0 ? minutes * 60 * 1000 : 0;
}

function canSleep(tab) {
  const browser = tab.linkedBrowser;
  if (!browser || tab.selected || tab.pinned || tab.closing || tab.hasAttribute("pending")) return false;
  if (!tab.linkedPanel || !browser.isRemoteBrowser) return false; // already asleep, or a browser page
  if (tab.soundPlaying || tab.hasAttribute("sharing") || tab.hasAttribute("pictureinpicture")) return false;
  const spec = browser.currentURI?.spec ?? "";
  return /^(https?|file):/.test(spec);
}

// Tabs opened in the background and never looked at have no "last viewed"
// time: they count from when Jace first saw them.
const firstSeen = new WeakMap();

function idleFor(tab, now) {
  if (!firstSeen.has(tab)) firstSeen.set(tab, now);
  const viewed = tab.lastAccessed > 0 && tab.lastAccessed !== Infinity ? tab.lastAccessed : 0;
  return now - Math.max(viewed, firstSeen.get(tab));
}

/** Puts a window's idle tabs to sleep; returns how many. */
function sweep(win, olderThanMs = sleepAfterMs()) {
  const gBrowser = win.gBrowser;
  if (!gBrowser || !olderThanMs) return 0;
  const now = Date.now();
  let slept = 0;
  for (const tab of gBrowser.tabs) {
    if (!canSleep(tab)) continue;
    if (idleFor(tab, now) < olderThanMs) continue;
    try {
      // discardBrowser asks the page first (it stays awake if it would warn about unsaved input).
      if (gBrowser.discardBrowser(tab)) slept++;
    } catch (e) {
      console.warn("Jace: couldn't put a tab to sleep", e);
    }
  }
  return slept;
}

export const JaceTabSleep = {
  sweep,
  canSleep,

  /** Checks this window's tabs every minute while it's open. */
  watch(win) {
    if (win.__jaceTabSleep) return;
    const timer = win.setInterval(() => {
      try {
        sweep(win);
      } catch (e) {
        console.warn("Jace: sleeping tabs", e);
      }
    }, CHECK_EVERY_MS);
    win.__jaceTabSleep = timer;
    win.addEventListener("unload", () => win.clearInterval(timer), { once: true });
  },
};
