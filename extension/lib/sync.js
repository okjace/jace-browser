/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Jace sync for the extension: the same protocol as Jace Browser's JaceSync
 * (one encrypted blob per collection where the person chooses - Jace Cloud,
 * a WebDAV server, Google Drive or Dropbox; see storage.js - a version per
 * write, a three-way merge), so Firefox with the extension and
 * Jace Browser keep each other's bookmarks, history, tabs and site sign-ins
 * up to date. Collections the extension can't use (passwords, prefs,
 * add-ons) are left alone.
 */

import "./compat.js";
import { JaceCrypto } from "./crypto.js";
import { threeWayMerge, sameRecord } from "./merge.js";
import { ENGINES } from "./engines.js";
import { jaceFetch, profile, device, JaceError } from "./account.js";
import { get, set, remove, notify } from "./store.js";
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
} from "./storage.js";
import { STORAGE_APPS } from "./config.js";

const DEVICE_STALE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Upload a changed collection at most this often (unless Sync now is
 * pressed). Each upload is a whole collection, and history and cookies
 * change constantly while browsing, so their changes are batched longer.
 */
const UPLOAD_EVERY_MS = { history: 15 * 60 * 1000, cookies: 15 * 60 * 1000 };
const UPLOAD_EVERY_DEFAULT_MS = 5 * 60 * 1000;
export const ENGINE_NAMES = ENGINES.map((e) => e.name);

// The connected storage: { provider, ... } (tokens for Google / Dropbox, the
// address and app password for WebDAV), kept in this browser's extension storage.
const saveAccount = (account) => set("storageAccount", account);
async function loadAccount() {
  const account = await get("storageAccount", null);
  if (account) return account;
  // Sync set up before storage could be chosen lives on Jace Cloud: keep it there.
  if (await get("syncKey")) {
    await saveAccount({ provider: "jace" });
    return { provider: "jace" };
  }
  return null;
}

/** Jace Cloud talks to Jace's server with the Jace account. */
const jaceAccess = { fetch: jaceFetch, deviceName: async () => (await device()).name };
let storageCache = null;

async function storage() {
  const account = await loadAccount();
  if (!account) throw new JaceError("no_storage", "Choose where to keep your sync data first.");
  if (storageCache?.provider !== account.provider) {
    const auth = makeAuth(STORAGE_APPS, { load: loadAccount, save: saveAccount });
    storageCache = { provider: account.provider, storage: makeStorage(account, auth, jaceAccess) };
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

/** The new version, or null on a version conflict. */
async function putCollection(name, payload, version) {
  return (await storage()).put(name, payload, version);
}

/** [{ id, label, where, ready }] - ready is false if this build has no app ID for it. */
export function storageProviders() {
  return Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, where: p.where, ready: providerReady(id, STORAGE_APPS) }));
}

export function webdavPresets() {
  return WEBDAV_PRESETS;
}

/** { provider, label, where } of the connected storage, or null. */
export async function storageInfo() {
  const a = await loadAccount();
  if (!a) return null;
  if (a.provider === "jace") return { provider: "jace", ...JACE_CLOUD };
  if (a.provider === "webdav") return { provider: "webdav", label: a.label, where: `a "Jace Sync" folder on ${a.label} (${new URL(a.url).hostname})` };
  return { provider: a.provider, label: PROVIDERS[a.provider]?.label ?? a.provider, where: PROVIDERS[a.provider]?.where ?? "" };
}

async function useStorage(account) {
  const old = await loadAccount();
  await saveAccount(account);
  storageCache = null;
  if (old?.refresh && old.refresh !== account.refresh) await revoke(old);
  // New storage, new start: versions and the key belong to the old one.
  // (What's in the old storage stays there; "Delete my synced data" removes it.)
  await forgetDevice();
}

/** Keeps sync data on Jace Cloud (Jace's own sync server), as before. */
export async function connectJaceCloud() {
  if (!(await profile())) throw new JaceError("signed_out", "Sign in to your Jace account first.");
  await useStorage({ provider: "jace" });
  return JACE_CLOUD.label;
}

