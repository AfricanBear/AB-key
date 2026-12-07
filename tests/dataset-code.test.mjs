import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createDefaultConfig, migrateConfig } from "../src/shared/config-schema.js";
import { CONFIG_KEY, loadV1Config, sleep } from "./helpers.mjs";

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const MAIN_SCRIPT = read("src/content/abacum-dataset-code-main.js");
const ISOLATED_SCRIPT = read("src/content/abacum-dataset-code.js");
const manifest = JSON.parse(read("manifest.json"));
const ATTR = "data-ab-key-dataset-code";
const CHIP = "ab-key-dataset-code";
const ANCHOR_TESTID = "dataset-panel-header-dataset-chip";
const DATASET_ID = "11111111-2222-4333-8444-555555555555";
const OTHER_ID = "66666666-7777-4888-9999-000000000000";

// --- a tiny fake DOM -------------------------------------------------------------------------

class El {
  constructor(tag, { testid = null, cls = "" } = {}) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.attrs = {};
    if (testid) this.attrs["data-testid"] = testid;
    this.className = cls;
    this.children = [];
    this.parentElement = null;
    this.textContent = "";
    this.listeners = {};
    this.classList = { contains: (name) => this.className.split(" ").includes(name) };
  }
  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((item) => item !== this);
    this.parentElement = null;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  click() {
    for (const fn of this.listeners.click || []) fn({ stopPropagation() {} });
  }
  *walk() {
    for (const child of this.children) {
      yield child;
      yield* child.walk();
    }
  }
  matches(selector) {
    if (selector.startsWith(".")) return this.classList.contains(selector.slice(1));
    const testid = /data-testid="([^"]+)"\]$/.exec(selector);
    if (!testid || this.getAttribute("data-testid") !== testid[1]) return false;
    // "[drawer] [chip]": the chip must be inside the drawer.
    const outer = /^\[data-testid="([^"]+)"\] /.exec(selector);
    if (!outer) return true;
    for (let node = this.parentElement; node; node = node.parentElement) if (node.getAttribute("data-testid") === outer[1]) return true;
    return false;
  }
  querySelectorAll(selector) {
    return [...this.walk()].filter((node) => node.matches(selector));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

/** The right drawer's header as Abacum renders it: name, then a box with the Dataset chip. */
function drawer() {
  const root = new El("div", { testid: "toolbar-drawer" });
  const header = root.appendChild(new El("div"));
  header.appendChild(new El("span")).textContent = "Sales EU";
  const chips = header.appendChild(new El("div"));
  chips.appendChild(new El("div", { testid: ANCHOR_TESTID }));
  return { root, chips };
}

function fakeStore(dataset) {
  const store = {
    state: { datasetManager: { dataset } },
    listeners: [],
    getState: () => store.state,
    subscribe: (fn) => {
      store.listeners.push(fn);
      return () => (store.listeners = store.listeners.filter((item) => item !== fn));
    },
    set(datasetNext) {
      store.state = { datasetManager: { dataset: datasetNext } };
      for (const fn of store.listeners) fn();
    }
  };
  return store;
}

/** A React root container whose Provider (with the store prop) sits a few fibers down. */
function reactRoot(store) {
  const provider = { memoizedProps: { store, children: {} }, child: null, sibling: null };
  const router = { memoizedProps: {}, child: provider, sibling: null };
  const host = { memoizedProps: null, child: router, sibling: { memoizedProps: {}, child: null, sibling: null } };
  const container = new El("div", { testid: "root" });
  container["__reactContainer$test"] = host;
  return container;
}

function loadMain({ enabled = true, pathname = `/app/datasets/${DATASET_ID}/manager`, store = fakeStore({ id: DATASET_ID, name: "Sales EU", code: "SALES_EU" }), withDrawer = true } = {}) {
  const html = new El("html");
  if (enabled) html.setAttribute(ATTR, "on");
  const body = html.appendChild(new El("body"));
  const head = html.appendChild(new El("head"));
  const container = body.appendChild(reactRoot(store));
  const panel = withDrawer ? drawer() : null;
  if (panel) body.appendChild(panel.root);
  const frames = [];
  const copied = [];
  const ctx = {
    Promise,
    setTimeout,
    location: { pathname },
    navigator: { clipboard: { writeText: async (text) => copied.push(text) } },
    requestAnimationFrame: (fn) => frames.push(fn),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    document: {
      documentElement: html,
      body,
      head,
      getElementById: (id) => (id === "root" ? container : [...html.walk()].find((node) => node.id === id) || null),
      createElement: (tag) => new El(tag),
      querySelectorAll: (selector) => html.querySelectorAll(selector)
    }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(MAIN_SCRIPT, ctx, { filename: "abacum-dataset-code-main.js" });
  const flush = () => {
    while (frames.length) frames.shift()();
  };
  flush();
  return {
    ctx,
    html,
    body,
    store,
    panel,
    copied,
    flush,
    main: ctx.AbKeyDatasetCodeMain,
    chips: () => html.querySelectorAll(`.${CHIP}`)
  };
}

async function loadIsolated(config) {
  const html = new El("html");
  let onChanged = null;
  const ctx = {
    Promise,
    chrome: {
      storage: {
        local: { get: async () => ({ [CONFIG_KEY]: config }) },
        onChanged: { addListener: (fn) => (onChanged = fn) }
      }
    },
    document: { documentElement: html }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(ISOLATED_SCRIPT, ctx, { filename: "abacum-dataset-code.js" });
  await sleep(10);
  return {
    value: () => html.getAttribute(ATTR),
    change: (newValue) => onChanged({ [CONFIG_KEY]: { newValue } }, "local")
  };
}

// --- tests -----------------------------------------------------------------------------------

test("setting: on by default, kept when the user turns it off, added to old configs", () => {
  assert.equal(createDefaultConfig().datasetCodeEnabled, true);
  assert.equal(migrateConfig(loadV1Config()).datasetCodeEnabled, true);
  assert.equal(migrateConfig({ ...createDefaultConfig(), datasetCodeEnabled: false }).datasetCodeEnabled, false);
});

test("codeFor: the code of the dataset in the URL only, never derived from the name", () => {
  const { main } = loadMain({ withDrawer: false });
  const state = { datasetManager: { dataset: { id: OTHER_ID, name: "02. Orders", code: "DATASET_CODE_6" } } };
  assert.equal(main.codeFor(state, `/app/datasets/${OTHER_ID}/manager`), "DATASET_CODE_6");
  assert.equal(main.codeFor(state, `/app/datasets/${DATASET_ID}/manager`), null, "the store still holds the previous dataset");
  assert.equal(main.codeFor(state, "/app/modules/m1/edit"), null);
  assert.equal(main.codeFor({ datasetManager: { dataset: { id: OTHER_ID, code: "" } } }, `/app/datasets/${OTHER_ID}/manager`), null);
  assert.equal(main.codeFor({}, `/app/datasets/${OTHER_ID}/manager`), null);
  assert.equal(main.codeFor(null, `/app/datasets/${OTHER_ID}/manager`), null);
});

test("findStore: walks the React tree from the root container to the Provider's store", () => {
  const store = fakeStore({ id: DATASET_ID, code: "X" });
  const { main } = loadMain({ withDrawer: false });
  assert.equal(main.findStore(reactRoot(store)), store);
  assert.equal(main.findStore(new El("div")), null, "no React root");
  assert.equal(main.findStore(null), null);
});

test("shows the code after the Dataset chip in the drawer header; one chip only", () => {
  const page = loadMain();
  const chips = page.chips();
  assert.equal(chips.length, 1);
  assert.equal(chips[0].textContent, "SALES_EU");
  assert.equal(chips[0].parentElement, page.panel.chips, "next to the Dataset chip");
  assert.equal(chips[0].tagName, "BUTTON");
  assert.match(chips[0].title, /formulas/i);
  page.main.update();
  page.main.update();
  assert.equal(page.chips().length, 1, "repeated updates add no second chip");
});

test("a click copies the code and briefly says Copied", async () => {
  const page = loadMain();
  const chip = page.chips()[0];
  chip.click();
  await sleep(5);
  assert.deepEqual([...page.copied], ["SALES_EU"]);
  assert.equal(chip.textContent, "Copied");
  await sleep(1100);
  assert.equal(chip.textContent, "SALES_EU");
});

test("follows the store: another dataset replaces the chip, a stale one removes it", () => {
  const page = loadMain();
  assert.equal(page.store.listeners.length, 1, "subscribed once");
  page.ctx.location.pathname = `/app/datasets/${OTHER_ID}/manager`;
  page.store.set({ id: DATASET_ID, code: "SALES_EU" }); // URL changed, store not yet
  page.flush();
  assert.equal(page.chips().length, 0, "no stale code while the next dataset loads");
  page.store.set({ id: OTHER_ID, code: "DATASET_CODE_6" });
  page.flush();
  assert.deepEqual(page.chips().map((chip) => chip.textContent), ["DATASET_CODE_6"]);
});

test("nothing on other pages, without a drawer, or when turned off; turning off removes the chip", () => {
  assert.equal(loadMain({ pathname: "/app/modules/m1/edit" }).chips().length, 0);
  assert.equal(loadMain({ withDrawer: false }).chips().length, 0);
  assert.equal(loadMain({ enabled: false }).chips().length, 0);
  const page = loadMain();
  assert.equal(page.chips().length, 1);
  page.html.removeAttribute(ATTR);
  page.main.update();
  assert.equal(page.chips().length, 0);
});

test("settings part mirrors the toggle into the attribute on <html>", async () => {
  const on = await loadIsolated(createDefaultConfig());
  assert.equal(on.value(), "on");
  on.change({ ...createDefaultConfig(), datasetCodeEnabled: false });
  assert.equal(on.value(), null);
  const legacy = await loadIsolated(loadV1Config());
  assert.equal(legacy.value(), "on", "a config without the setting counts as on");
});

test("manifest: settings part in the isolated world, page part in MAIN; toggle and guide step exist", () => {
  const entry = (file) => manifest.content_scripts.find((item) => item.js.includes(file));
  assert.equal(entry("src/content/abacum-dataset-code.js").world, undefined);
  assert.equal(entry("src/content/abacum-dataset-code-main.js").world, "MAIN");
  assert.match(read("src/options/options.html"), /id="datasetCodeEnabled"/);
  assert.match(read("src/content/ab-key-guide-steps.js"), /id: "datasetCode",\s*since: "1\.13\.0"[\s\S]*?flag: "datasetCodeEnabled"/);
  assert.doesNotMatch(read("src/content/abacum-dataset-code-main.js"), /\bfetch\(|XMLHttpRequest/, "reads the store, sends no request");
});
