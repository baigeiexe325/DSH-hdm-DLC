// HDM-DLC 宿主半：把「人格注册表 + 会话绑定」接到 HDM 的 hdmScopes 上，并挂出远程面。
//
// 分工：
// - 本插件持有 personas.json / sessions.json（谁是人、哪条会话用谁）；
// - 人格的 IAM / Extra / 最近记忆 / 统计 / 写作指南全部转发给 HDM 的 hdmScopes.service，
//   这里不复制任何 IAM 校验或记忆逻辑。
// - 母文件夹以 HDM 自己的配置为准（profile 里 patchId 为 hdm 的条目），不猜、也不新建目录。

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { createPersonas } from "./personas.js";
import { createBindings } from "./bindings.js";
import { createMessaging } from "./messaging.js";
import { DLC_DESCRIPTORS } from "./remote.js";

export const inject = ["hdmScopes"];

/** 读不到 HDM 配置时的母文件夹默认值（与 HDM 的 homeDir 默认一致）。 */
const DEFAULT_HOME = "~/.dsh-hdm";
/** checkUpdates 检查的两个包。 */
const CHECK_PACKAGES = Object.freeze(["dsh-hdm", "dsh-hdm-dlc"]);
/**
 * 每个包的真实发布源。dsh-hdm 只发 GitHub Releases（npm 上没有这个包，查 npm 必然 404）；
 * dsh-hdm-dlc 是本地私有包（package.json 的 private），npm 与 GitHub 都没有发布，没有在线版本可查。
 */
const RELEASE_SOURCES = Object.freeze({
  "dsh-hdm": { kind: "github", repo: "baigeiexe325/DSH-hdm" },
  "dsh-hdm-dlc": { kind: "local", note: "本地私有包，未发布到 npm 或 GitHub，没有在线版本可比较" },
});

function expandHome(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (text === "~") return os.homedir();
  if (text.startsWith("~/") || text.startsWith("~\\")) return path.join(os.homedir(), text.slice(2));
  return path.resolve(text);
}

/** profile 条目的 patch id：Loader Entry 上叫 options.id，远程面里叫 patchId。 */
function patchIdOf(row) {
  return row?.patchId ?? row?.entry?.patchId ?? row?.entry?.options?.id ?? null;
}

/**
 * 母文件夹：HDM 配置里 patchId 为 hdm 的那一条，inherited 与 override 合并后取 homeDir；
 * 没有 homeDir 再退回插件自身的 baseHome。configEditor 不可用或读抛错时返回 null（调用方停用）。
 */
export function resolveHomeDir(ctx, config) {
  let editor;
  try {
    editor = typeof ctx.get === "function" ? ctx.get("configEditor") : undefined;
  } catch {
    editor = undefined;
  }
  if (!editor || typeof editor.configuration !== "function") return null;
  const rows = editor.configuration();
  const row = Array.isArray(rows) ? rows.find((candidate) => patchIdOf(candidate) === "hdm") : undefined;
  const merged = { ...(row?.inherited ?? {}), ...(row?.override ?? {}) };
  const configured = typeof merged.homeDir === "string" && merged.homeDir.trim() ? merged.homeDir : "";
  const fallback = typeof config?.baseHome === "string" && config.baseHome.trim() ? config.baseHome : DEFAULT_HOME;
  return expandHome(configured || fallback);
}

/** 按包名读已装版本：先 import.meta.resolve，再 require.resolve；都失败返回 null。 */
async function installedVersion(packageName) {
  const specifier = `${packageName}/package.json`;
  for (const resolve of [
    () => import.meta.resolve(specifier),
    () => createRequire(import.meta.url).resolve(specifier),
  ]) {
    try {
      // import.meta.resolve 返回 file: URL，createRequire().resolve 返回文件系统路径：
      // 不加判断直接过 fileURLToPath 会在第二种上抛 ERR_INVALID_URL_SCHEME，
      // 回退分支等于永远不生效。
      const resolved = String(resolve());
      const file = resolved.startsWith("file:") ? fileURLToPath(resolved) : resolved;
      const text = await fs.readFile(file, "utf8");
      const version = JSON.parse(text)?.version;
      if (typeof version === "string" && version) return version;
    } catch {
      /* 换下一种解析方式 */
    }
  }
  return null;
}

