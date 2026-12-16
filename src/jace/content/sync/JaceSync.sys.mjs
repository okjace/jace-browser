/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Jace sync: keeps bookmarks, history, passwords, cookies (site sign-ins),
 * open tabs, a few settings, and the add-on list the same on every Jace
 * Browser signed in to the same Jace account.
 *
 * Storage is where the person chooses (JaceStorage): Jace Cloud (Jace's own
 * sync server, as before - and where existing sync stays), a WebDAV server
 * (Koofr, pCloud, Nextcloud, ...), or their own Google Drive or Dropbox. One
 * encrypted blob per collection, with a version for optimistic concurrency. Encryption is JaceCrypto; merging is JaceMerge; what each collection
 * contains is JaceEngines.
 *
 * The first time, the person connects their storage (Google Drive, Dropbox,
 * Koofr, pCloud, a Nextcloud, ...) and picks a sync passphrase. On each
 * other device they connect the same storage and enter the same passphrase
 * once; after that sync (and the sign-ins to every site they were signed in
 * to) just happens.
 */

import { JaceAccount } from "chrome://jace/content/JaceAccount.sys.mjs";
import { JaceSecrets } from "chrome://jace/content/JaceSecrets.sys.mjs";
import { JaceSettingsPane } from "chrome://jace/content/JaceSettingsPane.sys.mjs";
import { JaceCrypto } from "chrome://jace/content/sync/JaceCrypto.sys.mjs";
import { threeWayMerge, sameRecord } from "chrome://jace/content/sync/JaceMerge.sys.mjs";
import { ENGINES } from "chrome://jace/content/sync/JaceEngines.sys.mjs";
import {
  PROVIDERS,
  JACE_CLOUD,
  WEBDAV_PRESETS,
  webdavAccount,
  providerReady,
  makeAuth,
  makeStorage,
  newSignIn,
  authorizeUrl,
  codeFromRedirect,
  finishSignIn,
  revoke,
} from "chrome://jace/content/sync/JaceStorage.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const KEY_SECRET = "sync-key";
const STORAGE_SECRET = "sync-storage";
// Where Google / Dropbox send the person back after they allow access. Nothing
// listens there: the request is caught before it leaves the browser.
const STORAGE_REDIRECT_URI = "http://localhost:47231/jace-sync-connected";
const CONNECT_TIMEOUT_MS = 10 * 60 * 1000;
const PREF_STATUS = "jace.sync.status";
const DEVICE_STALE_MS = 30 * 24 * 60 * 60 * 1000;
export const SYNC_STATUS_TOPIC = "jace-sync-status";

export class JaceSyncError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function baseFile(name) {
  return PathUtils.join(PathUtils.profileDir, "jace-sync", `${name}.json`);
}

async function readBase(name) {
  try {
    return await IOUtils.readJSON(baseFile(name));
  } catch {
    return {};
  }
}

async function writeBase(name, data) {
  await IOUtils.makeDirectory(PathUtils.join(PathUtils.profileDir, "jace-sync"), { ignoreExisting: true });
  await IOUtils.writeJSON(baseFile(name), data, { tmpPath: `${baseFile(name)}.tmp` });
}

/**
 * What this device knows about each collection in storage: { [name]: { version,
 * uploaded } } (plus the small keys record itself, as `keys.payload`). The
 * saved copy (base) is what the storage had at `version`, so when nothing
 * changed the copy is used instead of downloading it again.
 */
function metaFile() {
  return PathUtils.join(PathUtils.profileDir, "jace-sync", "_meta.json");
}

async function readMeta() {
  try {
    return await IOUtils.readJSON(metaFile());
  } catch {
    return {};
  }
}

async function writeMeta(meta) {
  await IOUtils.makeDirectory(PathUtils.join(PathUtils.profileDir, "jace-sync"), { ignoreExisting: true });
  await IOUtils.writeJSON(metaFile(), meta, { tmpPath: `${metaFile()}.tmp` });
}

/**
 * Upload a changed collection at most this often (unless you press Sync
 * now). Each upload is a whole collection, and history and cookies change constantly
 * while you browse, so their changes are batched longer.
 */
const UPLOAD_EVERY_MS = { history: 15 * 60 * 1000, cookies: 15 * 60 * 1000 };
const UPLOAD_EVERY_DEFAULT_MS = 5 * 60 * 1000;

