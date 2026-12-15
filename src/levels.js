import { parseRosterEntries } from "./roster.js?v=3";

const key = "yjun_display_levels_v1";
const $ = id => document.getElementById(id);
const overrides = new Map();
let known = new Map();
try { known = new Map(JSON.parse(localStorage.getItem(key) || "[]")); } catch { /* optional memory */ }

export const labelLevel = value => value ? "L" + (Number(value) % 1 ? value : Number(value).toFixed(1)) : "";
const identity = (field, entry) => JSON.stringify([field, entry.name, entry.level]);

export function entries(field) {
  return parseRosterEntries($(field).value).map(entry => ({
    ...entry,
    level: overrides.get(identity(field, entry)) ?? (entry.level || known.get(entry.name) || "")
  }));
}

export function renderLevels(onChange) {
  for (const [root, fields] of [["singleLevels", ["singlesPlayers"]], ["doubleLevels", ["malePlayers", "femalePlayers"]]]) {
    const container = $(root);
    container.replaceChildren();
    const hint = document.createElement("p");
    hint.className = "note";
    hint.textContent = "先输入姓名，再点选等级。仅展示，不影响排赛和排名。";
    container.append(hint);
    for (const field of fields) {
      const resolved = entries(field);
      parseRosterEntries($(field).value).forEach((entry, i) => {
        const btn = document.createElement("button");
        btn.type = "button";
        const name = document.createElement("span");
        name.textContent = entry.name;
        const level = document.createElement("b");
        level.textContent = labelLevel(resolved[i].level) || "未设置";
        btn.append(name, level);
        btn.onclick = () => {
          function choose(value) {
            overrides.set(identity(field, entry), value);
            if (value) known.set(entry.name, value);
            else known.delete(entry.name);
            try { localStorage.setItem(key, JSON.stringify([...known])); } catch { /* still usable */ }
            $("levelSheet").close();
            onChange();
            renderLevels(onChange);
          }
          $("levelTitle").textContent = entry.name + " · 实力等级";
          $("levelChoices").replaceChildren(...Array.from({ length: 12 }, (_, index) => {
            const option = document.createElement("button");
            const value = ((index + 1) / 2).toFixed(1);
            option.textContent = labelLevel(value);
            option.setAttribute("aria-pressed", Number(resolved[i].level) === Number(value));
            option.onclick = () => choose(value);
            return option;
          }));
          $("clearLevel").onclick = () => choose("");
          $("closeLevel").onclick = () => $("levelSheet").close();
          $("levelSheet").showModal();
        };
        container.append(btn);
      });
    }
  }
}
