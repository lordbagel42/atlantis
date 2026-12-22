// Chrome never updates an extension installed from a folder, so what runs on
// the pages (atlantislice.js) is not in here: Atlantis serves it, and it is
// registered as a user script, the one way Chrome lets an extension run code
// it did not ship with. Deploying Atlantis updates everyone.

// The Atlantis this copy came from: its own address is in the manifest.
export const ATLANTIS = chrome.runtime.getManifest().host_permissions[1].replace(/\/\*$/, "");
const SCRIPT_URL = `${ATLANTIS}/static/atlantis_site/atlantislice.js`;
const SCRIPT_ID = "atlantislice";

/** Whether "Allow User Scripts" is on for this extension; Chrome starts it off. */
export function allowed() {
  try {
    chrome.userScripts.getScripts();
    return true;
  } catch {
    return false;
  }
}

/** Registers Atlantis's current script. The last one stays in use when this fails. */
export async function update() {
  if (!allowed()) return;
  // With cookies, for a preview of Atlantis that needs a sign-in.
  const response = await fetch(SCRIPT_URL, { cache: "no-cache", credentials: "include" });
  // A sign-in or error page is not the script.
  if (!response.ok || !/javascript/.test(response.headers.get("Content-Type"))) {
    throw new Error(`Atlantis answered ${response.status} without the script`);
  }
  const { version } = chrome.runtime.getManifest();
  const script = {
    id: SCRIPT_ID,
    matches: ["https://www.printables.com/*", `${ATLANTIS}/root/*`],
    js: [{ code: `(() => {\nconst SHELL = ${JSON.stringify({ atlantis: ATLANTIS, version })};\n${await response.text()}\n})();` }],
  };
  await chrome.userScripts.configureWorld({ messaging: true });
  const registered = await chrome.userScripts.getScripts({ ids: [SCRIPT_ID] });
  await chrome.userScripts[registered.length ? "update" : "register"]([script]);
  await chrome.storage.local.set({ updatedAt: Date.now() });
}
