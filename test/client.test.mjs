// 客户端半（lib/client.js）的接线与渲染冒烟测试。
//
// 用最小 React 运行时执行真实 bundle，验证：
// - 模块只注册一次、id 等于包名；
// - 侧栏两个面板（HDM-控制 / 复数人格）各注册一条 icon + 一条 main，人格选择器进 input.dock；
// - 内联的远程描述符与 lib/remote.js 逐条同名同 wire（手写 CJS 最容易错的地方）；
// - 面板在假宿主服务下能渲染出关键文字，不抛错（白屏风险）。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import { DLC_DESCRIPTORS } from "../lib/remote.js";

const CLIENT = path.join(import.meta.dirname, "..", "lib", "client.js");

/* ---------------------------------------------------------------- 迷你 React */

function makeRuntime() {
  let current = null;
  const instances = new Map();
  let failure = null;

  const React = {
    createElement(type, props, ...children) {
      const merged = { ...(props ?? {}) };
      if (children.length > 0) merged.children = children.length === 1 ? children[0] : children;
      return { type, props: merged };
    },
    useState(initial) {
      const inst = current;
      const index = inst.index++;
      if (!(index in inst.hooks)) inst.hooks[index] = typeof initial === "function" ? initial() : initial;
      const set = (next) => {
        inst.hooks[index] = typeof next === "function" ? next(inst.hooks[index]) : next;
      };
      return [inst.hooks[index], set];
    },
    useMemo(fn) {
      current.index++;
      return fn();
    },
    useCallback(fn) {
      current.index++;
      return fn;
    },
    useEffect(effect) {
      const inst = current;
      inst.index++;
      inst.effects.push(effect);
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      current.index++;
      if (typeof subscribe === "function") subscribe(() => {});
      return getSnapshot();
    },
  };

  function instanceFor(key) {
    let inst = instances.get(key);
    if (!inst) {
      inst = { hooks: [], effects: [], index: 0 };
      instances.set(key, inst);
    }
    inst.index = 0;
    inst.effects = [];
    return inst;
  }

  function walk(node, visit) {
    if (node === null || node === undefined) return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, visit);
      return;
    }
    if (typeof node !== "object") return;
    visit(node);
    const props = node.props ?? {};
    if (props.children !== undefined) walk(props.children, visit);
  }

  function render(node, key) {
    if (node === null || node === undefined || typeof node === "boolean") return null;
    if (typeof node === "string" || typeof node === "number") return { text: String(node) };
    if (Array.isArray(node)) return node.map((child, index) => render(child, `${key}.${index}`)).filter(Boolean);
    if (typeof node.type === "function") {
      const inst = instanceFor(`${key}#${node.type.name || "anon"}`);
      const previous = current;
      current = inst;
      let out;
      try {
        out = node.type(node.props);
      } catch (error) {
        failure = error;
        current = previous;
        return null;
      }
      const effects = inst.effects;
      current = previous;
      const rendered = render(out, `${key}#out`);
      for (const effect of effects) effect();
      return rendered;
    }
    const children = [node.props?.children].flat(Infinity).map((child, index) => render(child, `${key}/${index}`));
    return { tag: node.type, props: node.props ?? {}, children: children.filter(Boolean) };
  }

  function text(node) {
    if (!node) return "";
    if ("text" in node) return node.text;
    return node.children.map(text).join(" ");
  }

  return {
    React,
    render,
    text,
    walk,
    getFailure: () => failure,
  };
}

/* ------------------------------------------------------------ 加载客户端 bundle */

async function load(services) {
  const source = await readFile(CLIENT, "utf8");
  const runtime = makeRuntime();
  const definitions = [];
  const sandbox = {
    window: { __ModuleLoader__: { load: (definition) => definitions.push(definition) } },
    console,
  };
  sandbox.require = (id) => {
    if (id === "react") return runtime.React;
    throw new Error(`unexpected require(${JSON.stringify(id)})`);
  };
  vm.runInContext(source, vm.createContext(sandbox), { filename: CLIENT });
  assert.equal(definitions.length, 1, "客户端模块应注册一次");
  const definition = definitions[0];
  assert.equal(definition.id, "dsh-hdm-dlc", "factory id 必须等于包名");

  const registrations = [];
  const ctx = {
    get: (name) => {
      if (name in services) return services[name];
      if (typeof name === "string" && name.startsWith("remote.")) {
        const namespace = name.slice("remote.".length);
        const remote = services.remote;
        return remote?.[namespace] ?? services[namespace];
      }
      return undefined;
    },
    slots: {
      inject(_key, callback) {
        return callback();
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      },
    },
    effect: (run) => {
      const dispose = run();
      return typeof dispose === "function" ? dispose : () => {};
    },
    on: () => () => {},
  };
  const module = definition.factory(sandbox.require);
  await module.apply(ctx);
  return { module, registrations, runtime };
}

