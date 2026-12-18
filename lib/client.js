// HDM-DLC Web UI（Client 半）：侧边栏「HDM-控制」与「复数人格」两个面板，以及输入框上方的人格选择器。
//
// 数据通道：
// - 人格 / 会话绑定 / IAM / Extra / 最近记忆 / 统计 / 更新检查：本插件的 Typert 远程面（ctx.remote.hdmDlc）。
// - HDM 设置镜像：宿主 ui-settings 的 configForms（ns 是 profile 条目 id，本插件里 HDM 的 patch id 是 "hdm"），
//   与 HDM 自己的设置页走同一条 describe/mutate 通道，所以面板里的开关就是真配置。
// 拿不到任何一条通道都只降级显示原因，不抛错、不白屏。

window.__ModuleLoader__.load({
  id: "dsh-hdm-dlc",
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    // 与 lib/remote.js 同构的字面量：bundle 是手写 CJS，不能 require 宿主模块。
    const jsonCodec = (name) => ({
      mode: "strict",
      typeSymbol: `dsh-hdm-dlc#${name}`,
      create: () => ({ parse: (value) => value }),
    });
    const RESULT = jsonCodec("HdmDlcResult");
    const json = (wire, typeName) => ({ name: wire, wire, source: "json", codec: jsonCodec(typeName) });
    const optionalJson = (wire, typeName) => ({ ...json(wire, typeName), acceptsUndefined: true });
    const method = (name, parameters = []) => ({
      id: `dsh-hdm-dlc#hdmDlc/${name}`,
      service: "hdmDlc",
      namespace: "hdmDlc",
      method: name,
      invocation: { kind: "direct" },
      result: RESULT,
      parameters,
    });
    const ID = () => json("id", "PersonaId");
    const DLC_REMOTE = Object.freeze({
      package: "dsh-hdm-dlc",
      descriptors: [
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
      ],
    });

    /** store 未就绪时的稳定快照：useSyncExternalStore 要求引用不变。 */
    const EMPTY_REMOTE = Object.freeze({ status: "loading", api: null, error: null });

    const CSS = `
/* 主面板的父容器不一定给确定高度：height:100% 拿不到时用 max-height 兜底，保证能滚动。 */
.dlc-page{display:flex;flex-direction:column;gap:12px;width:100%;max-width:860px;margin:0 auto;padding:2px 0 12px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55;box-sizing:border-box;height:100%;max-height:calc(100vh - 96px);overflow-y:auto;overscroll-behavior:contain}
.dlc-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:6px 12px}
/* 标题块的 min-width:0 是关键：没有它，长副标题的 min-content 会把右侧按钮顶出可视区，
   看起来就像「新建人格」按钮不存在（实测窄栏时的真实现象）。 */
.dlc-head>div{min-width:0}
.dlc-title{margin:0;font-size:16px;font-weight:600}
.dlc-sub{margin:2px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dlc-card{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:0 16px}
.dlc-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0 8px}
.dlc-card-title{margin:0;font-size:13px;font-weight:600}
.dlc-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;column-gap:16px;padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.dlc-row:last-child{border-bottom:0}
.dlc-row.stacked{grid-template-columns:minmax(0,1fr);row-gap:8px}
/* 名称与摘要各占一行：两者都是 inline 时会粘成一行，hint 的 margin-top 也不生效。
   flex 列 + min-width:0 同时用于人格列表行、最近记忆行与设置行。 */
.dlc-text{display:flex;flex-direction:column;min-width:0}
.dlc-name{font-weight:550;word-break:break-word}
.dlc-hint{margin-top:2px;font-size:12px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dlc-input{display:block;width:100%;min-width:0;box-sizing:border-box;padding:6px 10px;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:8px}
.dlc-input:focus{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 40%,transparent);outline-offset:1px}
.dlc-input:disabled{opacity:.55;cursor:not-allowed}
/* 数值控件：与 HDM 设置页同形——阈值用滑杆带百分比，整数用窄输入带单位。 */
.dlc-range-cell{display:flex;align-items:center;gap:10px;width:200px;max-width:46vw}
.dlc-range{flex:1 1 auto;min-width:0;width:100%;height:22px;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}
.dlc-range:disabled{opacity:.5;cursor:not-allowed}
.dlc-value{flex:none;width:42px;text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.dlc-num{display:flex;align-items:center;gap:6px}
.dlc-num .dlc-input{width:96px;text-align:right}
.dlc-note{margin:8px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary)}
/* 数据通道自检行：面板读不到东西时，这一行给的是可复制的现场，而不是「没有报错」。 */
.dlc-diag{margin:2px 0 0;font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dlc-diag b{font-weight:600;color:var(--dsw-alias-label-primary)}
.dlc-textarea{min-height:160px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;line-height:1.6}
.dlc-switch{position:relative;flex:none;width:40px;height:22px;padding:0;border:0;border-radius:11px;background:var(--dsw-alias-state-idle-primary);cursor:pointer;transition:background .15s ease}
.dlc-switch::after{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-bg-base);box-shadow:0 0 0 1px rgba(0,0,0,.12),0 1px 2px rgba(0,0,0,.25);transition:transform .15s ease}
.dlc-switch[data-on="true"]{background:var(--dsw-alias-brand-primary)}
.dlc-switch[data-on="true"]::after{transform:translateX(18px)}
.dlc-switch:disabled{opacity:.5;cursor:not-allowed}
.dlc-btn{padding:6px 14px;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;cursor:pointer;white-space:nowrap}
.dlc-btn:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary)}
.dlc-btn.primary{color:var(--dsw-alias-bg-base);background:var(--dsw-alias-brand-primary);border-color:transparent}
.dlc-btn.danger{color:var(--dsw-alias-state-error-primary)}
.dlc-btn.small{padding:3px 10px;font-size:12px}
.dlc-btn:disabled{opacity:.5;cursor:not-allowed}
.dlc-actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.dlc-status{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dlc-status.ok{color:var(--dsw-alias-state-success-primary)}
.dlc-status.error{color:var(--dsw-alias-state-error-primary)}
.dlc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:10px;padding:12px 0}
.dlc-stat{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 10px;background:var(--dsw-alias-bg-base)}
.dlc-stat b{display:block;font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
.dlc-stat span{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dlc-list{display:flex;flex-direction:column}
/* 行不再用 <button>：行内还有删除按钮，button 套 button 是非法 DOM，点击会串。 */
.dlc-item{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:12px;padding:10px 0;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);cursor:pointer;background:none;text-align:left;font:inherit;color:inherit;width:100%}
.dlc-item:hover{background:var(--dsw-alias-bg-layer-2)}
.dlc-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dlc-item:last-child{border-bottom:0}
/* 新建入口：列表里一条常驻虚线行，比只在标题栏放按钮更难被忽略。 */
.dlc-add{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;margin:10px 0 2px;padding:8px 12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;background:none;font:inherit;font-size:13px;color:var(--dsw-alias-label-primary);cursor:pointer}
.dlc-add:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.dlc-add:disabled{opacity:.55;cursor:not-allowed}
.dlc-badge{flex:none;min-width:34px;text-align:center;padding:2px 8px;border-radius:999px;font-size:12px;font-variant-numeric:tabular-nums;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.dlc-badge.default{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent);color:var(--dsw-alias-brand-primary)}
.dlc-pre{margin:0;padding:10px 12px;max-height:420px;overflow:auto;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.6;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:8px}
/* 阅读记事本：紧跟在所属记忆行之后，上下留一点气口。 */
.dlc-reader{padding:4px 0 10px}
.dlc-mask{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.38)}
/* 对话框：头部固定、正文滚动、页脚固定。之前整个卡片 overflow:auto，
   内容一高（IAM/Extra 两个 textarea）页脚就被推到可视区外，看起来像「没有创建按钮」。 */
.dlc-dialog{width:min(720px,100%);max-height:min(88vh,860px);overflow:hidden;display:flex;flex-direction:column;gap:10px;padding:18px 20px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 18px 48px rgba(0,0,0,.28)}
.dlc-body{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding-right:2px}
.dlc-foot{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding-top:12px;margin-top:4px;border-top:1px solid var(--dsw-alias-border-l1)}
.dlc-tabs{display:flex;flex-wrap:wrap;gap:6px;padding:2px 0}
.dlc-tab{padding:5px 12px;border-radius:999px;border:1px solid transparent;background:transparent;font:inherit;font-size:12.5px;cursor:pointer;color:var(--dsw-alias-label-secondary)}
.dlc-tab[data-on="true"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l1)}
/* 与输入框同宽居中：dock 槽是全宽容器，直接 align-self:flex-start 会贴到最左。
   宽度算法沿用宿主 GoalBar：dock 列去掉两侧 clearance 与 4 个 inset，卡片再限 composer 卡片宽。 */
.dlc-dock{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));max-width:calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset));margin:0 auto;display:flex;justify-content:flex-start;padding:2px 0}
.dlc-picker{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);max-width:100%}
.dlc-picker select{font:inherit;font-size:12px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:2px 6px;max-width:220px}
.dlc-picker .lock{color:var(--dsw-alias-state-warning-primary)}
.dlc-spacer{flex:1 1 auto}
`;

    function softService(ctx, name) {
      try {
        return typeof ctx?.get === "function" ? ctx.get(name) : undefined;
      } catch {
        return undefined;
      }
    }

    function messageOf(error) {
      return error instanceof Error ? error.message : String(error ?? "未知错误");
    }

    /**
     * 远程面：`ctx.remote.$mount()` 返回 Promise，命名空间 `remote.hdmDlc` 要等它 resolve 后才出现。
     * 之前挂载后同步读，拿到的永远是 undefined——面板因此一直显示「拿不到插件宿主服务」。
     * 发布走订阅存储，面板用 useSyncExternalStore 订阅：apply 本身不改异步，避免 loader 不等 Promise 时丢注册。
     */
    function createRemoteStore() {
      let snapshot = { status: "loading", api: null, error: null };
      const listeners = new Set();
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        publish(next) {
          snapshot = next;
          for (const listener of [...listeners]) listener();
        },
      };
    }

    /**
     * Typert 远程面把成功结果包成 `{ok:true, value}`，失败包成 `{ok:false, error}`。
     * 面板只认裸值：不拆包时 stats 拿到的是信封本身，7 个格子全显示 undefined、
     * DLC 开关显示关闭（其实配置是开的）、listPersonas 不是数组——都是同一个原因。
     * 只拆「ok 是布尔值且带 value 键」的信封；checkUpdates 的 `{ok, items}` 与
     * IAM 的 `{ok, path, chars}` 原样返回，避免误伤业务自己的 ok 字段。
     */
    function unwrapApi(raw) {
      if (!raw || typeof raw !== "object") return null;
      const wrapped = {};
      for (const [key, value] of Object.entries(raw)) {
        wrapped[key] =
          typeof value === "function"
            ? async (...args) => {
                const response = await value(...args);
                if (response && typeof response === "object" && typeof response.ok === "boolean") {
                  if (!response.ok) {
                    throw new Error(String(response.error?.message ?? response.error ?? "宿主拒绝了这次调用"));
                  }
                  return "value" in response ? response.value : response;
                }
                return response;
              }
            : value;
      }
      return wrapped;
    }

    async function mountRemote(ctx, store) {
      let error = null;
      try {
        const remote = softService(ctx, "remote");
        if (remote && typeof remote.$mount === "function") {
          const dispose = await remote.$mount(DLC_REMOTE);
          if (typeof dispose === "function") {
            try {
              ctx.effect(() => dispose);
            } catch {
              /* 没有 effect 的上下文（测试替身）就不挂卸载 */
            }
          }
        }
      } catch (caught) {
        error = messageOf(caught);
        console.warn("[hdm-dlc] 远程面挂载失败：", caught);
      }
      const api = unwrapApi(
        softService(ctx, "remote.hdmDlc") ?? softService(ctx, "remote.dsh-hdm-dlc") ?? softService(ctx, "remote")?.hdmDlc ?? null,
      );
      if (!api && !error) error = "宿主没有挂出 remote.hdmDlc（插件宿主半可能未激活）。";
      store.publish({ status: api ? "ready" : "error", api: api && typeof api === "object" ? api : null, error });
      return api;
    }

    function Toggle(props) {
      const on = Boolean(props.value);
      return h("button", {
        type: "button",
        className: "dlc-switch",
        role: "switch",
        "aria-checked": on,
        "aria-label": props.label,
        "data-on": on ? "true" : "false",
        disabled: Boolean(props.disabled),
        onClick: () => props.onChange(!on),
      });
    }

    function Row(props) {
      return h(
        "div",
        { className: `dlc-row${props.stacked ? " stacked" : ""}` },
        h("div", { className: "dlc-text" }, h("div", { className: "dlc-name" }, props.label), props.hint ? h("div", { className: "dlc-hint" }, props.hint) : null),
        props.children,
      );
    }

    function Card(props) {
      return h(
        "div",
        { className: "dlc-card" },
        props.title
          ? h("div", { className: "dlc-card-head" }, h("h3", { className: "dlc-card-title" }, props.title), props.extra ?? null)
          : null,
        props.children,
      );
    }

    function Status(props) {
      if (!props.message) return null;
      return h("p", { className: `dlc-status${props.message.kind === "error" ? " error" : props.message.kind === "ok" ? " ok" : ""}` }, props.message.text);
    }

    /** 应用内确认框：不用 window.confirm（不可样式化，且会被宿主的对话框策略影响）。 */
    function ConfirmDialog(props) {
      return h(
        "div",
        { className: "dlc-mask", role: "dialog", "aria-modal": "true" },
        h("div", { className: "dlc-dialog" },
          h("div", { className: "dlc-head" }, h("h3", { className: "dlc-title" }, props.title)),
          h("div", { className: "dlc-body" }, ...(props.lines ?? []).map((line) => h("p", { className: "dlc-status", key: line }, line))),
          h("div", { className: "dlc-foot" },
            h("div", { className: "dlc-spacer" }),
            h("button", { type: "button", className: "dlc-btn", disabled: props.busy, onClick: props.onCancel }, "取消"),
            h("button", { type: "button", className: "dlc-btn danger", disabled: props.busy, onClick: props.onConfirm }, props.busy ? "删除中…" : "确认删除"),
          ),
        ),
      );
    }

    function StatsGrid(props) {
      const stats = props.stats;
      if (!stats) return h("p", { className: "dlc-status" }, props.empty ?? "暂无统计。");
      const cells = [
        ["记忆", stats.memories],
        ["覆盖天数", stats.days],
        ["最新", stats.latestDate || "—"],
        ["关键词", stats.keywords],
        ["日记", stats.diaryCount],
        ["IAM 字数", stats.iamChars],
        ["Extra 字数", stats.extraChars],
      ];
      return h(
        "div",
        { className: "dlc-grid" },
        ...cells.map(([label, value]) => h("div", { className: "dlc-stat", key: label }, h("b", null, String(value)), h("span", null, label))),
      );
    }

    // ---------------------------------------------------------------- HDM-控制

    /**
     * 面板只放常用项：完整配置项（60+ 个）留在 设置 → 插件 → HDM 的自动表单里。
     * 每项的 label / hint / 取值范围都照 HDM 自己的设置页（lib/client.js）抄，
     * 别在这里自创文案与控件：档位是 select、阈值是滑杆、整数带 min/max。
     */
    const CURATED = [
      { path: ["enabled"], label: "总开关", hint: "关闭后 HDM 的工具、注入与定时维护全部停用。", kind: "bool" },
      {
        path: ["save", "threshold"],
        label: "保存触发阈值",
        hint: "上下文压力达到该比例时提醒保存，0.01 ~ 0.95。",
        kind: "range",
        min: 0.01,
        max: 0.95,
        step: 0.01,
      },
      {
        path: ["autoRecall", "enabled"],
        label: "自动召回",
        hint: "L0 只给记忆词表、由模型自己决定何时检索；L1 用户回复时自动召回；L2 再加选方案时刻与子代理首步。",
        kind: "bool",
      },
      {
        path: ["autoRecall", "level"],
        label: "召回档位",
        hint: "决定什么时候自动检索记忆。",
        kind: "select",
        options: [
          ["0", "L0 · 只给词表"],
          ["1", "L1 · 用户回复时"],
          ["2", "L2 · 加选方案与子代理"],
        ],
      },
      { path: ["autoRecall", "topK"], label: "每条消息注入条数", hint: "自动召回单轮最多注入几条，1 ~ 10。", kind: "int", min: 1, max: 10, unit: "条" },
      {
        path: ["sharing", "enabled"],
        label: "跨会话共享",
        hint: "把其他会话的记忆交给当前会话；具体给多少由下面的档位决定。",
        kind: "bool",
      },
      {
        path: ["sharing", "level"],
        label: "共享档位",
        hint: "L1 只给 1h 内活跃会话的摘要；L2 再给 1h~24h 旧会话的 3 个 uid（自行 hdm_read）。档位 > 0 会自动打开共享开关。",
        kind: "select",
        options: [
          ["0", "关"],
          ["1", "L1 · 仅活跃会话"],
          ["2", "L2 · 加旧会话编号"],
        ],
      },
      { path: ["diary", "enabled"], label: "日记", hint: "每天 23:30 汇总当日记忆；模型不可用时回退为摘要。", kind: "bool" },
      { path: ["forget", "enabled"], label: "遗忘 / 顺序快照", hint: "第 2 天压缩为 L1、第 5 天压缩为 L0，永久豁免不受影响。", kind: "bool" },
      {
        path: ["idle", "enabled"],
        label: "空闲自动整理",
        hint: "对话空闲后把新增内容整理成一条记忆；没有新的用户对话就不会再次整理。",
        kind: "bool",
      },
      {
        path: ["idle", "checkMinutes"],
        label: "空闲扫描间隔",
        hint: "只决定多久检查一次，不影响整理门槛；默认 15 分钟。",
        kind: "int",
        min: 1,
        max: 1440,
        unit: "分",
      },
      {
        path: ["compaction", "memorize"],
        label: "压缩前先存记忆",
        hint: "执行 /compact 前先用维护模型把这段对话存成一条记忆，压缩后连同 IAM 交回下一步。",
        kind: "bool",
      },
    ];

    function clampInt(value, min, max) {
      const number = Number(value);
      if (!Number.isFinite(number)) return null;
      return Math.min(max, Math.max(min, Math.round(number)));
    }

    function readPath(value, path) {
      let node = value;
      for (const key of path) {
        if (node === null || node === undefined) return undefined;
        node = node[key];
      }
      return node;
    }

    function settingsModel(configForms) {
      const mirror = configForms.describe?.();
      if (!mirror || typeof mirror.getSnapshot !== "function") return null;
      const form = () => {
        try {
          return typeof configForms.get === "function" ? configForms.get("hdm") : null;
        } catch {
          return null;
        }
      };
      let cachedStore = null;
      let cached = { status: "loading", value: undefined, writable: false, ns: undefined };
      const snapshot = () => {
        const store = mirror.getSnapshot();
        if (store === cachedStore) return cached;
        cachedStore = store;
        const view = store?.view;
        const rows = Array.isArray(view?.namespaces) ? view.namespaces : [];
        const row = rows.find((item) => item?.ns === "hdm") ?? rows.find((item) => item?.ns === "include:hdm");
        cached = row
          ? { status: "ready", value: row.value, writable: view.writable !== false, ns: row.ns }
          : { status: view ? "unavailable" : "loading", value: undefined, writable: view?.writable !== false, ns: undefined };
        return cached;
      };
      return {
        subscribe(listener) {
          const off = mirror.subscribe(listener);
          return () => off?.();
        },
        snapshot,
        reload: () => mirror.ensure?.() ?? mirror.load?.(),
        async save(ops) {
          const target = form();
          if (!target || typeof target.mutate !== "function") throw new Error("设置服务不支持写入");
          const accepted = await target.mutate(ops);
          if (accepted === false) throw new Error("宿主拒绝了这次保存（配置可能刚被别处改过），请重新读取后重试。");
        },
      };
    }

    function useRemote(props) {
      const store = props.store;
      const subscribe = React.useCallback((listener) => (store ? store.subscribe(listener) : () => {}), [store]);
      const getSnapshot = React.useCallback(() => (store ? store.getSnapshot() : EMPTY_REMOTE), [store]);
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    }

    function ControlPanel(props) {
      const ctx = props.ctx;
      const remote = useRemote(props);
      const api = remote.api;
      const remoteReason = remote.error ?? "拿不到插件宿主服务（remote.hdmDlc）。";
      const configForms = softService(ctx, "configForms");
      const model = React.useMemo(() => {
        try {
          return configForms && typeof configForms.get === "function" ? settingsModel(configForms) : null;
        } catch {
          return null;
        }
      }, [configForms]);
      const subscribe = React.useCallback((listener) => (model ? model.subscribe(listener) : () => {}), [model]);
      const getSnapshot = React.useCallback(
        () => (model ? model.snapshot() : { status: "unavailable", value: undefined, writable: false, ns: undefined }),
        [model],
      );
      const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
      // draft 存「原始输入」（数字也先当字符串）：空框不能被 Number("") 偷偷变成 0。
      const [draft, setDraft] = React.useState({});
      const [message, setMessage] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [settingsState, setSettingsState] = React.useState({ loading: true, settings: null, error: null });
      const [statsState, setStatsState] = React.useState({ loading: true, stats: null, error: null });
      const [updates, setUpdates] = React.useState(null);
      const [updateBusy, setUpdateBusy] = React.useState(false);

      const leaves = React.useMemo(() => {
        if (snapshot.status !== "ready") return [];
        return CURATED.map((item) => ({ ...item, value: readPath(snapshot.value, item.path) })).filter((item) => item.value !== undefined);
      }, [snapshot]);

      // DLC 设置与 00 号统计各自独立加载：以前串行 await，getSettings 一失败，
      // 统计就永远停在「读取中…」，看起来像统计没连上。
      const loadSettings = React.useCallback(async () => {
        if (!api) {
          setSettingsState({ loading: false, settings: null, error: remoteReason });
          return;
        }
        try {
          setSettingsState({ loading: true, settings: null, error: null });
          setSettingsState({ loading: false, settings: await api.getSettings(), error: null });
        } catch (error) {
          setSettingsState({ loading: false, settings: null, error: messageOf(error) });
        }
      }, [api, remoteReason]);

      const loadStats = React.useCallback(async () => {
        if (!api) {
          setStatsState({ loading: false, stats: null, error: remoteReason });
          return;
        }
        try {
          setStatsState({ loading: true, stats: null, error: null });
          setStatsState({ loading: false, stats: await api.stats("00"), error: null });
        } catch (error) {
          setStatsState({ loading: false, stats: null, error: messageOf(error) });
        }
      }, [api, remoteReason]);

      React.useEffect(() => {
        void loadSettings();
        void loadStats();
      }, [loadSettings, loadStats]);

      /** 收集改动：只提交变化的项；整数按 min/max 修正并说明，字符串空值不提交。 */
      const collectOps = () => {
        const ops = [];
        const notes = [];
        let sharingLevelRaised = false;
        for (const leaf of leaves) {
          const key = leaf.path.join(".");
          if (!(key in draft)) continue;
          const before = leaf.value;
          const raw = draft[key];
          if (leaf.kind === "int") {
            const next = clampInt(raw, leaf.min, leaf.max);
            if (next === null) throw new Error(`「${leaf.label}」要填数字（${leaf.min} ~ ${leaf.max}）。`);
            if (next !== Number(raw)) notes.push(`${leaf.label} 已按范围修正为 ${next}`);
            if (next === before) continue;
            ops.push({ op: "set", path: leaf.path, value: next });
            continue;
          }
          if (leaf.kind === "range") {
            const number = Number(raw);
            if (!Number.isFinite(number)) throw new Error(`「${leaf.label}」要填 0.01 ~ 0.95 之间的小数。`);
            const next = Math.min(leaf.max, Math.max(leaf.min, Math.round(number * 100) / 100));
            if (next === before) continue;
            ops.push({ op: "set", path: leaf.path, value: next });
            continue;
          }
          if (leaf.kind === "select") {
            const next = String(raw);
            if (next === String(before)) continue;
            ops.push({ op: "set", path: leaf.path, value: Number(next) });
            if (leaf.path.join(".") === "sharing.level" && Number(next) > 0) sharingLevelRaised = true;
            continue;
          }
          const next = Boolean(raw);
          if (next === before) continue;
          ops.push({ op: "set", path: leaf.path, value: next });
        }
        // 与 HDM 设置页一致：选了共享档位就顺手打开共享开关，否则档位看起来不生效。
        if (sharingLevelRaised) {
          const current = leaves.find((leaf) => leaf.path.join(".") === "sharing.enabled");
          const drafted = "sharing.enabled" in draft ? Boolean(draft["sharing.enabled"]) : Boolean(current?.value);
          if (!drafted) {
            ops.push({ op: "set", path: ["sharing", "enabled"], value: true });
            notes.push("已同时打开「跨会话共享」");
          }
        }
        return { ops, notes };
      };

      const save = async () => {
        if (!model || snapshot.writable === false) return;
        let collected;
        try {
          collected = collectOps();
        } catch (error) {
          setMessage({ kind: "error", text: messageOf(error) });
          return;
        }
        if (!collected.ops.length) {
          setMessage({ kind: "idle", text: "没有需要保存的改动。" });
          return;
        }
        setBusy(true);
        setMessage(null);
        try {
          await model.save(collected.ops);
          setDraft({});
          const note = collected.notes.length ? `（${collected.notes.join("；")}）` : "";
          setMessage({ kind: "ok", text: `已保存 ${collected.ops.length} 项${note}。` });
          await model.reload?.();
        } catch (error) {
          setMessage({ kind: "error", text: messageOf(error) });
        } finally {
          setBusy(false);
        }
      };

      const checkUpdates = async () => {
        if (!api) return;
        setUpdateBusy(true);
        setUpdates(null);
        try {
          setUpdates(await api.checkUpdates());
        } catch (error) {
          setUpdates({ ok: false, reason: messageOf(error) });
        } finally {
          setUpdateBusy(false);
        }
      };

      const toggleDlc = async (enabled) => {
        if (!api) return;
        try {
          const next = await api.setSettings({ dlc1Enabled: enabled });
          setSettingsState({ loading: false, settings: next, error: null });
          setMessage({ kind: "ok", text: enabled ? "已开启复数人格 DLC。" : "已关闭复数人格 DLC：所有会话回到 00 号母文件夹。" });
        } catch (error) {
          setMessage({ kind: "error", text: messageOf(error) });
        }
      };

      const writable = snapshot.status === "ready" && snapshot.writable !== false;

      const renderLeaf = (leaf) => {
        const key = leaf.path.join(".");
        const label = leaf.label;
        const change = (next) => setDraft((prev) => ({ ...prev, [key]: next }));
        const raw = key in draft ? draft[key] : leaf.value;

        if (leaf.kind === "bool") {
          return h(Row, { key, label, hint: leaf.hint }, h(Toggle, { value: Boolean(raw), label, disabled: !writable, onChange: change }));
        }
        if (leaf.kind === "select") {
          return h(
            Row,
            { key, label, hint: leaf.hint },
            h(
              "select",
              { className: "dlc-input", style: { width: 220 }, "aria-label": label, value: String(raw), disabled: !writable, onChange: (event) => change(event.target.value) },
              ...leaf.options.map(([value, text]) => h("option", { key: value, value }, text)),
            ),
          );
        }
        if (leaf.kind === "range") {
          const number = Number(raw);
          const shown = Number.isFinite(number) ? Math.round(number * 100) : "—";
          return h(
            Row,
            { key, label, hint: leaf.hint },
            h(
              "div",
              { className: "dlc-range-cell" },
              h("input", {
                className: "dlc-range",
                type: "range",
                min: leaf.min,
                max: leaf.max,
                step: leaf.step,
                value: Number.isFinite(number) ? number : leaf.min,
                disabled: !writable,
                "aria-label": label,
                onChange: (event) => change(event.target.value),
              }),
              h("span", { className: "dlc-value" }, `${shown}%`),
            ),
          );
        }
        return h(
          Row,
          { key, label, hint: leaf.hint },
          h(
            "div",
            { className: "dlc-num" },
            h("input", {
              className: "dlc-input",
              type: "number",
              min: leaf.min,
              max: leaf.max,
              step: 1,
              value: String(raw ?? ""),
              disabled: !writable,
              "aria-label": label,
              onChange: (event) => change(event.target.value),
            }),
            h("span", { className: "dlc-value" }, leaf.unit ?? ""),
          ),
        );
      };

      const statsCard = statsState.stats
        ? h(StatsGrid, { stats: statsState.stats })
        : h("p", { className: `dlc-status${statsState.error ? " error" : ""}` }, statsState.error ? `统计读取失败：${statsState.error}` : "读取中…");

      return h(
        "div",
        { className: "dlc-page" },
        h("style", null, CSS),
        h(
          "div",
          { className: "dlc-head" },
          h("div", null, h("h2", { className: "dlc-title" }, "HDM-控制"), h("p", { className: "dlc-sub" }, "HDM 的设置、记忆统计、DLC 开关与版本检查")),
          h(
            "div",
            { className: "dlc-actions" },
            h("button", { type: "button", className: "dlc-btn", disabled: busy, onClick: () => { void loadSettings(); void loadStats(); void model?.reload?.(); } }, "重新读取"),
            model ? h("button", { type: "button", className: "dlc-btn primary", disabled: busy || !writable, onClick: () => void save() }, busy ? "保存中…" : "保存设置") : null,
          ),
        ),
        h(Card, { title: "DLC" },
          h(Row, {
            label: "复数人格（DLC1）",
            hint: settingsState.settings
              ? settingsState.settings.dlc1Enabled
                ? "已开启：会话可按人格写进 D1_MC/D1_<NN>。"
                : "已关闭：所有会话都写进母文件夹。"
              : settingsState.error
                ? `读取失败：${settingsState.error}`
                : "读取中…",
          }, h(Toggle, { value: Boolean(settingsState.settings?.dlc1Enabled), label: "复数人格", disabled: !api || settingsState.loading, onChange: (next) => void toggleDlc(next) })),
        ),
        h(Card, { title: "00 号记忆统计" }, statsCard),
        h(
          Card,
          { title: "HDM 设置（与设置页同源）" },
          model
            ? snapshot.status === "ready"
              ? h(
                  "div",
                  null,
                  ...leaves.map(renderLeaf),
                  h(
                    "p",
                    { className: "dlc-note" },
                    `与 设置 → 插件 → HDM 是同一份配置（ns: ${snapshot.ns ?? "hdm"}）；这里只列常用项，完整清单仍在设置页。`,
                  ),
                )
              : h("p", { className: "dlc-status" }, snapshot.status === "loading" ? "正在读取设置…" : "当前页面拿不到 HDM 的配置（设置服务未就绪，可到 设置 → 插件 → HDM 修改）。")
            : h("p", { className: "dlc-status" }, "当前页面没有 configForms 服务，无法读写 HDM 设置；可到 设置 → 插件 → HDM 修改。"),
        ),
        h(
          Card,
          { title: "更新检查", extra: h("button", { type: "button", className: "dlc-btn", disabled: updateBusy || !api, onClick: () => void checkUpdates() }, updateBusy ? "检查中…" : "检查更新") },
          updates === null
            ? h("p", { className: "dlc-status" }, "检查 dsh-hdm 与 dsh-hdm-dlc 在 GitHub Releases 上的最新版本。")
            : updates.ok === false
              ? h("p", { className: "dlc-status error" }, `无法检查：${updates.reason || "未知原因"}`)
              : h(
                  "div",
                  { className: "dlc-list" },
                  ...(updates.items ?? []).map((item) =>
                    item.source === "local" || !item.latest
                      ? h(Row, { key: item.name, label: item.name, hint: `已装 ${item.installed ?? "版本未知"} · ${item.note ?? "没有在线版本源"}` },
                          h("span", { className: "dlc-status" }, "本地包"))
                      : h(Row, { key: item.name, label: item.name, hint: `已装 ${item.installed ?? "版本未知"} · 最新 ${item.latest}${item.source === "github" ? "（GitHub Release）" : ""}` },
                          h("span", { className: `dlc-status${item.outdated ? " error" : " ok"}` }, item.outdated ? "可更新" : "已最新")),
                  ),
                ),
        ),
        h(Status, { message }),
        h(
          "p",
          { className: "dlc-diag" },
          `数据通道：remote.hdmDlc=${remote.status}${remote.error ? `（${remote.error}）` : ""} · configForms=${configForms ? "可用" : "不可用"} · HDM 配置=${snapshot.status}${snapshot.ns ? `/${snapshot.ns}` : ""}`,
        ),
      );
    }

    // ---------------------------------------------------------------- 复数人格

    function PersonaDialog(props) {
      const api = props.api;
      const guide = props.guide;
      const [name, setName] = React.useState("");
      const [diaryEnabled, setDiaryEnabled] = React.useState(true);
      const [extraChars, setExtraChars] = React.useState(0);
      // null = 用户还没动过：显示模板骨架，但不写盘（ensureIam 建出来的就是同一份）。
      // 动过之后才变成用户草稿，提交时按草稿写。
      const [iam, setIam] = React.useState(null);
      const [extra, setExtra] = React.useState("");
      const [step, setStep] = React.useState(0);
      const [busy, setBusy] = React.useState(false);
      const [message, setMessage] = React.useState(null);

      const submit = async () => {
        if (!api) return;
        if (!name.trim()) {
          setMessage({ kind: "error", text: "人格名必填。" });
          return;
        }
        setBusy(true);
        setMessage(null);
        try {
          const created = await api.createPersona({ name: name.trim(), diaryEnabled, extraChars: Number(extraChars) || 0 });
          const id = created?.id;
          // 认草稿，不认预填骨架：用户没动过就不写（写的也是同一份，纯浪费一次远程调用）。
          if (id && typeof iam === "string" && iam.trim()) {
            const result = await api.writeIam(id, { mode: "rewrite", content: iam });
            if (result && result.ok === false) throw new Error(`人格已建（${id}），但 IAM 写入被拒：${result.error ?? "未知原因"}`);
          }
          if (id && extra.trim()) await api.writeExtra(id, extra);
          props.onCreated?.(id);
        } catch (error) {
          setMessage({ kind: "error", text: messageOf(error) });
        } finally {
          setBusy(false);
        }
      };

      // 末项是页脚，其余都是正文。之前签名是 (body, footer)：第 ②、③ 步传了三项，
      // 第三个（上一步/创建人格）被静默丢掉，页脚实际成了「记事本」卡片——
      // 于是那两页永远看不到「创建人格」。
      const dialog = (...parts) => {
        const footer = parts.pop();
        return h(
          "div",
          { className: "dlc-mask", role: "dialog", "aria-modal": "true" },
          h("div", { className: "dlc-dialog" },
            h("div", { className: "dlc-head" }, h("h3", { className: "dlc-title" }, "新建人格"), h("button", { type: "button", className: "dlc-btn small", onClick: props.onClose }, "关闭")),
            h("div", { className: "dlc-tabs" }, ...[0, 1, 2].map((index) => h("button", {
              key: index,
              type: "button",
              className: "dlc-tab",
              "data-on": step === index ? "true" : "false",
              onClick: () => setStep(index),
            }, ["① 基本信息", "② IAM", "③ Extra"][index]))),
            // 正文单独滚动、页脚留在滚动区外。
            h("div", { className: "dlc-body" }, ...parts, h(Status, { message })),
            h("div", { className: "dlc-foot" }, footer),
          ),
        );
      };

      if (step === 0) {
        return dialog(
          h(Card, { title: "编号与名字" },
            h(Row, { label: "人格编号", hint: "自动分配 01、02…，已删编号不回收；记忆路径用它。" }, h("span", { className: "dlc-badge" }, "自动")),
            h(Row, { stacked: true, label: "人格名（必填，唯一）" }, h("input", { className: "dlc-input", value: name, onChange: (event) => setName(event.target.value), placeholder: "例如：小汐" })),
            h(Row, { label: "生成日记" }, h(Toggle, { value: diaryEnabled, label: "日记", onChange: setDiaryEnabled })),
            h(Row, { stacked: true, label: "Extra 字数上限", hint: "0 表示注入全文；非 0 时锚点轮只取开头这么多字。" }, h("input", { className: "dlc-input", type: "number", style: { width: 160 }, value: String(extraChars), onChange: (event) => setExtraChars(Number(event.target.value)) })),
          ),
          h("div", { className: "dlc-foot" }, h("div", { className: "dlc-spacer" }), h("button", { type: "button", className: "dlc-btn primary", onClick: () => setStep(1) }, "下一步：写 IAM")),
        );
      }

      if (step === 1) {
        return dialog(
          h(Card, { title: "IAM 写入指南" }, h("pre", { className: "dlc-pre" }, guide?.iam ?? "读取指南失败；可留空，建好后在详情页补写。")),
          h(Card, { title: "IAM 记事本（可留空，建好后也能改）" }, h("textarea", {
            className: "dlc-input dlc-textarea",
            value: iam ?? guide?.template ?? "",
            onChange: (event) => setIam(event.target.value),
            placeholder: "按固定标题写，例如：\n## 我是谁\n我是……\n## 我是怎样的人\n……",
          })),
          h("div", { className: "dlc-foot" },
            h("button", { type: "button", className: "dlc-btn", onClick: () => setStep(0) }, "上一步"),
            h("div", { className: "dlc-spacer" }),
            h("button", { type: "button", className: "dlc-btn primary", onClick: () => setStep(2) }, "下一步：写 Extra"),
          ),
        );
      }

      return dialog(
        h(Card, { title: "Extra 写入指南" }, h("pre", { className: "dlc-pre" }, guide?.extra ?? "读取指南失败；可留空，建好后在详情页补写。")),
        h(Card, { title: "Extra 记事本（可留空）" }, h("textarea", {
          className: "dlc-input dlc-textarea",
          value: extra,
          onChange: (event) => setExtra(event.target.value),
          placeholder: "写给这一人格的补充设定：语气、禁令、偏好、工作方式……",
        })),
        h("div", { className: "dlc-foot" },
          h("button", { type: "button", className: "dlc-btn", onClick: () => setStep(1) }, "上一步"),
          h("div", { className: "dlc-spacer" }),
          h("button", { type: "button", className: "dlc-btn primary", disabled: busy, onClick: () => void submit() }, busy ? "创建中…" : "创建人格"),
        ),
      );
    }

    function PersonaDetail(props) {
      const api = props.api;
      const [tab, setTab] = React.useState("overview");
      const [stats, setStats] = React.useState(null);
      const [recent, setRecent] = React.useState([]);
      const [iam, setIam] = React.useState("");
      const [extra, setExtra] = React.useState("");
      const [iamDraft, setIamDraft] = React.useState(null);
      const [extraDraft, setExtraDraft] = React.useState(null);
      const [reading, setReading] = React.useState(null);
      const [message, setMessage] = React.useState(null);
      const [busy, setBusy] = React.useState(false);

      const load = React.useCallback(async () => {
        if (!api) return;
        try {
          const [nextStats, nextRecent, nextIam, nextExtra] = await Promise.all([
            api.stats(props.persona.id),
            // 远程面按声明数量校验实参：recent 声明 (id, maxRecent)，只传 1 个会直接抛错。
            api.recent(props.persona.id, 12),
            api.readIam(props.persona.id),
            api.readExtra(props.persona.id),
          ]);
          setStats(nextStats);
          setRecent(Array.isArray(nextRecent) ? nextRecent : []);
          setIam(String(nextIam ?? ""));
          setExtra(String(nextExtra ?? ""));
        } catch (error) {
          setMessage({ kind: "error", text: `读取人格数据失败：${messageOf(error)}` });
        }
      }, [api, props.persona.id]);

      React.useEffect(() => {
        void load();
      }, [load]);

      const saveIam = async () => {
        if (!api || iamDraft === null) return;
        setBusy(true);
        setMessage(null);
        try {
          const result = await api.writeIam(props.persona.id, { mode: "rewrite", content: iamDraft });
          if (result && result.ok === false) throw new Error(result.error ?? "IAM 写入被拒");
          setIam(iamDraft);
          setIamDraft(null);
          setMessage({ kind: "ok", text: "IAM 已保存。" });
          await load();
        } catch (error) {
          setMessage({ kind: "error", text: messageOf(error) });
        } finally {
          setBusy(false);
        }
      };

      const saveExtra = async () => {
        if (!api || extraDraft === null) return;
        setBusy(true);
        setMessage(null);
        try {
          await api.writeExtra(props.persona.id, extraDraft);
          setExtra(extraDraft);
          setExtraDraft(null);
          setMessage({ kind: "ok", text: "Extra 已保存。" });
          await load();
        } catch (error) {
          setMessage({ kind: "error", text: messageOf(error) });
        } finally {
          setBusy(false);
        }
      };

      const openMemory = async (uid) => {
        if (!api) return;
        try {
          // 同 recent：readMemory 声明 5 个实参，缺一个就整条调用被拒。
          const result = await api.readMemory(props.persona.id, uid, "auto", 0, 6000);
          setReading({ uid, text: result?.text ?? "", level: result?.level });
        } catch (error) {
          setReading({ uid, text: `读取失败：${messageOf(error)}`, level: null });
        }
      };

      const tabBody = () => {
        if (tab === "iam") {
          return h(Card, {
            title: "IAM",
            extra: h("div", { className: "dlc-actions" },
              h("button", { type: "button", className: "dlc-btn small", disabled: iamDraft === null, onClick: () => setIamDraft(null) }, "还原"),
              h("button", { type: "button", className: "dlc-btn small primary", disabled: iamDraft === null || busy, onClick: () => void saveIam() }, busy ? "保存中…" : "保存 IAM"),
            ),
          }, h("textarea", { className: "dlc-input dlc-textarea", style: { minHeight: 320 }, value: iamDraft ?? iam, onChange: (event) => setIamDraft(event.target.value) }));
        }
        if (tab === "extra") {
          return h(Card, {
            title: "Extra（与 IAM 同频率注入）",
            extra: h("div", { className: "dlc-actions" },
              h("button", { type: "button", className: "dlc-btn small", disabled: extraDraft === null, onClick: () => setExtraDraft(null) }, "还原"),
              h("button", { type: "button", className: "dlc-btn small primary", disabled: extraDraft === null || busy, onClick: () => void saveExtra() }, busy ? "保存中…" : "保存 Extra"),
            ),
          }, h("textarea", { className: "dlc-input dlc-textarea", style: { minHeight: 320 }, value: extraDraft ?? extra, onChange: (event) => setExtraDraft(event.target.value) }));
        }
        if (tab === "recent") {
          return h(Card, { title: "最近记忆" },
            recent.length === 0
              ? h("p", { className: "dlc-status" }, "还没有记忆。")
              : h("div", { className: "dlc-list" },
                  // 阅读记事本紧跟所属记忆：以前放在列表之后，点第一条也落在整张卡片最下面。
                  ...recent.flatMap((item) => {
                    const row = h("button", { key: item.uid, type: "button", className: "dlc-item", onClick: () => void openMemory(item.uid) },
                      h("span", { className: "dlc-badge" }, item.uid.slice(-3)),
                      h("span", { className: "dlc-text" }, h("span", { className: "dlc-name" }, item.title || item.uid), h("span", { className: "dlc-hint" }, `${item.date} · ${item.gist || "（无 gist）"}`)),
                      h("span", { className: "dlc-status" }, `L${item.level}`),
                    );
                    if (!reading || reading.uid !== item.uid) return [row];
                    return [row, h("div", { key: `${item.uid}:reader`, className: "dlc-reader" },
                      h("div", { className: "dlc-card-head" }, h("h4", { className: "dlc-card-title" }, `${reading.uid}（L${reading.level ?? "?"}）`), h("button", { type: "button", className: "dlc-btn small", onClick: () => setReading(null) }, "收起")),
                      h("pre", { className: "dlc-pre" }, reading.text),
                    )];
                  }),
                ),
          );
        }
        return h(Card, { title: "概览" },
          h(StatsGrid, { stats }),
          h(Row, { label: "日记" }, h("span", { className: "dlc-status" }, props.persona.diaryEnabled !== false ? "开启" : "关闭")),
          h(Row, { label: "Extra 字数上限" }, h("span", { className: "dlc-status" }, String(props.persona.extraChars ?? 0) || "全文")),
        );
      };

      return h(
        "div",
        { className: "dlc-page" },
        h("style", null, CSS),
        h("div", { className: "dlc-head" },
          h("div", null,
            h("h2", { className: "dlc-title" }, `${props.persona.id} · ${props.persona.name}`),
            h("p", { className: "dlc-sub" }, "人格详情：概览、IAM、Extra、最近记忆"),
          ),
          h("button", { type: "button", className: "dlc-btn", onClick: props.onBack }, "返回列表"),
        ),
        h("div", { className: "dlc-tabs" }, ...[["overview", "概览"], ["iam", "IAM"], ["extra", "Extra"], ["recent", "最近记忆"]].map(([key, label]) =>
          h("button", { key, type: "button", className: "dlc-tab", "data-on": tab === key ? "true" : "false", onClick: () => setTab(key) }, label),
        )),
        tabBody(),
        h(Status, { message }),
      );
    }

    function PersonasPanel(props) {
      const remote = useRemote(props);
      const api = remote.api;
      const remoteReason = remote.error ?? "拿不到插件宿主服务。";
      const [list, setList] = React.useState([]);
      const [message, setMessage] = React.useState(null);
      const [creating, setCreating] = React.useState(false);
      const [selected, setSelected] = React.useState(null);
      const [guide, setGuide] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [pending, setPending] = React.useState(null);
      const [removing, setRemoving] = React.useState(false);
      // 人格互信的最大通信轮数：整条通信链的上限，不是某个接收人格的属性。
      const [maxHops, setMaxHops] = React.useState(null);
      const [hopsBusy, setHopsBusy] = React.useState(false);

      React.useEffect(() => {
        // 没有 getSettings 的宿主（旧版/半装）不该让整块面板崩掉。
        if (!api || typeof api.getSettings !== "function") return;
        void api
          .getSettings()
          .then((next) => setMaxHops(Number(next?.maxHops) || 10))
          .catch(() => setMaxHops(10));
      }, [api]);

      const saveMaxHops = async (value) => {
        if (!api) return;
        setHopsBusy(true);
        setMessage(null);
        try {
          const next = await api.setSettings({ maxHops: value });
          setMaxHops(Number(next?.maxHops) || 10);
          setMessage({ kind: "ok", text: `最大通信轮数已设为 ${next?.maxHops ?? value}。` });
        } catch (error) {
          setMessage({ kind: "error", text: messageOf(error) });
        } finally {
          setHopsBusy(false);
        }
      };

      const reload = React.useCallback(async () => {
        if (!api) return;
        try {
          const rows = await api.listPersonas();
          const withStats = [];
          for (const row of Array.isArray(rows) ? rows : []) {
            let stats = null;
            try {
              stats = await api.stats(row.id);
            } catch {
              stats = null;
            }
            withStats.push({ ...row, stats });
          }
          setList(withStats);
        } catch (error) {
          setMessage({ kind: "error", text: `读取人格列表失败：${messageOf(error)}` });
        }
      }, [api]);

      React.useEffect(() => {
        void reload();
      }, [reload]);

      const openCreate = async () => {
        setCreating(true);
        try {
          setGuide(await api.guide());
        } catch {
          setGuide(null);
        }
      };

      const remove = async (persona) => {
        if (!api) return;
        if (!persona) return;
        setBusy(true);
        try {
          const result = await api.deletePersona(persona.id);
          const unbound = Array.isArray(result?.unbound) && result.unbound.length > 0 ? `，并解绑 ${result.unbound.length} 条会话` : "";
          setMessage({ kind: "ok", text: `已删除 ${persona.id}「${persona.name}」：记忆、IAM 与 Extra 已一并清除${unbound}。${persona.id} 号空出，新人格可复用。` });
          setPending(null);
          await reload();
        } catch (error) {
          setMessage({ kind: "error", text: messageOf(error) });
        } finally {
          setBusy(false);
        }
      };

      if (selected) {
        return h(PersonaDetail, { api, persona: selected, onBack: () => { setSelected(null); void reload(); } });
      }

      // 删除确认：应用内弹窗，确认后连记忆目录一起删，编号随之空出可复用。
      const confirmDialog = pending
        ? h(ConfirmDialog, {
            title: "删除人格",
            busy,
            lines: [
              `即将删除「${pending.name}」（${pending.id} 号）。`,
              "这会连同这个人格的记忆、IAM、Extra、日记与事件档案一起删除，无法恢复。",
              pending.stats ? `当前有 ${pending.stats.memories} 条记忆会被一并删除。` : null,
              `删除后 ${pending.id} 号会空出，之后新建的人格可能再次使用这个编号。`,
            ].filter(Boolean),
            onCancel: () => setPending(null),
            onConfirm: () => void remove(pending),
          })
        : null;

      return h(
        "div",
        { className: "dlc-page" },
        h("style", null, CSS),
        h("div", { className: "dlc-head" },
          h("div", null, h("h2", { className: "dlc-title" }, "复数人格"), h("p", { className: "dlc-sub" }, "每个人格一套独立的记忆、IAM 与 Extra；会话在发出第一条消息前可选人格，之后锁定。")),
          h("div", { className: "dlc-actions" },
            h("button", { type: "button", className: "dlc-btn", disabled: busy, onClick: () => void reload() }, "刷新"),
            h("button", { type: "button", className: "dlc-btn primary", disabled: !api, onClick: () => void openCreate() }, "新建人格"),
          ),
        ),
        h(Card, { title: "人格列表" },
          h("button", { type: "button", className: "dlc-item", onClick: () => setSelected({ id: "00", name: "默认（母文件夹）", diaryEnabled: true, extraChars: 0 }) },
            h("span", { className: "dlc-badge default" }, "00"),
            h("span", { className: "dlc-text" }, h("span", { className: "dlc-name" }, "默认（母文件夹）"), h("span", { className: "dlc-hint" }, "不建子目录，行为与 HDM 原版一致")),
            h("span", { className: "dlc-status" }, "内置"),
          ),
          // 常驻入口：标题栏的按钮在窄栏里会被副标题挤出可视区，列表里这一行不会。
          h("button", { type: "button", className: "dlc-add", disabled: !api, onClick: () => void openCreate() }, "＋ 新建人格"),
          list.length === 0
            ? h("p", { className: "dlc-status" }, api ? "还没有自定义人格。" : remoteReason)
            : h("div", { className: "dlc-list" }, ...list.map((item) =>
                h("button", { key: item.id, type: "button", className: "dlc-item", onClick: () => setSelected(item) },
                  h("span", { className: "dlc-badge" }, item.id),
                  h("span", { className: "dlc-text" },
                    h("span", { className: "dlc-name" }, item.name),
                    h("span", { className: "dlc-hint" }, item.stats ? `${item.stats.memories} 条记忆 · 最新 ${item.stats.latestDate || "—"} · 日记${item.diaryEnabled !== false ? "开" : "关"}` : "统计读取失败"),
                  ),
                  h("span", { className: "dlc-actions" },
                    h("button", { type: "button", className: "dlc-btn small danger", disabled: busy, onClick: (event) => { event.stopPropagation(); setPending(item); } }, "删除"),
                    h("span", { className: "dlc-status" }, "查看"),
                  ),
                ),
              )),
        ),
        creating ? h(PersonaDialog, { api, guide, onClose: () => setCreating(false), onCreated: async (id) => { setCreating(false); setMessage({ kind: "ok", text: `已创建人格 ${id}。` }); await reload(); } }) : null,
        confirmDialog,
        h(Card, { title: "人格互信" },
          h(Row, {
            label: "最大通信轮数",
            hint: "人格之间来回发信的上限，2 ~ 100。到 60% 与 80% 时会在信里提醒收信人「所剩不多」。",
          }, h("div", { className: "dlc-num" },
            h("input", {
              className: "dlc-input",
              type: "number",
              min: 2,
              max: 100,
              step: 1,
              value: String(maxHops ?? 10),
              disabled: !api || hopsBusy || maxHops === null,
              "aria-label": "最大通信轮数",
              onChange: (event) => setMaxHops(Number(event.target.value)),
            }),
            h("span", { className: "dlc-value" }, "轮"),
          )),
          h("div", { className: "dlc-actions" },
            h("div", { className: "dlc-spacer" }),
            h("button", { type: "button", className: "dlc-btn primary", disabled: !api || hopsBusy || maxHops === null, onClick: () => void saveMaxHops(maxHops) }, hopsBusy ? "保存中…" : "保存"),
          ),
        ),
        h(Status, { message }),
      );
    }

    // ---------------------------------------------------------------- 输入框上方的人格选择器

    function PersonaPicker(props) {
      const remote = useRemote(props);
      const api = remote.api;
      const sessionId = props.sessionId ?? props.session?.id;
      const [state, setState] = React.useState({ loading: true, persona: "00", locked: false });
      const [list, setList] = React.useState([]);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState(null);

      const load = React.useCallback(async () => {
        if (!api || !sessionId) return;
        try {
          const [binding, personas] = await Promise.all([api.getSessionPersona(sessionId), api.listPersonas()]);
          setState({ loading: false, persona: binding?.persona ?? "00", locked: binding?.locked === true });
          setList(Array.isArray(personas) ? personas : []);
        } catch (caught) {
          setState({ loading: false, persona: "00", locked: false });
          setError(messageOf(caught));
        }
      }, [api, sessionId]);

      React.useEffect(() => {
        void load();
      }, [load]);

      if (!api || !sessionId) return null;

      const current = state.persona === "00" ? { id: "00", name: "默认" } : list.find((item) => item.id === state.persona) ?? { id: state.persona, name: `人格 ${state.persona}` };

      const change = async (next) => {
        setBusy(true);
        setError(null);
        try {
          await api.setSessionPersona(sessionId, next);
          setState((prev) => ({ ...prev, persona: next }));
        } catch (caught) {
          setError(messageOf(caught));
        } finally {
          setBusy(false);
        }
      };

      return h(
        "div",
        { className: "dlc-dock" },
        h("style", null, CSS),
        h(
          "div",
          { className: "dlc-picker", title: "本会话使用的人格；发出第一条消息后锁定" },
          h("span", null, "人格"),
          state.locked || busy
            ? h("b", null, `${current.id} · ${current.name}`)
            : h(
                "select",
                {
                  value: state.persona,
                  disabled: busy || state.loading,
                  onChange: (event) => void change(event.target.value),
                },
                h("option", { value: "00" }, "00 · 默认（母文件夹）"),
                ...list.map((item) => h("option", { key: item.id, value: item.id }, `${item.id} · ${item.name}`)),
              ),
          state.locked ? h("span", { className: "lock" }, "已锁定") : null,
          error ? h("span", { className: "lock" }, error) : null,
        ),
      );
    }

    // ---------------------------------------------------------------- 注册

    const CONTROL_SLOT = "sidebar.panellist";
    const MAIN_SLOT = "main";
    const DOCK_SLOT = "conversation.input.dock";

    /** 面板图标：与 HDM 的 panel 图标同尺寸契约（size/active 由侧栏传入）。 */
    function PanelIcon(kind) {
      return function Icon(props) {
        const size = Number(props?.size) || 20;
        const color = props?.active ? "var(--dsw-alias-brand-primary)" : "currentColor";
        if (kind === "control") {
          return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: color, strokeWidth: 1.7, "aria-hidden": "true" },
            h("circle", { cx: 12, cy: 12, r: 3.2 }),
            h("path", { d: "M12 2.6v3M12 18.4v3M2.6 12h3M18.4 12h3M5.4 5.4l2.1 2.1M16.5 16.5l2.1 2.1M18.6 5.4l-2.1 2.1M7.5 16.5l-2.1 2.1" }),
          );
        }
        return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: color, strokeWidth: 1.7, "aria-hidden": "true" },
          h("circle", { cx: 9, cy: 9, r: 3.2 }),
          h("circle", { cx: 16, cy: 13.5, r: 2.6 }),
          h("path", { d: "M3.4 19.4c.6-3 2.9-4.7 5.6-4.7s5 1.7 5.6 4.7" }),
          h("path", { d: "M14.2 8.2c1.6.3 2.8 1.4 3.4 2.9" }),
        );
      };
    }

    return {
      inject: ["slots"],
      apply(ctx) {
        const store = createRemoteStore();
        // 后台挂载：成功/失败都发布到 store，面板自己订阅；apply 保持同步，注册不依赖 Promise 时序。
        void mountRemote(ctx, store).catch((error) =>
          store.publish({ status: "error", api: null, error: messageOf(error) }),
        );

        const Control = (props) => h(ControlPanel, { ctx, store, ...(props ?? {}) });
        const Personas = (props) => h(PersonasPanel, { store, ...(props ?? {}) });

        ctx.slots.inject(CONTROL_SLOT, () =>
          ctx.slots.register({ name: CONTROL_SLOT, id: "hdm-control", order: 60, label: () => "HDM-控制" }, PanelIcon("control")),
        );
        ctx.slots.inject(MAIN_SLOT, () => ctx.slots.register({ name: MAIN_SLOT, key: "hdm-control", inject: () => ({}) }, Control));

        ctx.slots.inject(CONTROL_SLOT, () =>
          ctx.slots.register({ name: CONTROL_SLOT, id: "dlc1-personas", order: 61, label: () => "复数人格" }, PanelIcon("personas")),
        );
        ctx.slots.inject(MAIN_SLOT, () => ctx.slots.register({ name: MAIN_SLOT, key: "dlc1-personas", inject: () => ({}) }, Personas));

        ctx.slots.inject(DOCK_SLOT, () =>
          ctx.slots.register({
            name: DOCK_SLOT,
            id: "hdm-persona",
            order: 30,
            label: () => "人格",
            inject: (sessionId) => ({ sessionId }),
          }, (props) => h(PersonaPicker, { store, ...(props ?? {}) })),
        );
      },
    };
  },
});
