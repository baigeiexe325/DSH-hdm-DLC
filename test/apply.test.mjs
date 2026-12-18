// apply() 接线冒烟：用假 ctx 跑一遍真实 apply，验证
// ① resolver 同步返回绑定的人格号 ② pre-step 见到用户消息后锁定 ③ typert 注册了 15 个端点。
// 不依赖 DSH、不碰真实母文件夹。

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { apply } from "../lib/index.js";
import { DLC_DESCRIPTORS } from "../lib/remote.js";

function fakeCtx({ homeDir, scopes, configEditor, services = {} }) {
  const disposers = [];
  const listeners = new Map();
  const registered = [];
  const tools = [];
  const commands = [];
  const warnings = [];
  let provided = null;
  const ctx = {
    logger: { warn: (message) => warnings.push(message), info: () => {}, error: () => {} },
    get: (key) => (key === "configEditor" ? configEditor : services[key]),
    hdmScopes: scopes,
    effect: (factory) => {
      const dispose = factory();
      disposers.push(dispose);
      return dispose;
    },
    on: (event, handler) => {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
    inject: (keys, callback) => {
      // 插件按服务分批注入：typert（远程面）、tools、commands。
      const tctx = {
        provide: (key, value) => {
          provided = { key, value };
        },
        effect: (factory) => {
          const dispose = factory();
          disposers.push(dispose);
          return dispose;
        },
        typert: {
          register: (contribution) => {
            registered.push(contribution);
            return () => {};
          },
        },
      };
      if (keys.includes("tools")) {
        tctx.tools = { register: (definition) => (tools.push(definition), () => {}) };
      }
      if (keys.includes("commands")) {
        tctx.commands = { register: (definition) => (commands.push(definition), () => {}) };
      }
      callback(tctx);
    },
  };
  return { ctx, listeners, registered, tools, commands, warnings, disposers, provided: () => provided, homeDir };
}

function fakeScopes() {
  const calls = [];
  const service = {
    readIam: (id) => (calls.push(["readIam", id]), `IAM ${id}`),
    writeIam: (id, input) => (calls.push(["writeIam", id, input]), { ok: true }),
    readExtra: (id) => (calls.push(["readExtra", id]), `EXTRA ${id}`),
    writeExtra: (id, text) => (calls.push(["writeExtra", id, text]), { ok: true, chars: text.length }),
    recent: (id, maxRecent) => (calls.push(["recent", id, maxRecent]), []),
    readMemory: (id, uid, level, offset, limit) => (calls.push(["readMemory", id, uid, level, offset, limit]), { text: "" }),
    stats: (id) => (calls.push(["stats", id]), { memories: 0 }),
    guide: () => (calls.push(["guide"]), { iam: "", extra: "" }),
  };
  return {
    service,
    calls,
    registerResolver(fn) {
      calls.push(["registerResolver"]);
      return () => calls.push(["unregister"]);
    },
  };
}

const configEditorFor = (homeDir) => ({
  configuration: () => [
    { entry: { options: { id: "hdm" } }, inherited: {}, override: { homeDir } },
    { entry: { options: { id: "other" } }, inherited: {}, override: {} },
  ],
});

async function withHome(run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "hdm-dlc-apply-"));
  try {
    return await run(home);
  } finally {
    // 补锁是 fire-and-forget：后台落盘与清理可能撞车（ENOTEMPTY），重试几次让写入先完成。
    await fs.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("apply 注册 resolver，绑定后同步返回人格号", async () => {
  await withHome(async (home) => {
    const scopes = fakeScopes();
    const harness = fakeCtx({ homeDir: home, scopes, configEditor: configEditorFor(home) });
    await apply(harness.ctx, {});

    const service = harness.provided();
    assert.ok(service, "hdmDlc 服务已 provide");
    assert.equal(service.key, "hdmDlc");
    assert.equal(service.value.typertRemote.serviceKey, "hdmDlc");
    assert.equal(harness.registered.length, 1);
    assert.equal(harness.registered[0].package, "dsh-hdm-dlc");
    assert.equal(harness.registered[0].face, "host");
    assert.deepEqual(harness.registered[0].invocations, DLC_DESCRIPTORS);

    // 人格互信：工具与指令都要挂上。
    assert.deepEqual(harness.tools.map((tool) => tool.name), ["persona_send"]);
    assert.deepEqual(harness.commands.map((command) => command.name), ["persona-say"]);

    // 未绑定的会话：resolver 返回 null（HDM 据此回落到 00）；绑定后返回人格号。
    const resolver = (sessionId) => service.value.getSessionPersona(sessionId)?.persona ?? null;
    assert.equal(resolver("s-none"), null);
    await service.value.setSessionPersona("s-1", "01");
    assert.equal(resolver("s-1"), "01");

    // 面板转发：IAM/Extra/最近/统计/指南都走 hdmScopes.service。
    assert.equal(await service.value.readIam("01"), "IAM 01");
    assert.equal(await service.value.readExtra("01"), "EXTRA 01");
    await service.value.recent("01", 5);
    await service.value.stats("01");
    service.value.guide();
    assert.deepEqual(scopes.calls.filter((call) => call[0] !== "registerResolver"), [
      ["readIam", "01"],
      ["readExtra", "01"],
      ["recent", "01", 5],
      ["stats", "01"],
      ["guide"],
    ]);
  });
});

test("resolver 通过 ctx.effect 挂进 hdmScopes，卸载时注销", async () => {
  await withHome(async (home) => {
    const resolvers = new Set();
    const scopes = {
      service: fakeScopes().service,
      registerResolver(fn) {
        resolvers.add(fn);
        return () => resolvers.delete(fn);
      },
    };
    const harness = fakeCtx({ homeDir: home, scopes, configEditor: configEditorFor(home) });
    await apply(harness.ctx, {});
    assert.equal(resolvers.size, 1);

    const service = harness.provided().value;
    assert.equal([...resolvers][0]("s-1"), null);
    await service.setSessionPersona("s-1", "02");
    assert.equal([...resolvers][0]("s-1"), "02");

    // disposer 是 effect 返回的那个注销函数
    const dispose = harness.disposers[0];
    dispose();
    assert.equal(resolvers.size, 0);
  });
});

test("pre-step 见到用户消息后锁定人格，之后 set 抛 session_locked", async () => {
  await withHome(async (home) => {
    const scopes = fakeScopes();
    const harness = fakeCtx({ homeDir: home, scopes, configEditor: configEditorFor(home) });
    await apply(harness.ctx, {});
    const service = harness.provided().value;
    await service.setSessionPersona("s-1", "01");

    const handler = harness.listeners.get("agent/pre-step");
    assert.equal(typeof handler, "function");

    // 插件注入的消息不算用户发言
    const pluginOnly = { messages: [{ source: { kind: "plugin" }, content: [] }] };
    await handler({ agent: { session: { id: "s-1" } } }, async () => pluginOnly);
    assert.equal(service.getSessionPersona("s-1").locked, false, "没有用户消息时不锁定");

    // 子智能体会话不参与
    const userMessage = { messages: [{ source: { kind: "user" }, content: [] }] };
    await handler({ agent: { session: { id: "s-1", subagent: true } } }, async () => userMessage);
    assert.equal(service.getSessionPersona("s-1").locked, false, "子智能体不锁定");

    const decision = await handler({ agent: { session: { id: "s-1" } } }, async () => userMessage);
    assert.equal(decision, userMessage, "pre-step 必须把 decision 原样交回");
    assert.equal(service.getSessionPersona("s-1").locked, true);
    await assert.rejects(() => service.setSessionPersona("s-1", "02"), /session_locked/);
  });
});

// 回归点：backfillLocks 是启动时补锁历史会话的。pre-step 只能锁「从现在起」发消息的会话，
// 之前聊过的 00 会话没有绑定记录，会一直显示未锁定。
test("启动补锁：已用过的会话补 00 并锁定，空白会话与子代理会话不碰", async () => {
  await withHome(async (home) => {
    const scopes = fakeScopes();
    const rows = [
      { sessionId: "s-used", updatedAt: 10 },
      { sessionId: "s-blank", updatedAt: 20, blank: true },
      { sessionId: "s-sub", updatedAt: 30, origin: "subagent" },
    ];
    const harness = fakeCtx({
      homeDir: home,
      scopes,
      configEditor: configEditorFor(home),
      services: { sessionController: { list: async () => ({ items: rows }) } },
    });
    await apply(harness.ctx, {});
    const service = harness.provided().value;

    // 补锁是 fire-and-forget，等它落盘；超时就让断言自己失败。
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !service.getSessionPersona("s-used")) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const used = service.getSessionPersona("s-used");
    assert.equal(used?.persona, "00");
    assert.equal(used?.locked, true);
    assert.equal(service.getSessionPersona("s-blank"), null, "空白会话不能预锁");
    assert.equal(service.getSessionPersona("s-sub"), null, "子代理会话不参与");
  });
});

