// Hotkey panel rows: grouped (Panels, Model, General, Navigation), navigation merged into one row.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createDefaultConfig } from "../src/shared/config-schema.js";
import { buildGroups, NAV_ROW_LABEL } from "../src/popup/popup-rows.js";

const NAV = ["Spaces", "Models", "Versions", "Dimensions", "Datasets", "Integrations"];
const RAIL = ["Info", "Settings", "Dimensions", "Activity"];

function groupsFor(context, config = createDefaultConfig()) {
  return buildGroups({ hotkeys: config.hotkeys, actions: config.actions, hostname: "app.abacum.io", ...context });
}

test("model page: groups in order Panels, Model, General, Navigation", () => {
  const groups = groupsFor({ pathname: "/app/modules/1", railLabels: RAIL, navLabels: NAV });
  assert.deepEqual(groups.map((g) => g.title), ["Panels", "Model", "General", "Navigation"]);
  const rows = Object.fromEntries(groups.map((g) => [g.id, g.rows]));
  assert.deepEqual(rows.panels, [
    { label: "Info", hotkey: "Alt+1" },
    { label: "Settings", hotkey: "Alt+2" },
    { label: "Dimensions", hotkey: "Alt+3" },
    { label: "Activity", hotkey: "Alt+4" }
  ]);
  assert.deepEqual(rows.model.map((r) => `${r.label} ${r.hotkey}`), [
    "Save Alt+S",
    "Edit Dimensions Alt+E",
    "Add variable Alt+A",
    "Rename variable Alt+R",
    "Duplicate variable Alt+C",
    "Delete variable Alt+X",
    "AI description Alt+G"
  ]);
  assert.deepEqual(rows.general.map((r) => `${r.label} ${r.hotkey}`), ["AI chat Alt+Q", "Abacum Academy Alt+H"]);
});

test("navigation is one row: key range and the section names with their digits", () => {
  const nav = groupsFor({ pathname: "/app/modules/1", railLabels: RAIL, navLabels: NAV }).at(-1);
  assert.equal(nav.rows.length, 1);
  assert.deepEqual(nav.rows[0], {
    label: NAV_ROW_LABEL,
    hotkey: "Alt+Shift+1–6",
    items: NAV.map((name, i) => ({ key: String(i + 1), name }))
  });
});

test("outside models: model-only hotkeys hidden, Save stays", () => {
  const groups = groupsFor({ pathname: "/app/datasets/5/manager", railLabels: RAIL, navLabels: NAV });
  const model = groups.find((g) => g.id === "model");
  assert.deepEqual(model.rows.map((r) => r.label), ["Save"]);
});

test("page context unknown: generic rail and link labels, all nine links", () => {
  const groups = groupsFor({ pathname: null });
  assert.equal(groups.find((g) => g.id === "panels").rows[0].label, "Rail button 1");
  const nav = groups.find((g) => g.id === "navigation").rows[0];
  assert.equal(nav.hotkey, "Alt+Shift+1–9");
  assert.equal(nav.items[0].name, "Link 1");
  assert.equal(nav.items.length, 9);
});

test("navigation keys without a shared pattern: each section shows its own key", () => {
  const config = createDefaultConfig();
  config.hotkeys.find((h) => h.actionId === "action.nav2").key = "ctrl+m";
  const nav = groupsFor({ pathname: null, navLabels: NAV }, config).find((g) => g.id === "navigation").rows[0];
  assert.equal(nav.hotkey, "");
  assert.deepEqual(nav.items.slice(0, 2), [
    { key: "Alt+Shift+1", name: "Spaces" },
    { key: "Ctrl+M", name: "Models" }
  ]);
});

test("disabled actions and empty groups are left out", () => {
  const config = createDefaultConfig();
  for (const action of config.actions) if (action.actionId.startsWith("action.nav")) action.enabled = false;
  const groups = groupsFor({ pathname: null }, config);
  assert.equal(groups.some((g) => g.id === "navigation"), false);
});

test("popup renders the groups from popup-rows.js", () => {
  const script = fs.readFileSync(new URL("../src/popup/popup.js", import.meta.url), "utf8");
  assert.match(script, /from "\.\/popup-rows\.js"/);
  assert.match(script, /buildGroups\(/);
});
