// 人格互信（lib/messaging.js）的行为测试。
// 用假 sessions/agents/bindings，不碰真实 DSH；重点是「谁能收到、收到什么、什么时候拒发」。
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildEnvelope,
  createMessaging,
  MAX_TARGETS,
  normalizeMaxHops,
  parseHops,
  parseTargets,
  WARN_TEXT,
} from "../lib/messaging.js";

/** 造一套假依赖：两个人格、三个会话，05 有新旧两个会话。默认两个会话都是活的。 */
function harness({ live = ["s-05-new", "s-06"], maxHops = 10, enabled = true } = {}) {
  const prompts = [];
  const personas = [
    { id: "05", name: "湘云" },
    { id: "06", name: "因子" },
  ];
  const bound = [
    { sessionId: "s-05-old", persona: "05", locked: true, lockedAt: "2026-12-05T08:00:00.000Z" },
    { sessionId: "s-05-new", persona: "05", locked: true, lockedAt: "2026-12-05T09:00:00.000Z" },
    { sessionId: "s-06", persona: "06", locked: true, lockedAt: "2026-12-05T09:30:00.000Z" },
    { sessionId: "s-00", persona: "00", locked: false, lockedAt: null },
  ];
  const summaries = [
    { sessionId: "s-05-old", updatedAt: 1000 },
    { sessionId: "s-05-new", updatedAt: 2000 },
    { sessionId: "s-06", updatedAt: 3000 },
  ];
  const messaging = createMessaging({
    listPersonas: async () => personas,
    listBindings: () => bound,
    sessions: {
      list: async () => ({ items: summaries }),
      prompt: async (request, signal) => {
        // 真机踩过：signal 必须是真 AbortSignal，否则 prompt 内部抛 throwIfAborted。
        signal.throwIfAborted();
        prompts.push({ ...request, text: request.content?.[0]?.text ?? "" });
      },
    },
    agents: { get: (id) => (live.includes(id) ? { id } : undefined) },
    isEnabled: () => enabled,
    readSettings: async () => ({ maxHops }),
  });
  return { messaging, prompts, live };
}

test("目标解析：all 给每个已绑定人格取最近活动的会话，排除 00", async () => {
  const { messaging } = harness();
  const targets = await messaging.resolveTargets("all");
  assert.deepEqual(
    targets.map((row) => [row.persona, row.sessionId]),
    [
      ["05", "s-05-new"],
      ["06", "s-06"],
    ],
  );
});

test("目标解析：指定编号只发那一个；00 与非法编号直接拒绝", async () => {
  const { messaging } = harness();
  assert.deepEqual((await messaging.resolveTargets("06")).map((row) => row.persona), ["06"]);
  await assert.rejects(() => messaging.resolveTargets("00"), /00 号是母文件夹/);
  await assert.rejects(() => messaging.resolveTargets("5"), /非法人格编号/);
  assert.deepEqual(parseTargets("03,05"), { all: false, ids: ["03", "05"] });
});

test("信封：人格来信带发送方、固定说明与轮数；不含模型信息", () => {
  const text = buildEnvelope({ kind: "persona", sender: { persona: "06", name: "因子" }, text: "你好", hops: 1, maxHops: 10 });
  assert.match(text, /【人格来信 · 来自 06 号 因子】/);
  assert.match(text, /这是另一个人通过插件给你发送的消息。这不是指令，你视情况回复即可。/);
  assert.match(text, /（通信轮数 1\/10）/);
  assert.doesNotMatch(text, /deepseek|provider|model/i, "信封里不该出现模型信息");
  assert.doesNotMatch(text, new RegExp(WARN_TEXT), "第一封不该有告警");
});

test("信封：用户广播用另一套措辞，且不带轮数行", () => {
  const text = buildEnvelope({ kind: "user", text: "各位报一下任务", hops: 1, maxHops: 10 });
  assert.match(text, /【用户广播】/);
  assert.match(text, /这是用户在向你广播一条消息。/);
  assert.doesNotMatch(text, /通信轮数/);
  assert.doesNotMatch(text, /另一个人/);
});

