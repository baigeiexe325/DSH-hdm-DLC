// 人格注册表：编号递增不回收、重名拒绝、00 保护、原子写后能读回。
// 全部写在系统临时目录里，不碰真实母文件夹。

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createPersonas } from "../lib/personas.js";

async function withHome(run) {
  const baseHome = await fs.mkdtemp(path.join(os.tmpdir(), "hdm-dlc-personas-"));
  try {
    return await run(baseHome);
  } finally {
    await fs.rm(baseHome, { recursive: true, force: true });
  }
}

test("编号取最小空号：删掉 01 后，下一个新人格重新拿到 01", async () => {
  await withHome(async (baseHome) => {
    const personas = createPersonas({ baseHome });
    const first = await personas.create({ name: "甲" });
    const second = await personas.create({ name: "乙" });
    const third = await personas.create({ name: "丙" });
    assert.deepEqual([first.id, second.id, third.id], ["01", "02", "03"]);

    await personas.remove("02");
    const fourth = await personas.create({ name: "丁" });
    // 彻底删除会连目录一起删，所以 02 是空号，按最小空号回收。
    assert.equal(fourth.id, "02", "删掉的编号应被回收");
    assert.deepEqual(
      (await personas.list()).map((entry) => entry.id),
      ["01", "02", "03"],
    );
  });
});

test("删除人格会删掉整个 D1_<NN> 目录（记忆跟着消失）", async () => {
  await withHome(async (baseHome) => {
    const personas = createPersonas({ baseHome });
    const first = await personas.create({ name: "甲" });
    const dir = path.join(baseHome, "D1_MC", `D1_${first.id}`);
    await fs.mkdir(path.join(dir, "memory", "2026-12-05", "2_x"), { recursive: true });
    await fs.writeFile(path.join(dir, "IAM.md"), "占位", "utf8");

    const result = await personas.remove(first.id);
    assert.equal(result.ok, true);
    assert.equal(result.dir, dir);
    await assert.rejects(() => fs.access(dir), "目录应被删除");
    assert.deepEqual(await personas.list(), []);
  });
});

test("磁盘上残留的 D1_07 目录仍占号：新人格跳过它", async () => {
  await withHome(async (baseHome) => {
    // 手工留下的目录（不是本插件建的）：编号仍要避开，免得两套数据撞在同一号上。
    await fs.mkdir(path.join(baseHome, "D1_MC", "D1_07"), { recursive: true });
    const personas = createPersonas({ baseHome });
    const created = await personas.create({ name: "甲" });
    assert.equal(created.id, "01", "01 是空号，先回收最小空号");
    const next = await personas.create({ name: "乙" });
    assert.equal(next.id, "02");
  });
});

test("默认行为：删掉最大编号后立刻复用同号，且旧记忆读不到", async () => {
  await withHome(async (baseHome) => {
    const personas = createPersonas({ baseHome });
    await personas.create({ name: "甲" });
    const second = await personas.create({ name: "乙" });
    const dir = path.join(baseHome, "D1_MC", `D1_${second.id}`);
    // 模拟这个人格真的用过：写一条记忆、一份 IAM。
    await fs.mkdir(path.join(dir, "memory", "2026-12-05", "2_x"), { recursive: true });
    await fs.writeFile(path.join(dir, "memory", "2026-12-05", "2_x", "level2.txt"), "旧记忆", "utf8");

    await personas.remove(second.id);
    const reused = await personas.create({ name: "丙" });
    assert.equal(reused.id, second.id, "删掉的编号应立刻被复用");
    // 复用的编号必须是干净目录：旧记忆不能跟着回来。
    await assert.rejects(() => fs.access(path.join(dir, "memory", "2026-12-05", "2_x", "level2.txt")), "旧记忆不应残留");
  });
});

