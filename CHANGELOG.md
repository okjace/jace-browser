# Changelog

## 1.0.8
- **Firefox 162.0.2** (was 162.0.1): Mozilla's latest security fixes and improvements. Release notes: https://www.mozilla.org/firefox/162.0.2/releasenotes/
- Updated automatically: installed copies of Jace Browser download and install this version on their own.

## 1.0.7
- **Saving passwords and sync sign-ins works again.** Firefox 162 removed an old password-manager call, which broke changing saved secrets and syncing changed or deleted passwords ("Services.logins.modifyLogin is not a function").
- **Menus on Linux Wayland desktops:** back to Wayland (sharper), with Firefox's older way of placing menus, so the ... menu no longer closes at once on labwc, Sway and other wlroots desktops.
- **On Jace OS, Jace OS's updater updates Jace Browser.** The browser no longer downloads updates or shows "Restart to update" there; Settings, then About opens Jace OS's Updates.

## 1.0.6
- **Menus stay open on Linux Wayland desktops, really this time.** Desktops that set `MOZ_ENABLE_WAYLAND=1` for every app kept Jace on Wayland, where the ... menu closes at once. The AppImage now always runs through XWayland; start it with `JACE_WAYLAND=1` to use Wayland anyway.

## 1.0.5
- **Menus stay open on Linux Wayland desktops** (GNOME, KDE…). With Firefox 162 the ... menu opened and closed again at once; the AppImage now runs through XWayland. Start it with `JACE_WAYLAND=1` to use Wayland anyway.

## 1.0.4
- **Sync to the storage you choose.** Settings → Jace account → Sync storage: Jace Cloud (as before), or your own Koofr, pCloud, Nextcloud or any WebDAV storage (these collect little about you); Google Drive and Dropbox once their app keys are set up. Your data is still end-to-end encrypted before it leaves the browser.
- **No Mozilla account box** in Settings any more.
- **Windows and Mac builds fixed** for Firefox 162.

## 1.0.3
- **Firefox 162.0.1** (was 159.0): Mozilla's latest security fixes and improvements. Release notes: https://www.mozilla.org/firefox/162.0.1/releasenotes/
- Updated automatically: installed copies of Jace Browser download and install this version on their own.

## 1.0.2
- **Uses much less memory.** Background tabs you haven't looked at for 15 minutes go to sleep and reload when you click them (Settings → Look: 5, 15, 30, 60 minutes or never; tabs playing sound, sharing your camera or screen, or pinned never sleep). Fewer background processes, smaller caches, no preloading of the new tab page or links, and tabs are unloaded when your computer runs low on memory. With 10 heavy tabs: about 720 MB instead of 1,190 MB, 8 processes instead of 15.
- **Jace sync uses far less data.** Checking for changes downloads nothing when nothing changed (Jace answers "not modified"); a collection is only uploaded when its contents really changed, and changes are batched (at most every 5 minutes, every 15 for history and cookies; Sync now still syncs right away). History keeps the last 30 days (up to 1,000 pages). Cookies whose expiry is pushed forward on every visit no longer count as a change, and analytics and bot-check cookies (not sign-ins) aren't synced.
- **Settings fit Firefox 159's layout**: your Jace account and sync at the top of "Account and sync", the look under "Appearance"; no Mozilla account box, fox pictures or Firefox logos.
- **Firefox's AI features, Mozilla VPN, backup and partner suggestions are off**; Perplexity is no longer a search engine; no Firefox default bookmarks.
- **The AppImage keeps your data** between runs.
- **Jace's own installers**: the AppImage and the Mac app install themselves from the setup; the Windows installer has Jace's artwork.

## 1.0.1
The first release of **Jace Browser**, built on **Firefox 159.0**.

- **Looks like Jace everywhere**: a Jace new tab and home page, Jace toolbar icons, Jace's colors on every built-in page, and one settings page (Settings → Jace). Leftover Firefox and Mozilla text is rewritten; only the legal notices keep Mozilla's name. Websites still see a normal Firefox.
- **Window buttons match your system**: GNOME-style on Linux, Windows' own on Windows, traffic lights on macOS (Jace and Minimal styles still available).
- **No Mozilla terms-of-use screen** on first start.
- **Signed in to Jace websites automatically**: signing in to Jace Browser signs you in to the Jace website, and Jace's own apps skip the sign-in screen. Turn it off in about:jace.
- **Vertical tab styles**: names and icons, only icons, or only icons that grow when you hover.
- **Profiles** in Settings → Jace (each with its own tabs, passwords and Jace account).
- **Jace-styled** tab close buttons, menus and panels, in your accent color.
- **Startup animation**: the Jace logo draws itself in and zooms away to the browser. Press any key to skip, or turn it off in about:jace.
- **First-run setup**: choose your tabs, accent color and look, import from another browser, sign in with Jace and turn on sync, and make Jace Browser your default.
- **Mozilla's tracking removed**: telemetry, studies, crash reports, sponsored content, ad measurement, recommendations and background pings are off and locked. See about:jace → Privacy.
- **Automatic updates**: Jace Browser moves to each new Firefox release by itself, and installed copies download, verify and install new versions on their own.
- **Jace Browser**, a Firefox-based browser with a Zen-style look: one soft surface, pages floating as rounded cards, pill tabs, and Jace green.
- **Vertical tabs, your choice.** On by default; turn them off (or back on) with the tabs button in the toolbar, **Ctrl+Alt+V** (**Cmd+Opt+V** on macOS), or about:jace. Compact mode hides the sidebar until you hover the window edge.
- **Jace account.** Sign in with Jace from the account button. Your name and picture show in the toolbar.
- **Jace sync**, end-to-end encrypted with a sync passphrase only you know: bookmarks, history, passwords, open tabs, settings, your add-on list, and **site sign-ins**. Sign in to Jace on a new computer, enter your sync passphrase once, and you're signed in to the sites you use on your other devices.
- **WebUSB** (`navigator.usb`), which Firefox doesn't have. Sites ask first, you pick the device, and keyboards, USB sticks, webcams and other protected devices are off-limits. Manage access in about:jace.
- **DRM**: Widevine is on for Windows, macOS and Linux, so Netflix, Disney+, Spotify and other protected video and music play.
- Installers for Windows (setup .exe and portable .zip), macOS (.dmg for Apple Silicon and Intel) and Linux (AppImage and .tar.xz), built and tested by GitHub Actions.
