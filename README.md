# HDM-DLC

给 [HDM](https://github.com/baigeiexe325/DSH-hdm) 加「复数人格」：每个会话可以绑定一个人格，人格各有自己的记忆目录、IAM 与 Extra。

HDM-DLC 不实现记忆本身——记忆、存档、日记、遗忘仍然由 `dsh-hdm` 负责；本插件只持有「谁是人」和「哪条会话用谁」两张表，并把这些数据通过 HDM 的 `hdmScopes` 宿主服务转发读写。

## 依赖

- 必须同时安装并启用 `dsh-hdm`（0.5.0 或更新，提供 `hdmScopes` 服务）。
- HDM 不在时，本插件拿不到 `hdmScopes`，面板与人格功能一并停用，不会自行创建目录。

## 功能

- **侧边栏控制面板**：列出人格、新建/改名/删除、查看每个人格的 IAM 字符数、Extra、最近记忆与统计，并检查 `dsh-hdm` 与 `dsh-hdm-dlc` 是否有新版本。
- **人格注册表**：`<母文件夹>/D1_MC/personas.json`，每项 `{id, name, diaryEnabled, extraChars, createdAt, updatedAt}`。编号两位十进制，新编号 = 注册表与磁盘 `D1_<NN>` 目录里现有最大编号 +1；名字必填且唯一；00 号是隐式的，不落盘、不可删、不可改名。
- **会话绑定**：`<母文件夹>/D1_MC/sessions.json`，每项 `{persona, locked, lockedAt}`。会话第一次真正发出用户消息后锁定人格，此后同一会话不允许再改绑。
- **人格数据转发**：IAM、Extra、最近记忆、统计、写作指南全部通过 HDM 的 `hdmScopes.service` 读写，本插件不复制任何 IAM 校验或记忆逻辑。

母文件夹取自 HDM 自己的配置：profile 里 `patchId` 为 `hdm` 的条目，`inherited` 与 `override` 合并后的 `homeDir`；没有就用插件配置的 `baseHome`，再没有就用 `~/.dsh-hdm`。

## 用法

1. 装好并启用 `dsh-hdm`，然后在插件管理器里安装 `dsh-hdm-dlc`。
2. 打开侧边栏的 HDM-DLC 面板，新建人格（如「01 · 小满」）。
3. 新开会话，在发出第一条消息前从面板把该会话绑定到一个人格。
4. 之后这条会话的记忆、IAM、日记都写进 `D1_<NN>` 这一套目录。

## 限制

- 会话内不可切换人格：第一次用户消息之后绑定即锁定（`session_locked`）。
- 00 号行为不变：未绑定、或绑定到 00 的会话走 HDM 母文件夹本身。
- 只支持 web 平台：远程面走 Typert，仅 Web 客户端提供了挂载点。
- 删除人格是彻底删除：确认后连 `D1_<NN>` 整个目录一起删（记忆、IAM、Extra、日记、事件档案全部消失，不可恢复）。
- 更新检查在线查询 `dsh-hdm` 与 `dsh-hdm-dlc` 各自的 GitHub Release（仓库 `baigeiexe325/DSH-hdm` 与 `baigeiexe325/DSH-hdm-DLC`）。

完整说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## 测试

```bash
node --test "test/*.test.mjs"
```

## 许可

MIT，见 [LICENSE](LICENSE)。