test("只有 state/ 的空壳目录不占号；有记忆的目录才占号", async () => {
  await withHome(async (baseHome) => {
    const personas = createPersonas({ baseHome });
    // HDM 定时器会往任何存在的 D1_<NN> 里写 state/：这种空壳不能占号，
    // 否则删掉 01~04 之后新建人格会直接从 05 开始（实测）。
    await fs.mkdir(path.join(baseHome, "D1_MC", "D1_01", "state"), { recursive: true });
    await fs.writeFile(path.join(baseHome, "D1_MC", "D1_01", "state", "jobs.json"), "{}", "utf8");
    // 这个目录里有真实记忆：必须占号，避免两套数据撞号。
    await fs.mkdir(path.join(baseHome, "D1_MC", "D1_02", "memory", "2026-12-05", "2_x"), { recursive: true });
    await fs.writeFile(path.join(baseHome, "D1_MC", "D1_02", "memory", "2026-12-05", "2_x", "level2.txt"), "旧记忆", "utf8");

    const first = await personas.create({ name: "甲" });
    assert.equal(first.id, "01", "state 空壳不占号");
    const second = await personas.create({ name: "乙" });
    assert.equal(second.id, "03", "有记忆的 02 仍占号，跳到 03");
  });
});

test("名字必填且唯一", async () => {
  await withHome(async (baseHome) => {
    const personas = createPersonas({ baseHome });
    await assert.rejects(() => personas.create({ name: "  " }), /人格名必填/);
    await personas.create({ name: "甲" });
    await assert.rejects(() => personas.create({ name: "甲" }), /人格名重复/);
    await assert.rejects(() => personas.create({ name: " 甲 " }), /人格名重复/, "去空格后同名也算重复");
  });
});

test("改名撞上现有名字会被拒绝", async () => {
  await withHome(async (baseHome) => {
    const personas = createPersonas({ baseHome });
    const first = await personas.create({ name: "甲" });
    await personas.create({ name: "乙" });
    await assert.rejects(() => personas.update(first.id, { name: "乙" }), /人格名重复/);
    const renamed = await personas.update(first.id, { name: "丙" });
    assert.equal(renamed.name, "丙");
    assert.equal(renamed.id, "01", "编号不可改");
  });
});

test("00 号是隐式的：不可建、不可改、不可删，get 只读返回", async () => {
  await withHome(async (baseHome) => {
    const personas = createPersonas({ baseHome });
    await assert.rejects(() => personas.update("00", { name: "x" }), /隐式人格/);
    await assert.rejects(() => personas.remove("00"), /隐式人格/);
    const implicit = await personas.get("00");
    assert.equal(implicit.id, "00");
    assert.equal(implicit.implicit, true);
    assert.deepEqual(await personas.list(), [], "00 不落进 personas.json");

    await fs.mkdir(path.join(baseHome, "D1_MC"), { recursive: true });
    const raw = await fs.readFile(path.join(baseHome, "D1_MC", "personas.json"), "utf8").catch(() => null);
    assert.equal(raw, null, "没有真实人格时不创建 personas.json");
  });
});

test("原子写：新实例能读回同样内容，且不留临时文件", async () => {
  await withHome(async (baseHome) => {
    const personas = createPersonas({ baseHome });
    const created = await personas.create({ name: "甲", diaryEnabled: false, extraChars: 1200 });

    const reopened = createPersonas({ baseHome });
    const list = await reopened.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, created.id);
    assert.equal(list[0].name, "甲");
    assert.equal(list[0].diaryEnabled, false);
    assert.equal(list[0].extraChars, 1200);

    const dir = path.join(baseHome, "D1_MC");
    const names = await fs.readdir(dir);
    assert.deepEqual(names, ["personas.json"], "写入后不残留 .tmp 文件");
    const parsed = JSON.parse(await fs.readFile(path.join(dir, "personas.json"), "utf8"));
    assert.equal(parsed.version, 1);
    assert.ok(Array.isArray(parsed.personas));
  });
});

test("并发建人格不会撞号", async () => {
  await withHome(async (baseHome) => {
    const personas = createPersonas({ baseHome });
    const created = await Promise.all(
      ["甲", "乙", "丙", "丁", "戊"].map((name) => personas.create({ name })),
    );
    const ids = created.map((entry) => entry.id).sort();
    assert.deepEqual(ids, ["01", "02", "03", "04", "05"]);
  });
});
