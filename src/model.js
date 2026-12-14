export function makeId(prefix) {
  const random = globalThis.crypto?.randomUUID?.() ||
    `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${random}`;
}

export function createPlayers(maleNames, femaleNames) {
  return [
    ...maleNames.map((entry, index) => ({
      id: makeId("player"),
      ...normalizePlayerEntry(entry),
      gender: "male",
      order: index
    })),
    ...femaleNames.map((entry, index) => ({
      id: makeId("player"),
      ...normalizePlayerEntry(entry),
      gender: "female",
      order: maleNames.length + index
    }))
  ];
}

export function createSinglesPlayers(names) {
  return names.map((entry, index) => ({
    id: makeId("player"),
    ...normalizePlayerEntry(entry),
    gender: "unspecified",
    order: index
  }));
}

function normalizePlayerEntry(entry) {
  if (typeof entry === "string") return { name: entry.trim(), level: "" };
  return {
    name: String(entry?.name || "").trim(),
    level: String(entry?.level || "").trim()
  };
}

export function playerDisplayName(player) {
  if (!player) return "未知队员";
  return player.level ? `${player.name}〔${player.level}〕` : player.name;
}

export function createSession({ name, players, scheduleResult }) {
  const now = new Date().toISOString();
  return {
    id: makeId("session"),
    name: name.trim() || `${new Date().toLocaleDateString("zh-CN")} 羽毛球`,
    createdAt: now,
    updatedAt: now,
    status: "active",
    venueCount: 1,
    players,
    scoringRule: {
      pointsToWin: 21,
      winBy: 2,
      maxPoints: 30
    },
    scheduleConfig: {
      mode: scheduleResult.plan.mode || "doubles",
      requestedGames: scheduleResult.plan.matchCount,
      matchCount: scheduleResult.plan.matchCount,
      targetAppearances: scheduleResult.plan.targetAppearances,
      allowedTypes: scheduleResult.plan.allowedTypes,
      typeQuotas: scheduleResult.plan.typeQuotas,
      seed: scheduleResult.seed,
      algorithmVersion: "2.1.0",
      quality: scheduleResult.quality
    },
    matches: scheduleResult.matches,
    runtime: {
      currentMatchId: scheduleResult.matches[0]?.id || null,
      runningMatchId: null,
      startedAt: null
    }
  };
}

export function playerMap(session) {
  return new Map(session.players.map(player => [player.id, player]));
}

export function teamName(session, team) {
  const players = playerMap(session);
  return team.map(id => playerDisplayName(players.get(id))).join("＋");
}

export function matchTypeLabel(type) {
  return {
    individual: "五人个人转",
    mens: "男双",
    womens: "女双",
    mixed: "混双",
    mixedMens: "混双 vs 男双",
    mixedWomens: "混双 vs 女双",
    singles: "单打"
  }[type] || type;
}

export function restingPlayer(players, match) {
  if (match.type !== "individual") return null;
  const playing = match.teams.flat();
  return players.find(player => !playing.includes(player.id));
}

export function validFinalScore(score, rule) {
  const a = Number(score.a);
  const b = Number(score.b);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return false;
  const high = Math.max(a, b);
  const low = Math.min(a, b);
  if (high === rule.maxPoints) return high > low;
  return high >= rule.pointsToWin && high - low >= rule.winBy;
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