/** Lets the person allow Jace to use their Google Drive or Dropbox (the browser's sign-in window). */
export async function connectStorage(provider) {
  if (!providerReady(provider, STORAGE_APPS)) {
    throw new JaceError("not_configured", `This version of the Jace extension can't use ${PROVIDERS[provider]?.label ?? provider} yet.`);
  }
  const redirectUri = browser.identity.getRedirectURL("jace-sync");
  const { verifier, challenge, state } = await newSignIn();
  const redirected = await browser.identity.launchWebAuthFlow({
    url: authorizeUrl(provider, STORAGE_APPS, { redirectUri, challenge, state }),
    interactive: true,
  });
  const code = codeFromRedirect(redirected, state);
  await useStorage(await finishSignIn(provider, STORAGE_APPS, { code, verifier, redirectUri }));
  return provider;
}

/** Keeps sync data on a WebDAV server (Koofr, pCloud, a Nextcloud, ...). Checks it works first. */
export async function connectWebDav(details) {
  const account = webdavAccount(details);
  await makeStorage(account).get("keys"); // makes the folder and proves the login works
  await useStorage(account);
  return account.label;
}

export async function disconnectStorage() {
  const account = await loadAccount();
  // The key first: with a key and no storage, Jace Cloud would be assumed.
  await forgetDevice();
  await remove("storageAccount");
  storageCache = null;
  await revoke(account);
  await setStatus({ state: "needs-storage" });
}

export async function status() {
  return get("syncStatus", {});
}

async function setStatus(patch) {
  await set("syncStatus", { ...(await status()), ...patch });
  notify("sync-status");
}

export async function engineEnabled(name) {
  return get(`engine:${name}`, true);
}

export async function setEngineEnabled(name, on) {
  await set(`engine:${name}`, !!on);
}

export async function hasKey() {
  return !!(await get("syncKey"));
}

export async function accountHasSync() {
  return !!(await getCollection("keys")).version;
}

/** Same rules as Jace Browser: creates sync, or checks the passphrase matches the other devices'. */
export async function setPassphrase(passphrase) {
  if (!(await profile())) throw new JaceError("signed_out", "Sign in to your Jace account first.");
  if (typeof passphrase !== "string" || passphrase.length < 8) {
    throw new JaceError("weak_passphrase", "Use a sync passphrase of at least 8 characters.");
  }
  const keys = await getCollection("keys");
  let created = false;
  if (keys.version) {
    const record = JaceCrypto.decodeKeysRecord(keys.payload);
    const key = await JaceCrypto.deriveKey(passphrase, record.salt, record.rounds);
    if (!(await JaceCrypto.checkKey(key, record))) {
      throw new JaceError("wrong_passphrase", "That isn't the sync passphrase you used on your other devices.");
    }
    await set("syncKey", key);
  } else {
    const salt = JaceCrypto.newSalt();
    const key = await JaceCrypto.deriveKey(passphrase, salt);
    const version = await putCollection("keys", JaceCrypto.encodeKeysRecord(await JaceCrypto.makeKeysRecord(key, salt)), 0);
    if (version === null) return setPassphrase(passphrase);
    await set("syncKey", key);
    created = true;
  }
  await clearBases();
  await setStatus({ state: "idle", error: null });
  syncNow({ force: true }).catch(() => {});
  return { created };
}

async function clearBases() {
  const all = await browser.storage.local.get(null);
  // base:<name> = this device's copy of each collection; meta:<name> = which
  // version in storage that copy is ({ version, uploaded }).
  await remove(Object.keys(all).filter((k) => k.startsWith("base:") || k.startsWith("meta:")));
}

export async function forgetDevice() {
  await remove("syncKey");
  await clearBases();
  await setStatus({ state: "needs-passphrase", lastSync: null, error: null });
}

export async function resetAccountData() {
  await (await storage()).deleteAll();
  await forgetDevice();
}

/** Other devices' open tabs: [{ device, tabs: [{url, title}], modified }]. */
export async function remoteTabs() {
  const { id } = await device();
  const base = await get("base:tabs", {});
  return Object.entries(base)
    .filter(([deviceId]) => deviceId !== id)
    .map(([, v]) => v)
    .sort((a, b) => b.modified - a.modified);
}

/** Other devices' add-ons: [{ device, addons: [{id, name, type}], modified }]. */
export async function remoteAddons() {
  const { id } = await device();
  const base = await get("base:addons", {});
  return Object.entries(base)
    .filter(([deviceId]) => deviceId !== id)
    .map(([, v]) => v)
    .sort((a, b) => b.modified - a.modified);
}

let running = null;

/**
 * Syncs every enabled engine; concurrent calls share one run. `force` (Sync
 * now, signing in, setting the passphrase) uploads changes right away
 * instead of batching them.
 */
