// The files on their way to Atlantis, kept in IndexedDB because Chrome stops
// the service worker whenever it is idle. A file is { id, name, model, cart,
// tab, added, blob }: `model` is its Printables model, `cart` whether it is in
// the print cart, and `tab` the Atlantis tab it was sent to.

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("atlantislice", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("files", { keyPath: "id" });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function run(mode, action) {
  const transaction = (await database).transaction("files", mode);
  const request = action(transaction.objectStore("files"));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export const all = async () => (await run("readonly", (store) => store.getAll())).sort((a, b) => a.added - b.added);
export const get = (id) => run("readonly", (store) => store.get(id));
export const put = (file) => run("readwrite", (store) => store.put(file));
export const remove = (id) => run("readwrite", (store) => store.delete(id));
