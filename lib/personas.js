// 人格注册表（DLC 自己持有）：<母文件夹>/D1_MC/personas.json。
//
// 只做注册表本身：编号、名字、日记开关、Extra 字数上限。人格目录、IAM、Extra、
// 记忆都由 HDM 按人格号自己开（`hdmScopes`），这里不复制任何记忆逻辑。
// 00 号是隐式的：不落盘、不可删、不可改名，只作为读操作的只读条目出现。
// 纯 ESM、零第三方依赖；写入用「临时文件 + rename」原子替换，进程内用一条 Promise 链互斥。

import fs from "node:fs/promises";
import path from "node:path";

/** 人格根目录名（与 HDM 的 DLC1_DIR 一致）。 */
const DLC1_DIR = "D1_MC";
const FILE_NAME = "personas.json";
const ID_RE = /^\d{2}$/;

/** 00 号的只读条目：不写进 personas.json，只让面板有个「默认」可显示。 */
export const IMPLICIT_PERSONA = Object.freeze({
  id: "00",
  name: "默认",
  diaryEnabled: true,
  extraChars: 0,
  implicit: true,
});

/** settings 的默认值：DLC1 开关与人格互信的最大通信轮数。存进 personas.json，与人格列表同一次原子写。 */
export const DEFAULT_SETTINGS = Object.freeze({ dlc1Enabled: true, maxHops: 10 });
/** 最大通信轮数的合法范围（与 messaging.js 的 MAX_HOPS_RANGE 同源，这里独立一份避免循环依赖）。 */
export const MAX_HOPS_RANGE = Object.freeze([2, 100]);

/** 把任意输入钳成合法的最大轮数；非法值回落默认 10。 */
export function normalizeMaxHops(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_SETTINGS.maxHops;
  return Math.min(MAX_HOPS_RANGE[1], Math.max(MAX_HOPS_RANGE[0], Math.round(number)));
}
/** 校验人格号：两位十进制，01~99 可写；00 由调用方单独拦。 */
export function normalizePersonaId(id) {
  const text = String(id ?? "").trim();
  if (!ID_RE.test(text)) throw new Error(`非法人格号：${id}（应为两位数字 00~99）`);
  return text;
}

function normalizeName(name) {
  const text = String(name ?? "").trim();
  if (!text) throw new Error("人格名必填");
  return text;
}

function normalizeExtraChars(value) {
  if (value === undefined || value === null || value === "") return 0;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error(`extraChars 必须是非负数：${value}`);
  return Math.floor(number);
}

/** 一条合法的磁盘条目；字段缺省按默认值补齐。 */
function normalizeEntry(raw, index) {
  if (!raw || typeof raw !== "object") throw new Error(`personas.json 第 ${index + 1} 条不是对象`);
  const id = String(raw.id ?? "").trim();
  if (!ID_RE.test(id) || id === "00") throw new Error(`personas.json 第 ${index + 1} 条的人格号非法：${raw.id}`);
  return {
    id,
    name: normalizeName(raw.name),
    diaryEnabled: raw.diaryEnabled !== false,
    extraChars: normalizeExtraChars(raw.extraChars),
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

function byId(left, right) {
  return left.id.localeCompare(right.id);
}

/** 合并默认值并逐项校验：磁盘上的值可能是手改的字符串或越界数字。 */
function normalizeSettings(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === "object" ? raw : {}) };
  return { ...merged, dlc1Enabled: merged.dlc1Enabled !== false, maxHops: normalizeMaxHops(merged.maxHops) };
}

/**
 * 建一个注册表实例。
 * @param {{baseHome: string}} options 母文件夹（HDM 的 homeDir）。
 */
