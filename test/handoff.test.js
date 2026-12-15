import test from "node:test";
import assert from "node:assert/strict";
import { createPlayers, createSession, createSinglesPlayers } from "../src/model.js";
import { generateSchedule, generateSinglesSchedule } from "../src/scheduler.js";
import { handoffUrl, readHandoff, forwardedRoomUrl, githubSite } from "../src/handoff.js";
import { primarySiteUrl } from "../src/realtime.js";

for (const count of [4, 5, 7]) {
  test("跨站保留赛程、比分和等级，不传分享凭据：" + count + "人", () => {
    const roster = Array.from({length:count},(_,i)=>({name:"球友🏸"+i, level:"3.5"}));
    const players = count === 4 ? createSinglesPlayers(roster) : createPlayers(roster.slice(0,4),roster.slice(4));
    const scheduleResult = count === 4 ? generateSinglesSchedule(players,"test")
      : generateSchedule(players,count===5?5:21,"test");
    const session = createSession({name:"周末测试",players,scheduleResult});
    Object.assign(session.matches[0],{score:{a:21,b:17},scoreRecorded:true,status:"completed"});
    session.runtime.currentMatchId = session.matches[1].id;
    const link = handoffUrl(session);
    session.liveShare={hostKey:"private",scorerKey:"secret"};
    assert.equal(handoffUrl(session),link);
    const url = new URL(link);
    assert.equal(url.origin,new URL(primarySiteUrl()).origin);
    const copy = readHandoff(url.hash);
    assert.equal(copy.liveShare,undefined);
    assert.notEqual(copy.id,session.id);
    assert.equal(copy.runtime.currentMatchId,session.runtime.currentMatchId);
    const summary = s => s.matches.map(m=>[m.teams.map(t=>t.map(id=>s.players.find(p=>p.id===id).name)),m.score,m.status,m.type]);
    assert.deepEqual(summary(copy),summary(session));
    assert.equal(copy.players[0].level,"3.5");
    assert.throws(()=>readHandoff(url.hash.slice(0,-9)));
  });
}

test("分享只转发到固定站点，保留有效记分片段，不转发任意参数",()=>{
  const live = "?live=23456789AB";
  const hash = "#score="+"a".repeat(64);
  assert.equal(forwardedRoomUrl(githubSite+live+"&x=bad"+hash),primarySiteUrl()+live+hash);
  assert.equal(forwardedRoomUrl(githubSite+live+"#other"),primarySiteUrl()+live);
  assert.equal(forwardedRoomUrl(primarySiteUrl()+live),"");
  assert.equal(forwardedRoomUrl(githubSite),"");
});
