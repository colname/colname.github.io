import { submitRoomEdit, hashToken, getLiveRoom } from "./realtime.js?v=24";

const $ = id => document.getElementById(id);
const token = new URLSearchParams(location.hash.slice(1)).get("score");
const digest = /^[a-f0-9]{64}$/.test(token || "") ? hashToken(token) : null;
let latest, selected, draft, dirty = false, saving = false, conflict = false;
const inputs = [];
const names = [];
const status = text => { $("editStatus").textContent = text; };

function button(text, fn) {
  const btn = document.createElement("button");
  btn.textContent = text;
  btn.addEventListener("click", fn);
  return btn;
}

function buildSide(side) {
  const root = document.createElement("div");
  const label = document.createElement("strong");
  names.push(label);
  const input = document.createElement("input");
  input.type = "number";
  input.inputMode = "numeric";
  input.min = 0;
  input.setAttribute("aria-label", side ? "右队比分" : "左队比分");
  inputs.push(input);
  function change(n) {
    if (saving) return;
    input.value = Math.max(0, n);
    markDirty();
  }
  function markDirty() {
    dirty = true;
    if (!conflict) status("尚未提交 · 核对后同步");
  }
  input.addEventListener("input", markDirty);
  const step = document.createElement("div");
  step.className = "score-step";
  step.append(button("−", () => change(Number(input.value) - 1)), input,
    button("+", () => change(Number(input.value) + 1)));
  const presets = document.createElement("div");
  presets.className = "score-presets";
  presets.append(...[11, 15, 21, 25, 31].map(n => button(n, () => change(n))));
  root.append(label, step, presets);
  $("editSides").append(root);
}

function renderDraft() {
  const { matches, runtime, players } = latest.session;
  const match = matches.find(m => m.id === (selected || runtime.currentMatchId)) || matches[0];
  const version = match.scoreVersion || 0;
  const select = $("editMatch");
  if (select.options.length !== matches.length) {
    select.replaceChildren(...matches.map(m => new Option("", m.id)));
  }
  matches.forEach((m, i) => {
    const tag = m.status === "completed" ? "已结束" : m.id === runtime.currentMatchId ? "当前" : "待赛";
    select.options[i].textContent = "第 " + m.order + " 场 · " + tag +
      (m.scoreRecorded ? " · " + m.score.a + " : " + m.score.b : "");
  });
  select.value = match.id;
  if (!dirty && !saving) {
    draft = { matchId: match.id, base: version };
    inputs[0].value = match.score.a;
    inputs[1].value = match.score.b;
    names.forEach((node, i) => {
      node.textContent = match.teams[i].map(id => players.find(p => p.id === id)?.name).join("＋");
    });
    conflict = false;
    status(match.status === "completed" ? "本场已结束，修正比分会更新排名" : "同步比分后大家可见，结束本场后计入排名");
  } else if (version !== draft.base && !saving) {
    conflict = true;
    status("其他人已更新为 " + match.score.a + " : " + match.score.b + "，请载入最新比分再修改");
  }
  $("saveScore").textContent = conflict ? "载入最新比分" : match.status === "completed" ? "修正比分" : "同步比分";
  $("completeScore").disabled = saving || conflict || match.status === "completed";
  $("saveScore").disabled = saving;
  select.disabled = saving;
  $("followMatch").disabled = saving;
  $("editSides").querySelectorAll("button,input").forEach(el => el.disabled = saving);
}

function choose(id) {
  if (dirty && !conflict && !confirm("放弃未提交的比分？")) {
    $("editMatch").value = draft.matchId;
    return;
  }
  selected = id;
  dirty = false;
  renderDraft();
}

async function save(finish, receive) {
  if (saving || !latest.live) return;
  if (conflict) return choose(draft.matchId);
  const [a, b] = inputs.map(input => input.valueAsNumber);
  if (![a, b].every(n => Number.isSafeInteger(n) && n >= 0)) return status("请填写两边的非负整数比分");
  if (finish && a === b && !confirm("平分不计入排名，仍然结束吗？")) return;
  const edit = { action: "score", ...draft, a, b, finish };
  saving = true;
  renderDraft();
  status("正在同步…");
  let message;
  try {
    const revision = await submitRoomEdit(latest.roomId, token, edit);
    dirty = false;
    if (finish) selected = null;
    message = "已同步 " + a + " : " + b;
    if (latest.revision < revision) {
      const room = await getLiveRoom(latest.roomId);
      if (!room || room.revision < revision) throw new Error("等待云端更新，请稍后核对");
      await receive(room);
    }
  } catch (error) {
    message = error.message || "提交未确认，请核对最新比分";
    if (error.code === "CONFLICT" || error.code === "CLOSED") {
      try { await receive(await getLiveRoom(latest.roomId)); } catch { /* watch will retry */ }
    }
  } finally {
    saving = false;
    renderDraft();
    if (!conflict) status(message);
  }
}

export async function renderEditor(room, receive) {
  if (!digest) return;
  const hash = await digest;
  if (latest && latest.revision > room.revision) return;
  latest = room;
  // CloudBase watch sends EJSON dates, while get() returns native Dates.
  const expiresAt = room.expiresAt?.$date ?? room.expiresAt;
  const allowed = room.live && room.scorerHash === hash && new Date(expiresAt).getTime() > Date.now();
  $("editor").classList.toggle("hidden", !allowed);
  $("liveRole").textContent = allowed ? "可记分" : "只读";
  $("liveLabel").textContent = allowed ? "● 多人记分" : "● 实时观战";
  if (!allowed) {
    if (room.live) $("liveStatusText").textContent = "记分链接无效或已过期，当前只能观战";
    return;
  }
  if (!inputs.length) {
    buildSide(0);
    buildSide(1);
    $("editMatch").onchange = event => choose(event.target.value);
    $("followMatch").onclick = () => choose(null);
    $("saveScore").onclick = () => save(false, receive);
    $("completeScore").onclick = () => save(true, receive);
  }
  if (dirty && draft) selected = draft.matchId;
  renderDraft();
}
