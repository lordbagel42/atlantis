import * as files from "./files.js";
import { allowed, ATLANTIS, update } from "./update.js";

const UPDATE_MINUTES = 10;
const CAPTURE_MS = 60_000; // Printables may stop to check for a human first
const CHUNK = 6 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

/* ---------- updates ---------- */

const refresh = () => update().catch((error) => console.warn("Atlantislice could not update:", error));

chrome.runtime.onInstalled.addListener(async () => {
  chrome.alarms.create("update", { periodInMinutes: UPDATE_MINUTES });
  if (!allowed()) chrome.tabs.create({ url: "popup.html" });
  await refresh();
});
chrome.runtime.onStartup.addListener(async () => {
  await refresh();
  // Sent on its own to a tab that closed before taking it.
  for (const file of await files.all()) if (!file.cart && file.added < Date.now() - DAY_MS) files.remove(file.id);
});
chrome.alarms.onAlarm.addListener(refresh);

/* ---------- taking a file from Printables ---------- */

// Printables only hands out a file to its own Download button, after its own
// checks. So the page's script presses that button, and the download that
// starts is stopped here and fetched into the extension instead.
let capture = null;
let armed = null;

const describe = ({ id, name, model, blob }) => ({ id, name, model, size: blob.size });

// Answers once it is set, and `captured` with the file, so that the button is
// not pressed before this is ready for its download.
function arm({ model, cart }) {
  if (capture) throw new Error("Still getting the last file");
  armed = new Promise((resolve, reject) => {
    const finish = (settle) => (value) => {
      clearTimeout(timer);
      capture = null;
      settle(value);
    };
    const timer = setTimeout(() => finish(reject)(new Error("Printables didn't start the download")), CAPTURE_MS);
    capture = { model, cart, resolve: finish(resolve), reject: finish(reject), taken: false };
  });
}

async function takeDownload(download, { model, cart }) {
  await chrome.downloads.cancel(download.id);
  chrome.downloads.erase({ id: download.id });
  const response = await fetch(download.finalUrl || download.url);
  if (!response.ok) throw new Error(`Printables answered ${response.status}`);
  const file = {
    id: crypto.randomUUID(),
    name: download.filename.split(/[\\/]/).pop(),
    model,
    cart,
    tab: null,
    added: Date.now(),
    blob: await response.blob(),
  };
  await files.put(file);
  return describe(file);
}

chrome.downloads.onDeterminingFilename.addListener((download) => {
  const { hostname } = new URL(download.finalUrl || download.url);
  if (!capture || capture.taken || !hostname.endsWith(".printables.com")) return;
  capture.taken = true;
  takeDownload(download, capture).then(capture.resolve, capture.reject);
  return true; // holds Chrome's "Save as" back until the cancel
});

/* ---------- giving files to Atlantis ---------- */

// The slicer on a page says which Printables model it is for; "" is a slicer
// that is not for one, which is where a cart from several models goes.
const slicerModel = () => document.querySelector("[data-slicer-host]")?.dataset.printables ?? null;
const askToCollect = () => window.postMessage({ atlantislice: "collect" }, location.origin);

async function slicerTab(model) {
  for (const tab of await chrome.tabs.query({ url: `${ATLANTIS}/root/*` })) {
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: slicerModel }).catch(() => []);
    if (results[0]?.result === model) return tab;
  }
  return null;
}

async function send({ ids }) {
  const sent = (await files.all()).filter((file) => ids.includes(file.id));
  if (!sent.length) throw new Error("Those files are gone. Add them again.");
  const models = new Set(sent.map((file) => file.model));
  const model = models.size === 1 ? sent[0].model : "";
  const open = await slicerTab(model);
  const tab = open ?? (await chrome.tabs.create({ url: "about:blank", active: false }));
  for (const file of sent) await files.put({ ...file, tab: tab.id });
  if (open) await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: askToCollect });
  else await chrome.tabs.update(tab.id, { url: `${ATLANTIS}/root/slicer/?printables=${model}` });
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

async function chunk({ id, offset }) {
  const file = await files.get(id);
  const bytes = new Uint8Array(await file.blob.slice(offset, offset + CHUNK).arrayBuffer());
  return bytes.toBase64();
}

/* ---------- messages from atlantislice.js ---------- */

const actions = {
  arm,
  captured: () => armed,
  cart: async () => (await files.all()).filter((file) => file.cart).map(describe),
  send,
  collect: async (_, tab) => (await files.all()).filter((file) => file.tab === tab.id).map(describe),
  chunk,
  remove: async ({ ids }) => {
    for (const id of ids) await files.remove(id);
  },
};

chrome.runtime.onUserScriptMessage.addListener((message, sender, respond) => {
  if (!Object.hasOwn(actions, message.type)) return;
  (async () => actions[message.type](message, sender.tab))().then(
    (value) => respond({ value }),
    (error) => respond({ error: error.message })
  );
  return true;
});
