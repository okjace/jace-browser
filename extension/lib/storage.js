// Generated from src/jace/content/sync/JaceStorage.sys.mjs by extension/tools/sync-shared.py. Edit the original.
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Where Jace sync keeps its (end-to-end encrypted) data, as the person
 * chooses: Jace Cloud (Jace's own sync server, /api/oauth/sync, as before),
 * a WebDAV server - privacy-minded services like Koofr, pCloud or a
 * Nextcloud (their own, or one from Murena, Disroot, Hetzner, ...) - or their
 * own Google Drive or Dropbox (a private app folder only Jace can see). Shared by Jace Browser and the Jace
 * extension (extension/tools/sync-shared.py copies it), and only uses
 * fetch and WebCrypto, so tests/storage.test.mjs runs it under Node.
 *
 * Each collection is one file, "<name>.jace", holding the encrypted payload.
 * A collection's "version" is Jace Cloud's version number or an opaque
 * string (Dropbox's rev, Google Drive's or the WebDAV server's ETag), and 0
 * when it doesn't exist; a write only succeeds if the
 * file is still at the version the device last read, so two devices writing
 * at once never overwrite each other (the slower one merges and tries again).
 *
 *   const storage = makeStorage(account, auth, jace); // account: saved when connecting;
 *                                                     // auth: makeAuth(); jace: Jace Cloud access
 *   await storage.get("bookmarks", knownVersion)    // { version, payload, notModified? }
 *   await storage.put("bookmarks", payload, version) // new version, or null on conflict
 *   await storage.deleteAll()
 */

export class JaceStorageError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Jace's own sync server: needs only the Jace account. */
export const JACE_CLOUD = {
  label: "Jace Cloud",
  where: "Jace Cloud (Jace's own sync server)",
};

/** The services, their sign-in addresses, and what Jace asks for. */
export const PROVIDERS = {
  google: {
    label: "Google Drive",
    where: "a hidden app folder in your Google Drive (it doesn't show among your files)",
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    revoke: "https://oauth2.googleapis.com/revoke",
    // Only Jace's own app folder: Jace can't see any of your other files.
    scope: "https://www.googleapis.com/auth/drive.appdata",
    extra: { access_type: "offline", prompt: "consent" },
    needsSecret: true,
  },
  dropbox: {
    label: "Dropbox",
    where: "an app folder in your Dropbox (under Apps)",
    authorize: "https://www.dropbox.com/oauth2/authorize",
    token: "https://api.dropboxapi.com/oauth2/token",
    revoke: "https://api.dropboxapi.com/2/auth/token/revoke",
    scope: "files.content.read files.content.write files.metadata.read",
    extra: { token_access_type: "offline" },
    needsSecret: false,
  },
};

/**
 * WebDAV services people can pick (or any other WebDAV address). Each is
 * used with a username and an app password made for Jace.
 */
export const WEBDAV_PRESETS = {
  koofr: {
    label: "Koofr",
    about: "EU (Slovenia); doesn't scan or sell your files",
    url: "https://app.koofr.net/dav/Koofr",
    help: "Use your Koofr email, and an app password from Koofr → Preferences → Password → App passwords.",
  },
  pcloud: {
    label: "pCloud (EU data region)",
    about: "Swiss company, files kept in Luxembourg",
    url: "https://ewebdav.pcloud.com",
    help: "Use your pCloud email and password. (pCloud's WebDAV doesn't work with two-step verification turned on.)",
  },
  "pcloud-us": {
    label: "pCloud (US data region)",
    about: "Swiss company, files kept in the US",
    url: "https://webdav.pcloud.com",
    help: "Use your pCloud email and password. (pCloud's WebDAV doesn't work with two-step verification turned on.)",
  },
  nextcloud: {
    label: "Nextcloud",
    about: "your own server, or a hosted one (Murena, Disroot, Hetzner, ...)",
    url: "https://YOUR-SERVER/remote.php/dav/files/YOUR-USERNAME/",
    help: "Put your server and username in the address. Make an app password in Nextcloud → Settings → Security → Devices & sessions.",
  },
  other: {
    label: "Another WebDAV server",
    about: "for example Infomaniak kDrive or a Hetzner Storage Box",
    url: "",
    help: "Your service's WebDAV address, username and (app) password.",
  },
};

/** config: { google: { clientId, clientSecret }, dropbox: { clientId } } */
export function providerReady(provider, config) {
  const p = PROVIDERS[provider];
  const c = config?.[provider];
  return !!(p && c?.clientId && (!p.needsSecret || c.clientSecret));
}

// ------------------------------------------------------------------ sign-in

function base64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A PKCE pair and a state value for one sign-in. */
export async function newSignIn() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  return { verifier, challenge, state };
}

/** The address to send the person to, to let Jace use their storage. */
export function authorizeUrl(provider, config, { redirectUri, challenge, state }) {
  const p = PROVIDERS[provider];
  const url = new URL(p.authorize);
  const params = {
    client_id: config[provider].clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    scope: p.scope,
    ...p.extra,
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.href;
}

/** Reads the code from the address the service sent the person back to. */
export function codeFromRedirect(redirectedTo, state) {
  const url = new URL(redirectedTo);
  const params = url.searchParams.has("code") || url.searchParams.has("error") ? url.searchParams : new URLSearchParams(url.hash.slice(1));
  if (params.get("state") !== state) throw new JaceStorageError("bad_state", "The sign-in came back for a different request. Try again.");
  if (params.get("error")) {
    throw new JaceStorageError(
      params.get("error") === "access_denied" ? "cancelled" : "oauth",
      params.get("error") === "access_denied" ? "Sign-in was cancelled." : params.get("error_description") || params.get("error"),
    );
  }
  const code = params.get("code");
  if (!code) throw new JaceStorageError("oauth", "The sign-in didn't return a code.");
  return code;
}

async function tokenRequest(provider, config, body) {
  const p = PROVIDERS[provider];
  const form = new URLSearchParams({ client_id: config[provider].clientId, ...body });
  if (p.needsSecret) form.set("client_secret", config[provider].clientSecret);
  const response = await fetch(p.token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = json.error === "invalid_grant" ? "storage_signed_out" : "oauth";
    throw new JaceStorageError(
      code,
      code === "storage_signed_out"
        ? `Jace can't use your ${p.label} any more (access was removed or expired). Connect it again in Settings.`
        : `${p.label} sign-in failed: ${json.error_description || json.error || response.status}`,
    );
  }
  return json;
}

/** Trades the sign-in code for tokens: { provider, access, refresh, expires }. */
export async function finishSignIn(provider, config, { code, verifier, redirectUri }) {
  const t = await tokenRequest(provider, config, {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  });
  if (!t.refresh_token) {
    throw new JaceStorageError("oauth", `${PROVIDERS[provider].label} didn't allow staying connected. Try again.`);
  }
  return { provider, access: t.access_token, refresh: t.refresh_token, expires: Date.now() + (t.expires_in ?? 3600) * 1000 };
}

/** Best effort: tells the service Jace no longer needs access. */
export async function revoke(tokens) {
  const p = PROVIDERS[tokens?.provider];
  if (!p) return;
  try {
    if (tokens.provider === "google") {
      await fetch(`${p.revoke}?token=${encodeURIComponent(tokens.refresh)}`, { method: "POST" });
    } else {
      await fetch(p.revoke, { method: "POST", headers: { Authorization: `Bearer ${tokens.access}` } });
    }
  } catch {}
}

/**
 * Keeps an access token fresh. load()/save() read and store the tokens
 * ({ provider, access, refresh, expires }) wherever the caller keeps secrets.
 */
export function makeAuth(config, { load, save }) {
  let refreshing = null;
  return {
    async token({ fresh = false } = {}) {
      const t = await load();
      if (!t) throw new JaceStorageError("no_storage", "Choose where to keep your sync data first.");
      if (!fresh && t.access && t.expires - 60_000 > Date.now()) return t.access;
      refreshing ??= (async () => {
        const r = await tokenRequest(t.provider, config, { grant_type: "refresh_token", refresh_token: t.refresh });
        const next = { ...t, access: r.access_token, expires: Date.now() + (r.expires_in ?? 3600) * 1000, refresh: r.refresh_token || t.refresh };
        await save(next);
        return next.access;
      })().finally(() => (refreshing = null));
      return refreshing;
    },
  };
}

// ------------------------------------------------------------------ storage

async function authedFetch(auth, label, url, options = {}) {
  for (let attempt = 0; ; attempt++) {
    const token = await auth.token({ fresh: attempt > 0 });
    const response = await fetch(url, { ...options, headers: { ...(options.headers ?? {}), Authorization: `Bearer ${token}` } });
    if (response.status === 401 && attempt === 0) continue; // token expired early: refresh once
    if (response.status === 401) {
      throw new JaceStorageError("storage_signed_out", `Jace can't use your ${label} any more. Connect it again in Settings.`);
    }
    if (response.status === 429 || response.status >= 500) {
      throw new JaceStorageError("storage_busy", `${label} is busy (${response.status}); will try again later.`);
    }
    return response;
  }
}

function fileName(name) {
  if (!/^[a-z0-9_-]+$/i.test(name)) throw new JaceStorageError("bad_name", `Bad collection name: ${name}`);
  return `${name}.jace`;
}

async function failure(label, response) {
  const text = await response.text().catch(() => "");
  return new JaceStorageError("storage", `${label} answered ${response.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
}

const DBX = "https://api.dropboxapi.com/2";
const DBX_CONTENT = "https://content.dropboxapi.com/2";

function dropbox(auth) {
  const label = "Dropbox";
  const rpc = async (path, args) => {
    const response = await authedFetch(auth, label, `${DBX}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    const json = await response.json().catch(() => ({}));
    return { response, json };
  };
  return {
    label,
    async get(name, knownVersion = 0) {
      const path = `/${fileName(name)}`;
      const { response, json } = await rpc("files/get_metadata", { path });
      if (response.status === 409 && /not_found/.test(json.error_summary ?? "")) return { version: 0, payload: null };
      if (!response.ok) throw new JaceStorageError("storage", `Dropbox answered ${response.status}: ${json.error_summary ?? ""}`);
      if (knownVersion && json.rev === knownVersion) return { version: knownVersion, payload: null, notModified: true };
      // Download exactly that revision, so the version and the contents match.
      const download = await authedFetch(auth, label, `${DBX_CONTENT}/files/download`, {
        method: "POST",
        headers: { "Dropbox-API-Arg": JSON.stringify({ path: `rev:${json.rev}` }) },
      });
      if (!download.ok) throw await failure(label, download);
      return { version: json.rev, payload: await download.text() };
    },
    async put(name, payload, version) {
      const mode = version ? { ".tag": "update", update: version } : { ".tag": "add" };
      const response = await authedFetch(auth, label, `${DBX_CONTENT}/files/upload`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Dropbox-API-Arg": JSON.stringify({ path: `/${fileName(name)}`, mode, autorename: false, mute: true, strict_conflict: true }),
        },
        body: payload,
      });
      if (response.status === 409) return null; // someone else wrote it first
      if (!response.ok) throw await failure(label, response);
      return (await response.json()).rev;
    },
    async deleteAll() {
      let { response, json } = await rpc("files/list_folder", { path: "" });
      const paths = [];
      while (response.ok) {
        paths.push(...json.entries.filter((e) => e[".tag"] === "file" && e.name.endsWith(".jace")).map((e) => e.path_lower));
        if (!json.has_more) break;
        ({ response, json } = await rpc("files/list_folder/continue", { cursor: json.cursor }));
      }
      if (!response.ok && response.status !== 409) throw new JaceStorageError("storage", `Dropbox answered ${response.status}`);
      for (const path of paths) await rpc("files/delete_v2", { path });
    },
  };
}

