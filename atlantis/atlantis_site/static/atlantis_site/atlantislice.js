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
  const ICON = "flex: none; width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.2; stroke-linejoin: round; stroke-linecap: round;";
  // The cart takes its colors from Printables, whose variables change with its theme.
  const STYLE = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    button { display: inline-flex; align-items: center; justify-content: center; border: 0; padding: 0; background: none; color: var(--text-light); font: inherit; cursor: pointer; transition: color 120ms ease, background 120ms ease; }
    button:hover { color: var(--text-link); }
    button:focus-visible { outline: 2px solid var(--text-link); outline-offset: 2px; }
    svg { ${ICON} }
    .cart { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000; width: 300px; padding: 14px 16px 16px; border: 1px solid var(--line-color); border-radius: 2px; background: var(--bg-color); color: var(--text-color); font: 14px/1.4 "Atlas Grotesk Web", sans-serif; box-shadow: 0 8px 28px rgb(0 0 0 / .3); }
    .cart h2 { margin: 0 0 8px; font-size: 16px; }
    .cart ul { max-height: 220px; margin: 0 -7px 12px 0; padding: 0; overflow-y: auto; list-style: none; }
    .cart li { display: flex; align-items: center; gap: 8px; }
    .cart li span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cart li small { color: var(--text-light); font-size: 12px; }
    .cart li button { width: 28px; height: 28px; }
    .cart .all { gap: 7px; width: 100%; height: 36px; border-radius: 2px; background: var(--cta-bg); color: var(--cta-text); font-weight: 700; }
    .cart .all:hover { background: var(--cta-hover-bg); color: var(--cta-text); }
    .note { margin: 10px 0 0; color: var(--text-link); }
    [hidden] { display: none !important; }
  `;
  const modelId = () => location.pathname.match(/\/model\/(\d+)/)?.[1] ?? "";

  /* the print cart */

  const cartHost = document.createElement("div");
  const cartRoot = cartHost.attachShadow({ mode: "open" });
  const cart = (selector) => cartRoot.querySelector(selector);
  cartRoot.innerHTML = `<style>${STYLE}</style>
    <section class="cart" aria-label="Atlantis print cart" hidden>
      <h2></h2><ul></ul>
      <button type="button" class="all">${SLICE}<span></span></button>
      <p class="note" role="alert" hidden></p>
    </section>`;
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
    // Built like Printables' own Slice row, with its classes (the svelte- one
    // changes with their releases), so it looks and hovers like its neighbors.
    const scope = [...native.classList].filter((name) => name.startsWith("svelte-")).join(" ");
    const host = document.createElement("div");
    host.dataset.atlantislice = "";
    host.className = `btn btn-outline slicer-download-wrapper btn-ordered ${scope}`;
    host.innerHTML = `
      <button type="button" class="btn slicer-download ${scope}">${SLICE}<span>Atlantislice</span></button>
      <button type="button" class="btn slicer-download ${scope}" style="flex-grow: 0" title="Add to print cart" aria-label="Add to print cart">${ADD}</button>`;
    for (const icon of host.querySelectorAll("svg")) icon.style.cssText = ICON;
    const [slice, add] = host.querySelectorAll("button");
    const label = slice.querySelector("span");

    async function take(forCart) {
      problem(null);
      host.inert = true;
      host.style.opacity = 0.65;
      host.style.minWidth = `${host.offsetWidth}px`;   // the shorter label must not narrow the rows
      label.textContent = forCart ? "Adding…" : "Sending…";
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
        host.inert = false;
        host.style.opacity = host.style.minWidth = "";
        label.textContent = "Atlantislice";
      }
    }
    slice.addEventListener("click", () => take(false));
    add.addEventListener("click", () => take(true));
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