async function clearBases() {
  await IOUtils.remove(PathUtils.join(PathUtils.profileDir, "jace-sync"), { recursive: true, ignoreAbsent: true });
}

/** The app IDs Jace Browser was built with (from GitHub secrets; see docs). */
function storageConfig() {
  const pref = (name) => Services.prefs.getStringPref(name, "");
  return {
    google: { clientId: pref("jace.sync.google.clientId"), clientSecret: pref("jace.sync.google.clientSecret") },
    dropbox: { clientId: pref("jace.sync.dropbox.appKey") },
  };
}

async function loadTokens() {
  const text = await JaceSecrets.get(STORAGE_SECRET);
  try {
    if (text) return JSON.parse(text);
  } catch {}
  // Sync set up before storage could be chosen lives on Jace Cloud: keep it there.
  if (await JaceSecrets.get(KEY_SECRET)) {
    const account = { provider: "jace" };
    await saveTokens(account);
    return account;
  }
  return null;
}

/** Jace Cloud talks to Jace's server with the Jace account. */
const jaceAccess = {
  fetch: (path, options) => JaceAccount.fetch(path, options),
  deviceName: () => JaceAccount.deviceName,
};

async function saveTokens(tokens) {
  await JaceSecrets.set(STORAGE_SECRET, JSON.stringify(tokens));
}

let storageCache = null;

async function storage() {
  const tokens = await loadTokens();
  if (!tokens) {
    throw new JaceSyncError("no_storage", "Choose where to keep your sync data first.");
  }
  if (storageCache?.provider !== tokens.provider) {
    const auth = makeAuth(storageConfig(), { load: loadTokens, save: saveTokens });
    storageCache = { provider: tokens.provider, storage: makeStorage(tokens, auth, jaceAccess) };
  }
  return storageCache.storage;
}

/**
 * Downloads a collection. With `knownVersion` (the version this device has a
 * copy of), nothing is downloaded if it hasn't changed: { notModified: true }
 * then, and the copy is used.
 */
async function getCollection(name, knownVersion = 0) {
  return (await storage()).get(name, knownVersion);
}

/** Returns the new version, or null on a version conflict. */
async function putCollection(name, payload, version) {
  return (await storage()).put(name, payload, version);
}

let timer = null;
let running = null;
let started = false;

function setStatus(patch) {
  const status = { ...JaceSync.status, ...patch };
  Services.prefs.setStringPref(PREF_STATUS, JSON.stringify(status));
  Services.obs.notifyObservers(null, SYNC_STATUS_TOPIC);
}

