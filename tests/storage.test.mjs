// node --test tests/*.test.mjs
// JaceStorage (shared by Jace Browser and the extension) against fake
// Dropbox, Google Drive and WebDAV servers that behave like the real APIs:
// reading, "not modified", conflicts when two devices write at once,
// deleting, token refresh, and the sign-in helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeStorage,
  makeAuth,
  webdavAccount,
  newSignIn,
  authorizeUrl,
  codeFromRedirect,
  providerReady,
  JaceStorageError,
} from "../src/jace/content/sync/JaceStorage.sys.mjs";

const CONFIG = { google: { clientId: "g-id", clientSecret: "g-secret" }, dropbox: { clientId: "d-key" } };

let handler = null;
const requests = [];
globalThis.fetch = async (url, options = {}) => {
  const req = { url: new URL(url), method: options.method ?? "GET", headers: options.headers ?? {}, body: options.body };
  requests.push(req);
  return handler(req);
};
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

function memoryAuth(provider, access = "token-1") {
  let saved = { provider, access, refresh: "refresh-1", expires: Date.now() + 3600_000 };
  return { auth: makeAuth(CONFIG, { load: async () => saved, save: async (t) => (saved = t) }), saved: () => saved, account: saved };
}

// ------------------------------------------------------------------ Dropbox

function fakeDropbox() {
  const files = new Map(); // path -> { rev, content }
  let n = 0;
  handler = async ({ url, headers, body }) => {
    assert.match(headers.Authorization, /^Bearer /);
    if (headers.Authorization !== "Bearer token-1" && headers.Authorization !== "Bearer token-2") return new Response("", { status: 401 });
    const route = url.pathname.replace("/2/", "");
    const args = headers["Dropbox-API-Arg"] ? JSON.parse(headers["Dropbox-API-Arg"]) : body ? JSON.parse(body) : {};
    if (route === "files/get_metadata") {
      const f = files.get(args.path);
      return f ? json(200, { rev: f.rev }) : json(409, { error_summary: "path/not_found/.." });
    }
    if (route === "files/download") {
      const rev = args.path.replace("rev:", "");
      const f = [...files.values()].find((x) => x.rev === rev);
      return f ? new Response(f.content, { status: 200 }) : json(409, { error_summary: "path/not_found/" });
    }
    if (route === "files/upload") {
      const f = files.get(args.path);
      const mode = args.mode;
      const ok = mode[".tag"] === "add" ? !f : f?.rev === mode.update;
      if (!ok) return json(409, { error_summary: "path/conflict/file/.." });
      const rev = `r${++n}`;
      files.set(args.path, { rev, content: body });
      return json(200, { rev });
    }
    if (route === "files/list_folder") {
      return json(200, { entries: [...files.keys()].map((p) => ({ ".tag": "file", name: p.slice(1), path_lower: p })), has_more: false });
    }
    if (route === "files/delete_v2") {
      files.delete(args.path);
      return json(200, {});
    }
    return json(404, {});
  };
  return files;
}

test("Dropbox: write, read, not modified, conflicts, delete", async () => {
  const files = fakeDropbox();
  const a = makeStorage({ provider: "dropbox" }, memoryAuth("dropbox").auth);
  const b = makeStorage({ provider: "dropbox" }, memoryAuth("dropbox").auth);

  assert.deepEqual(await a.get("bookmarks"), { version: 0, payload: null });
  const v1 = await a.put("bookmarks", "one", 0);
  assert.ok(v1);
  assert.equal(await b.put("bookmarks", "also new", 0), null, "a second 'new' file is a conflict");
  assert.deepEqual(await b.get("bookmarks"), { version: v1, payload: "one" });
  assert.equal((await b.get("bookmarks", v1)).notModified, true);

  const v2 = await b.put("bookmarks", "two", v1);
  assert.equal(await a.put("bookmarks", "stale", v1), null, "writing over a newer version is refused");
  assert.equal((await a.get("bookmarks", v1)).payload, "two");
  assert.equal(files.get("/bookmarks.jace").rev, v2);

  await a.deleteAll();
  assert.equal(files.size, 0);
});

test("Dropbox: an expired token is refreshed once and saved", async () => {
  fakeDropbox();
  const { auth, saved } = memoryAuth("dropbox", "expired");
  const base = handler;
  handler = async (req) => {
    if (req.url.href === "https://api.dropboxapi.com/oauth2/token") {
      const form = new URLSearchParams(req.body);
      assert.equal(form.get("grant_type"), "refresh_token");
      assert.equal(form.get("client_id"), "d-key");
      assert.equal(form.get("client_secret"), null, "Dropbox uses PKCE, no secret");
      return json(200, { access_token: "token-2", expires_in: 14400 });
    }
    return base(req);
  };
  const s = makeStorage({ provider: "dropbox" }, auth);
  assert.deepEqual(await s.get("tabs"), { version: 0, payload: null });
  assert.equal(saved().access, "token-2");
  assert.equal(saved().refresh, "refresh-1", "keeps the refresh token");
});

