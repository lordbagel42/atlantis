import { allowed, ATLANTIS, update } from "./update.js";

const element = (id) => document.getElementById(id);

element("open").addEventListener("click", () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }));

async function show() {
  element("off").hidden = allowed();
  element("on").hidden = !allowed();
  if (!allowed()) return;
  try {
    await update();
    element("state").textContent = `Up to date with ${new URL(ATLANTIS).host}.`;
  } catch {
    const { updatedAt } = await chrome.storage.local.get("updatedAt");
    element("state").textContent = updatedAt
      ? `Couldn't reach Atlantis. Using the version from ${new Date(updatedAt).toLocaleString()}.`
      : `Couldn't reach ${ATLANTIS}. Open this again to retry.`;
  }
}

show();
