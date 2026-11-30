import { CONFIG_KEY, migrateConfig } from "../shared/config-schema.js";
import { buildGroups } from "./popup-rows.js";

const hotkeyGroups = document.getElementById("hotkeyGroups");
const emptyState = document.getElementById("emptyState");
const optionsButton = document.getElementById("optionsButton");
const detachButton = document.getElementById("detachButton");
const guideButton = document.getElementById("guideButton");
// Tips of the AB-key guide (src/content/ab-key-guide.js) for the page the panel belongs to.
const GUIDE_REPLAY_MESSAGE = "AB_KEY_GUIDE_REPLAY";

// Extension version from manifest.json, next to the title.
const appVersion = document.getElementById("appVersion");
if (appVersion) appVersion.textContent = `v${chrome.runtime.getManifest().version}`;
const panelParams = new URLSearchParams(location.search);
// Popped out into its own window (src/background/detached-window.js) instead of the in-page iframe.
const detached = panelParams.get("detached") === "1";
if (detached) document.documentElement.classList.add("is-detached");
let panelHostname = panelParams.get("host") || "app.abacum.io";
// Page path the panel was opened on; null if unknown (then path-scoped hotkeys are shown).
let panelPathname = panelParams.get("path");
// Labels of the right toolbar rail on the current page (top to bottom), or null if unknown.
let railLabels = parseRailLabels(panelParams.get("rail"));
// Labels of the left navigation links after Library (Alt+Shift+1–9), or null if unknown.
let navLabels = parseRailLabels(panelParams.get("nav"));
// Last loaded config, re-rendered when the page context or the config changes.
let currentConfig = null;

function parseRailLabels(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((label) => String(label || "")) : null;
  } catch {
    return null;
  }
}

function escapeHtml(text) {
  const el = document.createElement("span");
  el.textContent = text;
  return el.innerHTML;
}

function syncPanelHeight() {
  const shell = document.querySelector(".popup-shell");
  if (!shell) return;
  const height = Math.ceil(shell.getBoundingClientRect().height);
  if (detached) {
    fitWindowHeight(height);
    return;
  }
  window.parent.postMessage({ type: "AB_KEY_PANEL_RESIZE", height }, "*");
}

// --- Detached window -----------------------------------------------------------------------

let ownWindowId = null;
let fittedHeight = 0;
let live = null;

/** Grow or shrink the detached window to its content when the list changes. */
function fitWindowHeight(contentHeight) {
  if (ownWindowId === null || !contentHeight || contentHeight === fittedHeight) return;
  fittedHeight = contentHeight;
  const frame = Math.max(0, window.outerHeight - window.innerHeight);
  chrome.windows.update(ownWindowId, { height: contentHeight + frame }).catch(() => {});
}

function contextKey() {
  return JSON.stringify([panelHostname, panelPathname, railLabels, navLabels]);
}

/** The guide runs only on Abacum pages (its content script is not injected elsewhere). */
function syncGuideButton() {
  if (!guideButton) return;
  guideButton.hidden = !/(^|\.)abacum\.io$/.test(panelHostname);
}

async function showGuide() {
  if (!detached) {
    // In-page panel: the host closes the panel and starts the tips in the same tab.
    window.parent.postMessage({ type: GUIDE_REPLAY_MESSAGE }, "*");
    return;
  }
  const tabId = live?.tabId;
  if (!Number.isInteger(tabId)) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.sendMessage(tabId, { type: GUIDE_REPLAY_MESSAGE });
  } catch {
    // tab closed or without AB-key
  }
}

function applyContext(context) {
  const before = contextKey();
  panelHostname = context.host || panelHostname;
  syncGuideButton();
  panelPathname = typeof context.path === "string" ? context.path : null;
  railLabels = Array.isArray(context.rail) ? context.rail.map((label) => String(label || "")) : null;
  navLabels = Array.isArray(context.nav) ? context.nav.map((label) => String(label || "")) : null;
  if (contextKey() !== before) render();
}

