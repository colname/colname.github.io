const { createHash } = require("node:crypto");

const fail = code => ({ ok: false, code });
const validScore = n => Number.isSafeInteger(n) && n >= 0;

function applyScore(session, edit, now) {
  const match = session.matches.find(m => m.id === edit.matchId);
  if (!match || !validScore(edit.a) || !validScore(edit.b) || typeof edit.finish !== "boolean") {
    return "INVALID";
  }
  if (edit.base !== (match.scoreVersion || 0)) return "CONFLICT";
  match.score = { a: edit.a, b: edit.b };
  match.scoreRecorded = true;
  match.scoreVersion = edit.base + 1;
  if (!edit.finish) return;
  match.status = "completed";
  match.completedAt ||= now.toISOString();
  const runtime = session.runtime;
  if (runtime.runningMatchId === match.id) {
    match.elapsedSeconds += Math.max(0, now.getTime() - runtime.startedAt) / 1000;
    runtime.runningMatchId = null;
    runtime.startedAt = null;
  }
  const pending = session.matches.filter(m => m.status !== "completed");
  if (!pending.length) session.status = "completed";
  else if (runtime.currentMatchId === match.id) {
    runtime.currentMatchId = (pending.find(m => m.order > match.order) || pending[0]).id;
  }
}

// Only the host may replace a snapshot. Scorers submit a single versioned result.
async function submit(rooms, event, now = new Date()) {
  const { roomId, token, action } = event;
  if (typeof roomId !== "string" || !/^[23456789A-HJ-NP-Z]{10}$/.test(roomId) ||
      typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return fail("INVALID");
  const digest = createHash("sha256").update(token).digest("hex");
  for (let n = 0; n < 5; n++) {
    const response = await rooms.doc(roomId).get();
    if (response.code) throw new Error("Room read failed");
    const room = response.data?.[0];
    if (!room || room.version !== 2 || room.live !== true ||
        !(new Date(room.expiresAt).getTime() > now.getTime())) return fail("CLOSED");
    const { revision } = room;
    let session = room.session;
    if (action === "score") {
      if (room.scorerHash !== digest) return fail("DENIED");
      const error = applyScore(session, event, now);
      if (error) return fail(error);
    } else if (action === "host" || action === "close") {
      if (room.hostHash !== digest) return fail("DENIED");
      if (event.revision !== revision) return fail("CONFLICT");
      if (!event.session || event.session.id !== session.id || event.session.liveShare) return fail("INVALID");
      session = event.session;
    } else return fail("INVALID");
    // Atomic compare-and-set: retry a simultaneous edit only if its match is still current.
    const result = await rooms.where({ _id: roomId, revision, live: true }).update({
      revision: revision + 1, session, live: action !== "close", updatedAt: now
    });
    if (result.updated === 1) return { ok: true, revision: revision + 1 };
    if (result.code) throw new Error("Room update failed");
  }
  return fail("CONFLICT");
}

exports.submit = submit;
exports.main = async event => {
  const cloudbase = require("@cloudbase/node-sdk");
  const env = process.env.TCB_ENV || process.env.SCF_NAMESPACE;
  if (!env) throw new Error("Missing CloudBase environment");
  const app = cloudbase.init({ env });
  if (event.action === "check") return { version: 2 };
  return submit(app.database().collection("live_rooms"), event);
};