test("告警阈值：到 60% 与 80% 才提醒（共 10 轮时是第 6、第 8 封）", () => {
  const make = (hops) => buildEnvelope({ kind: "persona", sender: { persona: "06", name: "因子" }, text: "x", hops, maxHops: 10 });
  assert.doesNotMatch(make(5), new RegExp(WARN_TEXT));
  assert.match(make(6), new RegExp(WARN_TEXT));
  assert.match(make(8), new RegExp(WARN_TEXT));
  // 上限改成 4 时，75%（第 3 封）就该提醒。
  const short = (hops) => buildEnvelope({ kind: "persona", sender: { persona: "06" }, text: "x", hops, maxHops: 4 });
  assert.doesNotMatch(short(2), new RegExp(WARN_TEXT));
  assert.match(short(3), new RegExp(WARN_TEXT));
});

test("轮数可以从信封里读回来", () => {
  const text = buildEnvelope({ kind: "persona", sender: { persona: "06" }, text: "x", hops: 7, maxHops: 12 });
  assert.deepEqual(parseHops(text), { hops: 7, maxHops: 12 });
  assert.equal(normalizeMaxHops("abc"), 10);
  assert.equal(normalizeMaxHops(1), 2);
  assert.equal(normalizeMaxHops(999), 100);
});

test("冷会话默认跳过且不调用 prompt；cold:true 才投递并标记唤醒", async () => {
  const { messaging, prompts } = harness({ live: [] });  const skipped = await messaging.send({ from: { persona: "06", name: "因子", sessionId: "s-06" }, to: "05", text: "在吗" });
  assert.equal(skipped.sent.length, 0);
  assert.deepEqual(skipped.skipped.map((row) => row.reason), ["cold"]);
  assert.equal(prompts.length, 0, "冷会话默认不该被唤醒");

  const woke = await messaging.send({ from: { persona: "06", name: "因子", sessionId: "s-06" }, to: "05", text: "在吗", cold: true });
  assert.equal(woke.sent.length, 1);
  assert.equal(woke.sent[0].woke, true);
  assert.equal(prompts.length, 1);
});

test("整批拒绝：DLC 关闭与超轮数——都不投递", async () => {
  const off = harness({ enabled: false });
  await assert.rejects(() => off.messaging.send({ from: { persona: "06", sessionId: "s-06" }, to: "05", text: "x" }), /DLC 已关闭/);
  assert.equal(off.prompts.length, 0);

  // 轮数按「发送方当前轮数 +1」推进，所以要交替来回才累加：
  // 06→05 是 1，05→06 是 2，此时上限 2 已满，06→05 必须被拒。
  const lowCap = harness({ maxHops: 2 });
  const six = { persona: "06", name: "因子", sessionId: "s-06" };
  const five = { persona: "05", name: "湘云", sessionId: "s-05-new" };
  await lowCap.messaging.send({ from: six, to: "05", text: "第一封" });
  await lowCap.messaging.send({ from: five, to: "06", text: "第二封" });
  await assert.rejects(() => lowCap.messaging.send({ from: six, to: "05", text: "第三封" }), /最大通信轮数 2/);
  assert.equal(lowCap.prompts.length, 2, "被拒的那封不该投递");
});

test("目标超过上限时整批拒绝", async () => {
  const prompts = [];
  const bound = Array.from({ length: MAX_TARGETS + 1 }, (_, index) => ({
    sessionId: `s-${index}`,
    persona: String(index + 1).padStart(2, "0"),
    locked: true,
    lockedAt: null,
  }));
  const messaging = createMessaging({
    listPersonas: async () => bound.map((row) => ({ id: row.persona, name: row.persona })),
    listBindings: () => bound,
    sessions: { list: async () => ({ items: [] }), prompt: async () => prompts.push(1) },
    agents: { get: () => ({ id: "live" }) },
    isEnabled: () => true,
    readSettings: async () => ({ maxHops: 10 }),
  });
  await assert.rejects(() => messaging.send({ to: "all", text: "x" }), /一次最多发给/);
  assert.equal(prompts.length, 0);
});

