import { createPlayers, createSession, createSinglesPlayers, formatDuration, matchTypeLabel, playerMap, restingPlayer } from "./model.js?v=17";
import { generateSchedule, generateSinglesSchedule, MATCH_TYPE_LABELS, parseNames } from "./scheduler.js?v=20";
import { formatRosterEntry, parseGroupedRosterText, parseRosterEntries } from "./roster.js?v=3";
import { activeSession, loadStore, removeSession, saveStore, setActiveSession, upsertSession } from "./storage.js?v=8";
import { calculateRanking } from "./ranking.js?v=9";
import { copySessionCSV, shareResultImage, shareScheduleImage } from "./export.js?v=24";
import {
  buildLiveUrl,
  createLiveRoom,
  getLiveRoom,
  primarySiteUrl,
  realtimeConfigured,
  roomIdFromUrl,
  watchLiveRoom
} from "./realtime.js?v=24";
import { hostSync } from "./host-sync.js?v=25";
import { renderEditor } from "./editor.js?v=26";
import { entries, renderLevels, labelLevel } from "./levels.js?v=24";
import { githubSite, handoffUrl, readHandoff, forwardedRoomUrl } from "./handoff.js?v=27";

const $ = id => document.getElementById(id);
const store = loadStore();
let preview = null;
let toastTimer = null;
let wakeLock = null;
let touchStartX = null;
let setupMode = "doubles";
const hosts = new Map();
let liveRoomData = null;
let liveWatcher = null;
let livePollTimer = null;
let lastRoomUpdate = 0;
let fetchingRoom = false;
const requestedLiveRoomId = roomIdFromUrl();
const githubEntry = location.origin === new URL(githubSite).origin;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showToast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").classList.add("show");
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 1800);
}

async function shareSchedule(session) {
  try {
    showToast("正在生成赛程图…");
    const result = await shareScheduleImage(session);
    showToast(result === "shared" ? "已打开系统分享" : "赛程PNG图片已生成");
  } catch (error) {
    if (error?.name !== "AbortError") showToast(error.message || "赛程图分享失败");
  }
}

const rosterFields = [
  { inputId: "malePlayers", countId: "malePlayerCount" },
  { inputId: "femalePlayers", countId: "femalePlayerCount" },
  { inputId: "singlesPlayers", countId: "singlesPlayerCount", targetLabel: "4–5" }
];

function updateRosterCount({ inputId, countId, target, targetLabel }) {
  const count = parseNames($(inputId).value).length;
  $(countId).textContent = target || targetLabel
    ? `已识别 ${count} / ${targetLabel || target} 人`
    : `已识别 ${count} 人`;
  if (inputId !== "singlesPlayers") {
    const other = inputId === "malePlayers" ? "femalePlayers" : "malePlayers";
    const five = count + parseNames($(other).value).length === 5;
    $("standardGames").classList.toggle("hidden", five);
    $("fivePlayerGames").classList.toggle("hidden", !five);
  }
  clearPreview();
  renderLevels(clearPreview);
  return count;
}

function clearPreview() {
  if (!preview) return;
  preview = null;
  renderPreview();
}

async function pasteRosterFromClipboard(targetId) {
  const field = rosterFields.find(item => item.inputId === targetId);
  try {
    const value = await navigator.clipboard.readText();
    if (!value.trim()) throw new Error("剪贴板是空的");
    $(targetId).value = value;
    const count = updateRosterCount(field);
    showToast(`已从接龙识别 ${count} 人`);
  } catch (error) {
    $(targetId).focus();
    showToast(error?.message === "剪贴板是空的"
      ? error.message
      : "无法读取剪贴板，请长按输入框粘贴");
  }
}

function applyGroupedRoster(value) {
  const parsed = parseGroupedRosterText(value);
  const recognized = parsed.males.length + parsed.females.length;
  const total = recognized + parsed.unknown.length;
  const status = $("groupedRosterStatus");

  status.classList.remove("success", "warning");
  if (total === 0) {
    status.textContent = "没有识别到编号报名项，请确认复制了完整接龙。";
    status.classList.add("warning");
    showToast("没有识别到报名名单");
    return;
  }

  $("malePlayers").value = parsed.maleEntries.map(formatRosterEntry).join("\n");
  $("femalePlayers").value = parsed.femaleEntries.map(formatRosterEntry).join("\n");
  updateRosterCount(rosterFields[0]);
  updateRosterCount(rosterFields[1]);

  const groupSummary = Object.entries(parsed.groups)
    .map(([name, count]) => `${name} ${count}人`)
    .join("、");
  const summary = [`男 ${parsed.males.length}人`, `女 ${parsed.females.length}人`];
  const withLevel = [...parsed.maleEntries, ...parsed.femaleEntries]
    .filter(entry => entry.level).length;
  if (withLevel) summary.push(`保留等级 ${withLevel}人`);
  if (groupSummary) summary.push(`原接龙分组：${groupSummary}`);
  if (parsed.unknown.length) summary.push(`未识别性别：${parsed.unknown.join("、")}`);
  const outsideRosterLimit = recognized < 5 || recognized > 8;
  if (outsideRosterLimit) summary.push("当前一次轮转支持5–8人，请在下方保留本次上场人员");

  status.textContent = summary.join(" · ");
  status.classList.add(parsed.unknown.length || outsideRosterLimit ? "warning" : "success");
  showToast(parsed.unknown.length
    ? `已填入 ${recognized} 人，另有 ${parsed.unknown.length} 人需手动分组`
    : outsideRosterLimit
      ? `已导入 ${recognized} 人，请保留5–8人参加本次轮转`
      : `已自动分组 ${recognized} 人`);
}

