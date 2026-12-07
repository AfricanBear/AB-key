// Alt+click a cell in Abacum dataset Viewer to filter its column by the cell's value — page-world part.
//
// - Alt+click: the column filter becomes "equals this value" (other columns' filters stay).
//   Alt+click on the same value again removes that column's filter.
// - Alt+Shift+click: excludes the value (text columns only: their set filter gets every value but
//   this one; Abacum's server ignores "not equal" for numbers and dates, so those do nothing).
// - An empty cell filters to empty values ("blank" for numbers and dates, null in a set filter).
//
// A plain click and a double click stay Abacum's (double click edits manual rows, e.g. Adjustments).
// The Alt+mousedown is caught on window in the capture phase and stopped, so AG Grid does not start
// a range selection for it.
//
// Runs in the MAIN world ("world": "MAIN" in the manifest) because only there the AG Grid api is
// reachable (React fiber of the Viewer's .ag-root-wrapper, the grid with the "_abacum_type" column).
// No chrome.* here: abacum-dataset-cell-filter.js mirrors config.datasetCellFilterEnabled into the
// ENABLED_ATTR attribute on <html>. Filters go through api.setFilterModel; the grid is server-side
// and Abacum's onFilterChanged handler reloads the rows, as with its own filter menu.
(function () {
  "use strict";

  if (globalThis.AbKeyDatasetCellFilterMain) return;

  const ENABLED_ATTR = "data-ab-key-cell-filter"; // keep in sync with abacum-dataset-cell-filter.js
  const TYPE_COLUMN = "_abacum_type";
  const SERVICE_PREFIX = "_abacum";
  const MAX_FIBER_DEPTH = 40;
  const MAX_HOOKS = 40;
  const DATE = /^\d{4}-\d{2}-\d{2}/;

  // ---------------------------------------------------------------------------
  // Pure helpers (exported for tests)
  // ---------------------------------------------------------------------------

  const isEmpty = (value) => value === null || value === undefined || String(value).trim() === "";

  /**
   * The filter model for one column, or null when the column cannot be filtered this way.
   * filter: the column's colDef.filter; exclude: Alt+Shift; allValues: the set filter's values
   * (needed only to exclude).
   */
  function filterFor(filter, value, { exclude = false, allValues = null } = {}) {
    if (filter === "agSetColumnFilter") {
      const key = isEmpty(value) ? null : String(value);
      if (!exclude) return { filterType: "set", values: [key] };
      if (!Array.isArray(allValues)) return null;
      return { filterType: "set", values: allValues.filter((item) => item !== key) };
    }
    if (exclude) return null;
    if (filter === "agNumberColumnFilter") {
      if (isEmpty(value)) return { filterType: "number", type: "blank" };
      const number = Number(String(value).replace(/,/g, ""));
      return Number.isFinite(number) ? { filterType: "number", type: "equals", filter: number } : null;
    }
    if (filter === "agDateColumnFilter") {
      if (isEmpty(value)) return { filterType: "date", type: "blank" };
      const day = DATE.exec(String(value));
      return day ? { filterType: "date", type: "equals", dateFrom: `${day[0]} 00:00:00`, dateTo: null } : null;
    }
    return null;
  }

  /** Whether two filter models of one column mean the same filter (set values in any order). */
  function sameFilter(a, b) {
    if (!a || !b || a.filterType !== b.filterType) return false;
    if (a.filterType === "set") {
      const left = a.values || [];
      const right = new Set(b.values || []);
      return left.length === right.size && left.every((item) => right.has(item));
    }
    return a.type === b.type && (a.filter ?? null) === (b.filter ?? null) && (a.dateFrom ?? null) === (b.dateFrom ?? null);
  }

  /** The whole filter model after a click: the column's filter set, or removed when it is the same. */
  function nextModel(current, colId, wanted) {
    const model = { ...(current || {}) };
    if (sameFilter(model[colId], wanted)) delete model[colId];
    else model[colId] = wanted;
    return model;
  }

  // ---------------------------------------------------------------------------
  // Page
  // ---------------------------------------------------------------------------

  const isApi = (value) =>
    Boolean(value) && typeof value === "object" && typeof value.setFilterModel === "function" && typeof value.getFilterModel === "function";

  function apiFromValue(value) {
    if (isApi(value)) return value;
    if (value && typeof value === "object") {
      if (isApi(value.current)) return value.current;
      if (isApi(value.api)) return value.api;
    }
    return null;
  }

  function findApiInFiber(fiber) {
    for (let depth = 0; fiber && depth < MAX_FIBER_DEPTH; depth += 1, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (props && typeof props === "object") {
        for (const key of Object.keys(props)) {
          const api = apiFromValue(props[key]);
          if (api) return api;
        }
      }
      let hook = fiber.memoizedState;
      for (let index = 0; hook && typeof hook === "object" && index < MAX_HOOKS; index += 1, hook = hook.next) {
        const api = apiFromValue(hook.memoizedState);
        if (api) return api;
      }
    }
    return null;
  }

  function apiOf(root) {
    const key = Object.keys(root).find((name) => name.startsWith("__reactFiber$"));
    return key ? findApiInFiber(root[key]) : null;
  }

  /** { api, colId, rowIndex } for a click on a data cell of the dataset Viewer grid, else null. */
  function cellOf(target) {
    const cell = target && typeof target.closest === "function" ? target.closest(".ag-cell[col-id]") : null;
    if (!cell) return null;
    const colId = cell.getAttribute("col-id");
    if (!colId || colId.startsWith(SERVICE_PREFIX)) return null;
    const root = cell.closest(".ag-root-wrapper");
    if (!root || !root.querySelector(`.ag-header-cell[col-id="${TYPE_COLUMN}"]`)) return null; // not the Viewer (e.g. Loads)
    const rowIndex = Number(cell.closest("[row-index]")?.getAttribute("row-index"));
    if (!Number.isInteger(rowIndex)) return null;
    const api = apiOf(root);
    return api ? { api, colId, rowIndex } : null;
  }

  function cellValue(api, colId, rowIndex) {
    const node = api.getDisplayedRowAtIndex?.(rowIndex);
    if (!node || node.group) return undefined;
    if (typeof api.getCellValue === "function") return api.getCellValue({ rowNode: node, colKey: colId });
    const field = api.getColumn?.(colId)?.getColDef?.().field || colId;
    return node.data?.[field];
  }

  async function setValues(api, colId) {
    const instance = await api.getColumnFilterInstance?.(colId);
    const values = typeof instance?.getFilterValues === "function" ? await instance.getFilterValues() : null;
    return Array.isArray(values) ? values : null;
  }

  async function applyCellFilter({ api, colId, rowIndex }, exclude) {
    const filter = api.getColumn?.(colId)?.getColDef?.().filter;
    const value = cellValue(api, colId, rowIndex);
    if (value === undefined) return;
    const allValues = exclude && filter === "agSetColumnFilter" ? await setValues(api, colId) : null;
    const wanted = filterFor(filter, value, { exclude, allValues });
    if (!wanted) return;
    api.setFilterModel(nextModel(api.getFilterModel(), colId, wanted));
  }

  function onMouseDown(event) {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.button !== 0) return;
    if (document.documentElement.getAttribute(ENABLED_ATTR) !== "on") return;
    const cell = cellOf(event.target);
    if (!cell) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    applyCellFilter(cell, event.shiftKey).catch(() => {});
  }

  window.addEventListener("mousedown", onMouseDown, true);

  globalThis.AbKeyDatasetCellFilterMain = { filterFor, sameFilter, nextModel, cellOf, applyCellFilter, ENABLED_ATTR };
})();
