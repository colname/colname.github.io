import test from "node:test";
import assert from "node:assert/strict";
import { generateSchedule, generateSinglesSchedule, resolveSchedulePlan, validateSchedule } from "../src/scheduler.js";
import { createSession, restingPlayer } from "../src/model.js";
import { calculateRanking } from "../src/ranking.js";

function roster(males, females) {
  return [
    ...Array.from({ length: males }, (_, index) => ({
      id: `m${index + 1}`,
      name: `M${index + 1}`,
      gender: "male",
      order: index
    })),
    ...Array.from({ length: females }, (_, index) => ({
      id: `f${index + 1}`,
      name: `F${index + 1}`,
      gender: "female",
      order: males + index
    }))
  ];
}

test("五人双打所有男女比例每轮各休一次，两两搭档一次、交手两次", () => {
  for (let males = 0; males <= 5; males++) {
    const players = roster(males, 5 - males);
    for (const games of ["auto", "5", "10", "15"]) {
      const { matches, plan, quality } = generateSchedule(players, games, `five-${males}-${games}`);
      assert.equal(matches.length, games === "auto" ? 5 : Number(games));
      assert.equal(plan.targetAppearances, matches.length * 4 / 5);
      assert.equal(quality.maxStreak, 4);
      assert.equal(quality.appearanceRange, 0);
      for (let i = 0; i < matches.length; i += 5) {
        const round = matches.slice(i, i + 5);
        assert.equal(new Set(round.map(match => restingPlayer(players, match).id)).size, 5);
        for (const { id } of players) {
          const partners = [];
          const opponents = [];
          for (const { teams } of round) {
            const side = teams.findIndex(team => team.includes(id));
            if (side === -1) continue;
            partners.push(...teams[side].filter(other => other !== id));
            opponents.push(...teams[1 - side]);
          }
          const others = players.map(player => player.id).filter(other => other !== id);
          assert.deepEqual(partners.sort(), others.sort());
          assert.deepEqual(opponents.sort(), [...others, ...others].sort());
        }
      }
    }
  }
});

test("五人个人转按个人计分，轮休不计胜负", () => {
  const players = roster(3, 2);
  const scheduleResult = generateSchedule(players, "auto", "five-ranking");
  const session = createSession({ name: "五人双打", players, scheduleResult });
  const target = players[0].id;
  for (const match of session.matches) {
    match.status = "completed";
    match.scoreRecorded = true;
    match.score = match.teams[1].includes(target) ? { a: 16, b: 21 } : { a: 21, b: 16 };
  }
  const { ranking } = calculateRanking(session);
  assert.ok(ranking.every(player => player.played === 4));
  assert.equal(ranking[0].id, target);
  assert.equal(ranking[0].wins, 4);
  assert.equal(ranking[0].net, 20);
});

test("五人双打拒绝不完整轮数、重名及重复搭档，保留原有双打场数限制", () => {
  const players = roster(2, 3);
  const { matches, plan } = generateSchedule(players, 5, "five-validation");
  matches[0].teams = matches[0].teams.map(team => [...team]);
  const [a, b] = matches[0].teams;
  [a[1], b[1]] = [b[1], a[1]];
  assert.equal(validateSchedule(matches, players, plan).valid, false);
  assert.throws(() => generateSchedule(players, 6), /五人/);
  assert.throws(() => generateSchedule(roster(6, 0), 5), /场数/);
  players[0].name = players[3].name;
  assert.throws(() => generateSchedule(players), /姓名不能重复/);
});

test("7人14场时每人严格8场，且比赛类型配额正确", () => {
  const players = roster(4, 3);
  const result = generateSchedule(players, 14, "test-7-players");
  assert.equal(result.plan.targetAppearances, 8);
  assert.deepEqual(result.plan.typeQuotas, { mens: 2, womens: 0, mixed: 12 });
  assert.equal(validateSchedule(result.matches, players, result.plan).valid, true);
  assert.equal(result.quality.appearanceRange, 0);
});

test("6人4男2女自动生成4场男双和8场混双", () => {
  const players = roster(4, 2);
  const result = generateSchedule(players, "auto", "test-6-players");
  assert.equal(result.plan.matchCount, 12);
  assert.deepEqual(result.plan.typeQuotas, { mens: 4, womens: 0, mixed: 8 });
  assert.equal(validateSchedule(result.matches, players, result.plan).valid, true);
});

test("8人5男3女自动避开不可行的14场并推荐12场", () => {
  const plan = resolveSchedulePlan(roster(5, 3), "auto");
  assert.equal(plan.matchCount, 12);
  assert.equal(plan.targetAppearances, 6);
  assert.deepEqual(plan.typeQuotas, { mens: 3, womens: 0, mixed: 9 });
});

