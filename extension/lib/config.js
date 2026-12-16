// The Google Drive / Dropbox app IDs sync uses. Filled in when the extension
// is built (.github/workflows/extension.yml, from the GitHub secrets
// JACE_GOOGLE_CLIENT_ID, JACE_GOOGLE_CLIENT_SECRET, JACE_DROPBOX_APP_KEY).
// Empty here: then only the WebDAV services (Koofr, pCloud, Nextcloud, ...) work.
export const STORAGE_APPS = {
  google: { clientId: "", clientSecret: "" },
  dropbox: { clientId: "" },
};