async function startDetached() {
  const [{ createLiveContext }, { BOUNDS_KEY }] = await Promise.all([
    import("./live-context.js"),
    import("../background/detached-window.js")
  ]);
  ownWindowId = (await chrome.windows.getCurrent()).id;
  // Remember where the window was put and how wide it was.
  chrome.windows.onBoundsChanged?.addListener((win) => {
    if (win.id !== ownWindowId) return;
    chrome.storage.local.set({ [BOUNDS_KEY]: { left: win.left, top: win.top, width: win.width } });
  });
  live = createLiveContext({ ownWindowId, onContext: applyContext });
  const sourceTab = Number.parseInt(panelParams.get("tab"), 10);
  await live.start(Number.isInteger(sourceTab) ? sourceTab : undefined);
  // Rail labels also change without navigation (an object or a side panel opens).
  setInterval(() => {
    if (document.visibilityState === "visible") live.refresh();
  }, 2000);
  window.addEventListener("focus", () => live.refresh());
  syncPanelHeight();
}

async function popOut() {
  try {
    const response = await chrome.runtime.sendMessage({ type: "AB_KEY_DETACH_PANEL", search: location.search });
    if (response?.ok) window.parent.postMessage({ type: "AB_KEY_PANEL_CLOSE" }, "*");
  } catch {
    // service worker unavailable; the in-page panel stays open
  }
}

function render() {
  if (!currentConfig) return;
  renderGroups(
    buildGroups({
      hotkeys: currentConfig.hotkeys || [],
      actions: currentConfig.actions || [],
      hostname: panelHostname,
      pathname: panelPathname,
      railLabels,
      navLabels
    })
  );
}

function hotkeyRow(row) {
  const li = document.createElement("li");
  li.className = "hotkey-row";
  li.innerHTML = `<span class="hotkey-label">${escapeHtml(row.label)}</span>`;
  if (row.hotkey) li.insertAdjacentHTML("beforeend", `<kbd class="hotkey-kbd">${escapeHtml(row.hotkey)}</kbd>`);
  if (!row.items) return li;
  // Navigation: one row, the sections with their digits (or full keys) under it.
  li.classList.add("hotkey-row--nav");
  const items = document.createElement("ul");
  items.className = "nav-items";
  for (const item of row.items) {
    const entry = document.createElement("li");
    entry.className = "nav-item";
    entry.innerHTML = `<kbd class="nav-item-key">${escapeHtml(item.key)}</kbd>${escapeHtml(item.name)}`;
    items.appendChild(entry);
  }
  li.appendChild(items);
  return li;
}

function renderGroups(groups) {
  hotkeyGroups.replaceChildren();
  emptyState.hidden = groups.length > 0;
  for (const group of groups) {
    const section = document.createElement("section");
    section.className = "hotkey-group";
    section.dataset.group = group.id;
    const title = document.createElement("h2");
    title.className = "section-label";
    title.textContent = group.title;
    const list = document.createElement("ul");
    list.className = "hotkey-list";
    for (const row of group.rows) list.appendChild(hotkeyRow(row));
    section.append(title, list);
    hotkeyGroups.appendChild(section);
  }
  syncPanelHeight();
}

async function init() {
  optionsButton.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });
  detachButton?.addEventListener("click", popOut);
  guideButton?.addEventListener("click", showGuide);
  syncGuideButton();

  const raw = await chrome.storage.local.get(CONFIG_KEY);
  currentConfig = migrateConfig(raw[CONFIG_KEY]);
  render();

  // Hotkeys edited in Options show up without reopening the panel.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[CONFIG_KEY]) return;
    currentConfig = migrateConfig(changes[CONFIG_KEY].newValue);
    render();
  });

  if (detached) await startDetached();
}

init().catch(() => {
  emptyState.hidden = false;
  emptyState.textContent = "Could not load hotkeys.";
  syncPanelHeight();
});
