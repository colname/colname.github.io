import test from "node:test";
import assert from "node:assert/strict";
import { hashToken, sessionForLive } from "../src/realtime.js";
import { mergeRoom } from "../src/host-sync.js";
import { submit } from "../functions/rotationScore/index.js";
import { calculateRanking } from "../src/ranking.js";
import { buildCSV } from "../src/export.js";
import { generateSinglesSchedule } from "../src/scheduler.js";
import { createSession, createSinglesPlayers } from "../src/model.js";

const roomId = "23456789AB";
const scorer = "a".repeat(64);
const host = "b".repeat(64);
const score = { action: "score", roomId, token: scorer, matchId: "match_1", a: 21, b: 16, base: 0, finish: true };

async function fixture() {
  const players = createSinglesPlayers(["甲", "乙", "丙", "丁"]);
  const session = createSession({ name: "测试", players, scheduleResult: generateSinglesSchedule(players, "fixed") });
  const room = { version: 2, live: true, revision: 0, roomId,
    expiresAt: new Date(Date.now() + 60000), scorerHash: await hashToken(scorer),
    hostHash: await hashToken(host), session: structuredClone(session) };
  session.liveShare = { roomId, revision: 0, active: true, hostKey: host,
    scorerKey: scorer, base: structuredClone(room.session) };
  const rooms = {
    doc: () => ({ get: async () => ({ data: [structuredClone(room)] }) }),
    where: q => ({ update: async data => {
      if (q._id !== roomId || q.revision !== room.revision || q.live !== room.live) return { updated: 0 };
      Object.assign(room, structuredClone(data));
      return { updated: 1 };
    } })
  };
  return { rooms, room, session };
}

test("不同场同时结束，两条成绩都保留，排名更新", async () => {
  const { rooms, room } = await fixture();
  const results = await Promise.all([submit(rooms, score), submit(rooms, { ...score, matchId: "match_2" })]);
  assert.ok(results.every(r => r.ok));
  assert.equal(room.revision, 2);
  assert.equal(room.session.runtime.currentMatchId, "match_3");
  assert.equal(calculateRanking(room.session).validMatches, 2);
});

test("相同场次只接受一次，已结束的修正不重复计入排名", async () => {
  const { rooms, room } = await fixture();
  const results = await Promise.all([submit(rooms, score), submit(rooms, { ...score, a: 25 })]);
  assert.equal(results.filter(r => r.code === "CONFLICT").length, 1);
  assert.equal(room.revision, 1);
  assert.ok((await submit(rooms, { ...score, a: 11, base: 1, finish: false })).ok);
  assert.equal(calculateRanking(room.session).validMatches, 1);
  assert.equal(room.session.matches[0].score.a, 11);
});

test("观战无权录分，记分员无权关闭、替换活动或录入非法值", async () => {
  const { rooms, room, session } = await fixture();
  assert.equal(JSON.stringify(sessionForLive(session)).includes(scorer), false);
  for (const patch of [{ token: "" }, { token: room.scorerHash }, { action: "host" },
    { action: "close" }, { a: -1 }, { b: 0.5 }, { a: "" }, { matchId: "none" }]) {
    assert.equal((await submit(rooms, { ...score, ...patch })).ok, false);
  }
  assert.equal(room.revision, 0);
  assert.ok((await submit(rooms, { action: "close", roomId, token: host, revision: 0, session: room.session })).ok);
  assert.equal((await submit(rooms, score)).code, "CLOSED");
});

test("断线后房主旧快照不能覆盖成绩，合并保留另一场草稿", async () => {
  const { rooms, room, session } = await fixture();
  session.liveShare.dirty = true;
  Object.assign(session.matches[1], { score: { a: 5, b: 2 }, scoreVersion: 1 });
  await submit(rooms, score);
  const result = await submit(rooms, { action: "host", roomId, token: host, revision: 0, session: sessionForLive(session) });
  assert.equal(result.code, "CONFLICT");
  assert.deepEqual(mergeRoom(session, room), []);
  assert.equal(session.matches[0].score.a, 21);
  assert.equal(session.matches[1].score.a, 5);
  await submit(rooms, { ...score, matchId: "match_2" });
  assert.deepEqual(mergeRoom(session, room), [2]);
  assert.equal(session.matches[1].score.a, 21);
});

test("同步未结束比分不计胜负，等级展示不影响排名，可从结果隐藏", async () => {
  const { rooms, room } = await fixture();
  await submit(rooms, { ...score, finish: false });
  assert.equal(calculateRanking(room.session).validMatches, 0);
  await submit(rooms, { ...score, base: 1 });
  const order = () => calculateRanking(room.session).ranking.map(p => [p.id, p.rank]);
  const before = order();
  room.session.players[2].level = "5.5";
  assert.deepEqual(order(), before);
  assert.match(buildCSV(room.session), /5\.5/);
  room.session.hideLevels = true;
  assert.doesNotMatch(buildCSV(room.session), /5\.5|等级/);
  assert.equal(room.session.players[2].level, "5.5");
});