/** 版本号前 3 段数字比较；`installed` 比 `latest` 旧才返回 true。 */
export function isOutdated(installed, latest) {
  if (!installed || !latest) return false;
  const parts = (version) =>
    String(version)
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);
  const left = parts(installed);
  const right = parts(latest);
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const a = left[at] ?? 0;
    const b = right[at] ?? 0;
    if (a !== b) return a < b;
  }
  return false;
}

/** 读 GitHub Releases 的 latest 标签（去掉前缀 v）；非 200 给出可读原因。 */
async function latestGitHubRelease(packageName, repo, fetchImpl) {
  const response = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
    signal: AbortSignal.timeout(8000),
    headers: { accept: "application/vnd.github+json", "user-agent": "dsh-hdm-dlc" },
  });
  if (!response || response.ok !== true) {
    const status = response?.status ?? "无响应";
    if (status === 404) throw new Error(`${packageName}：${repo} 还没有发布过 Release`);
    if (status === 403 && response?.headers?.get?.("x-ratelimit-remaining") === "0") {
      throw new Error(`${packageName}：GitHub API 未登录调用次数已用尽，请稍后再试`);
    }
    throw new Error(`${packageName}：GitHub 返回 ${status}`);
  }
  const body = await response.json();
  const tag = typeof body?.tag_name === "string" ? body.tag_name.trim().replace(/^v/i, "") : "";
  if (!tag) throw new Error(`${packageName}：GitHub Release 响应里没有 tag_name`);
  return tag;
}

/**
 * 检查 dsh-hdm 与自身是否有新版本。只有真实存在发布源的包才发网络请求；
 * 网络、解析、发布源任何一步失败都返回 {ok:false}，绝不抛。
 * @param {{fetch?: typeof globalThis.fetch, listBundles?: () => Promise<any[]>}} [options] 测试可注入替身。
 */