test("6人5男1女使用男双和混双对男双，并保持每人8场", () => {
  const players = roster(5, 1);
  const result = generateSchedule(players, "auto", "test-5m-1f");
  assert.equal(result.plan.matchCount, 12);
  assert.equal(result.plan.targetAppearances, 8);
  assert.deepEqual(result.plan.typeQuotas, {
    mens: 4,
    womens: 0,
    mixed: 0,
    mixedMens: 8
  });
  assert.equal(validateSchedule(result.matches, players, result.plan).valid, true);
  assert.equal(result.quality.appearanceRange, 0);
});

test("6人1男5女使用女双和混双对女双，并保持每人8场", () => {
  const players = roster(1, 5);
  const result = generateSchedule(players, "auto", "test-1m-5f");
  assert.equal(result.plan.matchCount, 12);
  assert.equal(result.plan.targetAppearances, 8);
  assert.deepEqual(result.plan.typeQuotas, {
    mens: 0,
    womens: 4,
    mixed: 0,
    mixedWomens: 8
  });
  assert.equal(validateSchedule(result.matches, players, result.plan).valid, true);
  assert.equal(result.quality.appearanceRange, 0);
});

test("相同随机种子产生相同赛程", () => {
  const players = roster(3, 3);
  const first = generateSchedule(players, 12, "stable-seed");
  const second = generateSchedule(players, 12, "stable-seed");
  assert.deepEqual(
    first.matches.map(match => match.teams),
    second.matches.map(match => match.teams)
  );
});

test("6至8人的全部男女比例都能生成绝对公平赛程", () => {
  const cases = [];
  for (let total = 6; total <= 8; total += 1) {
    for (let males = 0; males <= total; males += 1) {
      cases.push([males, total - males]);
    }
  }
  cases.forEach(([males, females]) => {
    const players = roster(males, females);
    const result = generateSchedule(players, "auto", `matrix-${males}-${females}`);
    const validation = validateSchedule(result.matches, players, result.plan);
    assert.equal(validation.valid, true, validation.errors.join("；"));
    assert.equal(result.quality.appearanceRange, 0);
  });
});

test("4人单打生成6场单循环，每人3场且每组只交手一次", () => {
  const players = roster(4, 0).map((player, index) => ({
    ...player,
    id: `s${index + 1}`,
    name: `S${index + 1}`,
    gender: "unspecified"
  }));
  const result = generateSinglesSchedule(players, "singles-test");
  assert.equal(result.plan.matchCount, 6);
  assert.equal(result.plan.targetAppearances, 3);
  assert.equal(validateSchedule(result.matches, players, result.plan).valid, true);

  const appearances = Object.fromEntries(players.map(player => [player.id, 0]));
  const pairs = new Set();
  result.matches.forEach(match => {
    const [left, right] = match.teams.flat();
    appearances[left] += 1;
    appearances[right] += 1;
    pairs.add([left, right].sort().join("|"));
  });
  assert.deepEqual(Object.values(appearances), [3, 3, 3, 3]);
  assert.equal(pairs.size, 6);
  assert.equal(result.quality.maxStreak, 2);
  assert.equal(result.quality.tripleStreaks, 0);
});

test("5人单打生成10场单循环，每人4场且每组只交手一次", () => {
  const players = roster(5, 0).map((player, index) => ({
    ...player,
    id: `f${index + 1}`,
    name: `F${index + 1}`,
    gender: "unspecified"
  }));
  const result = generateSinglesSchedule(players, "five-singles-test");
  assert.equal(result.plan.matchCount, 10);
  assert.equal(result.plan.targetAppearances, 4);
  assert.equal(validateSchedule(result.matches, players, result.plan).valid, true);

  const appearances = Object.fromEntries(players.map(player => [player.id, 0]));
  const pairs = new Set();
  result.matches.forEach(match => {
    const [left, right] = match.teams.flat();
    appearances[left] += 1;
    appearances[right] += 1;
    pairs.add([left, right].sort().join("|"));
  });
  assert.deepEqual(Object.values(appearances), [4, 4, 4, 4, 4]);
  assert.equal(pairs.size, 10);
  assert.equal(result.quality.maxStreak, 2);
  assert.equal(result.quality.tripleStreaks, 0);
});

test("单打拒绝4至5人以外的名单和重复姓名", () => {
  assert.throws(() => generateSinglesSchedule(roster(3, 0)), /4名或5名/);
  assert.throws(() => generateSinglesSchedule(roster(6, 0)), /4名或5名/);
  const players = roster(4, 0);
  players[1].name = players[0].name;
  assert.throws(() => generateSinglesSchedule(players), /姓名不能重复/);
});
