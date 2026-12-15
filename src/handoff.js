import { createSession, createPlayers, createSinglesPlayers } from "./model.js?v=17";
import { primarySiteUrl, buildLiveUrl, roomIdFromUrl } from "./realtime.js?v=24";

export const githubSite = "https://colname.github.io/";

// Only this game's public data crosses origins. Indexes keep mobile links short.
export function handoffUrl(session) {
  const ids = session.players.map(p => p.id);
  const data = {
    n: session.name,
    p: session.players.map(p => [p.name, p.gender, p.level || ""]),
    m: session.matches.map(m => [
      m.type, m.teams.flat().map(id => ids.indexOf(id)),
      m.score.a, m.score.b, m.scoreRecorded !== false, m.status === "completed",
      Math.floor(m.elapsedSeconds || 0), m.completedAt || null
    ]),
    i: session.matches.findIndex(m => m.id === session.runtime.currentMatchId),
    h: !!session.hideLevels,
    q: session.scheduleConfig.quality,
    t: session.scheduleConfig.targetAppearances
  };
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  if (bytes.length > 12000) throw new Error("本次数据过长，请缩短活动名称或队员姓名");
  const encoded = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
  return primarySiteUrl() + "?from=github#game=" + encoded;
}

export function readHandoff(hash) {
  const encoded = hash.slice(6);
  if (!hash.startsWith("#game=") || encoded.length > 16000) throw new Error();
  const binary = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
  const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0))));
  if (!Array.isArray(data.p) || data.p.length < 4 || data.p.length > 8 ||
      !Array.isArray(data.m) || !data.m.length || data.m.length > 30 ||
      !Number.isInteger(data.i) || !data.m[data.i] || typeof data.n !== "string") throw new Error();
  const singles = data.m[0][0] === "singles";
  const roster = data.p.map(([name, gender, level]) => {
    if (typeof name !== "string" || !name.trim() || typeof level !== "string" ||
        !["male", "female", "unspecified"].includes(gender)) throw new Error();
    return { name, gender, level };
  });
  const players = singles ? createSinglesPlayers(roster) : createPlayers(roster, []);
  players.forEach((p, i) => { p.gender = roster[i].gender; });
  const typeQuotas = {};
  const matches = data.m.map(([type, indexes, a, b, recorded, done, seconds, completedAt], i) => {
    const size = singles ? 1 : 2;
    if (!(singles ? type === "singles" : ["individual","mens","womens","mixed","mixedMens","mixedWomens"].includes(type)) ||
        !Array.isArray(indexes) || indexes.length !== 2 * size || new Set(indexes).size !== indexes.length ||
        !indexes.every(k => Number.isInteger(k) && players[k]) ||
        ![a,b,seconds].every(n => Number.isSafeInteger(n) && n >= 0) ||
        typeof recorded !== "boolean" || typeof done !== "boolean") throw new Error();
    const ids = indexes.map(k => players[k].id);
    typeQuotas[type] = (typeQuotas[type] || 0) + 1;
    return {
      id: "match_" + (i + 1), order: i + 1, type, court: 1,
      teams: [ids.slice(0, size), ids.slice(size)],
      score: { a, b }, scoreRecorded: recorded, status: done ? "completed" : "pending",
      elapsedSeconds: seconds, completedAt: typeof completedAt === "string" ? completedAt : null
    };
  });
  const plan = { mode: singles ? "singles" : "doubles", matchCount: matches.length,
    allowedTypes: Object.keys(typeQuotas), typeQuotas, targetAppearances: Number(data.t) || 0 };
  const quality = data.q && typeof data.q === "object"
    ? Object.fromEntries(Object.entries(data.q).filter(([,v]) => Number.isFinite(v))) : null;
  const session = createSession({name: data.n, players, scheduleResult: {plan, matches, quality, seed: "imported"}});
  session.runtime.currentMatchId = matches[data.i].id;
  if (matches.every(m => m.status === "completed")) session.status = "completed";
  session.hideLevels = !!data.h;
  session.githubEntry = true;
  return session;
}

export function forwardedRoomUrl(href) {
  const url = new URL(href);
  const id = roomIdFromUrl(href);
  if (url.origin !== new URL(githubSite).origin || id.length !== 10) return "";
  const fragment = /^#score=[a-f0-9]{64}$/.test(url.hash) ? url.hash : "";
  return buildLiveUrl(id, primarySiteUrl()) + fragment;
}
