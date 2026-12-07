import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createDefaultConfig, migrateConfig } from "../src/shared/config-schema.js";
import { CONFIG_KEY, loadV1Config, sleep } from "./helpers.mjs";

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const MAIN_SCRIPT = read("src/content/abacum-dataset-cell-filter-main.js");
const ISOLATED_SCRIPT = read("src/content/abacum-dataset-cell-filter.js");
const manifest = JSON.parse(read("manifest.json"));
const ATTR = "data-ab-key-cell-filter";
// Objects made inside the vm have another Object.prototype: compare them as JSON.
const plain = (value) => JSON.parse(JSON.stringify(value));

function fakeHtml() {
  const attrs = {};
  return {
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    setAttribute: (name, value) => (attrs[name] = String(value)),
    removeAttribute: (name) => delete attrs[name]
  };
}

// Columns of a fake dataset: colId -> colDef.filter (as Abacum sets them).
const COLUMNS = {
  _abacum_type: "agSetColumnFilter",
  vendor: "agSetColumnFilter",
  amount: "agNumberColumnFilter",
  month: "agDateColumnFilter",
  _abacum_status: undefined
};
const ROWS = [
  { _abacum_type: "raw", vendor: "Acme", amount: "14", month: "2026-11-01" },
  { _abacum_type: "manual", vendor: "", amount: "", month: "" }
];
const VENDORS = ["Acme", "Globex", null];

/** A fake AG Grid api (server-side model: only the filter model is recorded). */
function fakeApi(filterModel = {}) {
  const api = {
    model: filterModel,
    calls: 0,
    getFilterModel: () => api.model,
    setFilterModel: (model) => {
      api.calls += 1;
      api.model = model;
    },
    getColumn: (colId) => (colId in COLUMNS ? { getColDef: () => ({ filter: COLUMNS[colId], field: colId }) } : null),
    getDisplayedRowAtIndex: (index) => (ROWS[index] ? { data: ROWS[index] } : undefined),
    getCellValue: ({ rowNode, colKey }) => rowNode.data[colKey],
    getColumnFilterInstance: async (colId) => (COLUMNS[colId] === "agSetColumnFilter" ? { getFilterValues: async () => VENDORS } : null)
  };
  return api;
}

/** A cell element of a grid: viewer=false makes a grid without the _abacum_type column (Loads). */
function fakeCell(api, colId, rowIndex, { viewer = true } = {}) {
  const root = {
    "__reactFiber$test": { memoizedProps: {}, memoizedState: { memoizedState: { current: api }, next: null }, return: null },
    querySelector: (selector) => (viewer && selector.includes('col-id="_abacum_type"') ? {} : null)
  };
  const row = { getAttribute: (name) => (name === "row-index" ? String(rowIndex) : null) };
  const cell = {
    getAttribute: (name) => (name === "col-id" ? colId : null),
    closest: (selector) => (selector === ".ag-root-wrapper" ? root : selector === "[row-index]" ? row : null)
  };
  const text = { closest: (selector) => (selector === ".ag-cell[col-id]" ? cell : null) };
  return text;
}

function loadMain({ enabled = true } = {}) {
  const html = fakeHtml();
  if (enabled) html.setAttribute(ATTR, "on");
  const listeners = [];
  const ctx = {
    Promise,
    document: { documentElement: html },
    window: { addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }) }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(MAIN_SCRIPT, ctx, { filename: "abacum-dataset-cell-filter-main.js" });
  return {
    html,
    listeners,
    main: ctx.AbKeyDatasetCellFilterMain,
    /** Mouse-downs on target; returns the event after the filter (if any) is applied. */
    async click(target, init = {}) {
      const event = {
        button: 0,
        altKey: true,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        target,
        prevented: false,
        stopped: false,
        ...init,
        preventDefault() {
          this.prevented = true;
        },
        stopImmediatePropagation() {
          this.stopped = true;
        }
      };
      for (const listener of listeners) if (listener.type === "mousedown") listener.fn(event);
      await sleep(5);
      return event;
    }
  };
}

async function loadIsolated(config) {
  const html = fakeHtml();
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
  vm.runInContext(ISOLATED_SCRIPT, ctx, { filename: "abacum-dataset-cell-filter.js" });
  await sleep(10);
  return {
    value: () => html.getAttribute(ATTR),
    change: (newValue) => onChanged({ [CONFIG_KEY]: { newValue } }, "local")
  };
}

test("setting: on by default, kept when the user turns it off, added to old configs", () => {
  assert.equal(createDefaultConfig().datasetCellFilterEnabled, true);
  assert.equal(migrateConfig(loadV1Config()).datasetCellFilterEnabled, true);
  assert.equal(migrateConfig({ ...createDefaultConfig(), datasetCellFilterEnabled: false }).datasetCellFilterEnabled, false);
});

