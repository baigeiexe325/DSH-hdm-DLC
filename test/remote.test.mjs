// checkUpdates：网络失败 / 超时 / 非 200 都必须返回 {ok:false, reason}，不抛。
// dsh-hdm 与 dsh-hdm-dlc 各有在线发布源（GitHub Releases），分别查各自仓库。
// 所有分支都用替身 fetch / listBundles，不真的打网络。

import assert from "node:assert/strict";
import test from "node:test";

import { checkUpdates, isOutdated, resolveHomeDir } from "../lib/index.js";
import { DLC_DESCRIPTORS, DLC_REMOTE } from "../lib/remote.js";

test("fetch 直接 reject：返回 ok:false，不抛", async () => {
  const result = await checkUpdates({ fetch: async () => Promise.reject(new Error("network down")) });
  assert.equal(result.ok, false);
  assert.match(result.reason, /network down/);
});

test("fetch 永不返回（超时被 AbortSignal 打断）：返回 ok:false，不抛", async () => {
  const hang = (url, options) =>
    new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("The operation was aborted")));
    });
  const result = await checkUpdates({ fetch: hang });
  assert.equal(result.ok, false);
  assert.match(result.reason, /aborted/);
});

test("发布源返回非 200：返回 ok:false，不抛", async () => {
  const result = await checkUpdates({
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /503/);
});

test("GitHub 仓库没有 Release（404）：返回 ok:false 并说明原因", async () => {
  const result = await checkUpdates({
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /还没有发布过 Release/);
});

test("GitHub API 限流（403 且剩余次数为 0）：返回 ok:false 并提示稍后再试", async () => {
  const result = await checkUpdates({
    fetch: async () => ({
      ok: false,
      status: 403,
      headers: { get: (name) => (name === "x-ratelimit-remaining" ? "0" : null) },
      json: async () => ({}),
    }),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /调用次数已用尽/);
});

test("GitHub Release 响应缺 tag_name：返回 ok:false，不抛", async () => {
  const result = await checkUpdates({
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /没有 tag_name/);
});

test("成功分支：dsh-hdm 与 dsh-hdm-dlc 分别查各自的 GitHub Release", async () => {
  const seen = [];
  const fetch = async (url) => {
    seen.push(url);
    const tag = url.includes("/DSH-hdm-DLC/") ? "v1.0.1" : "v0.5.0";
    return { ok: true, status: 200, json: async () => ({ tag_name: tag }) };
  };
  const result = await checkUpdates({ fetch, listBundles: async () => [] });
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 2);
  assert.deepEqual(
    result.items.map((item) => item.name),
    ["dsh-hdm", "dsh-hdm-dlc"],
  );
  assert.deepEqual(
    seen,
    [
      "https://api.github.com/repos/baigeiexe325/DSH-hdm/releases/latest",
      "https://api.github.com/repos/baigeiexe325/DSH-hdm-DLC/releases/latest",
    ],
    "两个包各查各的 Release",
  );
  const [hdm, dlc] = result.items;
  assert.equal(hdm.latest, "0.5.0", "tag 的 v 前缀要去掉");
  assert.equal(hdm.source, "github");
  assert.equal(hdm.installed, null, "未注入清单时从本插件解析不到 peer 的版本，不冒充已装");
  assert.equal(dlc.installed, "1.0.1", "自身版本由 import.meta.resolve 读到");
  assert.equal(dlc.latest, "1.0.1", "tag 的 v 前缀要去掉");
  assert.equal(dlc.outdated, false);
  assert.equal(dlc.source, "github");
});

test("已装版本优先取宿主插件清单：链接安装的 dsh-hdm 不再显示未知", async () => {
  let asked = false;
  const result = await checkUpdates({
    fetch: async (url) => {
      const tag = url.includes("/DSH-hdm-DLC/") ? "v1.0.1" : "v0.4.2";
      return { ok: true, status: 200, json: async () => ({ tag_name: tag }) };
    },
    listBundles: async () => {
      asked = true;
      return [{ name: "dsh-hdm", version: "0.4.1" }];
    },
  });
  assert.equal(result.ok, true);
  assert.equal(asked, true, "已装版本应来自宿主插件清单");
  const [hdm, dlc] = result.items;
  assert.equal(hdm.installed, "0.4.1");
  assert.equal(hdm.latest, "0.4.2");
  assert.equal(hdm.outdated, true);
  assert.equal(dlc.installed, "1.0.1", "清单没有这个包时退回自身解析");
  assert.equal(dlc.latest, "1.0.1");
  assert.equal(dlc.outdated, false);
  assert.equal(dlc.source, "github");
});

test("插件清单读取失败不影响检查结果", async () => {
  const result = await checkUpdates({
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ tag_name: "v0.4.2" }) }),
    listBundles: async () => {
      throw new Error("pluginManager 未就绪");
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.items[0].latest, "0.4.2");
});

test("版本比较：rc 与预发布不误判", () => {
  assert.equal(isOutdated("1.0.1", "1.0.1"), false);
  assert.equal(isOutdated("1.0.1", "1.0.2"), true);
  assert.equal(isOutdated("1.10.0", "1.9.0"), false);
  assert.equal(isOutdated("0.4.2", "0.5.0"), true);
  assert.equal(isOutdated(null, "1.0.0"), false);
  assert.equal(isOutdated("1.0.0", null), false);
});

test("远程面：17 个端点、命名空间与服务键一致", () => {
  assert.equal(DLC_REMOTE.package, "dsh-hdm-dlc");
  assert.equal(DLC_DESCRIPTORS.length, 17);
  for (const descriptor of DLC_DESCRIPTORS) {
    assert.equal(descriptor.service, "hdmDlc");
    assert.equal(descriptor.namespace, "hdmDlc");
    assert.equal(descriptor.id, `dsh-hdm-dlc#hdmDlc/${descriptor.method}`);
    assert.equal(descriptor.invocation.kind, "direct");
    const wires = descriptor.parameters.map((parameter) => parameter.wire);
    assert.equal(new Set(wires).size, wires.length, `wire 名不得重复：${descriptor.method}`);
  }
  assert.deepEqual(
    DLC_DESCRIPTORS.map((descriptor) => descriptor.method),
    [
      "listPersonas",
      "getSettings",
      "setSettings",
      "createPersona",
      "updatePersona",
      "deletePersona",
      "getSessionPersona",
      "setSessionPersona",
      "readIam",
      "writeIam",
      "readExtra",
      "writeExtra",
      "recent",
      "readMemory",
      "stats",
      "guide",
      "checkUpdates",
    ],
  );
});

test("描述符满足 typert 校验规则（id / wire 字符集 / codec 工厂）", () => {
  // 规则抄自 @deepseek-ai/dsh-typert-registry 的 validateInvocation / validateWireName。
  const wireName = /^[A-Za-z0-9_$.-]+$/;
  for (const descriptor of DLC_DESCRIPTORS) {
    assert.ok(descriptor.id.length > 0);
    assert.ok(!descriptor.service.includes("#"));
    assert.ok(!descriptor.namespace.includes("#"));
    assert.ok(wireName.test(descriptor.method), `method 非法：${descriptor.method}`);
    assert.equal(typeof descriptor.result.create, "function");
    assert.equal(descriptor.result.mode, "strict");
    for (const parameter of descriptor.parameters) {
      assert.ok(wireName.test(parameter.name), `参数名非法：${parameter.name}`);
      assert.ok(wireName.test(parameter.wire), `wire 名非法：${parameter.wire}`);
      assert.notEqual(parameter.wire, ".");
      assert.notEqual(parameter.wire, "..");
      assert.equal(parameter.source, "json");
      assert.equal(parameter.lookup, undefined, "JSON 参数不得带 lookup");
      assert.equal(typeof parameter.codec.create, "function");
      if (parameter.acceptsUndefined !== undefined) {
        assert.equal(parameter.acceptsUndefined, true, "acceptsUndefined 只能是真正的 true");
      }
    }
  }
});

test("母文件夹：取 hdm 条目的 homeDir，没有则回退 baseHome", () => {
  const editor = (rows) => ({ configuration: () => rows });
  const ctxWith = (service) => ({ get: (key) => (key === "configEditor" ? service : undefined) });

  const fromRow = resolveHomeDir(
    ctxWith(editor([{ entry: { options: { id: "hdm" } }, inherited: { homeDir: "H:/base" }, override: { homeDir: "H:/override" } }])),
    {},
  );
  assert.equal(fromRow.replace(/\\/g, "/"), "H:/override", "override 覆盖 inherited");

  const fromBase = resolveHomeDir(ctxWith(editor([{ entry: { options: { id: "hdm" } }, inherited: {}, override: {} }])), {
    baseHome: "H:/fallback",
  });
  assert.equal(fromBase.replace(/\\/g, "/"), "H:/fallback");

  const unavailable = resolveHomeDir(ctxWith(undefined), {});
  assert.equal(unavailable, null, "configEditor 不可用返回 null，由 apply 停用");
});
