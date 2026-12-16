# Where Jace sync keeps its data

Jace sync data (bookmarks, history, passwords, cookies, tabs, settings, the
add-on list) is encrypted on the device, then kept in **storage the person
chooses**.

| Choice | Sign-in | Notes |
|---|---|---|
| **Jace Cloud** | the Jace account | Jace's own sync server (`/api/oauth/sync`), as before; sync set up before the choice existed stays here |
| **Koofr** (EU) | email + app password | Koofr → Preferences → Password → App passwords |
| **pCloud** (EU or US region) | email + password | pCloud's WebDAV doesn't work with two-step verification on |
| **Nextcloud** (own server, Murena, Disroot, Hetzner, …) | username + app password | Address: `https://SERVER/remote.php/dav/files/USERNAME/` |
| **Other WebDAV** (Infomaniak kDrive, Hetzner Storage Box, …) | username + password | Needs ETags (most servers have them) |
| **Google Drive** | Google sign-in | Hidden app folder; Jace can't see your other files |
| **Dropbox** | Dropbox sign-in | Apps folder |

Jace Cloud and WebDAV need nothing from you as the maintainer. Google Drive and Dropbox each
need a (free) app, made once; until their IDs are added, those buttons are
greyed out.

## Making the Google Drive app

1. Go to https://console.cloud.google.com/, make a project ("Jace Browser").
2. **APIs & Services → Library**: enable **Google Drive API**.
3. **OAuth consent screen**: External; app name "Jace Browser"; add the scope
   `https://www.googleapis.com/auth/drive.appdata`. Then **Publish app**
   (in "Testing", Google signs people out after 7 days). Until Google verifies
   the app, people see an "unverified app" warning they can click through.
4. **Credentials → Create credentials → OAuth client ID → Web application**,
   with these **Authorized redirect URIs**:
   - `http://localhost:47231/jace-sync-connected` (Jace Browser)
   - `https://6e8bba2f968801f6c11582be6c21afc050cf71ec.extensions.allizom.org/jace-sync` (the Firefox extension)
   - `https://jpdmmdjoiainfdbhjmekicfkgealhdef.chromiumapp.org/jace-sync` (the Chrome extension)
5. Copy the **Client ID** and **Client secret** (Google treats a browser app's
   secret as public, but keep it out of chat and code anyway).

## Making the Dropbox app

1. Go to https://www.dropbox.com/developers/apps → **Create app**.
2. **Scoped access**, **App folder**, name "Jace Browser".
3. **Permissions**: tick `files.metadata.read`, `files.content.read`,
   `files.content.write`, then **Submit**.
4. **Settings → OAuth 2 → Redirect URIs**: add the same three addresses as
   above.
5. Copy the **App key** (no secret needed: Jace uses PKCE).

## Adding the IDs

In the repository on GitHub: **Settings → Secrets and variables → Actions →
New repository secret**, add:

- `JACE_GOOGLE_CLIENT_ID`
- `JACE_GOOGLE_CLIENT_SECRET`
- `JACE_DROPBOX_APP_KEY`

The next Jace Browser build (full or quick) and extension build put them in.