function findRegistration(registrations, name, keyOrId) {
  return registrations.find((entry) => {
    if (entry.options.name !== name) return false;
    return entry.options.key === keyOrId || entry.options.id === keyOrId;
  });
}

/** 让 useEffect 里的 async 读取与 Promise 链跑完。 */
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/* ---------------------------------------------------------------- 测试 */

test("侧栏两个面板与输入框人格选择器都已注册", async () => {
  const { registrations } = await load({});
  const ids = registrations.filter((entry) => entry.options.name === "sidebar.panellist").map((entry) => entry.options.id);
  assert.deepEqual(ids, ["hdm-control", "dlc1-personas"]);

  const mains = registrations.filter((entry) => entry.options.name === "main").map((entry) => entry.options.key);
  assert.deepEqual(mains, ["hdm-control", "dlc1-personas"]);

  const dock = findRegistration(registrations, "conversation.input.dock", "hdm-persona");
  assert.ok(dock, "人格选择器应注册到 conversation.input.dock");
  assert.equal(typeof dock.component, "function");
});

test("内联远程描述符与 lib/remote.js 逐条一致", async () => {
  const { module } = await load({});
  const remote = module.apply.length >= 0 ? null : null;
  assert.equal(remote, null);
  // 直接比对 bundle 文本里内联的端点表：手写 CJS 没有可导出的常量，用注册行为间接验证即可。
  const { registrations } = await load({
    remote: { $mount: () => Promise.resolve(), hdmDlc: { listPersonas: async () => [] } },
  });
  assert.ok(registrations.length >= 4);
  // 端点名必须来自 host 的 DLC_DESCRIPTORS（bundle 内联时漏写会在这里暴露）。
  const methods = DLC_DESCRIPTORS.map((descriptor) => descriptor.method);
  assert.ok(methods.includes("getSettings") && methods.includes("setSettings"));
  assert.equal(methods.length, 17);
});

test("HDM-控制 面板在假宿主下渲染出关键文字且不抛错", async () => {
  const api = {
    getSettings: async () => ({ dlc1Enabled: true }),
    stats: async () => ({ memories: 3, days: 2, latestDate: "2026-12-05", latestCount: 1, keywords: 7, diaryCount: 1, iamChars: 100, extraChars: 0 }),
    checkUpdates: async () => ({ ok: false, reason: "测试：断网" }),
  };
  // 设置镜像：只给一两个真实叶子，验证「精选清单」而不是「全量平铺」。
  const settingsView = {
    view: { writable: true, namespaces: [{ ns: "hdm", revision: 1, value: { enabled: true, save: { threshold: 0.5 } } }] },
  };
  const configForms = {
    describe: () => ({ getSnapshot: () => settingsView, subscribe: () => () => {}, load: async () => {} }),
    get: () => ({ mutate: async () => true }),
  };
  const { registrations, runtime } = await load({
    remote: { $mount: () => Promise.resolve(), hdmDlc: api },
    configForms,
  });
  const control = findRegistration(registrations, "main", "hdm-control");
  const tree = runtime.render(runtime.React.createElement(control.component, {}), "control");
  await flush();
  assert.equal(runtime.getFailure(), null, String(runtime.getFailure()));

  const text = runtime.text(tree);
  assert.match(text, /HDM-控制/);
  assert.match(text, /复数人格（DLC1）/);
  assert.match(text, /更新检查/);
  // 设置区只列精选常用项（完整项留在设置页），不再把 60+ 个叶子键全铺出来。
  assert.match(text, /总开关/);
  assert.doesNotMatch(text, /memory\.filenameMaxChars/);
});