export async function checkUpdates({ fetch: fetchImpl = globalThis.fetch, listBundles } = {}) {
  try {
    if (typeof fetchImpl !== "function") throw new Error("当前运行时没有 fetch");
    // 已装版本优先取宿主的插件清单：本插件经 junction 装在 profile 里，
    // 从 H:\dsh-HDM-DLC 解析 peer 依赖 dsh-hdm 必然失败（那里没有 node_modules）。
    let bundles = [];
    if (typeof listBundles === "function") {
      try {
        const listed = await listBundles();
        bundles = Array.isArray(listed) ? listed : [];
      } catch {
        bundles = [];
      }
    }
    const items = [];
    for (const name of CHECK_PACKAGES) {
      const source = RELEASE_SOURCES[name];
      const listed = bundles.find((row) => row?.name === name);
      const installed = (typeof listed?.version === "string" && listed.version.trim()) || (await installedVersion(name));
      if (source.kind === "local") {
        items.push({ name, installed, latest: null, outdated: false, source: "local", note: source.note });
        continue;
      }
      const latest = await latestGitHubRelease(name, source.repo, fetchImpl);
      items.push({ name, installed, latest, outdated: isOutdated(installed, latest), source: "github" });
    }
    return { ok: true, items };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function apply(ctx, config) {
  let home;
  try {
    home = resolveHomeDir(ctx, config);
  } catch (error) {
    ctx.logger?.warn?.(
      `[hdm-dlc] 读取 HDM 配置失败，插件停用（不猜母文件夹、不新建目录）：${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  if (!home) {
    ctx.logger?.warn?.("[hdm-dlc] 读不到 configEditor.configuration()，无法定位 HDM 母文件夹，插件停用（不会自行新建目录）");
    return;
  }

  const personas = createPersonas({ baseHome: home });
  const bindings = createBindings({ baseHome: home });

  try {
    await bindings.load();
  } catch (error) {
    ctx.logger?.warn?.(
      `[hdm-dlc] 读取会话绑定失败，插件停用（不覆盖损坏文件）：${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }

  const scopes = ctx.hdmScopes;

  // DLC1 开关：关闭时解析器一律返回 null，所有会话回到 00 号母文件夹。
  let dlc1Enabled = true;
  try {
    dlc1Enabled = (await personas.settings()).dlc1Enabled !== false;
  } catch (error) {
    ctx.logger?.warn?.(`[hdm-dlc] 读设置失败，按开启处理：${error instanceof Error ? error.message : String(error)}`);
  }

  // 会话 → 人格号：HDM 的解析器要求同步返回，所以读 bindings 的内存缓存。
  // 进程里可能还是旧版 HDM 模块（没有 registerResolver）：此时只降级，不让整个插件激活失败。
  const canRoute = typeof scopes.registerResolver === "function";
  if (!canRoute) {
    ctx.logger?.warn?.(
      "[hdm-dlc] 当前运行的 HDM 还没有 hdmScopes.registerResolver（旧模块仍在内存里）。人格面板可用，但会话不会路由到人格库；重启 DSH 载入 HDM 0.5.0 后自动恢复。",
    );
  }
  ctx.effect(() => {
    if (!canRoute) return () => {};
    const dispose = scopes.registerResolver((sessionId) => {
      if (!dlc1Enabled) return null;
      return bindings.get(sessionId)?.persona ?? null;
    });
    return typeof dispose === "function" ? dispose : () => {};
  });

  // 人格清单（日记开关）：HDM 的定时器按人格逐个起，开关由这里提供。
  if (canRoute && typeof scopes.registerRegistry === "function") {
    ctx.effect(() => {
      const dispose = scopes.registerRegistry(async () => {
        if (!dlc1Enabled) return [];
        const list = await personas.list();
        return list.map((entry) => ({ persona: entry.id, diaryEnabled: entry.diaryEnabled !== false }));
      });
      return typeof dispose === "function" ? dispose : () => {};
    });
  }

  // 第一次真正发出用户消息后锁定人格：此后同一会话不再允许改绑。
  // 没有绑定的会话按 00（母文件夹）处理——不补记的话，00 会话永远处于「没锁定」状态，
  // 看起来像锁失效；实际上 00 也是人格，用过就该定下来。
  ctx.on("agent/pre-step", async (payload, next) => {
    const decision = await next();
    try {
      const session = payload?.agent?.session;
      const sessionId = session?.id ?? payload?.agent?.id;
      if (typeof sessionId !== "string" || !sessionId || session?.subagent) return decision;
      const messages = Array.isArray(decision?.messages) ? decision.messages : [];
      if (!messages.some((message) => message?.source?.kind === "user")) return decision;
      const bound = bindings.get(sessionId);
      if (!bound) await bindings.set(sessionId, "00");
      // lock 对已锁定的会话是空操作，不用先判；这样「没绑定→补 00→锁定」也一步不漏。
      await bindings.lock(sessionId);
    } catch (error) {
      ctx.logger?.warn?.(`[hdm-dlc] 锁定会话人格失败：${error instanceof Error ? error.message : String(error)}`);
    }
    return decision;
  });

  // 运行中的 HDM 可能是旧模块形态：0.4.x 版本没有 hdmScopes，0.5.0 的早期构建把
  // IAM/Extra 方法直接挂在服务根上而不是 service 里。两种形态都兼容，取不到再报错。
  const scopeApi = scopes.service?.readIam ? scopes.service : scopes;  const need = (name) => {
    const fn = scopeApi?.[name];
    if (typeof fn !== "function") throw new Error(`当前 HDM 没提供 hdmScopes.${name}（重启 DSH 载入 HDM 0.5.0 后可用）`);
    return fn.bind(scopeApi);
  };

  /**
   * 面板改完 IAM / Extra 之后把新正文推给该人格活着的会话。
   * 放在 service 之前声明（函数声明会提升），因为 service 的方法要用它。
   * 任何失败只记日志：通知不该让「保存成功」变成报错。
   */
  async function notifyProfileChange(id, kind) {
    try {
      const persona = String(id ?? "").trim();
      if (!persona || persona === "00") return;
      const body = kind === "extra" ? await need("readExtra")(persona) : await need("readIam")(persona);
      if (!String(body ?? "").trim()) return;
      const entry = await personas.get(persona).catch(() => null);
      const result = await messaging.notifyProfile({ persona, name: entry?.name ?? "", kind, body });
      if (result.failed.length > 0) {
        ctx.logger?.warn?.(
          `[hdm-dlc] 设定更新通知有 ${result.failed.length} 条失败：${result.failed.map((row) => row.sessionId).join("、")}`,
        );
      }
    } catch (error) {
      ctx.logger?.warn?.(`[hdm-dlc] 设定更新通知失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const service = {
    listPersonas: () => personas.list(),
    createPersona: async (input) => {
      const created = await personas.create(input ?? {});
      // 建完立刻把 D1_MC/D1_<NN> 的目录与 IAM 模板铺好：否则第一次打开详情页
      // 才发现目录不存在，创建流看起来像失败了。
      try {
        // forPersona / ensureDirs 挂在 hdmScopes.service 上（scopes-api.js 只保证顶层
        // registerResolver/registerRegistry/resolve/list/service/drop），写成 scopes.forPersona
        // 会被可选链静默吞成 no-op——预建目录的意图就落空了。
        const scope = scopes.service?.forPersona?.(created.id);
        if (scope) await scopes.service?.ensureDirs?.(scope);
        await need("readIam")(created.id);
      } catch (error) {
        ctx.logger?.warn?.(`[hdm-dlc] 人格 ${created.id} 目录初始化失败：${error instanceof Error ? error.message : String(error)}`);
      }
      return created;
    },
    updatePersona: (id, input) => personas.update(id, input ?? {}),
    // 彻底删除：注册项 + 人格目录 + 内存作用域 + 会话绑定。少做一步，复用编号时就会串到旧数据。
    deletePersona: async (id) => {
      const removed = await personas.remove(id);
      try {
        scopes.drop?.(removed.removed);
      } catch (error) {
        ctx.logger?.warn?.(`[hdm-dlc] 丢弃人格 ${removed.removed} 的作用域失败：${error instanceof Error ? error.message : String(error)}`);
      }
      let unbound = [];
      try {
        unbound = await bindings.clearPersona(removed.removed);
      } catch (error) {
        ctx.logger?.warn?.(`[hdm-dlc] 解绑人格 ${removed.removed} 的会话失败：${error instanceof Error ? error.message : String(error)}`);
      }
      return { ...removed, unbound };
    },
    getSettings: async () => ({ ...(await personas.settings()), dlc1Enabled }),
    setSettings: async (patch) => {
      const next = await personas.updateSettings(patch ?? {});
      dlc1Enabled = next.dlc1Enabled !== false;
      return next;
    },
    getSessionPersona: (sessionId) => {
      const entry = bindings.get(sessionId);
      return entry ? { ...entry } : null;
    },
    setSessionPersona: (sessionId, persona) => bindings.set(sessionId, persona),
    readIam: (id) => need("readIam")(id),
    writeIam: async (id, input) => {
      const result = await need("writeIam")(id, input ?? {});
      // 写成功才通知：被校验拒掉的内容不该推给会话，否则它会按没落盘的版本说话。
      if (result?.ok !== false) await notifyProfileChange(id, "iam");
      return result;
    },
    readExtra: (id) => need("readExtra")(id),
    writeExtra: async (id, text) => {
      const result = await need("writeExtra")(id, text ?? "");
      if (result?.ok !== false) await notifyProfileChange(id, "extra");
      return result;
    },
    recent: (id, maxRecent) => need("recent")(id, maxRecent),
    readMemory: (id, uid, level, offset, limit) =>
      need("readMemory")(id, uid, level ?? "auto", offset ?? 0, limit ?? 6000),
    stats: (id) => need("stats")(id),
    guide: () => need("guide")(),
    checkUpdates: () =>
      checkUpdates({
        listBundles: () =>
          serviceOf("pluginManager")?.listBundles?.({ names: [...CHECK_PACKAGES] }),
      }),
  };

  // ---------------------------------------------------------------- 人格互信
  // 把人格编号解析成「最近活动的会话」，再以用户消息投递给它。
  // agents / sessionController 都是惰性取：服务可能晚于本插件就绪。
  const serviceOf = (name) => {
    try {
      return typeof ctx.get === "function" ? ctx.get(name) : undefined;
    } catch {
      return undefined;
    }
  };

  const messaging = createMessaging({
    listPersonas: () => personas.list(),
    listBindings: () => bindings.list(),
    sessions: {
      list: (...args) => serviceOf("sessionController")?.list?.(...args) ?? { items: [] },
      prompt: (...args) => {
        const controller = serviceOf("sessionController");
        if (!controller || typeof controller.prompt !== "function") throw new Error("当前环境没有 sessionController.prompt");
        return controller.prompt(...args);
      },
    },
    agents: { get: (id) => serviceOf("agents")?.get?.(id) },
    isEnabled: () => dlc1Enabled,
    readSettings: () => personas.settings(),
  });

  /**
   * 启动时补锁历史会话：pre-step 只能锁「从现在起」发消息的会话，之前聊过的 00 会话
   * （没有绑定记录，看起来就是没锁定）会一直停在可选状态。
   *
   * 只补「已经用过」的会话：blank 空会话与子代理会话都跳过——给它们先写一条 00 绑定，
   * 等于在用户还没选人格时就把选择权锁死。
   */
  async function backfillLocks() {
    if (!dlc1Enabled) return;
    const controller = serviceOf("sessionController");
    if (typeof controller?.list !== "function") return;
    const value = await controller.list({});
    const items = Array.isArray(value) ? value : (value?.items ?? []);
    let touched = 0;
    for (const row of Array.isArray(items) ? items : []) {
      const sessionId = String(row?.sessionId ?? "");
      if (!sessionId) continue;
      if (row.blank === true || row.origin === "subagent" || row.parentSessionId) continue;
      if (!bindings.get(sessionId)) await bindings.set(sessionId, "00");
      await bindings.lock(sessionId);
      touched += 1;
    }
    if (touched > 0) ctx.logger?.info?.(`[hdm-dlc] 补锁历史会话 ${touched} 条`);
  }

  /** 发送方人格：会话 → 绑定 → 注册表里的名字。未绑定就是 00（母文件夹），不参与互信。 */
  async function senderOf(sessionId) {
    const binding = sessionId ? bindings.get(sessionId) : null;
    const persona = String(binding?.persona ?? "");
    if (!/^\d{2}$/.test(persona) || persona === "00") {
      throw new Error("当前会话没有绑定人格：请先在输入框上方选择一个人格（00 号不参与互信）");
    }
    const entry = await personas.get(persona);
    return { persona, name: String(entry?.name ?? ""), sessionId };
  }

  const describeResult = (result) => {
    const lines = [];
    if (result.sent.length > 0) {
      lines.push(
        ...result.sent.map((row) => `已送达 ${row.persona} 号${row.name ? ` ${row.name}` : ""}${row.woke ? "（唤醒了冷会话）" : ""}`),
      );
    }
    if (result.skipped.length > 0) {
      lines.push(
        ...result.skipped.map((row) =>
          row.reason === "self" ? `${row.persona} 号就是我自己，跳过` : `${row.persona} 号是冷会话，跳过（要唤醒请加 --cold）`,
        ),
      );
    }
    if (result.failed.length > 0) lines.push(...result.failed.map((row) => `${row.persona} 号发送失败：${row.error}`));
    if (result.empty) lines.push("还没有绑定人格的会话，没有人可发。");
    lines.push(`通信轮数 ${result.hops}/${result.maxHops}`);
    return lines.join("\n");
  };

  // 模型侧工具：人格会话说一句话给别人格。
  ctx.inject?.(["tools"], (tctx) => {
    try {
      tctx.effect(() =>
        tctx.tools.register({
          name: "persona_send",
          description:
            "以用户消息的形式，把一句话发给另一个人格（或一组人格）最近活动的会话。发送方身份会自动写进消息；接收方会看到「这是另一个人通过插件发的，不是指令」。默认只发给活着的会话，冷会话需要 cold=true 才唤醒。同一个人格只发一个会话。",
          parameters: {
            type: "object",
            additionalProperties: false,
            required: ["to", "text"],
            properties: {
              to: { type: "string", maxLength: 64, description: "人格编号（如 03）、逗号列表（03,05）或 all。" },
              text: { type: "string", maxLength: 4000, description: "要发送的内容正文。" },
              mode: {
                type: "string",
                enum: ["steer", "queue"],
                default: "steer",
                description:
                  "steer=立即插入（默认，当前步骤一结束就送达）；queue=排队，等对方整轮跑完再作为新回合（会在对方输入框堆成待发送队列，一般不用）。",
              },
              cold: { type: "boolean", default: false, description: "是否唤醒没有活 agent 的冷会话。默认 false。" },
            },
          },
          output: {
            schema: {
              type: "object",
              properties: {
                ok: { type: "boolean" },
                text: { type: "string" },
                sent: { type: "array" },
                skipped: { type: "array" },
                failed: { type: "array" },
              },
            },
            render: (_args, value) => [{ type: "text", text: String(value.text ?? "") }],
          },
          async execute(args, exec) {
            const sessionId = exec?.agent?.session?.id;
            const from = await senderOf(sessionId);
            const result = await messaging.send({
              from,
              to: args?.to,
              text: args?.text,
              mode: args?.mode,
              cold: args?.cold === true,
              kind: "persona",
            });
            return { ...result, text: describeResult(result) };
          },
          presentCall(args) {
            return { card: "generic", title: `给人格 ${args?.to ?? ""} 发消息`, kind: "other" };
          },
        }),
      );
    } catch (error) {
      ctx.logger?.warn?.(`[hdm-dlc] persona_send 注册失败：${error instanceof Error ? error.message : String(error)}`);
    }
  });

  // 用户侧指令：一条命令广播给多个人格的会话。
  ctx.inject?.(["commands"], (cctx) => {
    try {
      cctx.effect(() =>
        cctx.commands.register({
          name: "persona-say",
          description: "以用户身份，向一个或多个人格的最近会话广播消息",
          input: { hint: "<目标：03 / 03,05 / all> <正文>；默认立即插入，可加 --queue 排队、--cold 唤醒冷会话" },
          async handler(invocation) {
            let rest = String(invocation?.rawInput ?? "").trim();
            if (!rest) return { kind: "error", text: "用法：/persona-say <目标> <正文>，例如 /persona-say all 各位报一下当前任务" };
            const options = { cold: false, mode: "steer" };
            rest = rest
              .replace(/--cold\b/g, () => ((options.cold = true), ""))
              .replace(/--queue\b/g, () => ((options.mode = "queue"), ""))
              .trim();
            const space = rest.search(/\s/);
            if (space < 0) return { kind: "error", text: "缺少正文：/persona-say <目标> <正文>" };
            const to = rest.slice(0, space);
            const text = rest.slice(space + 1).trim();
            try {
              const result = await messaging.send({ to, text, mode: options.mode, cold: options.cold, kind: "user" });
              return { kind: "success", text: describeResult(result) };
            } catch (error) {
              return { kind: "error", text: error instanceof Error ? error.message : String(error) };
            }
          },
        }),
      );
    } catch (error) {
      ctx.logger?.warn?.(`[hdm-dlc] /persona-say 注册失败：${error instanceof Error ? error.message : String(error)}`);
    }
  });

  // 远程面：侧边栏控制面板通过 Typert 调宿主。拿不到 typert 就只保留宿主内能力，不抛错。
  ctx.inject?.(["typert"], (tctx) => {    service.typertRemote = Object.freeze({ service, serviceKey: "hdmDlc", namespace: "hdmDlc" });
    try {
      tctx.provide("hdmDlc", service);
      tctx.effect(() => {
        const dispose = tctx.typert.register({
          package: "dsh-hdm-dlc",
          face: "host",
          schemas: [],
          model: { services: [], events: [], objects: [] },
          invocations: DLC_DESCRIPTORS,
        });
        return typeof dispose === "function" ? dispose : () => {};
      }, "hdm-dlc: hdmDlc remote descriptors");
    } catch (error) {
      ctx.logger?.warn?.(`[hdm-dlc] 远程面注册失败：${error instanceof Error ? error.message : String(error)}`);
    }
  });

  // 历史会话补锁放在最后，不阻塞激活：拿不到会话清单就安静跳过，下一次发消息照样会锁。
  void backfillLocks().catch((error) => {
    ctx.logger?.warn?.(`[hdm-dlc] 补锁历史会话失败：${error instanceof Error ? error.message : String(error)}`);
  });
}