async function pasteGroupedRosterFromClipboard() {
  try {
    const value = await navigator.clipboard.readText();
    if (!value.trim()) throw new Error("剪贴板是空的");
    $("groupedRosterInput").value = value;
    applyGroupedRoster(value);
  } catch (error) {
    $("groupedRosterInput").focus();
    showToast(error?.message === "剪贴板是空的"
      ? error.message
      : "无法读取剪贴板，请长按输入框粘贴");
  }
}

function applySinglesRoster(value) {
  const entries = parseRosterEntries(value);
  const status = $("singlesRosterStatus");
  status.classList.remove("success", "warning");
  if (entries.length === 0) {
    status.textContent = "没有识别到编号报名项，请确认复制了完整接龙。";
    status.classList.add("warning");
    showToast("没有识别到报名名单");
    return;
  }

  $("singlesPlayers").value = entries.map(formatRosterEntry).join("\n");
  updateRosterCount(rosterFields[2]);
  const withLevel = entries.filter(entry => entry.level).length;
  const validCount = entries.length === 4 || entries.length === 5;
  const matchCount = entries.length === 4 ? 6 : 10;
  status.textContent = validCount
    ? `已识别${entries.length}人，其中${withLevel}人带等级；将生成${matchCount}场单循环。`
    : `已识别${entries.length}人，其中${withLevel}人带等级；单打轮转需要4人或5人，请在下方调整。`;
  status.classList.add(validCount ? "success" : "warning");
  showToast(validCount ? `已识别${entries.length}名单打队员` : `已识别${entries.length}人，请保留4人或5人`);
}

async function pasteSinglesRosterFromClipboard() {
  try {
    const value = await navigator.clipboard.readText();
    if (!value.trim()) throw new Error("剪贴板是空的");
    $("singlesRosterInput").value = value;
    applySinglesRoster(value);
  } catch (error) {
    $("singlesRosterInput").focus();
    showToast(error?.message === "剪贴板是空的"
      ? error.message
      : "无法读取剪贴板，请长按输入框粘贴");
  }
}

function vibrate(pattern = 15) {
  navigator.vibrate?.(pattern);
}

function currentSession() {
  return activeSession(store);
}

function currentMatch(session = currentSession()) {
  if (!session) return null;
  return session.matches.find(match => match.id === session.runtime.currentMatchId) || session.matches[0] || null;
}

function ensureHost(session) {
  const share = session?.liveShare;
  if (!share?.active || requestedLiveRoomId) return;
  if (hosts.has(share.roomId)) return hosts.get(share.roomId);
  const sync = hostSync(session, conflicts => {
    if (!store.sessions.includes(session) || share !== session.liveShare) return;
    if (!share.active) hosts.delete(share.roomId);
    saveStore(store);
    if (currentSession() !== session) return;
    if (conflicts) {
      renderAll();
      if (conflicts.length) showToast("第 " + conflicts.join("、") + " 场已被其他人修改，请核对云端比分");
    } else renderLiveShare(session);
  });
  hosts.set(share.roomId, sync);
  sync.connect();
  return sync;
}

function persistSession(session, makeActive = true) {
  if (session.liveShare?.active) session.liveShare.dirty = true;
  upsertSession(store, session, makeActive);
  ensureHost(session)?.schedule();
}

function displayedElapsed(session, match) {
  let seconds = Number(match.elapsedSeconds || 0);
  if (session.runtime.runningMatchId === match.id && session.runtime.startedAt) {
    seconds += (Date.now() - session.runtime.startedAt) / 1000;
  }
  return seconds;
}

function commitRunningTime(session) {
  if (!session?.runtime.runningMatchId || !session.runtime.startedAt) return;
  const match = session.matches.find(item => item.id === session.runtime.runningMatchId);
  if (match) match.elapsedSeconds += (Date.now() - session.runtime.startedAt) / 1000;
  session.runtime.startedAt = Date.now();
}

async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    wakeLock = null;
  }
}

function releaseWakeLock() {
  try {
    wakeLock?.release();
  } catch {
    // The platform can release the lock before us.
  }
  wakeLock = null;
}

function pauseTimer(session = currentSession(), persist = true) {
  if (!session?.runtime.runningMatchId) return;
  commitRunningTime(session);
  session.runtime.runningMatchId = null;
  session.runtime.startedAt = null;
  releaseWakeLock();
  if (persist) persistSession(session);
}