const GDRIVE = "https://www.googleapis.com/drive/v3";
const GDRIVE2 = "https://www.googleapis.com/drive/v2";
const GUPLOAD = "https://www.googleapis.com/upload/drive/v3";
const GUPLOAD2 = "https://www.googleapis.com/upload/drive/v2";

function googleDrive(auth) {
  const label = "Google Drive";
  const ids = new Map();
  const call = (url, options) => authedFetch(auth, label, url, options);

  /** All files called <name>.jace in the app folder, oldest first. */
  async function find(name) {
    const q = `name = '${fileName(name)}' and trashed = false`;
    const url = `${GDRIVE}/files?spaces=appDataFolder&orderBy=createdTime&fields=files(id)&q=${encodeURIComponent(q)}`;
    const response = await call(url);
    if (!response.ok) throw await failure(label, response);
    return (await response.json()).files.map((f) => f.id);
  }
  async function fileId(name) {
    if (!ids.has(name)) {
      const [id] = await find(name);
      if (!id) return null;
      ids.set(name, id);
    }
    return ids.get(name);
  }
  // Drive v2's etag is the version: it changes with every write, and v2
  // accepts If-Match on uploads (v3 doesn't), which makes writes safe.
  async function etag(id) {
    const response = await call(`${GDRIVE2}/files/${id}?fields=etag`);
    if (response.status === 404) return null;
    if (!response.ok) throw await failure(label, response);
    return (await response.json()).etag;
  }
  return {
    label,
    async get(name, knownVersion = 0) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const id = await fileId(name);
        if (!id) return { version: 0, payload: null };
        const before = await etag(id);
        if (!before) {
          ids.delete(name); // deleted on another device
          continue;
        }
        if (knownVersion && before === knownVersion) return { version: knownVersion, payload: null, notModified: true };
        const response = await call(`${GDRIVE}/files/${id}?alt=media`);
        if (!response.ok) throw await failure(label, response);
        const payload = await response.text();
        // Make sure it wasn't rewritten while downloading (then the version wouldn't match).
        if ((await etag(id)) === before) return { version: before, payload };
      }
      throw new JaceStorageError("storage_busy", "Google Drive kept changing while downloading; will try again later.");
    },
    async put(name, payload, version) {
      if (version) {
        const id = await fileId(name);
        if (!id) return null;
        const response = await call(`${GUPLOAD2}/files/${id}?uploadType=media`, {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream", "If-Match": version },
          body: payload,
        });
        if (response.status === 412) return null; // someone else wrote it first
        if (response.status === 404) {
          ids.delete(name);
          return null;
        }
        if (!response.ok) throw await failure(label, response);
        return (await response.json()).etag;
      }
      // A new file. If another device created one at the same moment, the
      // oldest wins and this one is removed (then merge with theirs).
      if (await fileId(name)) return null;
      const boundary = `jace${crypto.getRandomValues(new Uint32Array(2)).join("")}`;
      const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
        JSON.stringify({ name: fileName(name), parents: ["appDataFolder"] }) +
        `\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n${payload}\r\n--${boundary}--`;
      const response = await call(`${GUPLOAD}/files?uploadType=multipart&fields=id`, {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body,
      });
      if (!response.ok) throw await failure(label, response);
      const { id } = await response.json();
      const all = await find(name);
      if (all.length > 1 && all[0] !== id) {
        await call(`${GDRIVE}/files/${id}`, { method: "DELETE" });
        ids.set(name, all[0]);
        return null;
      }
      ids.set(name, id);
      return etag(id);
    },
    async deleteAll() {
      let pageToken = "";
      const found = [];
      do {
        const url = `${GDRIVE}/files?spaces=appDataFolder&fields=nextPageToken,files(id,name)&pageSize=100${pageToken ? `&pageToken=${pageToken}` : ""}`;
        const response = await call(url);
        if (!response.ok) throw await failure(label, response);
        const json = await response.json();
        found.push(...json.files.filter((f) => f.name.endsWith(".jace")).map((f) => f.id));
        pageToken = json.nextPageToken ?? "";
      } while (pageToken);
      for (const id of found) await call(`${GDRIVE}/files/${id}`, { method: "DELETE" });
      ids.clear();
    },
  };
}

