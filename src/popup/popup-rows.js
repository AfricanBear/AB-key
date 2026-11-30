// Rows of the hotkey panel, grouped: Panels (right toolbar rail), Model, General, Navigation.
// The left navigation hotkeys (Alt+Shift+1–9) are one row with the section names under it.
// Pure: no DOM, no chrome.* (tested in tests/popup-rows.test.mjs).

import { isNavActionId, isRailActionId } from "../shared/config-schema.js";

export const GROUPS = [
  { id: "panels", title: "Panels" },
  { id: "model", title: "Model" },
  { id: "general", title: "General" },
  { id: "navigation", title: "Navigation" }
];

// Order inside a group; actions not listed here follow in config order.
const MODEL_ORDER = [
  "action.save",
  "action.bulkDimensions",
  "action.addCreate",
  "action.renameVariable",
  "action.duplicateVariable",
  "action.deleteVariable",
  "action.aiDescription"
];
const GENERAL_ORDER = ["action.aiChat", "action.academy"];

const LABEL_OVERRIDES = {
  "action.bulkDimensions": "Edit Dimensions",
  "action.addCreate": "Add variable"
};

export const NAV_ROW_LABEL = "Go to section";

export function formatHotkey(key) {
  return String(key || "")
    .split("+")
    .map((part) => (part.length === 1 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("+");
}

export function hostMatches(bindingHosts, hostname) {
  const allowed = bindingHosts || ["*"];
  if (allowed.includes("*")) return true;
  return allowed.some((entry) => hostname === entry || hostname.endsWith(`.${entry}`));
}

export function pathMatches(bindingPaths, pathname) {
  if (!Array.isArray(bindingPaths) || !bindingPaths.length || pathname == null) return true;
  return bindingPaths.some((prefix) => pathname.startsWith(prefix));
}

function shortLabel(action) {
  if (LABEL_OVERRIDES[action.actionId]) return LABEL_OVERRIDES[action.actionId];
  if (!action.label) return "Action";
  const trimmed = action.label.replace(/^Open\s+/i, "").trim();
  return trimmed.split(/\s+/).slice(0, 2).join(" ");
}

function railLabel(action, railLabels) {
  const position = action.locatorProfile?.toolbarRail?.position;
  if (!railLabels) return `Rail button ${position}`;
  const label = railLabels[position - 1];
  if (label === undefined) return null; // no such button on this page
  return label || `Rail button ${position}`;
}

function navName(position, navLabels) {
  if (!navLabels) return `Link ${position}`;
  const label = navLabels[position - 1];
  if (label === undefined) return null; // fewer links on this page
  return label || `Link ${position}`;
}

function groupOf(actionId) {
  if (isRailActionId(actionId)) return "panels";
  if (isNavActionId(actionId)) return "navigation";
  if (MODEL_ORDER.includes(actionId)) return "model";
  return "general";
}

function orderIndex(list, actionId) {
  const index = list.indexOf(actionId);
  return index === -1 ? list.length : index;
}

/**
 * One row for all navigation hotkeys. When every key is "<same modifiers>+<digit>", the row
 * shows the range ("Alt+Shift+1–6") and each section just its digit; otherwise each section
 * shows its full key.
 */
function navRow(entries) {
  const parsed = entries.map(({ key }) => /^(.*\+)(\d)$/.exec(String(key).toLowerCase()));
  const prefix = parsed[0]?.[1];
  const shared = parsed.every((match) => match && match[1] === prefix);
  if (!shared) {
    return {
      label: NAV_ROW_LABEL,
      hotkey: "",
      items: entries.map(({ key, name }) => ({ key: formatHotkey(key), name }))
    };
  }
  const digits = parsed.map((match) => Number(match[2]));
  const contiguous = digits.every((digit, i) => i === 0 || digit === digits[i - 1] + 1);
  let hotkey = formatHotkey(`${prefix}${digits[0]}`);
  if (digits.length > 1) hotkey += contiguous ? `–${digits.at(-1)}` : `,${digits.slice(1).join(",")}`;
  return {
    label: NAV_ROW_LABEL,
    hotkey,
    items: entries.map(({ name }, i) => ({ key: String(digits[i]), name }))
  };
}

/**
 * Groups with their rows for the current page; empty groups are left out.
 * Row: { label, hotkey } plus `items` ({ key, name }) for the navigation row.
 */
export function buildGroups({ hotkeys = [], actions = [], hostname = "", pathname = null, railLabels = null, navLabels = null }) {
  const actionById = new Map(actions.map((action) => [action.actionId, action]));
  const buckets = { panels: [], model: [], general: [], navigation: [] };

  hotkeys.forEach((binding, configIndex) => {
    if (!hostMatches(binding.hosts, hostname) || !pathMatches(binding.paths, pathname)) return;
    const action = actionById.get(binding.actionId);
    if (!action || !action.enabled) return;
    const group = groupOf(action.actionId);
    if (group === "navigation") {
      const position = action.locatorProfile?.sidebarNav?.position;
      const name = navName(position, navLabels);
      if (name) buckets.navigation.push({ key: binding.key, name, sort: position, configIndex });
      return;
    }
    let label;
    let sort;
    if (group === "panels") {
      label = railLabel(action, railLabels);
      sort = action.locatorProfile?.toolbarRail?.position ?? 0;
    } else {
      label = shortLabel(action);
      sort = orderIndex(group === "model" ? MODEL_ORDER : GENERAL_ORDER, action.actionId);
    }
    if (label) buckets[group].push({ label, hotkey: formatHotkey(binding.key), sort, configIndex });
  });

  const bySort = (a, b) => a.sort - b.sort || a.configIndex - b.configIndex;
  const strip = ({ label, hotkey }) => ({ label, hotkey });
  const rowsOf = {
    panels: buckets.panels.sort(bySort).map(strip),
    model: buckets.model.sort(bySort).map(strip),
    general: buckets.general.sort(bySort).map(strip),
    navigation: buckets.navigation.length ? [navRow(buckets.navigation.sort(bySort))] : []
  };
  return GROUPS.map((group) => ({ ...group, rows: rowsOf[group.id] })).filter((group) => group.rows.length);
}