function switchView(viewName) {
  document.querySelectorAll(".view").forEach(view => view.classList.remove("active"));
  document.querySelectorAll(".bottom-tabs button").forEach(button => button.classList.toggle("active", button.dataset.view === viewName));
  $(`${viewName}View`).classList.add("active");
  renderAll();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function switchSetupMode(mode) {
  setupMode = mode;
  preview = null;
  $("doublesModeBtn").classList.toggle("active", mode === "doubles");
  $("singlesModeBtn").classList.toggle("active", mode === "singles");
  $("doublesScheduleForm").classList.toggle("hidden", mode !== "doubles");
  $("singlesScheduleForm").classList.toggle("hidden", mode !== "singles");
  $("setupTitle").textContent = mode === "doubles" ? "生成双打赛程" : "生成单打轮转";
  $("setupDescription").textContent = mode === "doubles"
    ? "支持 5–8 人双打，男女比例不限。填入 5 人自动开启五人个人转。"
    : "支持4人或5人单循环；每两人交手一次，并自动减少连续出场。";
  renderPreview();
}

function buildMetric(label, value) {
  const card = element("div", "metric");
  card.append(element("strong", "", value), element("span", "", label));
  return card;
}

function restLabel(players, match) {
  const player = restingPlayer(players, match);
  return player ? `轮休 · ${player.name}` : "";
}

function renderPreview() {
  const root = $("schedulePreview");
  root.replaceChildren();
  if (!preview) {
    root.classList.add("hidden");
    return;
  }
  root.classList.remove("hidden");

  const panel = element("section", "panel");
  const heading = element("div", "preview-head");
  const title = element("h2", "", "赛程预览");
  const valid = element("span", "success-line", "✓ 公平性校验通过");
  heading.append(title, valid);
  panel.append(heading);

  const summary = element("div", "summary-grid");
  const singles = preview.result.plan.mode === "singles";
  summary.append(
    buildMetric("比赛场数", `${preview.result.plan.matchCount} 场`),
    buildMetric("每人场数", `${preview.result.plan.targetAppearances} 场`),
    singles
      ? buildMetric("每组交手", `${preview.result.quality.opponentMax} 次`)
      : buildMetric("最多搭档次数", `${preview.result.quality.partnerMax} 次`),
    buildMetric("最长连续出场", `${preview.result.quality.maxStreak} 场`)
  );
  panel.append(summary);

  const quotaText = Object.entries(preview.result.plan.typeQuotas)
    .filter(([, count]) => count > 0)
    .map(([type, count]) => `${MATCH_TYPE_LABELS[type]} ${count} 场`)
    .join("＋");
  const hasCrossTypeMatch = preview.result.plan.allowedTypes.some(type =>
    type === "mixedMens" || type === "mixedWomens"
  );
  panel.append(element("p", "note", preview.result.plan.allowedTypes.includes("individual")
    ? "五人个人转 · 每轮 5 场，每人轮休 1 场，每两人搭档 1 次、交手 2 次。"
    : singles
    ? `轮转规则：${quotaText}，每两人交手一次。`
    : `比赛配额：${quotaText}${hasCrossTypeMatch ? "；跨类型对阵可现场自行约定让分" : ""}；随机种子：${preview.result.seed}`));

  preview.result.matches.forEach(match => {
    const row = element("div", "preview-match");
    row.append(element("span", "round-number", `第${match.order}场`));
    const matchup = element("div", "preview-matchup");
    const previewSession = { players: preview.players };
    matchup.append(
      buildTeamPlayers(previewSession, match.teams[0], "preview-team team-player-list"),
      element("span", "preview-vs", "VS"),
      buildTeamPlayers(previewSession, match.teams[1], "preview-team team-player-list")
    );
    row.append(matchup);
    const rest = restLabel(preview.players, match);
    if (rest) {
      row.classList.add("five-player-match");
      row.append(element("span", "resting-player", rest));
    } else {
      row.append(element("span", "type-pill", matchTypeLabel(match.type)));
    }
    panel.append(row);
  });

  const share = element("button", "share-schedule-btn", "↗ 分享赛程图");
  share.type = "button";
  share.addEventListener("click", async () => {
    share.disabled = true;
    await shareSchedule({
      name: preview.name.trim() || `${new Date().toLocaleDateString("zh-CN")} 羽毛球`,
      players: preview.players,
      matches: preview.result.matches,
      scheduleConfig: preview.result.plan
    });
    share.disabled = false;
  });

  const confirm = element("button", "primary-btn", "确认赛程并开始计分");
  confirm.type = "button";
  confirm.addEventListener("click", () => {
    const session = createSession({
      name: preview.name,
      players: preview.players,
      scheduleResult: preview.result
    });
    persistSession(session);
    preview = null;
    renderPreview();
    showToast("活动已保存，可以开始计分");
    switchView("score");
  });
  const actions = element("div", "preview-actions");
  actions.append(share, confirm);
  panel.append(actions);
  root.append(panel);
}

function renderScore() {
  const session = currentSession();
  $("scoreEmpty").classList.toggle("hidden", Boolean(session));
  $("scoreContent").classList.toggle("hidden", !session);
  if (!session) return;
  const match = currentMatch(session);
  if (!match) return;
  const done = session.matches.filter(item => item.status === "completed").length;
  $("progressText").textContent = `第 ${match.order} / ${session.matches.length} 场`;
  $("doneText").textContent = `已完成 ${done} 场`;
  $("progressBar").style.width = `${done / session.matches.length * 100}%`;
  $("roundBadge").textContent = `第 ${match.order} 场`;
  $("typeText").textContent = matchTypeLabel(match.type);
  $("scoreRest").textContent = restLabel(session.players, match);
  renderTeamPlayers($("leftTeam"), session, match.teams[0]);
  renderTeamPlayers($("rightTeam"), session, match.teams[1]);
  const scoreRecorded = match.scoreRecorded !== false;
  $("scoreEntryIntro").classList.toggle("hidden", scoreRecorded);
  $("scoreEntryPanel").classList.toggle("hidden", !scoreRecorded);
  $("scoreA").value = match.score.a;
  $("scoreB").value = match.score.b;
  $("timer").textContent = formatDuration(displayedElapsed(session, match));
  const running = session.runtime.runningMatchId === match.id;
  $("startBtn").classList.toggle("hidden", running);
  $("pauseBtn").classList.toggle("hidden", !running);
  $("finishBtn").textContent = match.status === "completed"
    ? "✓ 本场已完成，前往下一场"
    : "✓ 结束比赛并进入下一场";
  $("prevBtn").disabled = match.order === 1;
  $("nextBtn").disabled = match.order === session.matches.length;
}

function renderLiveShare(session = currentSession()) {
  const active = Boolean(session?.liveShare?.active && session.liveShare.roomId);
  $("liveShareDetails").classList.toggle("hidden", !active);
  $("startLiveBtn").classList.toggle("hidden", active);
  if (!session) {
    $("liveShareStatus").textContent = "请先创建比赛";
    return;
  }
  if (!active) {
    const configured = realtimeConfigured();
    $("liveShareStatus").textContent = githubEntry ? "转到腾讯云继续本场，保留当前比分" : configured
      ? "未开启，只保存在你的手机"
      : "实时共享请使用腾讯稳定版";
    $("startLiveBtn").textContent = configured || githubEntry ? "开启共享" : "打开稳定版";
    return;
  }
  const shareUrl = session.liveShare.url || buildLiveUrl(session.liveShare.roomId);
  $("liveRoomCode").textContent = session.liveShare.roomId;
  $("liveShareLink").textContent = shareUrl;
  $("liveShareStatus").textContent = session.liveShare.syncError
    ? `同步暂时中断：${session.liveShare.syncError}`
    : session.liveShare.dirty ? "正在同步…" : "共享中 · 观战只读，记分员可录入";
  $("copyScorer").classList.toggle("hidden", !session.liveShare.scorerKey);
  $("directLinks").classList.toggle("hidden", !session.githubEntry);
  $("scorerHint").textContent = session.liveShare.scorerKey
    ? "记分链接可修改各场比分，仅发给记分员。"
    : "旧房间仅支持观战，结束并重新开启共享即可多人记分。";
}

async function startLiveSharing() {
  const session = currentSession();
  if (!session) return;
  if (githubEntry) {
    if (!confirm("将暂停计时，并把本次名单、等级、赛程和比分带到腾讯云。原记录仍留在这里，后续记分请在腾讯云继续。")) return;
    pauseTimer(session);
    renderScore();
    try {
      location.assign(handoffUrl(session));
    } catch (error) {
      showToast(error.message || "无法转到腾讯云");
    }
    return;
  }
  if (!realtimeConfigured()) {
    window.location.href = primarySiteUrl();
    return;
  }
  const button = $("startLiveBtn");
  button.disabled = true;
  button.textContent = "正在开启…";
  try {
    if (!confirm("将本次活动的名单、等级和比分上传至公开可读的共享房间。建议使用昵称，确定开启吗？")) return;
    const room = await createLiveRoom(session);
    if (session.githubEntry) room.url = buildLiveUrl(room.roomId, githubSite);
    session.liveShare = {
      ...room,
      active: true,
      startedAt: new Date().toISOString(),
      lastSyncedAt: new Date().toISOString(),
      syncError: null
    };
    persistSession(session);
    renderAll();
    showToast("实时共享已开启");
  } catch (error) {
    showToast(error?.message || "开启实时共享失败");
  } finally {
    button.disabled = false;
    button.textContent = "开启共享";
  }
}

async function stopLiveSharing() {
  const session = currentSession();
  if (!session?.liveShare?.active) return;
  if (!confirm("确定结束本次实时共享吗？朋友的观战页面将停止更新。")) return;
  $("stopLiveBtn").disabled = true;
  try {
    await ensureHost(session).close();
    hosts.delete(session.liveShare.roomId);
    session.liveShare.active = false;
    session.liveShare.stoppedAt = new Date().toISOString();
    upsertSession(store, session);
    renderAll();
    showToast("实时共享已结束");
  } catch (error) {
    showToast(error?.message || "结束共享失败");
  } finally {
    $("stopLiveBtn").disabled = false;
  }
}

async function copyScorerLink(direct = false) {
  const share = currentSession()?.liveShare;
  if (!share?.active || !share.scorerKey) return;
  const url = (direct ? buildLiveUrl(share.roomId) : share.url) + "#score=" + share.scorerKey;
  try {
    await navigator.clipboard.writeText(url);
    showToast("记分链接已复制，请私发给记分员");
  } catch {
    prompt("请复制完整记分链接，仅发给记分员", url);
  }
}

async function copyLiveLink(direct = false) {
  const session = currentSession();
  const url = direct ? buildLiveUrl(session.liveShare.roomId) : session?.liveShare?.url;
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    showToast("观战链接已复制");
  } catch {
    prompt("请复制观战链接", url);
  }
}