export function createPersonas({ baseHome } = {}) {
  const base = path.resolve(String(baseHome ?? ""));
  const file = path.join(base, DLC1_DIR, FILE_NAME);

  // 进程内互斥：所有读改写串行，避免两次 create 抢到同一个编号。
  let queue = Promise.resolve();
  function withLock(run) {
    const next = queue.then(run, run);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function read() {
    let text;
    try {
      text = await fs.readFile(file, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return { version: 1, personas: [], settings: { ...DEFAULT_SETTINGS } };
      throw error;
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`personas.json 不是合法 JSON：${file}`);
    }
    const list = Array.isArray(data?.personas) ? data.personas : [];
    const personas = list.map(normalizeEntry).sort(byId);
    const settings = normalizeSettings(data?.settings);
    const seen = new Set();
    for (const entry of personas) {
      if (seen.has(entry.id)) throw new Error(`personas.json 人格号重复：${entry.id}`);
      seen.add(entry.id);
    }
    return { version: 1, personas, settings };
  }

  async function write(data) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
    await fs.writeFile(
      temp,
      `${JSON.stringify({ version: 1, settings: { ...DEFAULT_SETTINGS, ...(data.settings ?? {}) }, personas: data.personas }, null, 2)}\n`,
      "utf8",
    );
    await fs.rename(temp, file);
  }

  /**
   * 目录里有没有真实内容（记忆/日记/事件/意象/人物/非空 Extra）。
   * 只看「目录存在」不够：HDM 的定时器会往任何已存在的 D1_<NN> 里写 state/，
   * 于是删掉的人格只留下 state/ 空壳，却被当成「已占用」，号段被永久占住
   * （实测：删掉 01~04 后新建人格直接从 05 开始）。
   * 判据与 HDM 的 personaDirHasData 同源；DLC 不 import HDM 内部模块，所以各写一份。
   */
  async function dirHasData(dir) {
    for (const sub of ["memory", "diary", "Events", "Imagery", "characters"]) {
      try {
        if ((await fs.readdir(path.join(dir, sub))).length > 0) return true;
      } catch {
        /* 没有该子目录 */
      }
    }
    try {
      for (const name of await fs.readdir(dir)) {
        if (!/^D1_\d{2}_Extra$/.test(name)) continue;
        if ((await fs.readdir(path.join(dir, name))).length > 0) return true;
      }
    } catch {
      /* 读不到就当没有内容 */
    }
    return false;
  }

  /** 磁盘上已被**真实数据**占用的编号；只有 state/ 空壳的目录不算。 */
  async function existingDirIds() {
    let entries;
    try {
      entries = await fs.readdir(path.join(base, DLC1_DIR), { withFileTypes: true });
    } catch {
      return [];
    }
    const ids = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const match = /^D1_(\d{2})$/.exec(entry.name);
      if (!match) continue;
      if (!(await dirHasData(path.join(base, DLC1_DIR, entry.name)))) continue;
      ids.push(Number(match[1]));
    }
    return ids;
  }

  /** 下一个编号：1~99 里最小的空号（注册表与有内容的目录算占用），删除后编号可回收复用。 */
  async function nextIdOf(personas) {
    const used = new Set(personas.map((entry) => Number(entry.id)));
    for (const entry of await existingDirIds()) used.add(entry);
    for (let at = 1; at <= 99; at += 1) if (!used.has(at)) return String(at).padStart(2, "0");
    throw new Error("人格号已用尽（01~99）");
  }

  return {
    baseHome: base,
    file,

    /** 全部已注册人格（01+，按编号升序）；00 不在这里。 */
    async list() {
      return (await read()).personas;
    },

    /** DLC 设置（目前只有 dlc1Enabled）。 */
    async settings() {
      return (await read()).settings;
    },

    /** 改设置；返回合并后的完整设置。 */
    async updateSettings(patch = {}) {
      return withLock(async () => {
        const data = await read();
        const next = { ...DEFAULT_SETTINGS, ...data.settings };
        if (patch?.dlc1Enabled !== undefined) next.dlc1Enabled = patch.dlc1Enabled !== false;
        if (patch?.maxHops !== undefined) next.maxHops = normalizeMaxHops(patch.maxHops);
        await write({ version: 1, settings: next, personas: data.personas });
        return next;
      });
    },

    /** 单条：00 返回只读隐式条目，01+ 返回磁盘条目，没有则 null。 */
    async get(id) {
      const cleanId = normalizePersonaId(id);
      if (cleanId === "00") return { ...IMPLICIT_PERSONA };
      return (await read()).personas.find((entry) => entry.id === cleanId) ?? null;
    },

    /** 下一个会分配到的编号（只读，不占用）。 */
    async nextId() {
      return withLock(async () => nextIdOf((await read()).personas));
    },

    /** 新建：编号自动递增、名字必填且唯一。 */
    async create(input = {}) {
      const name = normalizeName(input?.name);
      return withLock(async () => {
        const data = await read();
        if (data.personas.some((entry) => entry.name === name)) throw new Error(`人格名重复：${name}`);
        const id = await nextIdOf(data.personas);
        const at = new Date().toISOString();
        const entry = {
          id,
          name,
          diaryEnabled: input?.diaryEnabled !== false,
          extraChars: normalizeExtraChars(input?.extraChars),
          createdAt: at,
          updatedAt: at,
        };
        data.personas.push(entry);
        data.personas.sort(byId);
        await write(data);
        return entry;
      });
    },

    /** 改名字 / 日记开关 / Extra 上限；编号不可改，00 不可改。 */
    async update(id, input = {}) {
      const cleanId = normalizePersonaId(id);
      if (cleanId === "00") throw new Error("00 号是隐式人格，不可修改");
      return withLock(async () => {
        const data = await read();
        const index = data.personas.findIndex((entry) => entry.id === cleanId);
        if (index < 0) throw new Error(`找不到人格 ${cleanId}`);
        const current = data.personas[index];
        const next = { ...current };
        if (input?.name !== undefined) {
          const name = normalizeName(input.name);
          if (data.personas.some((entry, at) => at !== index && entry.name === name)) {
            throw new Error(`人格名重复：${name}`);
          }
          next.name = name;
        }
        if (input?.diaryEnabled !== undefined) next.diaryEnabled = input.diaryEnabled !== false;
        if (input?.extraChars !== undefined) next.extraChars = normalizeExtraChars(input.extraChars);
        next.updatedAt = new Date().toISOString();
        data.personas[index] = next;
        await write(data);
        return next;
      });
    },

    /**
     * 彻底删除：先删注册项，再删整个人格目录（记忆 / IAM / Extra / 日记 / 事件档案都在里面）。
     * 删完编号即可回收复用。00 不可删。数据目录不存在不算失败。
     */
    async remove(id) {
      const cleanId = normalizePersonaId(id);
      if (cleanId === "00") throw new Error("00 号是隐式人格，不可删除");
      return withLock(async () => {
        const data = await read();
        const kept = data.personas.filter((entry) => entry.id !== cleanId);
        if (kept.length === data.personas.length) throw new Error(`找不到人格 ${cleanId}`);
        await write({ version: 1, settings: data.settings, personas: kept });
        const dir = path.join(base, DLC1_DIR, `D1_${cleanId}`);
        await fs.rm(dir, { recursive: true, force: true });
        return { ok: true, removed: cleanId, dir };
      });
    },
  };
}
