# HDM-DLC

HDM-DLC 给 HDM 加「复数人格」：每个会话可以绑定一个人格，人格各有自己的记忆目录、IAM 与 Extra。它不实现记忆本身——记忆、存档、日记、遗忘全部仍由 HDM 负责；本插件只持有「谁是人」和「哪条会话用谁」两张表。

**依赖**：必须同时安装并启用 `dsh-hdm`。HDM 不在时，本插件拿不到 `hdmScopes`，面板与人格功能一并停用，不会自行创建目录。

## 功能

- **侧边栏控制面板**：列出人格、新建/改名/删除、查看每个人格的 IAM 字符数、Extra、最近记忆与统计，并检查 `dsh-hdm` 与 `dsh-hdm-dlc` 是否有新版本。
- **人格注册表**：`<母文件夹>/D1_MC/personas.json`，每项 `{id, name, diaryEnabled, extraChars, createdAt, updatedAt}`。编号两位十进制、从 01 起自动递增，新编号 = 注册表与磁盘 `D1_<NN>` 目录里现有最大编号 +1，所以中间缺口不回填；用过的人格目录还在时，删掉注册项也不会让那个编号被重新分配。名字必填且唯一；00 号是隐式的，不落盘、不可删、不可改名。
- **会话绑定**：`<母文件夹>/D1_MC/sessions.json`，每项 `{persona, locked, lockedAt}`。会话第一次真正发出用户消息后锁定人格，此后同一会话不允许再改绑。
- **人格数据转发**：IAM、Extra、最近记忆、统计、写作指南全部通过 HDM 的 `hdmScopes.service` 读写，本插件不复制任何 IAM 校验或记忆逻辑。

母文件夹取自 HDM 自己的配置：profile 里 patchId 为 `hdm` 的条目，`inherited` 与 `override` 合并后的 `homeDir`；没有就用插件配置的 `baseHome`，再没有就用 `~/.dsh-hdm`。读不到 `configEditor.configuration()` 时插件停用并记一条 warn，不去猜路径、也不新建目录。

## 用法

1. 装好并启用 `dsh-hdm`，然后在插件管理器里安装 `dsh-hdm-dlc`。
2. 打开侧边栏的 HDM-DLC 面板，新建人格（如「01 · 小满」）。
3. 新开会话，在发出第一条消息前从面板把该会话绑定到一个人格。
4. 之后这条会话的记忆、IAM、日记都写进 `D1_<NN>` 这一套目录；面板里可以查看这个人格的最近记忆与统计。

## 限制

- **会话内不可切换人格**：第一次用户消息之后绑定即锁定（`session_locked`），改绑会报错。原因是记忆已经按旧人格写进目录，切人格会把同一段对话写进两个库。
- **首条消息前才可选**：绑定必须在会话发出第一条用户消息之前完成；错过就只能新开会话。
- **00 号行为不变**：未绑定、或绑定到 00 的会话走 HDM 母文件夹本身，与没有装 DLC 时逐字节一致。00 号不出现在 `personas.json`，不可删、不可改名。
- **只支持 web 平台**：远程面走 Typert，仅 Web 客户端提供了挂载点。
- **删除人格是彻底删除（默认行为，无开关）**：确认后连 `D1_<NN>` 整个目录一起删——记忆、IAM、Extra、日记、事件档案全部消失，不可恢复；同时解绑所有指向它的会话，并让 HDM 丢掉该编号的内存作用域。编号按「01~99 里最小的空号」分配，所以删掉的编号会立刻被新人格复用，且复用者是干净目录。
- `extraChars` 只是本插件记录的字数上限，是否真正限制由 HDM 的 Extra 写入决定。

## 远程面契约

命名空间与服务键都是 `hdmDlc`，端点 id 形如 `dsh-hdm-dlc#hdmDlc/<method>`。每个宿主方法参数对应一个同名 wire 字段；标「可选」的缺席时是 `undefined`，由宿主补默认值。

| 方法 | wire 参数 |
| --- | --- |
| `listPersonas` | — |
| `createPersona` | `input` |
| `updatePersona` | `id`、`input` |
| `deletePersona` | `id` |
| `getSessionPersona` | `sessionId` |
| `setSessionPersona` | `sessionId`、`persona` |
| `readIam` | `id` |
| `writeIam` | `id`、`input` |
| `readExtra` | `id` |
| `writeExtra` | `id`、`text` |
| `recent` | `id`、`maxRecent`（可选） |
| `readMemory` | `id`、`uid`、`level`（可选）、`offset`（可选）、`limit`（可选） |
| `stats` | `id` |
| `guide` | — |
| `checkUpdates` | — |

返回值：

- `listPersonas` → `[{id, name, diaryEnabled, extraChars, createdAt, updatedAt}]`（不含 00）。
- `createPersona` / `updatePersona` → 该人格条目；`deletePersona` → `{ok:true, removed}`。
- `getSessionPersona` → `{persona, locked, lockedAt}` 或 `null`；`setSessionPersona` → 同上条目，已锁定则抛 `session_locked`。
- `readIam` → IAM 正文；`writeIam` → HDM 的写入结果；`readExtra` → 正文；`writeExtra` → `{ok, path, chars}`。
- `recent` → `[{uid, date, title, gist, level}]`；`readMemory` → `{uid, level, fallback, path, text, truncated}`；`stats` → 记忆/天数/关键词/日记/字符数统计。
- `guide` → `{iam, extra}` 两段写作指南。
- `checkUpdates` → `{ok:true, items:[{name, installed, latest, outdated, source, note?}]}`；`installed` 优先取宿主 `pluginManager.listBundles` 的版本，拿不到再退回包自身解析。`source` 为 `github` 表示查的是 GitHub Release（`dsh-hdm` 查 `baigeiexe325/DSH-hdm`，`dsh-hdm-dlc` 查 `baigeiexe325/DSH-hdm-DLC`）；为 `local` 表示没有在线发布源的本地包（`latest:null`、`outdated:false`、不发请求，`note` 说明原因）。两个包任何一个查不到都返回 `{ok:false, reason}`。任何失败（网络、超时、发布源异常）返回 `{ok:false, reason}`，不抛错。
