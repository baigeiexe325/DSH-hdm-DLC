// 会话→人格绑定（DLC 自己持有）：<母文件夹>/D1_MC/sessions.json。
//
// 形状 {version:1, sessions:{[sessionId]:{persona, locked, lockedAt}}}。
// `locked` 是「这条会话已经用过人格了」的一次性置位：锁定后不允许再改人格，
// 因为记忆已经按旧人格写进去了，切人格会让同一段对话写进两个库。
// 绑定缓存在进程内，`get()` 是同步的——HDM 的 registerResolver 要求同步返回人格号。
// 纯 ESM、零第三方依赖；写入用「临时文件 + rename」原子替换，进程内用一条 Promise 链互斥。

import fs from "node:fs/promises";
import path from "node:path";

const DLC1_DIR = "D1_MC";
const FILE_NAME = "sessions.json";
const ID_RE = /^\d{2}$/;

function normalizePersona(id) {
  const text = String(id ?? "").trim();
  if (!ID_RE.test(text)) throw new Error(`非法人格号：${id}（应为两位数字 00~99）`);
  return text;
}

function normalizeEntry(raw) {
  const persona = String(raw?.persona ?? "").trim();
  if (!ID_RE.test(persona)) return null;
  return {
    persona,
    locked: raw?.locked === true,
    lockedAt: typeof raw?.lockedAt === "string" && raw.lockedAt ? raw.lockedAt : null,
  };
}

/**
 * 建一个绑定表实例。
 * @param {{baseHome: string}} options 母文件夹（HDM 的 homeDir）。
 */
export function createBindings({ baseHome } = {}) {
  const base = path.resolve(String(baseHome ?? ""));
  const file = path.join(base, DLC1_DIR, FILE_NAME);
  /** @type {Map<string, {persona: string, locked: boolean, lockedAt: string | null}>} */
  const sessions = new Map();

  let queue = Promise.resolve();
  function withLock(run) {
    const next = queue.then(run, run);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function snapshot() {
    return Object.fromEntries([...sessions.entries()]);
  }

  async function write() {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
    await fs.writeFile(temp, `${JSON.stringify({ version: 1, sessions: snapshot() }, null, 2)}\n`, "utf8");
    await fs.rename(temp, file);
  }

  return {
    baseHome: base,
    file,

    /**
     * 从磁盘灌进内存缓存。文件不存在按空表处理；JSON 坏掉直接抛，
     * 让调用方停用插件——带着空表继续跑会在下一次写入时覆盖掉用户的绑定。
     */
    async load() {
      let text;
      try {
        text = await fs.readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") {
          sessions.clear();
          return { sessions: 0 };
        }
        throw error;
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`sessions.json 不是合法 JSON：${file}`);
      }
      sessions.clear();
      const rows = data?.sessions && typeof data.sessions === "object" ? data.sessions : {};
      for (const [sessionId, value] of Object.entries(rows)) {
        const key = String(sessionId ?? "").trim();
        const entry = normalizeEntry(value);
        if (key && entry) sessions.set(key, entry);
      }
      return { sessions: sessions.size };
    },

    /** 某会话的绑定条目（同步，来自内存缓存）；没有绑定返回 undefined。 */
    get(sessionId) {
      const key = String(sessionId ?? "").trim();
      return key ? sessions.get(key) : undefined;
    },

    /** 改绑人格：已 locked 的会话直接抛错，错误信息带 session_locked。 */
    async set(sessionId, persona) {
      const key = String(sessionId ?? "").trim();
      if (!key) throw new Error("sessionId 必填");
      const nextPersona = normalizePersona(persona);
      return withLock(async () => {
        const current = sessions.get(key);
        if (current?.locked) {
          throw new Error(`session_locked：会话已锁定人格 ${current.persona}，本会话内不可再切换`);
        }
        const entry = { persona: nextPersona, locked: false, lockedAt: null };
        sessions.set(key, entry);
        await write();
        return entry;
      });
    },

    /** 置位锁定（只置一次）；没有绑定或已锁定时是空操作。 */
    async lock(sessionId) {
      const key = String(sessionId ?? "").trim();
      if (!key) return null;
      return withLock(async () => {
        const current = sessions.get(key);
        if (!current || current.locked) return current ?? null;
        current.locked = true;
        current.lockedAt = new Date().toISOString();
        await write();
        return current;
      });
    },

    /** 全部绑定：`[{sessionId, persona, locked, lockedAt}]`，按 sessionId 升序。 */
    list() {
      return [...sessions.entries()]
        .map(([sessionId, entry]) => ({ sessionId, ...entry }))
        .sort((left, right) => left.sessionId.localeCompare(right.sessionId));
    },

    /**
     * 解绑所有指向该人格的会话（删人格时调用）：不解绑的话，复用同号的会话会继承旧绑定与锁定状态。
     * 返回被解绑的 sessionId 列表。
     */
    async clearPersona(persona) {
      const target = String(persona ?? "").trim();
      if (!target) return [];
      return withLock(async () => {
        const cleared = [];
        for (const [sessionId, entry] of [...sessions.entries()]) {
          if (entry.persona !== target) continue;
          sessions.delete(sessionId);
          cleared.push(sessionId);
        }
        if (cleared.length > 0) await write();
        return cleared;
      });
    },
  };
}