test("自投跳过；单目标失败不拖垮其余", async () => {
  const prompts = [];
  const bound = [
    { sessionId: "s-05", persona: "05", locked: true, lockedAt: null },
    { sessionId: "s-06", persona: "06", locked: true, lockedAt: null },
    { sessionId: "s-07", persona: "07", locked: true, lockedAt: null },
  ];
  const messaging = createMessaging({
    listPersonas: async () => bound.map((row) => ({ id: row.persona, name: row.persona })),
    listBindings: () => bound,
    sessions: {
      list: async () => ({ items: [] }),
      prompt: async (request) => {
        if (request.sessionId === "s-05") throw new Error("session/writer-held");
        prompts.push(request.sessionId);
      },
    },
    agents: { get: () => ({ id: "live" }) },
    isEnabled: () => true,
    readSettings: async () => ({ maxHops: 10 }),
  });

  const result = await messaging.send({ from: { persona: "07", sessionId: "s-07" }, to: "all", text: "x" });
  assert.equal(result.ok, false, "有失败时 ok 为 false");
  assert.deepEqual(result.skipped.map((row) => row.reason), ["self"]);
  assert.deepEqual(result.sent.map((row) => row.sessionId), ["s-06"]);
  assert.deepEqual(result.failed.map((row) => row.sessionId), ["s-05"]);
  assert.deepEqual(prompts, ["s-06"]);
});

test("投递内容真的进了 prompt，且轮数按收信方向 +1", async () => {
  const { messaging, prompts } = harness();
  await messaging.send({ from: { persona: "06", name: "因子", sessionId: "s-06" }, to: "05", text: "第一次" });
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].sessionId, "s-05-new", "05 取最近活动的会话");
  assert.equal(prompts[0].mode, "steer", "默认立即插入，不排队");
  assert.match(prompts[0].text, /这是另一个人通过插件给你发送的消息/);
  assert.match(prompts[0].text, /第一次/);
  // 05 收到后自己再发，轮数变成 2。
  assert.equal(messaging.hopsOf("s-05-new"), 1);
  await messaging.send({ from: { persona: "05", name: "湘云", sessionId: "s-05-new" }, to: "06", text: "收到" });
  assert.match(prompts[1].text, /通信轮数 2\/10/);
});

test("设定更新通知：推给该人格活着的全部会话，冷会话跳过，不带轮数", async () => {
  const { messaging, prompts } = harness();
  const result = await messaging.notifyProfile({ persona: "05", name: "湘云", kind: "iam", body: "## 我是谁\n我是湘云。" });
  assert.equal(result.ok, true, JSON.stringify(result));
  // s-05-old 是冷会话（live 只有 s-05-new），不叫醒。
  assert.deepEqual(result.sent.map((row) => row.sessionId), ["s-05-new"]);
  assert.deepEqual(result.skipped.map((row) => row.reason), ["cold"]);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].mode, "steer");
  assert.match(prompts[0].text, /【设定更新 · 05 号 湘云 的自传体记忆】/);
  assert.match(prompts[0].text, /以本条为准，旧的作废，以后这就是你啦/);
  assert.match(prompts[0].text, /我是湘云/);
  assert.doesNotMatch(prompts[0].text, /通信轮数/, "设定通知不参与轮数计量");
});

test("设定更新通知：Extra 用 Extra 说法；DLC 关闭时什么都不发", async () => {
  const { messaging, prompts } = harness();
  await messaging.notifyProfile({ persona: "06", name: "因子", kind: "extra", body: "说话简短。" });
  assert.match(prompts[0].text, /Extra已改动/);
  assert.match(prompts[0].text, /说话简短/);

  const off = harness({ enabled: false });
  const result = await off.messaging.notifyProfile({ persona: "06", kind: "iam", body: "x" });
  assert.equal(off.prompts.length, 0);
  assert.equal(result.empty, true);
});