async function shareLiveLink() {
  const session = currentSession();
  const url = session?.liveShare?.url;
  if (!url) return;
  if (navigator.share) {
    try {
      await navigator.share({
        title: `${session.name} · 实时观战`,
        text: "打开链接即可实时查看比分、赛程和排名：",
        url
      });
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }
  await copyLiveLink();
}

function renderRanking(session) {
  $("showLevels").checked = !session.hideLevels;
  const { ranking, validMatches } = calculateRanking(session);
  $("rankingStatus").textContent = `${validMatches} 场有效结果`;
  const root = $("rankingList");
  root.replaceChildren();
  ranking.forEach(player => {
    const row = element("div", `ranking-row${player.rank === 1 && validMatches ? " top" : ""}`);
    const rank = validMatches
      ? player.rank === 1 ? "🥇" : player.rank === 2 ? "🥈" : player.rank === 3 ? "🥉" : String(player.rank)
      : "—";
    const net = player.net > 0 ? `+${player.net}` : String(player.net);
    row.append(
      element("span", "", rank),
      buildRankingPlayer(player, session.hideLevels),
      element("span", "", String(player.wins)),
      element("span", "", String(player.losses)),
      element("span", player.net > 0 ? "positive" : player.net < 0 ? "negative" : "", net)
    );
    root.append(row);
  });
}

function buildRankingPlayer(player, hideLevels) {
  const cell = element("span", "ranking-player");
  cell.append(element("span", "ranking-player-name", player.name));
  if (player.level && !hideLevels) cell.append(element("span", `player-level-pill ${levelTone(player.level)}`, labelLevel(player.level)));
  return cell;
}

function levelTone(level) {
  const value = Number(level);
  if (value >= 4.5) return "level-elite";
  if (value >= 3.5) return "level-advanced";
  if (value >= 2.5) return "level-intermediate";
  return "level-starter";
}

function buildTeamPlayers(session, team, className = "team-player-list") {
  const players = playerMap(session);
  const list = element("span", className);
  team.forEach((id, index) => {
    const player = players.get(id);
    const item = element("span", "team-player");
    if (index > 0) item.append(element("span", "team-player-plus", "＋"));
    item.append(element("span", "team-player-name", player?.name || "未知队员"));
    if (player?.level) {
      const badge = element("span", `team-level-icon ${levelTone(player.level)}`, labelLevel(player.level));
      badge.setAttribute("aria-label", `等级 ${player.level}`);
      item.append(badge);
    }
    list.append(item);
  });
  return list;
}

function renderTeamPlayers(root, session, team) {
  root.replaceChildren(buildTeamPlayers(session, team));
}

function renderQuality(session) {
  const panel = $("qualityPanel");
  panel.replaceChildren(element("h2", "", "排赛质量"));
  const quality = session.scheduleConfig.quality;
  if (!quality) {
    panel.append(element("p", "note", "该活动由旧版迁移，未保存排赛质量指标。"));
    return;
  }
  const list = element("div", "quality-list");
  const singles = session.scheduleConfig.mode === "singles" ||
    session.scheduleConfig.allowedTypes?.includes("singles");
  const items = singles
    ? [
        ["比赛模式", `${session.players.length}人单打单循环`],
        ["每人场次", `${quality.targetAppearances} 场`],
        ["每组交手", `${quality.opponentMax} 次`],
        ["最长连续出场", `${quality.maxStreak} 场`]
      ]
    : [
        ["出场次数差", `${quality.appearanceRange}（必须为0）`],
        ["每人目标场次", `${quality.targetAppearances} 场`],
        ["最多搭档次数", `${quality.partnerMax} 次`],
        ["最多对手次数", `${quality.opponentMax} 次`],
        ["最长连续出场", `${quality.maxStreak} 场`]
      ];
  items.forEach(([label, value]) => {
    const row = element("div");
    row.append(element("span", "", label), element("strong", "", value));
    list.append(row);
  });
  panel.append(list);
}

function buildResultRoundCard(session, match, { interactive = false, current = false } = {}) {
  const recorded = match.scoreRecorded !== false;
  const completed = match.status === "completed";
  const scoreA = Number(match.score?.a ?? 0);
  const scoreB = Number(match.score?.b ?? 0);
  const leftWon = completed && recorded && scoreA > scoreB;
  const rightWon = completed && recorded && scoreB > scoreA;
  const card = element(
    interactive ? "button" : "div",
    `result-round-card${current ? " current" : ""}${completed ? " done" : ""}`
  );
  if (interactive) card.type = "button";

  const header = element("div", "result-round-head");
  const identity = element("div", "result-round-identity");
  identity.append(
    element("strong", "", `第${match.order}场`),
    element("span", "type-pill", matchTypeLabel(match.type))
  );
  header.append(
    identity,
    element("span", `result-status${completed ? " completed" : ""}`, completed ? "已结束" : "未结束")
  );
  card.append(header);

  const matchup = element("div", "result-matchup");
  const left = element("div", `result-side${leftWon ? " winner" : ""}`);
  const right = element("div", `result-side${rightWon ? " winner" : ""}`);
  left.append(buildTeamPlayers(session, match.teams[0], "result-team-name team-player-list"));
  right.append(buildTeamPlayers(session, match.teams[1], "result-team-name team-player-list"));

  if (recorded) {
    left.append(element("strong", "result-score", String(scoreA)));
    right.append(element("strong", "result-score", String(scoreB)));
  } else {
    left.append(element("span", "result-score-placeholder", "—"));
    right.append(element("span", "result-score-placeholder", "—"));
  }
  matchup.append(left, element("span", "result-colon", recorded ? ":" : "VS"), right);
  card.append(matchup);
  const rest = restLabel(session.players, match);
  if (rest) card.append(element("div", "resting-player", rest));
  card.append(element(
    "div",
    `result-round-footer${recorded ? "" : " unrecorded"}`,
    `${recorded ? "比分已记录" : "未录入比分"} · ${formatDuration(match.elapsedSeconds)}`
  ));
  return card;
}

function renderRoundList(session) {
  const root = $("roundList");
  root.replaceChildren();
  session.matches.forEach(match => {
    const button = buildResultRoundCard(session, match, {
      interactive: true,
      current: match.id === session.runtime.currentMatchId
    });
    button.addEventListener("click", () => {
      goToMatch(match.id);
      switchView("score");
    });
    root.append(button);
  });
}

function liveTimestamp(value) {
  const raw = value?.$date || value;
  const date = raw ? new Date(raw) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
}

function renderLiveViewer(room = liveRoomData) {
  if (!room?.session) return;
  const session = room.session;
  const match = currentMatch(session);
  const done = session.matches.filter(item => item.status === "completed").length;
  document.body.classList.toggle("live-ended", room.live === false);
  $("liveSessionName").textContent = session.name;
  $("liveStatusText").textContent = room.live === false
    ? "本次共享已结束，以下是最后一次记录"
    : "比分、赛程和排名实时同步";
  $("liveUpdatedAt").textContent = liveTimestamp(room.updatedAt)
    ? `更新 ${liveTimestamp(room.updatedAt)}`
    : "";
  $("liveProgressText").textContent = match
    ? `第 ${match.order} / ${session.matches.length} 场 · 已完成 ${done} 场`
    : `共 ${session.matches.length} 场`;
  if (!match) return;

  $("liveRoundBadge").textContent = `第 ${match.order} 场`;
  $("liveTypeText").textContent = matchTypeLabel(match.type);
  $("liveRest").textContent = restLabel(session.players, match);
  renderTeamPlayers($("liveLeftTeam"), session, match.teams[0]);
  renderTeamPlayers($("liveRightTeam"), session, match.teams[1]);
  const recorded = match.scoreRecorded !== false;
  $("liveScoreBlock").classList.toggle("hidden", !recorded);
  $("liveScoreMessage").classList.toggle("hidden", recorded);
  $("liveScoreA").textContent = String(match.score?.a ?? 0);
  $("liveScoreB").textContent = String(match.score?.b ?? 0);
  $("liveTimer").textContent = formatDuration(displayedElapsed(session, match));

  const { ranking, validMatches } = calculateRanking(session);
  $("liveRankingStatus").textContent = `${validMatches} 场有效结果`;
  const rankingRoot = $("liveRankingList");
  rankingRoot.replaceChildren();
  ranking.forEach(player => {
    const row = element("div", `ranking-row${player.rank === 1 && validMatches ? " top" : ""}`);
    const rank = validMatches
      ? player.rank === 1 ? "🥇" : player.rank === 2 ? "🥈" : player.rank === 3 ? "🥉" : String(player.rank)
      : "—";
    const net = player.net > 0 ? `+${player.net}` : String(player.net);
    row.append(
      element("span", "", rank),
      buildRankingPlayer(player, session.hideLevels),
      element("span", "", String(player.wins)),
      element("span", "", String(player.losses)),
      element("span", player.net > 0 ? "positive" : player.net < 0 ? "negative" : "", net)
    );
    rankingRoot.append(row);
  });

  const roundRoot = $("liveRoundList");
  roundRoot.replaceChildren();
  session.matches.forEach(item => {
    roundRoot.append(buildResultRoundCard(session, item, {
      current: item.id === session.runtime.currentMatchId
    }));
  });
}

function showLiveViewerError(message) {
  $("liveSessionName").textContent = "暂时无法观看";
  $("liveStatusText").textContent = message;
  $("liveProgressText").textContent = "请稍后刷新页面";
}

function receiveLiveRoom(room) {
  if (!room || room.revision < liveRoomData?.revision) return;
  lastRoomUpdate = Date.now();
  if (room.version === 2 && room.revision === liveRoomData?.revision) {
    if (room.live && $("liveStatusText").dataset.offline) {
      delete $("liveStatusText").dataset.offline;
      $("liveStatusText").textContent = "比分、赛程和排名实时同步";
    }
    return;
  }
  liveRoomData = room;
  if (room.live === false) {
    liveWatcher?.close?.();
    clearInterval(livePollTimer);
    livePollTimer = null;
  }
  renderLiveViewer();
  return renderEditor(room, receiveLiveRoom);
}

function startLivePolling(roomId) {
  if (livePollTimer || liveRoomData?.live === false) return;
  livePollTimer = setInterval(async () => {
    // A mobile socket may silently miss an update without firing onError.
    if (fetchingRoom || document.visibilityState === "hidden" || Date.now() - lastRoomUpdate < 4000) return;
    fetchingRoom = true;
    try {
      const room = await getLiveRoom(roomId);
      await receiveLiveRoom(room);
    } catch {
      $("liveStatusText").dataset.offline = "1";
      $("liveStatusText").textContent = "连接中断，显示上次收到的比分，正在重试";
    } finally {
      fetchingRoom = false;
    }
  }, 5000);
}

async function initLiveViewer(roomId) {
  document.body.classList.add("viewer-mode");
  $("liveView").classList.remove("hidden");
  try {
    const room = await getLiveRoom(roomId);
    if (!room) {
      showLiveViewerError("观战房间不存在或已经失效");
      return;
    }
    await receiveLiveRoom(room);
    if (room.live === false) return;
    startLivePolling(roomId);
    liveWatcher = await watchLiveRoom(roomId, {
      onChange: receiveLiveRoom,
      onError() {
        $("liveStatusText").dataset.offline = "1";
        $("liveStatusText").textContent = "实时连接不稳定，正在自动刷新";
        startLivePolling(roomId);
      }
    });
  } catch (error) {
    showLiveViewerError(error?.message || "连接实时房间失败");
    startLivePolling(roomId);
  }
}

function renderOverview() {
  const session = currentSession();
  $("overviewEmpty").classList.toggle("hidden", Boolean(session));
  $("overviewContent").classList.toggle("hidden", !session);
  if (!session) return;
  renderRanking(session);
  renderQuality(session);
  renderRoundList(session);
}

function renderHistory() {
  const root = $("historyList");
  root.replaceChildren();
  if (!store.sessions.length) {
    root.append(element("div", "empty panel", "还没有活动记录。"));
    return;
  }
  [...store.sessions]
    .sort((left, right) => new Date(right.updatedAt) - new Date(left.updatedAt))
    .forEach(session => {
      const card = element("section", "panel history-card");
      const done = session.matches.filter(match => match.status === "completed").length;
      const modeLabel = session.scheduleConfig.mode === "singles" ||
        session.scheduleConfig.allowedTypes?.includes("singles") ? "单打" : "双打";
      card.append(
        element("h2", "", session.name),
        element("div", "history-meta",
          `${new Date(session.updatedAt).toLocaleString("zh-CN", { hour12: false })} · ${modeLabel} · ${session.players.length}人 · ${done}/${session.matches.length}场`)
      );
      const actions = element("div", "history-actions");
      const open = element("button", "", "继续");
      open.addEventListener("click", () => {
        setActiveSession(store, session.id);
        renderAll();
        switchView("score");
      });
      const share = element("button", "", "分享");
      share.addEventListener("click", async () => {
        try {
          await shareResultImage(session);
          showToast("比赛图片已生成");
        } catch (error) {
          if (error?.name !== "AbortError") showToast(error.message || "分享失败");
        }
      });
      const remove = element("button", "danger", "删除");
      remove.addEventListener("click", () => {
        if (session.liveShare?.active) return showToast("请先进入计分页结束共享");
        if (!confirm(`确定删除“${session.name}”吗？此操作只删除当前设备上的新版记录。`)) return;
        removeSession(store, session.id);
        renderAll();
        showToast("活动已删除");
      });
      actions.append(open, share, remove);
      card.append(actions);
      root.append(card);
    });
}

function renderAll() {
  const session = currentSession();
  ensureHost(session);
  $("sessionSubtitle").textContent = session ? session.name : "排赛、计分与排名";
  renderPreview();
  renderScore();
  renderLiveShare(session);
  renderOverview();
  renderHistory();
}

function goToMatch(matchId) {
  const session = currentSession();
  if (!session || !session.matches.some(match => match.id === matchId)) return;
  pauseTimer(session, false);
  session.runtime.currentMatchId = matchId;
  persistSession(session);
  renderAll();
  vibrate(8);
}

function adjacentMatch(delta) {
  const session = currentSession();
  const match = currentMatch(session);
  if (!session || !match) return;
  const index = session.matches.findIndex(item => item.id === match.id);
  const next = session.matches[index + delta];
  if (next) goToMatch(next.id);
}

function normalizeScoreValue(value) {
  const parsed = Math.floor(Number(value));
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function changeScore(side, nextValue, { render = true, feedback = true } = {}) {
  const session = currentSession();
  const match = currentMatch(session);
  if (!session || !match) return;
  match.score[side] = normalizeScoreValue(nextValue);
  match.scoreVersion = (match.scoreVersion || 0) + 1;
  match.scoreRecorded = true;
  if (match.status === "completed") {
    match.status = "pending";
    match.completedAt = null;
    session.status = "active";
  }
  persistSession(session);
  if (render) renderAll();
  if (feedback) vibrate(8);
}

function setScoreRecorded(enabled) {
  const session = currentSession();
  const match = currentMatch(session);
  if (!session || !match) return;
  match.scoreRecorded = enabled;
  match.scoreVersion = (match.scoreVersion || 0) + 1;
  if (match.status === "completed") {
    match.status = "pending";
    match.completedAt = null;
    session.status = "active";
  }
  persistSession(session);
  renderAll();
  if (enabled) requestAnimationFrame(() => $("scoreA").focus());
  vibrate(8);
}

function finishCurrentMatch() {
  const session = currentSession();
  const match = currentMatch(session);
  if (!session || !match) return;
  if (match.scoreRecorded !== false) {
    match.score.a = normalizeScoreValue($("scoreA").value);
    match.score.b = normalizeScoreValue($("scoreB").value);
  }
  pauseTimer(session, false);
  match.status = "completed";
  match.scoreVersion = (match.scoreVersion || 0) + 1;
  match.completedAt ||= new Date().toISOString();
  const index = session.matches.findIndex(item => item.id === match.id);
  const next = session.matches.find((item, itemIndex) => item.status !== "completed" && itemIndex > index) ||
    session.matches.find(item => item.status !== "completed");
  if (next) {
    session.runtime.currentMatchId = next.id;
    showToast(match.scoreRecorded === false ? "比赛已结束，未记录比分" : "比赛及比分已保存");
  } else {
    session.status = "completed";
    showToast("全部比赛完成，有效比分已计入排名");
  }
  persistSession(session);
  renderAll();
  vibrate([20, 30, 20]);
  if (!next) setTimeout(() => switchView("overview"), 350);
}

async function runScheduleGeneration({ button, loadingText, idleText, create }) {
  button.disabled = true;
  button.textContent = loadingText;
  preview = null;
  renderPreview();
  await new Promise(resolve => setTimeout(resolve, 30));
  try {
    preview = create();
    renderPreview();
    $("schedulePreview").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    const panel = $("schedulePreview");
    panel.replaceChildren(element("section", "panel error-card", error.message || "生成赛程失败"));
    panel.classList.remove("hidden");
  } finally {
    button.disabled = false;
    button.textContent = idleText;
  }
}

$("doublesScheduleForm").addEventListener("submit", async event => {
  event.preventDefault();
  await runScheduleGeneration({
    button: $("generateDoublesBtn"),
    loadingText: "正在计算双打赛程…",
    idleText: "生成双打赛程",
    create: () => {
      const maleEntries = entries("malePlayers");
      const femaleEntries = entries("femalePlayers");
      const players = createPlayers(maleEntries, femaleEntries);
      const seed = `${Date.now()}-${players.map(player => player.name).join("-")}`;
      const games = players.length === 5 ? $("fiveMatchCount") : $("matchCount");
      const result = generateSchedule(players, games.value, seed);
      return { mode: "doubles", name: $("doublesSessionName").value, players, result };
    }
  });
});

$("singlesScheduleForm").addEventListener("submit", async event => {
  event.preventDefault();
  await runScheduleGeneration({
    button: $("generateSinglesBtn"),
    loadingText: "正在生成单打轮转…",
    idleText: "生成单打轮转",
    create: () => {
      const players = createSinglesPlayers(entries("singlesPlayers"));
      const seed = `${Date.now()}-${players.map(player => player.name).join("-")}`;
      const result = generateSinglesSchedule(players, seed);
      return { mode: "singles", name: $("singlesSessionName").value, players, result };
    }
  });
});

$("doublesModeBtn").addEventListener("click", () => switchSetupMode("doubles"));
$("singlesModeBtn").addEventListener("click", () => switchSetupMode("singles"));

rosterFields.forEach(field => {
  $(field.inputId).addEventListener("input", () => updateRosterCount(field));
  updateRosterCount(field);
});

document.querySelectorAll("[data-paste-target]").forEach(button => {
  button.addEventListener("click", () => pasteRosterFromClipboard(button.dataset.pasteTarget));
});

$("pasteGroupedRosterBtn").addEventListener("click", pasteGroupedRosterFromClipboard);
$("applyGroupedRosterBtn").addEventListener("click", () => {
  applyGroupedRoster($("groupedRosterInput").value);
});
$("pasteSinglesRosterBtn").addEventListener("click", pasteSinglesRosterFromClipboard);
$("applySinglesRosterBtn").addEventListener("click", () => {
  applySinglesRoster($("singlesRosterInput").value);
});

document.querySelectorAll(".bottom-tabs button").forEach(button => {
  button.addEventListener("click", () => switchView(button.dataset.view));
});

document.querySelectorAll("[data-score-side]").forEach(button => {
  button.addEventListener("click", () => {
    const match = currentMatch();
    if (!match) return;
    const side = button.dataset.scoreSide;
    const next = button.dataset.value !== undefined
      ? Number(button.dataset.value)
      : Number(match.score[side]) + Number(button.dataset.delta);
    changeScore(side, next);
  });
});
$("toggleScoreBtn").addEventListener("click", () => setScoreRecorded(true));
$("cancelScoreBtn").addEventListener("click", () => setScoreRecorded(false));
[
  ["scoreA", "a"],
  ["scoreB", "b"]
].forEach(([inputId, side]) => {
  $(inputId).addEventListener("input", event => {
    changeScore(side, event.target.value, { render: false, feedback: false });
  });
});

$("startBtn").addEventListener("click", () => {
  const session = currentSession();
  const match = currentMatch(session);
  if (!session || !match || session.runtime.runningMatchId) return;
  session.runtime.runningMatchId = match.id;
  session.runtime.startedAt = Date.now();
  persistSession(session);
  requestWakeLock();
  renderScore();
  vibrate();
});
$("pauseBtn").addEventListener("click", () => {
  pauseTimer();
  renderAll();
  vibrate();
});
$("finishBtn").addEventListener("click", finishCurrentMatch);
$("prevBtn").addEventListener("click", () => adjacentMatch(-1));
$("nextBtn").addEventListener("click", () => adjacentMatch(1));
$("startLiveBtn").addEventListener("click", startLiveSharing);
$("copyLiveBtn").addEventListener("click", () => copyLiveLink());
$("copyScorer").addEventListener("click", () => copyScorerLink());
$("directViewer").addEventListener("click", () => copyLiveLink(true));
$("directScorer").addEventListener("click", () => copyScorerLink(true));
$("showLevels").addEventListener("change", () => {
  const session = currentSession();
  if (!session) return;
  session.hideLevels = !$("showLevels").checked;
  persistSession(session);
  renderRanking(session);
});
$("systemShareLiveBtn").addEventListener("click", shareLiveLink);
$("stopLiveBtn").addEventListener("click", stopLiveSharing);
$("copyBtn").addEventListener("click", async () => {
  const session = currentSession();
  if (!session) return;
  showToast(await copySessionCSV(session) ? "记录已复制" : "复制失败");
});
$("shareBtn").addEventListener("click", async () => {
  const session = currentSession();
  if (!session) return;
  try {
    showToast("正在生成比赛图片…");
    const result = await shareResultImage(session);
    showToast(result === "shared" ? "已打开系统分享" : "PNG图片已生成");
  } catch (error) {
    if (error?.name !== "AbortError") showToast(error.message || "分享失败");
  }
});
$("shareScheduleBtn").addEventListener("click", async () => {
  const session = currentSession();
  if (session) await shareSchedule(session);
});
const swipeArea = $("swipeArea");
swipeArea.addEventListener("touchstart", event => {
  touchStartX = event.changedTouches[0].clientX;
}, { passive: true });
swipeArea.addEventListener("touchend", event => {
  if (touchStartX === null) return;
  const difference = event.changedTouches[0].clientX - touchStartX;
  touchStartX = null;
  if (Math.abs(difference) < 65) return;
  adjacentMatch(difference < 0 ? 1 : -1);
}, { passive: true });

setInterval(() => {
  if (requestedLiveRoomId) {
    const session = liveRoomData?.session;
    const match = session && currentMatch(session);
    if (match) $("liveTimer").textContent = formatDuration(displayedElapsed(session, match));
    return;
  }
  const session = currentSession();
  if (session?.runtime.runningMatchId) $("timer").textContent = formatDuration(displayedElapsed(session, currentMatch(session)));
}, 1000);

function refreshShared() {
  if (requestedLiveRoomId) {
    getLiveRoom(requestedLiveRoomId).then(receiveLiveRoom).catch(() => startLivePolling(requestedLiveRoomId));
  } else {
    for (const sync of hosts.values()) sync.refresh();
  }
}
window.addEventListener("offline", () => {
  if (requestedLiveRoomId && liveRoomData?.live) {
    $("liveStatusText").dataset.offline = "1";
    $("liveStatusText").textContent = "已离线，当前比分可能不是最新";
  }
});
window.addEventListener("online", refreshShared);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshShared();
  if (requestedLiveRoomId) return;
  const session = currentSession();
  if (document.visibilityState === "visible" && session?.runtime.runningMatchId) requestWakeLock();
});
window.addEventListener("beforeunload", () => {
  liveWatcher?.close?.();
  clearInterval(livePollTimer);
  if (requestedLiveRoomId) return;
  const session = currentSession();
  if (session?.runtime.runningMatchId) {
    commitRunningTime(session);
    saveStore(store);
  }
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try {
      const registration = await navigator.serviceWorker.register("./sw.js?v=27", { updateViaCache: "none" });
      await registration.update();
    } catch (error) {
      console.warn("Service Worker 更新失败：", error);
    }
  });
}

function acceptGame() {
  const hash = location.hash;
  history.replaceState(null, "", location.pathname);
  let game;
  try {
    game = readHandoff(hash);
  } catch {
    renderAll();
    alert("本次赛程未能完整传入，请返回 GitHub 原页面重试。原记录仍在。");
    return;
  }
  if (!confirm("接收本次活动并进入计分页？\n" + game.name + " · " + game.players.length + "人 · " + game.matches.length + "场\n队员：" + game.players.map(p => p.name).join("、"))) {
    renderAll();
    return;
  }
  upsertSession(store, game);
  switchView("score");
  startLiveSharing();
}

const forwarded = forwardedRoomUrl(location.href);
if (forwarded) {
  location.replace(forwarded);
} else if (requestedLiveRoomId) {
  initLiveViewer(requestedLiveRoomId);
} else if (location.origin === new URL(primarySiteUrl()).origin && location.hash.startsWith("#game=")) {
  acceptGame();
} else {
  renderAll();
}