/**
 * account: { provider, ... } as saved after connecting; auth: makeAuth()
 * (Google / Dropbox only); jace: { fetch(path, options), deviceName() } with
 * the Jace account (Jace Cloud only).
 */
export function makeStorage(account, auth, jace) {
  if (account?.provider === "jace") return jaceCloud(jace);
  if (account?.provider === "dropbox") return dropbox(auth);
  if (account?.provider === "google") return googleDrive(auth);
  if (account?.provider === "webdav") return webdav(account);
  throw new JaceStorageError("no_storage", "Choose where to keep your sync data first.");
}

// ------------------------------------------------------------------ Jace Cloud

function jaceCloud(jace) {
  const label = JACE_CLOUD.label;
  async function call(path, options) {
    const response = await jace.fetch(`/api/oauth/sync${path}`, options);
    if (response.status === 403) {
      const body = await response.json().catch(() => ({}));
      throw new JaceStorageError(
        body.error || "forbidden",
        body.error === "insufficient_scope"
          ? "Jace didn't allow sync for this sign-in. Sign out and sign in again."
          : body.error_description || "Jace refused the sync request.",
      );
    }
    if (response.status === 429 || response.status >= 500) {
      throw new JaceStorageError("storage_busy", `Jace Cloud is busy (${response.status}); will try again later.`);
    }
    return response;
  }
  return {
    label,
    async get(name, knownVersion = 0) {
      // Jace answers 304 with no body if it hasn't changed since knownVersion.
      const response = await call(`/${fileName(name).replace(/\.jace$/, "")}`, {
        headers: knownVersion ? { "If-None-Match": `"${knownVersion}"` } : {},
      });
      if (response.status === 304) return { version: knownVersion, payload: null, notModified: true };
      if (response.status === 404) return { version: 0, payload: null };
      if (!response.ok) throw await failure(label, response);
      const body = await response.json();
      return { version: body.version, payload: body.payload };
    },
    async put(name, payload, version) {
      const response = await call(`/${fileName(name).replace(/\.jace$/, "")}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "If-Match": `"${version || 0}"` },
        body: JSON.stringify({ payload, device: await jace.deviceName() }),
      });
      if (response.status === 412) return null; // someone else wrote it first
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new JaceStorageError(body.error || "storage", body.error_description || `Jace Cloud answered ${response.status}.`);
      }
      return (await response.json()).version;
    },
    async deleteAll() {
      const response = await call("", { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw await failure(label, response);
    },
  };
}

// ------------------------------------------------------------------ WebDAV

/** Checks and tidies what the person typed: { provider: "webdav", preset, url, username, password }. */
export function webdavAccount({ preset = "other", url, username, password }) {
  let parsed;
  try {
    parsed = new URL(String(url ?? "").trim());
  } catch {
    throw new JaceStorageError("bad_url", "That isn't a WebDAV address (it should start with https://).");
  }
  if (parsed.protocol !== "https:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(parsed.hostname)) {
    throw new JaceStorageError("bad_url", "Use an https:// address, so your password and data are sent safely.");
  }
  if (/YOUR-/.test(parsed.href)) {
    throw new JaceStorageError("bad_url", "Put your own server and username in the address.");
  }
  if (!username || !password) throw new JaceStorageError("bad_login", "Enter the username and (app) password.");
  const href = parsed.href.endsWith("/") ? parsed.href : `${parsed.href}/`;
  return { provider: "webdav", preset, label: WEBDAV_PRESETS[preset]?.label ?? parsed.hostname, url: href, username, password };
}

function webdav(account) {
  const label = account.label || "Your WebDAV server";
  const folder = `${account.url}Jace%20Sync/`;
  const bytes = new TextEncoder().encode(`${account.username}:${account.password}`);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  const authorization = `Basic ${btoa(binary)}`;
  let folderReady = false;

  async function call(url, options = {}) {
    let response;
    try {
      response = await fetch(url, { ...options, headers: { ...(options.headers ?? {}), Authorization: authorization }, cache: "no-store", credentials: "omit" });
    } catch (e) {
      throw new JaceStorageError("storage_offline", `Couldn't reach ${label} (${e?.message ?? e}).`);
    }
    if (response.status === 401 || response.status === 403) {
      throw new JaceStorageError("storage_signed_out", `${label} didn't accept the username or password. Connect it again in Settings.`);
    }
    if (response.status === 429 || response.status >= 500) {
      throw new JaceStorageError("storage_busy", `${label} is busy (${response.status}); will try again later.`);
    }
    return response;
  }
  async function ensureFolder() {
    if (folderReady) return;
    const response = await call(folder, { method: "MKCOL" });
    // 201 made it; 405 it's already there.
    if (!response.ok && response.status !== 405) throw await failure(label, response);
    folderReady = true;
  }
  function etagOf(response) {
    const etag = response.headers.get("ETag");
    if (!etag || etag.startsWith("W/")) {
      throw new JaceStorageError(
        "unsupported_server",
        `${label} doesn't give files versions (ETags), which sync needs so devices don't overwrite each other. Try another service.`,
      );
    }
    return etag;
  }
  return {
    label,
    async get(name, knownVersion = 0) {
      await ensureFolder();
      const response = await call(`${folder}${fileName(name)}`, { headers: knownVersion ? { "If-None-Match": knownVersion } : {} });
      if (response.status === 304) return { version: knownVersion, payload: null, notModified: true };
      if (response.status === 404) return { version: 0, payload: null };
      if (!response.ok) throw await failure(label, response);
      return { version: etagOf(response), payload: await response.text() };
    },
    async put(name, payload, version) {
      await ensureFolder();
      const url = `${folder}${fileName(name)}`;
      const response = await call(url, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream", ...(version ? { "If-Match": version } : { "If-None-Match": "*" }) },
        body: payload,
      });
      if (response.status === 412) return null; // someone else wrote it first
      if (!response.ok) throw await failure(label, response);
      if (response.headers.get("ETag")) return etagOf(response);
      // Some servers don't say the new version: ask.
      return etagOf(await call(url, { method: "HEAD" }));
    },
    async deleteAll() {
      const response = await call(folder, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw await failure(label, response);
      folderReady = false;
    },
  };
}
