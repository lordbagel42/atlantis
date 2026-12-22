// What the Atlantislice extension runs on Printables and on Atlantis's root
// pages. Not loaded by any page: the extension (atlantis_site/extension/)
// fetches it from here every few minutes, so a deploy updates everyone. It
// runs inside a function with SHELL = { atlantis, version }, and asks the
// extension for everything through `ask`; those requests are a contract with
// copies already installed, which do not update themselves.

async function ask(type, message = {}) {
  const { value, error } = await chrome.runtime.sendMessage({ type, ...message });
  if (error) throw new Error(error);
  return value;
}

if (location.origin === SHELL.atlantis) giveToSlicer();
else offerFiles();

/* ---------- on Atlantis: hand the files sent to this tab to the slicer ---------- */

function giveToSlicer() {
  const host = document.querySelector("[data-slicer-host]");
  if (!host) return;

  async function download({ id, name, size }) {
    const parts = [];
    for (let offset = 0; offset < size; offset += parts.at(-1).length) {
      parts.push(Uint8Array.fromBase64(await ask("chunk", { id, offset })));
    }
    return new File(parts, name);
  }

  async function collect() {
    const waiting = await ask("collect");
    if (!waiting.length) return;
    const files = await Promise.all(waiting.map(download));
    // _rv_slicer.html takes them, and says once they are on the plate. Until
    // then the extension keeps them, so a reload tries again.
    await new Promise((resolve) => {
      window.addEventListener("message", function heard({ source, data }) {
        if (source !== window || data?.atlantislice !== "added") return;
        window.removeEventListener("message", heard);
        resolve();
      });
      window.postMessage({ atlantislice: "files", files }, location.origin);
    });
    await ask("remove", { ids: waiting.map(({ id }) => id) });
  }

  // One at a time, so a file is never collected twice.
  let last = Promise.resolve();
  const next = () => (last = last.then(collect).catch((error) => console.error("Atlantislice:", error)));
  window.addEventListener("message", ({ source, data }) => {
    if (source === window && data?.atlantislice === "collect") next();
  });
  next();
}

/* ---------- on Printables: a button on each file, and the print cart ---------- */