test("filter models by column type, as Abacum's server accepts them", () => {
  const { filterFor } = loadMain().main;
  assert.deepEqual(plain(filterFor("agSetColumnFilter", "Acme")), { filterType: "set", values: ["Acme"] });
  assert.deepEqual(plain(filterFor("agSetColumnFilter", "")), { filterType: "set", values: [null] });
  assert.deepEqual(plain(filterFor("agNumberColumnFilter", "1,250.5")), { filterType: "number", type: "equals", filter: 1250.5 });
  assert.deepEqual(plain(filterFor("agNumberColumnFilter", null)), { filterType: "number", type: "blank" });
  assert.deepEqual(plain(filterFor("agDateColumnFilter", "2026-11-01")), {
    filterType: "date",
    type: "equals",
    dateFrom: "2026-11-01 00:00:00",
    dateTo: null
  });
  assert.deepEqual(plain(filterFor("agDateColumnFilter", "")), { filterType: "date", type: "blank" });
  assert.equal(filterFor("agNumberColumnFilter", "n/a"), null);
  assert.equal(filterFor("agDateColumnFilter", "soon"), null);
  assert.equal(filterFor(undefined, "x"), null);
  // Exclusion: set filters only (the server ignores "notEqual" for numbers and dates).
  assert.deepEqual(plain(filterFor("agSetColumnFilter", "Acme", { exclude: true, allValues: VENDORS })), { filterType: "set", values: ["Globex", null] });
  assert.deepEqual(plain(filterFor("agSetColumnFilter", "", { exclude: true, allValues: VENDORS })), { filterType: "set", values: ["Acme", "Globex"] });
  assert.equal(filterFor("agNumberColumnFilter", "14", { exclude: true }), null);
  assert.equal(filterFor("agDateColumnFilter", "2026-11-01", { exclude: true }), null);
});

test("Alt+click filters the column by the cell's value and keeps other columns' filters", async () => {
  const page = loadMain();
  const api = fakeApi({ month: { filterType: "date", type: "blank" } });
  const event = await page.click(fakeCell(api, "vendor", 0));
  assert.ok(event.prevented && event.stopped, "AG Grid does not start a range selection");
  assert.deepEqual(plain(api.model), {
    month: { filterType: "date", type: "blank" },
    vendor: { filterType: "set", values: ["Acme"] }
  });
  assert.ok(page.listeners.every((listener) => listener.capture === true), "runs before the grid");
});

test("Alt+click on the same value again removes that column's filter", async () => {
  const page = loadMain();
  const api = fakeApi();
  await page.click(fakeCell(api, "amount", 0));
  assert.deepEqual(plain(api.model), { amount: { filterType: "number", type: "equals", filter: 14 } });
  await page.click(fakeCell(api, "amount", 0));
  assert.deepEqual(plain(api.model), {});
  // A filter set from Abacum's menu with the values in another order counts as the same.
  api.model = { vendor: { filterType: "set", values: ["Globex", null] } };
  await page.click(fakeCell(api, "vendor", 0), { shiftKey: true });
  assert.deepEqual(plain(api.model), {});
});

test("Alt+click on an empty cell filters to empty values", async () => {
  const page = loadMain();
  const api = fakeApi();
  await page.click(fakeCell(api, "vendor", 1));
  await page.click(fakeCell(api, "month", 1));
  assert.deepEqual(plain(api.model), {
    vendor: { filterType: "set", values: [null] },
    month: { filterType: "date", type: "blank" }
  });
});

test("Alt+Shift+click excludes a text value; numbers and dates are left alone", async () => {
  const page = loadMain();
  const api = fakeApi();
  await page.click(fakeCell(api, "vendor", 0), { shiftKey: true });
  assert.deepEqual(plain(api.model), { vendor: { filterType: "set", values: ["Globex", null] } });
  await page.click(fakeCell(api, "amount", 0), { shiftKey: true });
  assert.equal(api.calls, 1);
});

test("plain clicks, double clicks, other modifiers, service columns and other grids are left to Abacum", async () => {
  const page = loadMain();
  const api = fakeApi();
  const cases = [
    [fakeCell(api, "vendor", 0), { altKey: false }],
    [fakeCell(api, "vendor", 0), { altKey: false, detail: 2 }],
    [fakeCell(api, "vendor", 0), { ctrlKey: true }],
    [fakeCell(api, "vendor", 0), { metaKey: true }],
    [fakeCell(api, "vendor", 0), { button: 2 }],
    [fakeCell(api, "_abacum_type", 0), {}],
    [fakeCell(api, "_abacum_status", 0), {}],
    [fakeCell(api, "vendor", 0, { viewer: false }), {}],
    [{ closest: () => null }, {}]
  ];
  for (const [target, init] of cases) {
    const event = await page.click(target, init);
    assert.equal(event.prevented, false, JSON.stringify(init));
  }
  assert.equal(api.calls, 0);
});

test("turned off: Alt+click does nothing", async () => {
  const page = loadMain({ enabled: false });
  const api = fakeApi();
  const event = await page.click(fakeCell(api, "vendor", 0));
  assert.equal(event.prevented, false);
  assert.equal(api.calls, 0);
});

test("settings part mirrors the toggle into the attribute on <html>", async () => {
  const on = await loadIsolated(createDefaultConfig());
  assert.equal(on.value(), "on");
  on.change({ ...createDefaultConfig(), datasetCellFilterEnabled: false });
  assert.equal(on.value(), null);
  const legacy = await loadIsolated(loadV1Config());
  assert.equal(legacy.value(), "on", "a config without the setting counts as on");
});

test("manifest: settings part in the isolated world, page part in MAIN; toggle and guide step exist", () => {
  const entry = (file) => manifest.content_scripts.find((item) => item.js.includes(file));
  assert.equal(entry("src/content/abacum-dataset-cell-filter.js").world, undefined);
  assert.equal(entry("src/content/abacum-dataset-cell-filter-main.js").world, "MAIN");
  assert.match(read("src/options/options.html"), /id="datasetCellFilterEnabled"/);
  assert.match(read("src/content/ab-key-guide-steps.js"), /id: "datasetCellFilter",\s*since: "1\.12\.0"[\s\S]*?flag: "datasetCellFilterEnabled"/);
});