// 回归点：没绑过人格的会话（也就是 00 号）在旧实现里走的是「没有绑定就跳过」，
// 于是所有 00 会话永远不锁定，看起来就是锁失效。
test("00 号会话发出第一条消息也会绑定并锁定", async () => {
  await withHome(async (home) => {
    const scopes = fakeScopes();
    const harness = fakeCtx({ homeDir: home, scopes, configEditor: configEditorFor(home) });
    await apply(harness.ctx, {});
    const service = harness.provided().value;
    const handler = harness.listeners.get("agent/pre-step");
    const userMessage = { messages: [{ source: { kind: "user" }, content: [] }] };

    assert.equal(service.getSessionPersona("s-00"), null, "初始没有绑定");

    await handler({ agent: { session: { id: "s-00" } } }, async () => userMessage);
    const bound = service.getSessionPersona("s-00");
    assert.equal(bound.persona, "00");
    assert.equal(bound.locked, true);
    await assert.rejects(() => service.setSessionPersona("s-00", "01"), /session_locked/);
  });
});

test("configEditor 不可用时记 warn 并停用，不建目录", async () => {
  await withHome(async (home) => {
    const harness = fakeCtx({ homeDir: home, scopes: fakeScopes(), configEditor: undefined });
    await apply(harness.ctx, {});
    assert.equal(harness.provided(), null, "不 provide 服务");
    assert.match(harness.warnings.join("\n"), /configEditor/);
    await assert.rejects(() => fs.access(path.join(home, "D1_MC")), /ENOENT/);
  });
});

test("configuration() 抛错时记 warn 并停用，不抛错", async () => {
  await withHome(async (home) => {
    const harness = fakeCtx({
      homeDir: home,
      scopes: fakeScopes(),
      configEditor: {
        configuration: () => {
          throw new Error("profile unreadable");
        },
      },
    });
    await apply(harness.ctx, {});
    assert.equal(harness.provided(), null);
    assert.match(harness.warnings.join("\n"), /读取 HDM 配置失败/);
  });
});

test("sessions.json 损坏时停用，不覆盖文件", async () => {
  await withHome(async (home) => {
    const dir = path.join(home, "D1_MC");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "sessions.json"), "{ broken", "utf8");
    const harness = fakeCtx({ homeDir: home, scopes: fakeScopes(), configEditor: configEditorFor(home) });
    await apply(harness.ctx, {});
    assert.equal(harness.provided(), null);
    assert.match(harness.warnings.join("\n"), /读取会话绑定失败/);
    assert.equal(await fs.readFile(path.join(dir, "sessions.json"), "utf8"), "{ broken", "损坏文件不被覆盖");
  });
});