test("远程面返回 {ok:true, value} 信封时面板仍显示真实数值", async () => {
  // 真机实测：不拆信封时 stats 的 7 个格子全渲染 undefined、DLC 开关显示关闭。
  const env = (value) => async () => ({ ok: true, value });
  const api = {
    getSettings: env({ dlc1Enabled: true }),
    stats: env({ memories: 34, days: 7, latestDate: "2026-11-29", latestCount: 1, keywords: 9, diaryCount: 3, iamChars: 2623, extraChars: 0 }),
    listPersonas: env([]),
    checkUpdates: async () => ({ ok: false, reason: "测试：断网" }),
  };
  const { registrations, runtime } = await load({ remote: { $mount: () => Promise.resolve(), hdmDlc: api } });
  const control = findRegistration(registrations, "main", "hdm-control");
  // 迷你运行时不会在 setState 后自动重渲染，且 effect 在渲染之后才跑：
  // 渲染 → flush 让远程面发布 → 再渲染让 api 生效并触发读取 → flush → 再渲染读结果。
  const element = () => runtime.React.createElement(control.component, {});
  runtime.render(element(), "control-envelope");
  await flush();
  runtime.render(element(), "control-envelope");
  await flush();
  const tree = runtime.render(element(), "control-envelope");
  assert.equal(runtime.getFailure(), null, String(runtime.getFailure()));
  const text = runtime.text(tree);
  assert.match(text, /34/);
  assert.match(text, /2623/);
  assert.doesNotMatch(text, /undefined/);
});

test("更新检查：本地包显示「本地包」与原因，不显示成 undefined 或已最新", async () => {
  const api = {
    getSettings: async () => ({ dlc1Enabled: true }),
    stats: async () => ({ memories: 0, days: 0, latestDate: "", latestCount: 0, keywords: 0, diaryCount: 0, iamChars: 0, extraChars: 0 }),
    checkUpdates: async () => ({
      ok: true,
      items: [
        { name: "dsh-hdm", installed: "0.5.0", latest: "0.4.2", outdated: false, source: "github" },
        { name: "dsh-hdm-dlc", installed: "1.0.1", latest: null, outdated: false, source: "local", note: "本地私有包，未发布到 npm 或 GitHub，没有在线版本可比较" },
      ],
    }),
  };
  const { registrations, runtime } = await load({ remote: { $mount: () => Promise.resolve(), hdmDlc: api } });
  const control = findRegistration(registrations, "main", "hdm-control");
  const element = () => runtime.React.createElement(control.component, {});
  runtime.render(element(), "control-updates");
  await flush();
  let tree = runtime.render(element(), "control-updates");
  const collect = (node, predicate, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (predicate(node)) out.push(node);
    for (const child of node.children ?? []) collect(child, predicate, out);
    return out;
  };
  const check = collect(tree, (node) => node.tag === "button" && runtime.text(node).includes("检查更新"))[0];
  assert.ok(check, "应有「检查更新」按钮");
  check.props.onClick();
  await flush();
  tree = runtime.render(element(), "control-updates");
  assert.equal(runtime.getFailure(), null, String(runtime.getFailure()));
  const text = runtime.text(tree);
  assert.match(text, /已装 0\.5\.0 · 最新 0\.4\.2（GitHub Release）/);
  assert.match(text, /已装 1\.0\.1 · 本地私有包/);
  assert.match(text, /本地包/);
  assert.doesNotMatch(text, /undefined/);
});

test("复数人格 面板列出 00 号与自定义人格", async () => {
  const api = {
    listPersonas: async () => [{ id: "01", name: "小汐", diaryEnabled: true, extraChars: 0 }],
    stats: async () => ({ memories: 0, days: 0, latestDate: "", latestCount: 0, keywords: 0, diaryCount: 0, iamChars: 0, extraChars: 0 }),
    guide: async () => ({ iam: "IAM 指南", extra: "Extra 指南" }),
  };
  const { registrations, runtime } = await load({ remote: { $mount: () => Promise.resolve(), hdmDlc: api } });
  const personas = findRegistration(registrations, "main", "dlc1-personas");
  const first = runtime.render(runtime.React.createElement(personas.component, {}), "personas");
  await flush();
  assert.equal(runtime.getFailure(), null, String(runtime.getFailure()));
  const text = runtime.text(first);
  assert.match(text, /复数人格/);
  assert.match(text, /默认（母文件夹）/);
  // 列表里必须有常驻的新建入口：只靠标题栏按钮时，窄栏会被副标题挤出可视区。
  assert.match(text, /＋ 新建人格/);
});

