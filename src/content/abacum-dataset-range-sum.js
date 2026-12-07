// Selection sum for Abacum datasets (Viewer tab).
//
// Abacum's dataset Viewer is an AG Grid with range selection but, unlike Models, shows no
// Sum/Avg for selected cells. When two or more cells are selected this script shows a small
// tooltip at the bottom-right of the selection: number of cells and of numbers among them, Sum,
// Avg, Min and Max. A click on a value copies it (rounded as shown, no thousands separators).
//
// - Selected cells: AG Grid classes ag-cell-range-selected* (stable AG Grid API classes).
// - Viewport and rows container: Abacum's AG Grid renamed them in Dec 2026
//   (.ag-body-viewport → .ag-grid-viewport, .ag-center-cols-container → .ag-grid-scrolling-container);
//   both names are accepted.
// - Only datasets: pathname starts with /app/datasets (the Viewer tab does not change the URL).
// - Values are parsed strictly: "13065.0", "-1,234.5" are numbers; dates ("2026-10-26"),
//   text and empty cells are skipped.
// - AG Grid renders only rows near the viewport, so the sum covers rendered rows; when the
//   selection may continue beyond them the tooltip says "Visible rows only".
//
// Classic content script; toggle: config.datasetSelectionSumEnabled (Options page).
(function () {
  "use strict";

  if (globalThis.AbKeySelectionSum) return;

  const CONFIG_KEY = "mv3ClickAutomation.config"; // keep in sync with src/shared/config-schema.js
  const TOOLTIP_ID = "ab-key-range-selection-tooltip";
  const DATASET_PATH = "/app/datasets";
  const STYLE_ID = "ab-key-range-selection-style";
  const SELECTED_CELLS = ".ag-root .ag-cell[class*='ag-cell-range-selected']";
  const VIEWPORT = ".ag-grid-viewport, .ag-body-viewport";
  const RENDERED_ROWS = ".ag-grid-scrolling-container .ag-row[row-index], .ag-center-cols-container .ag-row[row-index]";
  const COPY_ATTR = "data-ab-key-copy";
  const DEBOUNCE_MS = 60;
  const OFFSET_PX = 8;
  const COPIED_MS = 1500;

  let enabled = true;
  let timer = null;
  let current = null; // key of the shown summary, so a "Copied" mark sticks to its selection
  let copied = null; // { key, text } of the last copied value
  let copiedTimer = null;

  // ---------------------------------------------------------------------------
  // Pure helpers (exported for tests)
  // ---------------------------------------------------------------------------

  const PLAIN_NUMBER = /^[-+]?\d+(\.\d+)?$/;
  const THOUSANDS_NUMBER = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/;

  function parseNumber(text) {
    const value = String(text ?? "").replace(/ /g, " ").trim();
    if (PLAIN_NUMBER.test(value)) return Number(value);
    if (THOUSANDS_NUMBER.test(value)) return Number(value.replace(/,/g, ""));
    return null;
  }

  /** texts: cell texts of the selection. */
  function summarize(texts) {
    const numbers = texts.map(parseNumber).filter((value) => value !== null);
    const sum = numbers.reduce((total, value) => total + value, 0);
    return {
      cells: texts.length,
      count: numbers.length,
      sum,
      avg: numbers.length ? sum / numbers.length : null,
      min: numbers.length ? Math.min(...numbers) : null,
      max: numbers.length ? Math.max(...numbers) : null
    };
  }

  const round2 = (value) => Math.round(value * 100) / 100;

  function formatNumber(value) {
    if (value === null || !Number.isFinite(value)) return "–";
    return round2(value).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  /** What a click copies: the shown value without thousands separators, so it pastes as a number. */
  function copyText(value) {
    return String(round2(value) + 0); // + 0 turns -0 into 0
  }

  // ---------------------------------------------------------------------------
  // DOM
  // ---------------------------------------------------------------------------

  function onDatasetPage() {
    return window.location.pathname.startsWith(DATASET_PATH);
  }

  function rowIndexOf(cell) {
    const value = Number(cell.closest?.("[row-index]")?.getAttribute("row-index"));
    return Number.isFinite(value) ? value : null;
  }

  // The selection may extend past the rendered rows if it touches the first/last rendered row
  // while the grid can still scroll in that direction.
  function mayBePartial(cells) {
    const root = cells[0]?.closest?.(".ag-root");
    const viewport = root?.querySelector(VIEWPORT);
    if (!root || !viewport) return false;
    const rendered = Array.from(root.querySelectorAll(RENDERED_ROWS))
      .map((row) => Number(row.getAttribute("row-index")))
      .filter(Number.isFinite);
    const selected = cells.map(rowIndexOf).filter((value) => value !== null);
    if (!rendered.length || !selected.length) return false;
    const canScrollUp = viewport.scrollTop > 0;
    const canScrollDown = viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1;
    return (
      (canScrollUp && Math.min(...selected) <= Math.min(...rendered)) ||
      (canScrollDown && Math.max(...selected) >= Math.max(...rendered))
    );
  }

  function selectionRect(cells) {
    let right = -Infinity;
    let bottom = -Infinity;
    for (const cell of cells) {
      const rect = cell.getBoundingClientRect();
      if (!rect.width && !rect.height) continue;
      right = Math.max(right, rect.right);
      bottom = Math.max(bottom, rect.bottom);
    }
    return Number.isFinite(right) ? { right, bottom } : null;
  }

  function hideTooltip() {
    document.getElementById(TOOLTIP_ID)?.remove();
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `#${TOOLTIP_ID} [${COPY_ATTR}]:hover { text-decoration: underline; }`;
    (document.head || document.body).appendChild(style);
  }

  // A value row: the tooltip ignores the pointer (cells under it stay clickable), these rows don't.
  function valueRow(label, value, key) {
    const text = copyText(value);
    const mark = copied && copied.key === key && copied.text === text ? ' <span style="opacity:.7">Copied</span>' : "";
    return `<div ${COPY_ATTR}="${text}" title="Click to copy" style="pointer-events:auto;cursor:pointer"><b>${label}</b> ${formatNumber(value)}${mark}</div>`;
  }

  function copyValue(event) {
    const row = event.target?.closest?.(`[${COPY_ATTR}]`);
    if (!row) return;
    event.preventDefault?.();
    const text = row.getAttribute(COPY_ATTR);
    copied = { key: current, text };
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedTimer = null;
      copied = null;
      update();
    }, COPIED_MS);
    navigator.clipboard?.writeText(text).catch(() => {});
    update();
  }

  function renderTooltip(summary, partial, anchor, key) {
    let tooltip = document.getElementById(TOOLTIP_ID);
    if (!tooltip) {
      tooltip = document.createElement("div");
      tooltip.id = TOOLTIP_ID;
      tooltip.setAttribute("data-testid", TOOLTIP_ID);
      tooltip.setAttribute("role", "status");
      Object.assign(tooltip.style, {
        position: "fixed",
        zIndex: "2147483000",
        pointerEvents: "none",
        background: "rgba(23, 23, 23, 0.94)",
        color: "#ffffff",
        borderRadius: "8px",
        padding: "8px 12px",
        font: "12px/1.5 system-ui, -apple-system, 'Segoe UI', sans-serif",
        boxShadow: "0 4px 16px rgba(0, 0, 0, 0.25)",
        whiteSpace: "nowrap"
      });
      // pointerdown is stopped so the grid keeps its focus and selection.
      tooltip.addEventListener("pointerdown", (event) => event.stopPropagation?.());
      tooltip.addEventListener("click", copyValue);
      document.body.appendChild(tooltip);
      ensureStyle();
    }

    const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
    const lines = [
      `<div style="opacity:.7">${plural(summary.cells, "cell")} · ${plural(summary.count, "number")}</div>`,
      valueRow("Sum", summary.sum, key),
      valueRow("Avg", summary.avg, key),
      valueRow("Min", summary.min, key),
      valueRow("Max", summary.max, key)
    ];
    if (partial) lines.push('<div style="opacity:.7">Visible rows only</div>');
    tooltip.innerHTML = lines.join("");

    // Bottom-right of the selection, kept inside the viewport.
    const width = tooltip.offsetWidth || 140;
    const height = tooltip.offsetHeight || 70;
    const left = Math.min(anchor.right + OFFSET_PX, window.innerWidth - width - OFFSET_PX);
    const top = Math.min(anchor.bottom + OFFSET_PX, window.innerHeight - height - OFFSET_PX);
    tooltip.style.left = `${Math.max(OFFSET_PX, left)}px`;
    tooltip.style.top = `${Math.max(OFFSET_PX, top)}px`;
  }

  function update() {
    if (!enabled || !onDatasetPage()) {
      hideTooltip();
      return;
    }
    const cells = Array.from(document.querySelectorAll(SELECTED_CELLS));
    if (cells.length < 2) {
      hideTooltip();
      return;
    }
    const texts = cells.map((cell) => cell.textContent);
    const summary = summarize(texts);
    const anchor = selectionRect(cells);
    if (!summary.count || !anchor) {
      hideTooltip();
      return;
    }
    current = texts.join("\u0001");
    renderTooltip(summary, mayBePartial(cells), anchor, current);
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      update();
    }, DEBOUNCE_MS);
  }

  // ---------------------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------------------

  document.addEventListener("pointerup", schedule, true);
  document.addEventListener("keyup", schedule, true);
  document.addEventListener("scroll", schedule, true);
  document.addEventListener(
    "pointermove",
    (event) => {
      if (event.buttons === 1) schedule(); // live update while drag-selecting
    },
    true
  );

  const isEnabled = (config) => config?.datasetSelectionSumEnabled !== false;

  chrome.storage.local
    .get(CONFIG_KEY)
    .then((data) => {
      enabled = isEnabled(data?.[CONFIG_KEY]);
      schedule();
    })
    .catch(() => {});

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[CONFIG_KEY]) return;
    enabled = isEnabled(changes[CONFIG_KEY].newValue);
    schedule();
  });

  globalThis.AbKeySelectionSum = Object.freeze({ parseNumber, summarize, formatNumber, copyText, update });
})();
