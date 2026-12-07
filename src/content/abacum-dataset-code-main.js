// Internal dataset name (code) in the dataset panel header — page-world part.
//
// Formulas (transformations at least) refer to a dataset by its code, e.g. SALES_EU or
// DATASET_CODE_6. The code is set when the dataset is created (it is not derived from the name) and
// Abacum shows it nowhere. It is in Abacum's Redux store: state.datasetManager.dataset.code, loaded
// with the page, so no request of our own is needed. The store is reachable only in the page world
// (the react-redux Provider's `store` prop, a few fibers below the React root) — hence
// "world": "MAIN" and no chrome.* here.
//
// - A chip with the code is added after the "Dataset" chip in the header of the right drawer
//   ([data-testid="toolbar-drawer"]); the header is shared by Info, Scheduler and Transform.
//   A click copies the code.
// - Shown only when the store's dataset is the one in the URL (/app/datasets/<id>/...), so a
//   stale code is never shown while another dataset loads.
// - Updates on store changes (store.subscribe) and on DOM changes (the drawer opens / re-renders).
// - abacum-dataset-code.js mirrors config.datasetCodeEnabled into ENABLED_ATTR on <html>;
//   absent = feature off, the chips are removed.
(function () {
  "use strict";

  if (globalThis.AbKeyDatasetCodeMain) return;

  const ENABLED_ATTR = "data-ab-key-dataset-code"; // keep in sync with abacum-dataset-code.js
  const ANCHOR = '[data-testid="toolbar-drawer"] [data-testid="dataset-panel-header-dataset-chip"]';
  const CHIP_CLASS = "ab-key-dataset-code";
  const STYLE_ID = "ab-key-dataset-code-style";
  const TOOLTIP = "Internal dataset name, used in formulas. Click to copy";
  const COPIED_TEXT = "Copied";
  const COPIED_MS = 1000;
  const MAX_FIBERS = 300;
  const DATASET_PATH = /^\/app\/datasets\/([^/]+)/;

  // ---------------------------------------------------------------------------
  // Pure helpers (exported for tests)
  // ---------------------------------------------------------------------------

  const isStore = (value) =>
    Boolean(value) && typeof value === "object" && typeof value.getState === "function" && typeof value.subscribe === "function";

  /** The Redux store from the React root container: the first fiber (depth-first) with a store prop. */
  function findStore(container) {
    if (!container) return null;
    const key = Object.keys(container).find((name) => name.startsWith("__reactContainer$"));
    const stack = key ? [container[key]] : [];
    for (let seen = 0; stack.length && seen < MAX_FIBERS; seen += 1) {
      const fiber = stack.pop();
      if (!fiber) continue;
      const store = fiber.memoizedProps && fiber.memoizedProps.store;
      if (isStore(store)) return store;
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.child) stack.push(fiber.child);
    }
    return null;
  }

  /** The code of the dataset open at `pathname`, or null (other page, other dataset still in the store, no code). */
  function codeFor(state, pathname) {
    const match = DATASET_PATH.exec(pathname || "");
    const dataset = state && state.datasetManager && state.datasetManager.dataset;
    if (!match || !dataset || dataset.id !== match[1]) return null;
    return typeof dataset.code === "string" && dataset.code ? dataset.code : null;
  }

  // ---------------------------------------------------------------------------
  // Page
  // ---------------------------------------------------------------------------

  let store = null;
  let unsubscribe = null;
  let scheduled = false;

  const enabled = () => document.documentElement.getAttribute(ENABLED_ATTR) === "on";

  function storeOrFind() {
    if (store) return store;
    const container = document.getElementById("root") || (document.body && document.body.firstElementChild);
    store = findStore(container);
    if (store) unsubscribe = store.subscribe(schedule);
    return store;
  }

  function currentCode() {
    const found = storeOrFind();
    if (!found) return null;
    try {
      return codeFor(found.getState(), location.pathname);
    } catch {
      return null;
    }
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .${CHIP_CLASS} {
        display: inline-flex; align-items: center; justify-content: center; height: 24px; padding: 0 8px;
        margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis;
        border: 1px solid rgba(0, 0, 0, 0.12); border-radius: 4px; background: rgba(0, 0, 0, 0.04);
        color: inherit; font: 500 12px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        letter-spacing: 0; cursor: pointer; white-space: nowrap; user-select: all;
      }
      .${CHIP_CLASS}:hover { background: rgba(0, 0, 0, 0.08); }
      .${CHIP_CLASS}:focus-visible { outline: 2px solid #7c4dff; outline-offset: 1px; }`;
    (document.head || document.documentElement).appendChild(style);
  }

  function copy(chip) {
    const code = chip.getAttribute("data-code");
    const done = () => {
      // Keep the chip's width while it says "Copied", so the header does not jump.
      if (chip.style && chip.offsetWidth) chip.style.minWidth = `${chip.offsetWidth}px`;
      chip.textContent = COPIED_TEXT;
      setTimeout(() => {
        if (chip.textContent !== COPIED_TEXT) return;
        chip.textContent = chip.getAttribute("data-code");
        if (chip.style) chip.style.minWidth = "";
      }, COPIED_MS);
    };
    const clipboard = globalThis.navigator && navigator.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") clipboard.writeText(code).then(done, () => {});
  }

  function createChip(code) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = CHIP_CLASS;
    chip.title = TOOLTIP;
    chip.setAttribute("aria-label", `Copy internal dataset name ${code}`);
    chip.setAttribute("data-code", code);
    chip.textContent = code;
    chip.addEventListener("click", (event) => {
      event.stopPropagation();
      copy(chip);
    });
    return chip;
  }

  function removeChips() {
    for (const chip of document.querySelectorAll(`.${CHIP_CLASS}`)) chip.remove();
  }

  function update() {
    scheduled = false;
    const code = enabled() ? currentCode() : null;
    if (!code) return removeChips();
    ensureStyle();
    for (const anchor of document.querySelectorAll(ANCHOR)) {
      const parent = anchor.parentElement;
      if (!parent) continue;
      const existing = parent.querySelector(`.${CHIP_CLASS}`);
      if (existing && existing.getAttribute("data-code") === code) continue;
      if (existing) existing.remove();
      parent.appendChild(createChip(code));
    }
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(update);
  }

  const observer = new MutationObserver((records) => {
    // Our own chip being added or removed needs no other pass.
    const ours = records.every(
      (record) =>
        record.type === "childList" &&
        [...record.addedNodes, ...record.removedNodes].every((node) => node.nodeType === 1 && node.classList.contains(CHIP_CLASS))
    );
    if (!ours) schedule();
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [ENABLED_ATTR] });
  if (document.body) observer.observe(document.body, { childList: true, subtree: true });
  schedule();

  globalThis.AbKeyDatasetCodeMain = {
    findStore,
    codeFor,
    update,
    ENABLED_ATTR,
    CHIP_CLASS,
    stop: () => {
      observer.disconnect();
      if (unsubscribe) unsubscribe();
    }
  };
})();
