// DLC 远程面描述符（Typert invocation descriptors）。
//
// 纯数据模块：不 import node:*，客户端半可以把同样的字面量内联进去（HDM 的 client.js 就是这么做的）。
// 端点 id 形如 `dsh-hdm-dlc#hdmDlc/<method>`；namespace 与 serviceKey 都是 `hdmDlc`。
//
// 参数约定：每个宿主方法参数对应一个 wire 字段，名字与宿主参数同名。
// 可选参数标 acceptsUndefined，客户端少传就是 undefined，由宿主实现补默认值。
// docs/DETAIL.md 的「远程面契约」逐条列出这些 wire 名，客户端半照抄即可。

const jsonCodec = (name) => ({
  mode: "strict",
  typeSymbol: `dsh-hdm-dlc#${name}`,
  create: () => ({ parse: (value) => value }),
});

const RESULT = jsonCodec("HdmDlcResult");

/** 一个必填 JSON 参数。 */
function json(wire, typeName) {
  return { name: wire, wire, source: "json", codec: jsonCodec(typeName) };
}

/** 一个可选 JSON 参数：wire 字段缺席时解码成 undefined。 */
function optionalJson(wire, typeName) {
  return { ...json(wire, typeName), acceptsUndefined: true };
}

function method(name, parameters = []) {
  return {
    id: `dsh-hdm-dlc#hdmDlc/${name}`,
    service: "hdmDlc",
    namespace: "hdmDlc",
    method: name,
    invocation: { kind: "direct" },
    result: RESULT,
    parameters,
  };
}

const ID = () => json("id", "PersonaId");

/** 17 个端点：人格 CRUD、会话绑定、IAM/Extra/最近/统计/指南、DLC 开关、版本检查。 */
export const DLC_DESCRIPTORS = Object.freeze([
  method("listPersonas"),
  method("getSettings"),
  method("setSettings", [json("patch", "DlcSettingsPatch")]),
  method("createPersona", [json("input", "PersonaDraft")]),
  method("updatePersona", [ID(), json("input", "PersonaPatch")]),
  method("deletePersona", [ID()]),
  method("getSessionPersona", [json("sessionId", "SessionId")]),
  method("setSessionPersona", [json("sessionId", "SessionId"), json("persona", "PersonaId")]),
  method("readIam", [ID()]),
  method("writeIam", [ID(), json("input", "IamWrite")]),
  method("readExtra", [ID()]),
  method("writeExtra", [ID(), json("text", "ExtraText")]),
  method("recent", [ID(), optionalJson("maxRecent", "MaxRecent")]),
  method("readMemory", [
    ID(),
    json("uid", "MemoryUid"),
    optionalJson("level", "MemoryLevel"),
    optionalJson("offset", "Offset"),
    optionalJson("limit", "Limit"),
  ]),
  method("stats", [ID()]),
  method("guide"),
  method("checkUpdates"),
]);

/** 客户端 `remote.$mount()` 的入参形态（与 dsh-ops / hdm 一致）。 */
export const DLC_REMOTE = Object.freeze({ package: "dsh-hdm-dlc", descriptors: DLC_DESCRIPTORS });