export const JaceSync = {
  ENGINE_NAMES: ENGINES.map((e) => e.name),

  /** { state: "idle"|"syncing"|"needs-passphrase"|"error"|"off", lastSync, error } */
  get status() {
    try {
      return JSON.parse(Services.prefs.getStringPref(PREF_STATUS, "{}"));
    } catch {
      return {};
    }
  },

  get enabled() {
    return Services.prefs.getBoolPref("jace.sync.enabled", true);
  },

  engineEnabled(name) {
    return Services.prefs.getBoolPref(`jace.sync.engine.${name}`, true);
  },

  setEngineEnabled(name, on) {
    Services.prefs.setBoolPref(`jace.sync.engine.${name}`, !!on);
  },

  async hasKey() {
    return !!(await JaceSecrets.get(KEY_SECRET));
  },

  /** Whether the connected Drive / Dropbox already has sync data (from another device). */
  async accountHasSync() {
    const keys = await getCollection("keys");
    return !!keys.version;
  },

  /** [{ id, label, where, ready }] - ready is false if this build has no app ID for it. */
  storageProviders() {
    const config = storageConfig();
    return Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, where: p.where, ready: providerReady(id, config) }));
  },

  /** WebDAV services offered (Koofr, pCloud, Nextcloud, other): { id: { label, about, url, help } }. */
  webdavPresets() {
    return WEBDAV_PRESETS;
  },

  /** "google", "dropbox", "webdav", or null when no storage is connected. */
  async storageProvider() {
    return (await loadTokens())?.provider ?? null;
  },

  /** { label, where } of Jace Cloud (Jace's own sync server). */
  get jaceCloud() {
    return JACE_CLOUD;
  },

  /** { provider, label, where } of the connected storage, or null. */
  async storageInfo() {
    const t = await loadTokens();
    if (!t) return null;
    if (t.provider === "jace") return { provider: "jace", ...JACE_CLOUD };
    if (t.provider === "webdav") return { provider: "webdav", label: t.label, where: `a "Jace Sync" folder on ${t.label} (${new URL(t.url).hostname})` };
    return { provider: t.provider, label: PROVIDERS[t.provider]?.label ?? t.provider, where: PROVIDERS[t.provider]?.where ?? "" };
  },

  /**
   * Keeps sync data on a WebDAV server (Koofr, pCloud, a Nextcloud, ...):
   * { preset, url, username, password }. Checks it works first.
   */
  async connectWebDav(details) {
    const account = webdavAccount(details);
    const test = makeStorage(account);
    await test.get("keys"); // makes the folder and proves the login works
    await this._useStorage(account);
    return account.label;
  },

  /** Keeps sync data on Jace Cloud (Jace's own sync server), as before. */
  async connectJaceCloud() {
    if (!JaceAccount.signedIn) {
      throw new JaceSyncError("signed_out", "Sign in to your Jace account first.");
    }
    await this._useStorage({ provider: "jace" });
    return JACE_CLOUD.label;
  },

  async _useStorage(account) {
    const old = await loadTokens();
    await saveTokens(account);
    storageCache = null;
    if (old && old.refresh && old.refresh !== account.refresh) {
      await revoke(old);
    }
    // New storage, new start: versions and the key belong to the old one.
    // (What's in the old storage stays there; "Delete my synced data" removes it.)
    await this.forgetDevice();
  },

  /**
   * Lets the person allow Jace to use their Google Drive or Dropbox (in a
   * new tab), then keeps sync data there. Switching storage starts this
   * device over: it asks for the sync passphrase again.
   */
  async connectStorage(provider, win) {
    const config = storageConfig();
    if (!providerReady(provider, config)) {
      throw new JaceSyncError("not_configured", `This build of Jace Browser can't use ${PROVIDERS[provider]?.label ?? provider} yet.`);
    }
    win ??= Services.wm.getMostRecentWindow("navigator:browser");
    if (!win) {
      throw new JaceSyncError("no_window", "Open a browser window first.");
    }
    const { verifier, challenge, state } = await newSignIn();
    const url = authorizeUrl(provider, config, { redirectUri: STORAGE_REDIRECT_URI, challenge, state });
    const redirected = await new Promise((resolve, reject) => {
      const observer = {
        observe: (subject) => {
          let channel;
          try {
            channel = subject.QueryInterface(Ci.nsIHttpChannel);
          } catch {
            return;
          }
          const spec = channel.URI.spec;
          if (!spec.startsWith(STORAGE_REDIRECT_URI) || new URL(spec).searchParams.get("state") !== state) {
            return;
          }
          channel.cancel(Cr.NS_BINDING_ABORTED);
          const browser = channel.loadInfo?.browsingContext?.top?.embedderElement;
          done();
          browser?.loadURI?.(Services.io.newURI(JaceSettingsPane.url("sync")), {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
          });
          resolve(spec);
        },
      };
      const timer = lazy.setTimeout(() => {
        done();
        reject(new JaceSyncError("timeout", "Connecting took too long. Try again."));
      }, CONNECT_TIMEOUT_MS);
      const done = () => {
        lazy.clearTimeout(timer);
        try {
          Services.obs.removeObserver(observer, "http-on-modify-request");
        } catch {}
      };
      Services.obs.addObserver(observer, "http-on-modify-request");
      const tab = win.gBrowser.addTrustedTab(url, { inBackground: false });
      win.gBrowser.selectedTab = tab;
    });
    const code = codeFromRedirect(redirected, state);
    const tokens = await finishSignIn(provider, config, { code, verifier, redirectUri: STORAGE_REDIRECT_URI });
    await this._useStorage(tokens);
    return provider;
  },

  /** Stops using the connected storage on this device (its data stays there). */
  async disconnectStorage() {
    const tokens = await loadTokens();
    // The key first: with a key and no storage, Jace Cloud would be assumed.
    await this.forgetDevice();
    await JaceSecrets.remove(STORAGE_SECRET);
    storageCache = null;
    await revoke(tokens);
    setStatus({ state: "needs-storage" });
  },

  /**
   * Sets this device's sync key from the passphrase. If the account has no
   * sync yet, this creates it; otherwise the passphrase must match the one
   * used on the other devices. Then syncs right away (which also signs this
   * browser in to the sites the person is signed in to elsewhere).
   */
  async setPassphrase(passphrase) {
    if (!JaceAccount.signedIn) {
      throw new JaceSyncError("signed_out", "Sign in to your Jace account first.");
    }
    if (typeof passphrase !== "string" || passphrase.length < 8) {
      throw new JaceSyncError("weak_passphrase", "Use a sync passphrase of at least 8 characters.");
    }
    const keys = await getCollection("keys");
    let created = false;
    if (keys.version) {
      const record = JaceCrypto.decodeKeysRecord(keys.payload);
      const key = await JaceCrypto.deriveKey(passphrase, record.salt, record.rounds);
      if (!(await JaceCrypto.checkKey(key, record))) {
        throw new JaceSyncError("wrong_passphrase", "That isn't the sync passphrase you used on your other devices.");
      }
      await JaceSecrets.set(KEY_SECRET, key);
    } else {
      const salt = JaceCrypto.newSalt();
      const key = await JaceCrypto.deriveKey(passphrase, salt);
      const record = await JaceCrypto.makeKeysRecord(key, salt);
      const version = await putCollection("keys", JaceCrypto.encodeKeysRecord(record), 0);
      if (version === null) {
        // Another device created sync at the same moment; use theirs.
        return this.setPassphrase(passphrase);
      }
      await JaceSecrets.set(KEY_SECRET, key);
      created = true;
    }
    await clearBases(); // first sync on this device merges everything
    setStatus({ state: "idle", error: null });
    this.syncNow({ force: true }).catch(() => {});
    return { created };
  },

  /** Deletes all synced data from the connected storage and forgets the key everywhere (other devices will ask for a new passphrase). */
  async resetAccountData() {
    await (await storage()).deleteAll();
    await this.forgetDevice();
  },

  /** Forgets the sync key and sync state on this device only. */
  async forgetDevice() {
    await JaceSecrets.remove(KEY_SECRET);
    await clearBases();
    setStatus({ state: "needs-passphrase", lastSync: null, error: null });
  },

  /** Other devices' open tabs: [{ device, tabs: [{url, title}], modified }]. */
  async remoteTabs() {
    return this._otherDevices("tabs");
  },

  /** Other devices' add-ons: [{ device, addons: [{id, name, type}], modified }]. */
  async remoteAddons() {
    return this._otherDevices("addons");
  },

  async _otherDevices(name) {
    const base = await readBase(name);
    return Object.entries(base)
      .filter(([id]) => id !== JaceAccount.deviceId)
      .map(([, v]) => v)
      .sort((a, b) => b.modified - a.modified);
  },

  start({ firstSyncDelayMs = 15_000 } = {}) {
    if (started) {
      return;
    }
    started = true;
    Services.obs.addObserver(() => this.forgetDevice().catch(() => {}), "jace-account-signed-out");
    // Only when someone signs in (the account notice also fires for profile
    // refreshes, which don't need a sync).
    let signedInAs = JaceAccount.profile?.sub ?? null;
    Services.obs.addObserver(() => {
      const now = JaceAccount.profile?.sub ?? null;
      if (now && now !== signedInAs) this.syncNow({ force: true }).catch(() => {});
      signedInAs = now;
    }, "jace-account-changed");
    this._schedule(firstSyncDelayMs);
  },

  stop() {
    if (timer) {
      lazy.clearTimeout(timer);
      timer = null;
    }
    started = false;
  },

  _schedule(delayMs) {
    if (timer) {
      lazy.clearTimeout(timer);
    }
    timer = lazy.setTimeout(async () => {
      timer = null;
      await this.syncNow().catch(() => {});
      if (started) {
        this._schedule(Services.prefs.getIntPref("jace.sync.intervalSeconds", 600) * 1000);
      }
    }, delayMs);
  },

  /**
   * Syncs every enabled engine. Concurrent calls share one run.
   * `force` (Sync now, signing in, setting the passphrase) uploads changes
   * right away instead of batching them.
   */
  syncNow({ force = false } = {}) {
    if (!running) {
      running = this._sync({ force }).finally(() => {
        running = null;
      });
    }
    return running;
  },

  async _sync({ force = false } = {}) {
    if (!this.enabled) {
      setStatus({ state: "off" });
      return;
    }
    if (!JaceAccount.signedIn) {
      return;
    }
    if (!(await loadTokens())) {
      setStatus({ state: "needs-storage" });
      return;
    }
    const key = await JaceSecrets.get(KEY_SECRET);
    if (!key) {
      setStatus({ state: "needs-passphrase" });
      return;
    }
    setStatus({ state: "syncing", error: null });
    try {
      // If someone reset sync or changed the passphrase on another device, stop and ask again.
      const meta = await readMeta();
      const keys = await getCollection("keys", meta.keys?.payload ? meta.keys.version : 0);
      const keysPayload = keys.notModified ? meta.keys.payload : keys.payload;
      if (!keys.version || !(await JaceCrypto.checkKey(key, JaceCrypto.decodeKeysRecord(keysPayload)))) {
        await this.forgetDevice();
        return;
      }
      if (!keys.notModified) {
        meta.keys = { version: keys.version, payload: keys.payload };
        await writeMeta(meta);
      }
      const errors = [];
      for (const engine of ENGINES) {
        if (!this.engineEnabled(engine.name)) {
          continue;
        }
        try {
          await this._syncEngine(engine, key, { force });
        } catch (e) {
          if (e?.code === "signed_out" || e?.code === "storage_signed_out") {
            throw e;
          }
          console.error(`Jace sync: ${engine.name} failed`, e);
          errors.push(`${engine.name}: ${e?.message ?? e}`);
        }
      }
      setStatus({ state: errors.length ? "error" : "idle", lastSync: Date.now(), error: errors.join("; ") || null });
    } catch (e) {
      setStatus({ state: e?.code === "signed_out" ? "off" : "error", error: String(e?.message ?? e) });
      throw e;
    }
  },

  async _syncEngine(engine, key, { force = false } = {}) {
    const ctx = { deviceId: JaceAccount.deviceId, deviceName: JaceAccount.deviceName };
    for (let attempt = 0; attempt < 3; attempt++) {
      const meta = await readMeta();
      const known = meta[engine.name];
      // Only download it if it changed since this device's copy.
      const remoteRec = await getCollection(engine.name, known?.version ?? 0);
      const remote = remoteRec.notModified
        ? await readBase(engine.name)
        : remoteRec.payload
          ? await JaceCrypto.decrypt(key, engine.name, remoteRec.payload)
          : {};
      const local = await engine.collect(ctx);

      let merged;
      let remoteChanged;
      if (engine.perDevice) {
        merged = { ...remote, ...local };
        const cutoff = Date.now() - DEVICE_STALE_MS;
        for (const [id, rec] of Object.entries(merged)) {
          if (id !== ctx.deviceId && (rec.modified ?? 0) < cutoff) {
            delete merged[id];
          }
        }
        remoteChanged =
          Object.keys(merged).length !== Object.keys(remote).length ||
          !sameRecord(remote[ctx.deviceId], local[ctx.deviceId]);
      } else {
        const base = remoteRec.notModified ? remote : await readBase(engine.name);
        const result = threeWayMerge({
          local,
          remote,
          base,
          retain: engine.retain ?? (() => true),
          localDeletionCounts: engine.localDeletionCounts ?? (() => true),
        });
        await engine.apply(result);
        merged = result.merged;
        remoteChanged = result.remoteChanged || !remoteRec.version;
      }

      if (remoteChanged) {
        // Batch: a collection uploaded a moment ago waits, and its changes go
        // up together with the next ones. (Its copy isn't updated, so the
        // changes are still seen as new next time.)
        const every = UPLOAD_EVERY_MS[engine.name] ?? UPLOAD_EVERY_DEFAULT_MS;
        if (!force && remoteRec.version && known?.uploaded && Date.now() - known.uploaded < every) {
          return;
        }
        const payload = await JaceCrypto.encrypt(key, engine.name, merged);
        const version = await putCollection(engine.name, payload, remoteRec.version);
        if (version === null) {
          continue; // another device wrote first: merge again with theirs
        }
        await writeBase(engine.name, merged);
        await writeMeta({ ...(await readMeta()), [engine.name]: { version, uploaded: Date.now() } });
        return;
      }
      // Nothing to upload: this device's copy is what the storage has at this version.
      await writeBase(engine.name, merged);
      if (!remoteRec.notModified || known?.version !== remoteRec.version) {
        await writeMeta({ ...(await readMeta()), [engine.name]: { version: remoteRec.version, uploaded: known?.uploaded ?? 0 } });
      }
      return;
    }
    throw new JaceSyncError("busy", "Another device kept syncing at the same time; will try again later.");
  },
};