function offerFiles() {
  const SLICEABLE = ["stl", "3mf", "obj"];
  const SLICE = '<svg viewBox="0 0 16 16"><path d="M8 2.5 14 5.5 8 8.5 2 5.5ZM2 8.2l6 3 6-3M2 10.8l6 3 6-3"/></svg>';
  const ADD = '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>';
  const REMOVE = '<svg viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8"/></svg>';
  const STYLE = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    button { display: inline-flex; align-items: center; justify-content: center; gap: 7px; border: 0; background: #1f74be; color: #fff; font: 600 14px/1 system-ui, sans-serif; cursor: pointer; transition: background 120ms ease; }
    button:hover { background: #2a86d4; }
    button:focus-visible { outline: 2px solid #4aa3e8; outline-offset: 2px; }
    button:disabled { background: #2c4560; color: #a4b9cd; cursor: default; }
    svg { flex: none; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
    .row { display: flex; gap: 1px; width: 100%; min-width: 150px; height: 36px; }
    .row button { height: 100%; }
    .slice { flex: 1; padding: 0 10px; border-radius: 6px 0 0 6px; white-space: nowrap; }
    .add { width: 38px; border-radius: 0 6px 6px 0; }
    .cart { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; width: 300px; padding: 14px; border: 1px solid #2c4560; border-radius: 12px; background: #111f30; color: #e7eff7; font: 13px/1.4 system-ui, sans-serif; box-shadow: 0 12px 40px rgb(0 0 0 / .45); }
    .cart h2 { margin: 0 0 8px; font-size: 14px; }
    .cart ul { max-height: 220px; margin: 0 0 12px; padding: 0; overflow-y: auto; list-style: none; }
    .cart li { display: flex; align-items: center; gap: 8px; }
    .cart li span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cart li small { color: #8fa6bc; font-size: 12px; }
    .cart li button { width: 28px; height: 28px; border-radius: 6px; background: none; color: #8fa6bc; }
    .cart li button:hover { background: #1d3148; color: #e7eff7; }
    .cart .all { width: 100%; height: 38px; border-radius: 8px; }
    .note { margin: 10px 0 0; color: #ff9a93; }
    [hidden] { display: none !important; }
  `;
  const modelId = () => location.pathname.match(/\/model\/(\d+)/)?.[1] ?? "";
  const shadow = (host, html) => {
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${STYLE}</style>${html}`;
    return (selector) => root.querySelector(selector);
  };

  /* the print cart */

  const cartHost = document.createElement("div");
  const cart = shadow(cartHost, `
    <section class="cart" aria-label="Atlantis print cart" hidden>
      <h2></h2><ul></ul>
      <button type="button" class="all">${SLICE}<span></span></button>
      <p class="note" role="alert" hidden></p>
    </section>`);
  let inCart = [];
  const count = (n) => `${n} file${n === 1 ? "" : "s"}`;
  const size = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`);

  function problem(error) {
    cart(".note").textContent = error ? `${error.message}.`.replace(/\.\.$/, ".") : "";
    cart(".note").hidden = !error;
    cart(".cart").hidden = !inCart.length && !error;
    cart("h2").textContent = inCart.length ? "Print cart" : "Atlantislice";
  }

  async function showCart() {
    inCart = await ask("cart");
    cart("ul").replaceChildren(...inCart.map((file) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = name.title = file.name;
      const bytes = document.createElement("small");
      bytes.textContent = size(file.size);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.innerHTML = REMOVE;
      remove.setAttribute("aria-label", `Remove ${file.name}`);
      remove.addEventListener("click", () => ask("remove", { ids: [file.id] }).then(showCart, problem));
      item.append(name, bytes, remove);
      return item;
    }));
    cart(".all").hidden = !inCart.length;
    cart(".all span").textContent = `Atlantislice ${count(inCart.length)}`;
    problem(null);
  }

  cart(".all").addEventListener("click", () => ask("send", { ids: inCart.map(({ id }) => id) }).catch(problem));
  // Another tab may have changed the cart, or Atlantis taken it.
  window.addEventListener("focus", () => showCart().catch(problem));

  /* the buttons on each file */

  const DOWNLOAD = '[data-testid="download-file"], .btn-download';

  function addButtons(row) {
    const type = [...row.querySelectorAll(".badge")].map((badge) => badge.textContent.trim().toLowerCase());
    const native = row.querySelector(DOWNLOAD);
    if (!native || !type.some((name) => SLICEABLE.includes(name)) || row.querySelector("[data-atlantislice]")) return;
    const host = document.createElement("div");
    host.dataset.atlantislice = "";
    const find = shadow(host, `
      <div class="row">
        <button type="button" class="slice">${SLICE}<span>Atlantislice</span></button>
        <button type="button" class="add" title="Add to print cart" aria-label="Add to print cart">${ADD}</button>
      </div>`);

    async function take(forCart) {
      const buttons = [find(".slice"), find(".add")];
      problem(null);
      for (const button of buttons) button.disabled = true;
      find(".slice span").textContent = forCart ? "Adding…" : "Sending…";
      try {
        await ask("arm", { model: modelId(), cart: forCart });
        // Read again: Printables redraws its rows.
        (row.querySelector(DOWNLOAD) ?? native).click();
        const file = await ask("captured");
        if (forCart) await showCart();
        else await ask("send", { ids: [file.id] });
      } catch (error) {
        problem(error);
      } finally {
        for (const button of buttons) button.disabled = false;
        find(".slice span").textContent = "Atlantislice";
      }
    }
    find(".slice").addEventListener("click", () => take(false));
    find(".add").addEventListener("click", () => take(true));
    native.after(host);
  }

  // Printables changes pages without loading them, and opens folders in place.
  let queued = false;
  function look() {
    queued = false;
    if (!cartHost.isConnected) document.body.append(cartHost);
    document.querySelectorAll(".download-item").forEach(addButtons);
  }
  new MutationObserver(() => {
    if (!queued) requestAnimationFrame(look);
    queued = true;
  }).observe(document.body, { childList: true, subtree: true });
  look();
  showCart().catch(problem);
}