test("Dropbox: access removed -> a clear 'connect again' error", async () => {
  fakeDropbox();
  const { auth } = memoryAuth("dropbox", "expired");
  const base = handler;
  handler = async (req) => (req.url.pathname === "/oauth2/token" ? json(400, { error: "invalid_grant" }) : base(req));
  await assert.rejects(makeStorage({ provider: "dropbox" }, auth).get("tabs"), (e) => e.code === "storage_signed_out");
});

// ------------------------------------------------------------------ Google Drive

function fakeDrive() {
  const files = new Map(); // id -> { name, etag, content, created }
  let n = 0;
  handler = async ({ url, method, headers, body }) => {
    assert.equal(headers.Authorization, "Bearer token-1");
    const p = url.pathname;
    if (p === "/drive/v3/files" && method === "GET") {
      assert.equal(url.searchParams.get("spaces"), "appDataFolder");
      const q = url.searchParams.get("q");
      const name = q?.match(/name = '([^']+)'/)?.[1];
      const list = [...files.entries()]
        .filter(([, f]) => !name || f.name === name)
        .sort((x, y) => x[1].created - y[1].created)
        .map(([id, f]) => ({ id, name: f.name }));
      return json(200, { files: list });
    }
    if (p === "/upload/drive/v3/files" && method === "POST") {
      const meta = JSON.parse(body.split("\r\n\r\n")[1].split("\r\n")[0]);
      assert.deepEqual(meta.parents, ["appDataFolder"]);
      const content = body.split("\r\n\r\n")[2].split("\r\n--")[0];
      const id = `f${++n}`;
      files.set(id, { name: meta.name, etag: `"e${n}"`, content, created: n });
      return json(200, { id });
    }
    let m;
    if ((m = p.match(/^\/drive\/v2\/files\/(\w+)$/))) {
      const f = files.get(m[1]);
      return f ? json(200, { etag: f.etag }) : json(404, {});
    }
    if ((m = p.match(/^\/drive\/v3\/files\/(\w+)$/))) {
      const f = files.get(m[1]);
      if (method === "DELETE") {
        files.delete(m[1]);
        return new Response(null, { status: 204 });
      }
      return f ? new Response(f.content, { status: 200 }) : json(404, {});
    }
    if ((m = p.match(/^\/upload\/drive\/v2\/files\/(\w+)$/)) && method === "PUT") {
      const f = files.get(m[1]);
      if (!f) return json(404, {});
      if (headers["If-Match"] !== f.etag) return json(412, {});
      f.content = body;
      f.etag = `"e${++n}"`;
      return json(200, { etag: f.etag });
    }
    return json(404, {});
  };
  return files;
}

test("Google Drive: write, read, not modified, conflicts, delete", async () => {
  const files = fakeDrive();
  const a = makeStorage({ provider: "google" }, memoryAuth("google").auth);
  const b = makeStorage({ provider: "google" }, memoryAuth("google").auth);

  assert.deepEqual(await a.get("history"), { version: 0, payload: null });
  const v1 = await a.put("history", "one", 0);
  assert.ok(v1);
  assert.equal(await b.put("history", "also new", 0), null, "the file exists now: conflict");
  assert.deepEqual(await b.get("history"), { version: v1, payload: "one" });
  assert.equal((await b.get("history", v1)).notModified, true);

  const v2 = await b.put("history", "two", v1);
  assert.notEqual(v2, v1);
  assert.equal(await a.put("history", "stale", v1), null, "If-Match refuses a stale write");
  assert.equal((await a.get("history", v1)).payload, "two");

  await a.deleteAll();
  assert.equal(files.size, 0);
});

test("Google Drive: two devices creating the same file at once keep only the first", async () => {
  const files = fakeDrive();
  const a = makeStorage({ provider: "google" }, memoryAuth("google").auth);
  // Another device created it just before this one's create landed.
  files.set("f0", { name: "tabs.jace", etag: '"e0"', content: "theirs", created: 0 });
  const original = handler;
  let hideOnce = true;
  handler = async (req) => {
    // The first lookup misses theirs (it raced), so this device creates its own.
    if (hideOnce && req.url.pathname === "/drive/v3/files" && req.method === "GET") {
      hideOnce = false;
      return json(200, { files: [] });
    }
    return original(req);
  };
  assert.equal(await a.put("tabs", "mine", 0), null, "loses the race: merge with theirs");
  assert.deepEqual([...files.values()].map((f) => f.content), ["theirs"], "its duplicate was removed");
  assert.equal((await a.get("tabs")).payload, "theirs");
});

// ------------------------------------------------------------------ WebDAV

