// Google Drive for sync, from the browser alone. Without a server Google gives a browser
// only a short-lived access token, about an hour, and a new one needs a tap. The app asks
// for drive.file access: it can only see the files it made itself.

const SCOPE = "https://www.googleapis.com/auth/drive.file";
export const FILE_NAME = "Songbook Screen library.json";
const FILES = "https://www.googleapis.com/drive/v3/files", UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";

export class DriveError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

// Google's sign-in script, fetched only by those who use sync.
let loading = null;
export function loadGoogle() {
  loading ??= new Promise((done, fail) => {
    if (globalThis.google?.accounts?.oauth2) { done(); return; }
    const script = Object.assign(document.createElement("script"), { src: "https://accounts.google.com/gsi/client", async: true });
    script.addEventListener("load", () => done());
    script.addEventListener("error", () => { loading = null; script.remove(); fail(new DriveError("Google sign-in could not be loaded. Check your connection.")); });
    document.head.append(script);
  });
  return loading;
}

// Opens Google's sign-in and consent window, which browsers allow only in answer to a tap.
// Resolves to { value, expiresAt }.
export function requestToken(clientId, { again = false } = {}) {
  return new Promise((done, fail) => {
    const client = globalThis.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: response => {
        if (response.error || !response.access_token) fail(new DriveError("Google did not allow access to Drive."));
        // Google lets people untick the Drive box on its consent screen.
        else if (response.scope && !response.scope.split(" ").includes(SCOPE)) {
          fail(new DriveError("Google did not give the app access to its Drive file. Connect again and tick the Drive box."));
        } else done({ value: response.access_token, expiresAt: Date.now() + Number(response.expires_in || 3600) * 1000 });
      },
      error_callback: () => fail(new DriveError("Google sign-in was closed before it finished.")),
    });
    // Once allowed, Google only needs to confirm, without asking again.
    client.requestAccessToken(again ? { prompt: "" } : {});
  });
}

async function call(token, url, options = {}) {
  let response;
  try {
    response = await fetch(url, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } });
  } catch {
    throw new DriveError("Google Drive could not be reached. Check your connection.");
  }
  if (response.status === 401) throw new DriveError("Google needs you to confirm again.", 401);
  if (!response.ok) throw new DriveError(await refusal(response), response.status);
  return response;
}

// What Google says went wrong, in words that say what to do where it can.
async function refusal(response) {
  const { error } = await response.json().catch(() => ({}));
  const reasons = [...(error?.errors ?? []), ...(error?.details ?? [])].map(item => item?.reason);
  if (reasons.some(reason => ["accessNotConfigured", "SERVICE_DISABLED"].includes(reason))) {
    return "The Google Drive API is not turned on in this app's Google Cloud project.";
  }
  if (reasons.some(reason => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason))) {
    return "Google did not give the app access to its Drive file. Disconnect this device, connect again, and tick the Drive box.";
  }
  if (reasons.includes("storageQuotaExceeded")) {
    return "Your Google storage is full, so Drive won't save the library. Free up some space in Drive, Gmail or Photos, then press Sync.";
  }
  const detail = typeof error?.message === "string" ? ` ${error.message.slice(0, 200)}` : "";
  return `Google Drive answered with an error (${response.status}).${detail}`;
}

// The library file this app made, the most recently changed one if there are several.
export async function findLibraryFile(token) {
  const query = encodeURIComponent(`name = '${FILE_NAME}' and trashed = false`);
  const { files } = await (await call(token, `${FILES}?q=${query}&spaces=drive&orderBy=modifiedTime%20desc&fields=files(id)`)).json();
  return files?.[0]?.id ?? null;
}

// The file's text, or null if it has gone.
export async function readLibraryFile(token, id) {
  try {
    return await (await call(token, `${FILES}/${encodeURIComponent(id)}?alt=media`)).text();
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

export async function createLibraryFile(token, text) {
  const boundary = `songbook-${Math.random().toString(36).slice(2)}`;
  const body = [
    `--${boundary}`, "Content-Type: application/json; charset=UTF-8", "", JSON.stringify({ name: FILE_NAME, mimeType: "application/json" }),
    `--${boundary}`, "Content-Type: application/json; charset=UTF-8", "", text, `--${boundary}--`, "",
  ].join("\r\n");
  const response = await call(token, `${UPLOAD}?uploadType=multipart&fields=id`, {
    method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body,
  });
  return (await response.json()).id;
}

export async function writeLibraryFile(token, id, text) {
  await call(token, `${UPLOAD}/${encodeURIComponent(id)}?uploadType=media`, {
    method: "PATCH", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: text,
  });
}
