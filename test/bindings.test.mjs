// 会话绑定：locked 之后 set 抛 session_locked、原子写后能读回。
// 全部写在系统临时目录里，不碰真实母文件夹。

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createBindings } from "../lib/bindings.js";

async function withHome(run) {
  const baseHome = await fs.mkdtemp(path.join(os.tmpdir(), "hdm-dlc-bindings-"));
  try {
    return await run(baseHome);
  } finally {
    await fs.rm(baseHome, { recursive: true, force: true });
  }
}

test("set 后 get 读得到，锁定后 set 抛 session_locked", async () => {
  await withHome(async (baseHome) => {
    const bindings = createBindings({ baseHome });
    await bindings.load();

    assert.equal(bindings.get("s-1"), undefined);
    const bound = await bindings.set("s-1", "01");
    assert.deepEqual(bound, { persona: "01", locked: false, lockedAt: null });
    assert.equal(bindings.get("s-1").persona, "01");

    const locked = await bindings.lock("s-1");
    assert.equal(locked.locked, true);
    assert.equal(typeof locked.lockedAt, "string");

    await assert.rejects(() => bindings.set("s-1", "02"), /session_locked/);
    assert.equal(bindings.get("s-1").persona, "01", "锁定后人格不变");
  });
});

test("lock 只置位一次，重复调用不改 lockedAt", async () => {
  await withHome(async (baseHome) => {
    const bindings = createBindings({ baseHome });
    await bindings.load();
    await bindings.set("s-1", "01");
    const first = await bindings.lock("s-1");
    const second = await bindings.lock("s-1");
    assert.equal(second.lockedAt, first.lockedAt);
    assert.equal(second.locked, true);
  });
});

test("没有绑定的会话 lock 是空操作", async () => {
  await withHome(async (baseHome) => {
    const bindings = createBindings({ baseHome });
    await bindings.load();
    assert.equal(await bindings.lock("s-none"), null);
    assert.deepEqual(bindings.list(), []);
  });
});

test("原子写后新实例能读回，且临时文件不残留", async () => {
  await withHome(async (baseHome) => {
    const bindings = createBindings({ baseHome });
    await bindings.load();
    await bindings.set("s-2", "02");
    await bindings.set("s-1", "01");
    await bindings.lock("s-1");

    const reopened = createBindings({ baseHome });
    const loaded = await reopened.load();
    assert.equal(loaded.sessions, 2);
    assert.deepEqual(reopened.get("s-1").persona, "01");
    assert.equal(reopened.get("s-1").locked, true);
    assert.equal(reopened.get("s-2").persona, "02");
    assert.equal(reopened.get("s-2").locked, false);

    const dir = path.join(baseHome, "D1_MC");
    assert.deepEqual(await fs.readdir(dir), ["sessions.json"]);
    const parsed = JSON.parse(await fs.readFile(path.join(dir, "sessions.json"), "utf8"));
    assert.equal(parsed.version, 1);
    assert.equal(parsed.sessions["s-1"].locked, true);
  });
});

test("list 按 sessionId 升序，非法人格号被拒绝", async () => {
  await withHome(async (baseHome) => {
    const bindings = createBindings({ baseHome });
    await bindings.load();
    await bindings.set("s-b", "02");
    await bindings.set("s-a", "01");
    assert.deepEqual(
      bindings.list().map((entry) => entry.sessionId),
      ["s-a", "s-b"],
    );
    await assert.rejects(() => bindings.set("s-c", "1"), /非法人格号/);
    await assert.rejects(() => bindings.set("", "01"), /sessionId 必填/);
  });
});

test("sessions.json 坏掉时 load 抛错，不会静默当空表", async () => {
  await withHome(async (baseHome) => {
    const dir = path.join(baseHome, "D1_MC");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "sessions.json"), "{ not json", "utf8");
    const bindings = createBindings({ baseHome });
    await assert.rejects(() => bindings.load(), /不是合法 JSON/);
  });
});
