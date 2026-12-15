import { getLiveRoom, watchLiveRoom, sessionForLive, updateLiveRoom } from "./realtime.js?v=24";

// A remote score takes precedence over a stale draft of that same match only.
export function mergeRoom(session, room) {
  const share = session.liveShare;
  if (!room || room.roomId !== share.roomId || room.session.id !== session.id ||
      room.revision <= share.revision) return [];
  const conflicts = [];
  const base = share.base;
  const remote = room.session;
  const wasCurrent = session.runtime.currentMatchId;
  if (room.live === false) {
    Object.assign(session, remote);
    share.active = false;
    share.dirty = false;
  } else {
    for (const updated of remote.matches) {
      const local = session.matches.find(m => m.id === updated.id);
      const original = base.matches.find(m => m.id === updated.id);
      if (!local || !original || (updated.scoreVersion || 0) === (original.scoreVersion || 0)) continue;
      if (local.scoreVersion !== original.scoreVersion &&
          (local.score.a !== updated.score.a || local.score.b !== updated.score.b ||
           local.status !== updated.status || local.scoreRecorded !== updated.scoreRecorded)) {
        conflicts.push(local.order);
      }
      Object.assign(local, updated);
      if (updated.status === "completed" && session.runtime.runningMatchId === local.id) {
        session.runtime.runningMatchId = null;
        session.runtime.startedAt = null;
      }
    }
    if (wasCurrent === base.runtime.currentMatchId) {
      session.runtime.currentMatchId = remote.runtime.currentMatchId;
    }
    const current = session.matches.find(m => m.id === session.runtime.currentMatchId);
    if (share.dirty && current?.status === "completed" && current.id !== wasCurrent) {
      session.runtime.currentMatchId = session.matches.find(m => m.status !== "completed")?.id || current.id;
    }
    if (!share.dirty) {
      session.runtime = { ...remote.runtime };
      session.hideLevels = remote.hideLevels === true;
    }
    session.status = session.matches.every(m => m.status === "completed") ? "completed" : "active";
  }
  share.revision = room.revision;
  share.base = structuredCloneSafe(remote);
  share.syncError = null;
  return conflicts;
}

function structuredCloneSafe(value) {
  return JSON.parse(JSON.stringify(value));
}

export function hostSync(session, notify) {
  const share = session.liveShare;
  const { roomId } = share;
  let timer, watcher, poll, writing, deferred, disposed = false, closing = false;
  let lastUpdate = 0, fetching = false;
  const active = () => !disposed && session.liveShare === share && share.active;
  function receive(room) {
    if (room) lastUpdate = Date.now();
    if (!active() || !room || room.revision <= share.revision) return;
    if (writing) {
      if (!deferred || room.revision > deferred.revision) deferred = room;
      return;
    }
    const conflicts = mergeRoom(session, room);
    notify(conflicts);
    if (!share.active) dispose();
  }
  async function refresh() {
    if (fetching || !active()) return;
    fetching = true;
    try {
      const room = await getLiveRoom(roomId);
      if (!room) throw new Error("找不到房间");
      if (active() && room.revision === share.revision && !share.dirty && share.syncError) {
        share.syncError = null;
        notify();
      }
      receive(room);
    } catch {
      if (active()) {
        share.syncError = "连接中断，正在重试";
        notify();
        fallback();
      }
    } finally {
      fetching = false;
    }
  }
  function fallback() {
    if (!poll && active()) poll = setInterval(() => {
      if (document.visibilityState !== "hidden" && Date.now() - lastUpdate >= 4000) refresh();
    }, 5000);
  }
  async function connect() {
    if (!share.hostKey) {
      if (share.dirty) schedule();
      return;
    }
    try {
      watcher = await watchLiveRoom(roomId, { onChange: receive, onError: fallback });
      if (!active()) watcher.close();
    } catch {
      fallback();
    }
    await refresh();
    fallback();
    if (share.dirty) schedule();
  }
  function schedule(delay = 300) {
    if (!active() || closing) return;
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  }
  async function flush() {
    if (!active() || writing || closing || !share.dirty) return;
    const snapshot = sessionForLive(session);
    const sent = { ...snapshot, liveShare: { ...share } };
    let retry = 0;
    writing = updateLiveRoom(roomId, sent);
    try {
      const revision = await writing;
      if (share.hostKey) {
        share.revision = revision;
        share.base = snapshot;
      }
      share.dirty = JSON.stringify(snapshot) !== JSON.stringify(sessionForLive(session));
      share.lastSyncedAt = new Date().toISOString();
      share.syncError = null;
    } catch (error) {
      share.syncError = error.message || "连接中断";
      if (error.code === "CONFLICT") {
        await refresh();
        retry = 500;
      } else if (error.code === "CLOSED") {
        await refresh();
        share.active = false;
        dispose();
      } else retry = 4000;
    } finally {
      writing = null;
      if (deferred) receive(deferred);
      deferred = null;
      if (!disposed || !share.active) notify();
      if (share.dirty) schedule(retry);
    }
  }
  async function close() {
    closing = true;
    clearTimeout(timer);
    try {
      if (writing) await writing;
      if (!active()) return;
      await updateLiveRoom(roomId, session, false);
      share.active = false;
      share.dirty = false;
      dispose();
    } catch (error) {
      closing = false;
      if (share.hostKey) await refresh();
      if (share.dirty) schedule();
      throw error;
    }
  }
  function dispose() {
    disposed = true;
    clearTimeout(timer);
    clearInterval(poll);
    watcher?.close?.();
  }
  return { connect, refresh, schedule, close, dispose };
}