export function syncNow({ force = false } = {}) {
  running ??= runSync({ force }).finally(() => (running = null));
  return running;
}

async function runSync({ force = false } = {}) {
  if (!(await profile())) return;
  if (!(await loadAccount())) {
    await setStatus({ state: "needs-storage" });
    return;
  }
  const key = await get("syncKey");
  if (!key) {
    await setStatus({ state: "needs-passphrase" });
    return;
  }
  await setStatus({ state: "syncing", error: null });
  try {
    const knownKeys = await get("meta:keys");
    const keys = await getCollection("keys", knownKeys?.payload ? knownKeys.version : 0);
    const keysPayload = keys.notModified ? knownKeys.payload : keys.payload;
    if (!keys.version || !(await JaceCrypto.checkKey(key, JaceCrypto.decodeKeysRecord(keysPayload)))) {
      await forgetDevice(); // reset or passphrase changed on another device
      return;
    }
    if (!keys.notModified) await set("meta:keys", { version: keys.version, payload: keys.payload });
    const errors = [];
    for (const engine of ENGINES) {
      if (!(await engineEnabled(engine.name))) continue;
      try {
        await syncEngine(engine, key, { force });
      } catch (e) {
        if (e?.code === "signed_out" || e?.code === "storage_signed_out") throw e;
        console.error(`Jace sync: ${engine.name}`, e);
        errors.push(`${engine.name}: ${e?.message ?? e}`);
      }
    }
    await setStatus({ state: errors.length ? "error" : "idle", lastSync: Date.now(), error: errors.join("; ") || null });
  } catch (e) {
    await setStatus({ state: e?.code === "signed_out" ? "off" : "error", error: String(e?.message ?? e) });
    throw e;
  }
}

async function syncEngine(engine, key, { force = false } = {}) {
  const { id: deviceId, name: deviceName } = await device();
  for (let attempt = 0; attempt < 3; attempt++) {
    const known = await get(`meta:${engine.name}`);
    // Only download it if it changed since this device's copy.
    const remoteRec = await getCollection(engine.name, known?.version ?? 0);
    const remote = remoteRec.notModified
      ? await get(`base:${engine.name}`, {})
      : remoteRec.payload
        ? await JaceCrypto.decrypt(key, engine.name, remoteRec.payload)
        : {};
    const local = await engine.collect({ deviceId, deviceName });

    let merged;
    let remoteChanged;
    if (engine.perDevice) {
      merged = { ...remote, ...local };
      const cutoff = Date.now() - DEVICE_STALE_MS;
      for (const [id, rec] of Object.entries(merged)) {
        if (id !== deviceId && (rec.modified ?? 0) < cutoff) delete merged[id];
      }
      remoteChanged = Object.keys(merged).length !== Object.keys(remote).length || !sameRecord(remote[deviceId], local[deviceId]);
    } else {
      const result = threeWayMerge({
        local,
        remote,
        base: remoteRec.notModified ? remote : await get(`base:${engine.name}`, {}),
        retain: engine.retain ?? (() => true),
        localDeletionCounts: engine.localDeletionCounts ?? (() => true),
      });
      await engine.apply(result);
      merged = result.merged;
      remoteChanged = result.remoteChanged || !remoteRec.version;
    }

    if (remoteChanged) {
      // Batch: a collection uploaded a moment ago waits; its changes go up
      // with the next ones (the copy isn't updated, so they're still new).
      const every = UPLOAD_EVERY_MS[engine.name] ?? UPLOAD_EVERY_DEFAULT_MS;
      if (!force && remoteRec.version && known?.uploaded && Date.now() - known.uploaded < every) return;
      const version = await putCollection(engine.name, await JaceCrypto.encrypt(key, engine.name, merged), remoteRec.version);
      if (version === null) continue; // another device wrote first: merge again
      await set(`base:${engine.name}`, merged);
      await set(`meta:${engine.name}`, { version, uploaded: Date.now() });
      return;
    }
    // Nothing to upload: this device's copy is what the storage has at this version.
    await set(`base:${engine.name}`, merged);
    if (known?.version !== remoteRec.version) {
      await set(`meta:${engine.name}`, { version: remoteRec.version, uploaded: known?.uploaded ?? 0 });
    }
    return;
  }
  throw new JaceError("busy", "Another device kept syncing at the same time; will try again later.");
}