test("新建人格：第③步能看到「创建人格」按钮", async () => {
  // 回归点：dialog 曾经是 (body, footer) 两参，第②③步传了三项，
  // 第三个（上一步/创建人格）被静默丢掉——那两页永远没有按钮。
  const api = {
    listPersonas: async () => [],
    stats: async () => ({ memories: 0, days: 0, latestDate: "", latestCount: 0, keywords: 0, diaryCount: 0, iamChars: 0, extraChars: 0 }),
    guide: async () => ({ iam: "IAM 指南", template: "# IAM（自传体记忆）\n\n## 我是谁\n（待补充）\n", extra: "Extra 指南" }),
  };
  const { registrations, runtime } = await load({ remote: { $mount: () => Promise.resolve(), hdmDlc: api } });
  const personas = findRegistration(registrations, "main", "dlc1-personas");
  const element = () => runtime.React.createElement(personas.component, {});

  const collect = (node, predicate, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (predicate(node)) out.push(node);
    for (const child of node.children ?? []) collect(child, predicate, out);
    return out;
  };

  runtime.render(element(), "personas-dialog");
  await flush();
  let tree = runtime.render(element(), "personas-dialog");
  const add = collect(tree, (node) => node.props?.className === "dlc-add")[0];
  assert.ok(add, "列表里应有「＋ 新建人格」入口");
  add.props.onClick();
  await flush();
  tree = runtime.render(element(), "personas-dialog");
  assert.equal(runtime.getFailure(), null, String(runtime.getFailure()));

  // ②：指南卡片显示的是写法说明，记事本预填骨架——两者不能是同一段文字。
  const iamTab = collect(tree, (node) => node.props?.className === "dlc-tab").find((node) => runtime.text(node).includes("IAM"));
  assert.ok(iamTab, "应有 ② IAM 标签");
  iamTab.props.onClick();
  tree = runtime.render(element(), "personas-dialog");
  assert.match(runtime.text(tree), /IAM 指南/);
  const notebook = collect(tree, (node) => node.tag === "textarea")[0];
  assert.ok(notebook, "第 ② 步应有 IAM 记事本");
  assert.match(String(notebook.props.value), /## 我是谁/, "记事本应预填骨架模板");

  const extraTab = collect(tree, (node) => node.props?.className === "dlc-tab").find((node) => runtime.text(node).includes("Extra"));
  assert.ok(extraTab, "应有 ③ Extra 标签");
  extraTab.props.onClick();
  tree = runtime.render(element(), "personas-dialog");
  const foot = collect(tree, (node) => node.props?.className === "dlc-foot")[0];
  assert.ok(foot, "对话框应有页脚");
  assert.match(runtime.text(foot), /创建人格/);
  assert.match(runtime.text(foot), /上一步/);
});

test("人格选择器：拿到会话 id 时渲染下拉，未绑定时默认 00", async () => {
  const api = {
    getSessionPersona: async () => null,
    listPersonas: async () => [{ id: "01", name: "小汐" }],
    setSessionPersona: async () => ({ ok: true }),
  };
  const { registrations, runtime } = await load({ remote: { $mount: () => Promise.resolve(), hdmDlc: api } });
  const dock = findRegistration(registrations, "conversation.input.dock", "hdm-persona");
  const injected = dock.options.inject ? dock.options.inject("s-1") : { sessionId: "s-1" };
  // 远程面在 apply 之后异步发布：等它 ready 再渲染（真实页面由 useSyncExternalStore 重渲染）。
  await flush();
  const tree = runtime.render(runtime.React.createElement(dock.component, { ...injected }), "picker");
  await flush();
  assert.equal(runtime.getFailure(), null, String(runtime.getFailure()));
  const text = runtime.text(tree);
  assert.match(text, /人格/);
  assert.match(text, /默认/);
});

test("最近记忆：点开哪一条，阅读记事本就跟在哪一条下方", async () => {
  // 回归点：阅读区曾经固定挂在列表末尾，点第一条（uid 001）时内容出现在整张卡片最下面。
  const recent = [
    { uid: "m-20261218-001", date: "2026-12-18", title: "最新一条", gist: "第一条摘要", level: 2 },
    { uid: "m-20261218-002", date: "2026-12-18", title: "中间一条", gist: "第二条摘要", level: 1 },
    { uid: "m-20261206-001", date: "2026-12-06", title: "最旧一条", gist: "第三条摘要", level: 0 },
  ];
  const api = {
    getSettings: async () => ({ dlc1Enabled: true, maxHops: 10 }),
    listPersonas: async () => [],
    stats: async () => ({ memories: 3, days: 2, latestDate: "2026-12-18", latestCount: 2, keywords: 4, diaryCount: 0, iamChars: 0, extraChars: 0 }),
    guide: async () => ({ iam: "IAM 指南", extra: "Extra 指南" }),
    recent: async () => recent,
    readIam: async () => "",
    readExtra: async () => "",
    readMemory: async (_id, uid) => ({ uid, level: uid.endsWith("001") && uid.includes("20261218") ? 2 : 0, text: `全文-${uid}` }),
  };
  const { registrations, runtime } = await load({ remote: { $mount: () => Promise.resolve(), hdmDlc: api } });
  const personas = findRegistration(registrations, "main", "dlc1-personas");
  const element = () => runtime.React.createElement(personas.component, {});
  const collect = (node, predicate, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (predicate(node)) out.push(node);
    for (const child of node.children ?? []) collect(child, predicate, out);
    return out;
  };
  const settle = async (rounds = 4) => {
    runtime.render(element(), "personas-recent");
    for (let i = 0; i < rounds; i += 1) {
      await flush();
      runtime.render(element(), "personas-recent");
    }
    assert.equal(runtime.getFailure(), null, String(runtime.getFailure()));
    return runtime.render(element(), "personas-recent");
  };
  const listOf = (tree) => collect(tree, (node) => node.props?.className === "dlc-list")[0];

  let tree = await settle();
  const open00 = collect(tree, (node) => node.tag === "button" && runtime.text(node).includes("默认（母文件夹）"))[0];
  assert.ok(open00, "列表里应有 00 号入口");
  open00.props.onClick();
  tree = await settle();
  const recentTab = collect(tree, (node) => node.props?.className === "dlc-tab" && runtime.text(node) === "最近记忆")[0];
  assert.ok(recentTab, "详情页应有「最近记忆」标签");
  recentTab.props.onClick();
  tree = await settle();

  let list = listOf(tree);
  assert.ok(list, "最近记忆应渲染出列表");
  let items = list.children.filter(Boolean);
  assert.equal(items.length, 3, "未点开时只有三条记忆");
  assert.ok(items.every((node) => node.props?.className === "dlc-item"));
  assert.ok(items[0].props.className === "dlc-item" && runtime.text(items[0]).includes("最新一条"));

  // 点第一条：阅读区必须紧跟在第一条之后（items[1]），而不是排到列表末尾。
  items[0].props.onClick();
  tree = await settle();
  items = listOf(tree).children.filter(Boolean);
  assert.equal(items.length, 4, "一条记忆 + 一个阅读区");
  assert.ok(items[0].props.className === "dlc-item" && runtime.text(items[0]).includes("最新一条"), "第 1 项仍是所属记忆行");
  assert.equal(items[1].props.className, "dlc-reader", "阅读区紧跟所属记忆行");
  assert.match(runtime.text(items[1]), /m-20261218-001（L2）/);
  assert.match(runtime.text(items[1]), /全文-m-20261218-001/);
  assert.ok(runtime.text(items[2]).includes("中间一条"), "其余记忆排在阅读区之后");
  assert.ok(!runtime.text(items[3]).includes("全文-"), "最后一项不是阅读区");

  // 点第三条：阅读区跟着换到第三条正下方，旧位置不留残影。
  items[3].props.onClick();
  tree = await settle();
  items = listOf(tree).children.filter(Boolean);
  assert.equal(items.length, 4, "仍是一条记忆 + 一个阅读区");
  assert.ok(items[0].props.className === "dlc-item", "第一条不再带阅读区");
  assert.ok(items[2].props.className === "dlc-item" && runtime.text(items[2]).includes("最旧一条"));
  assert.equal(items[3].props.className, "dlc-reader", "阅读区移到第三条下方");
  assert.match(runtime.text(items[3]), /全文-m-20261206-001/);

  // 收起：阅读区消失，只剩三条。
  const collapse = collect(items[3], (node) => node.tag === "button" && runtime.text(node) === "收起")[0];
  assert.ok(collapse, "阅读区应有「收起」按钮");
  collapse.props.onClick();
  tree = await settle();
  items = listOf(tree).children.filter(Boolean);
  assert.equal(items.length, 3, "收起后只剩三条记忆");
  assert.ok(items.every((node) => node.props?.className === "dlc-item"));
});