test("WebDAV: addresses are checked", () => {
  assert.throws(() => webdavAccount({ url: "not a url", username: "u", password: "p" }), (e) => e.code === "bad_url");
  assert.throws(() => webdavAccount({ url: "http://dav.example/", username: "u", password: "p" }), /https/);
  assert.throws(() => webdavAccount({ preset: "nextcloud", url: "https://YOUR-SERVER/remote.php/dav/files/YOUR-USERNAME/", username: "u", password: "p" }), /own server/);
  assert.throws(() => webdavAccount({ url: "https://dav.example/", username: "", password: "p" }), (e) => e.code === "bad_login");
  const a = webdavAccount({ preset: "koofr", url: "https://app.koofr.net/dav/Koofr", username: "u", password: "p" });
  assert.equal(a.url, "https://app.koofr.net/dav/Koofr/");
  assert.equal(a.label, "Koofr");
});

test("WebDAV: a server without ETags is refused (devices could overwrite each other)", async () => {
  handler = async ({ method }) => (method === "MKCOL" ? new Response(null, { status: 405 }) : new Response("data", { status: 200 }));
  const s = makeStorage(webdavAccount({ url: "https://dav.example/", username: "u", password: "p" }));
  await assert.rejects(s.get("keys"), (e) => e.code === "unsupported_server");
});

test("WebDAV: wrong password -> a clear error", async () => {
  handler = async () => new Response(null, { status: 401 });
  const s = makeStorage(webdavAccount({ url: "https://dav.example/", username: "u", password: "wrong" }));
  await assert.rejects(s.get("keys"), (e) => e.code === "storage_signed_out" && /password/.test(e.message));
});

// ------------------------------------------------------------------ sign-in helpers

test("sign-in: PKCE, the right scopes, and state is checked", async () => {
  const { verifier, challenge, state } = await newSignIn();
  assert.ok(verifier.length >= 43 && !/[+/=]/.test(challenge));
  const g = new URL(authorizeUrl("google", CONFIG, { redirectUri: "http://localhost:47231/jace-sync-connected", challenge, state }));
  assert.equal(g.searchParams.get("scope"), "https://www.googleapis.com/auth/drive.appdata", "only Jace's own app folder");
  assert.equal(g.searchParams.get("access_type"), "offline");
  assert.equal(g.searchParams.get("code_challenge_method"), "S256");
  const d = new URL(authorizeUrl("dropbox", CONFIG, { redirectUri: "https://x.chromiumapp.org/jace-sync", challenge, state }));
  assert.equal(d.searchParams.get("token_access_type"), "offline");
  assert.equal(d.searchParams.get("client_id"), "d-key");

  assert.equal(codeFromRedirect(`http://localhost:47231/jace-sync-connected?code=abc&state=${state}`, state), "abc");
  assert.throws(() => codeFromRedirect("http://localhost/?code=abc&state=other", state), (e) => e.code === "bad_state");
  assert.throws(() => codeFromRedirect(`http://localhost/?error=access_denied&state=${state}`, state), (e) => e.code === "cancelled");
  assert.ok(new JaceStorageError("x", "y") instanceof Error);
});

test("providers without app IDs aren't offered", () => {
  assert.equal(providerReady("google", CONFIG), true);
  assert.equal(providerReady("google", { google: { clientId: "x" } }), false, "Google needs its secret too");
  assert.equal(providerReady("dropbox", { dropbox: { clientId: "" } }), false);
});

// ------------------------------------------------------------------ Jace Cloud

test("Jace Cloud: the same /api/oauth/sync protocol as before", async () => {
  const collections = new Map(); // name -> { version, payload, device }
  const jace = {
    deviceName: async () => "Test laptop",
    async fetch(path, options = {}) {
      const name = path.replace("/api/oauth/sync", "").replace(/^\//, "");
      const method = options.method ?? "GET";
      const headers = options.headers ?? {};
      if (method === "DELETE") {
        collections.clear();
        return json(200, {});
      }
      const have = collections.get(name);
      if (method === "GET") {
        if (!have) return json(404, { error: "not_found" });
        if (headers["If-None-Match"] === `"${have.version}"`) return new Response(null, { status: 304 });
        return json(200, { version: have.version, payload: have.payload });
      }
      const expected = Number(String(headers["If-Match"]).replace(/"/g, ""));
      if ((have?.version ?? 0) !== expected) return json(412, { error: "conflict" });
      const body = JSON.parse(options.body);
      const version = (have?.version ?? 0) + 1;
      collections.set(name, { version, payload: body.payload, device: body.device });
      return json(200, { version });
    },
  };
  const s = makeStorage({ provider: "jace" }, null, jace);
  assert.deepEqual(await s.get("keys"), { version: 0, payload: null });
  assert.equal(await s.put("keys", "k", 0), 1);
  assert.equal(collections.get("keys").device, "Test laptop");
  assert.equal(await s.put("keys", "again", 0), null, "conflict");
  assert.equal((await s.get("keys", 1)).notModified, true);
  assert.deepEqual(await s.get("keys"), { version: 1, payload: "k" });
  assert.equal(await s.put("keys", "k2", 1), 2);
  await s.deleteAll();
  assert.equal(collections.size, 0);
});
