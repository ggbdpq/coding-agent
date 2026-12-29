# NSH 第二阶段验收与后端差异表

2026-12-29，Windows 10 x64 19045。分支 `codex/runtime-contracts`，基线 `52ddbc17099d588e7747d16cc77728720de1a4e7`，含本机未提交的 TS、Python、测试和第一阶段 NSH 工作。未重置基线，未提交或推送。Go 1.26.5、Node 24.24.0、pnpm 12.6.0、NSH 0.11.1、Git 2.55.0.windows.4。五语言测试的 Python 使用 3.13.15。

**交付范围**　[双后端工作台和启动说明](../typescript/desktop-nsh/README.md)，便携包位于 `impls/typescript/desktop-nsh/.nsh/phase2/Tcode.zip`。首装选择 TypeScript，在顶栏选 Go 时启动本机程序，不需要 Node。两端使用同一原生窗口。当前保留 [ADR-007](../../docs/adr/ADR-007-Go恢复同步.md) 的 Tier 2 恢复同步状态，尚有未通过的跨实现测试。

## 复现

从仓库根目录打开 PowerShell 7。先按 [NSH 说明](../typescript/desktop-nsh/README.md) 将可信的 Node 24 和 NSH 0.11.1 加入当前进程的 PATH，设置 NSH_TSC。测试用回环假模型和临时项目，不需要真实模型密钥。运行前关闭使用同一 NSH 应用标识的实例。

```powershell
Push-Location impls/go
gofmt -l .
go build ./...
go vet ./...
go test -count=1 ./...
Pop-Location
node conformance/run.mjs all

Push-Location impls/typescript/desktop-nsh
.\package.ps1
$env:GCODE_EXE = (Resolve-Path -LiteralPath .nsh/phase2/Tcode/nsh/assets/backend/gcode.exe).Path
node --test test/cli.mjs test/protocol.mjs test/stream.mjs test/switch.mjs test/prepare.mjs
nsh check
nsh test
nsh test --target windows
node test/live.mjs
node test/live.mjs --dual
node test/live.mjs --errors
node test/live.mjs --no-node
node test/live.mjs --timeout
.\test\package.ps1
Pop-Location
```

复用原 TS 测试时，以下命令仅对测试子进程映射 CLI 路径、临时目录、工作区和环境变量。保留 TS 测试文件、超时和断言。Node 的 `--test-force-exit` 用于用例执行结束后退出有残余句柄的测试进程。JS 注入的自定义宿主仍然是 TS，不能算作 Go 通过。普通 TS 基线须去掉 `--import`，在未设置该临时 Git 边界的独立终端按下方基线命令复现。

```powershell
Push-Location impls/typescript
$env:TCODE_KEYSTORE='off'
$env:GIT_CEILING_DIRECTORIES=$env:TEMP
foreach ($name in 'web-git','web','web-projects','web-context','web-model','web-mcp','web-automation','web-profiles') {
    node --import ./desktop-nsh/test/go-entry.mjs --test --test-force-exit --test-timeout=30000 "test/$name.test.mjs"
}
Pop-Location
```

## 实现与验收对应关系

以下 TS 路径相对 `impls/typescript/src`，Go 路径相对 `impls/go/internal`。测试列中的 `web-*` 对应上面的同名文件，`cli`、`prepare`、`switch`、`stream`、`live` 指 NSH 的 test 目录。比较优先级为仓库规格、一致性场景、TS 实测。

| 能力 | TS 对照 | Go 落点和行为 | 验证 |
|---|---|---|---|
| 入口、退出码、取消 | main.ts、shell/repl.ts | ../cmd/gcode、shell/repl.go。缺配置时 CLI 提示，桌面允许未配置。exec 要求免审批，支持事件落盘与继续 | smoke、SC-004-A、SC-011C |
| 模型网络 | providers/ | providers/{openai,anthropic,sse,retry}.go。片段拼接、错误脱敏、用量、退避和中断，非法参数不执行 | providers、web-model、SC-005 |
| 每轮执行 | core/agentloop.ts、turn.ts | core/{agentloop,middleware,turn,compact,trim}.go。计划模式优先、权限在最内层，轮前及模型调用前治理，默认 40 轮，达限先发 limit 后总结 | core/phase2_test.go、SC-006 至 SC-010 |
| 文件和命令 | plugins/tools、plugins/commands | plugins/plugins.go 显式注册。工作区内读写、glob、grep、todo、bash、web_fetch、补丁、撤销、plan、approval、init、memory。写入预检，已修改文件撤销时核对写后内容 | tools、smoke、SC-001、SC-002A/B/C/D、web-git |
| 四态与子任务 | core/permission.ts、subagent.ts、plugins/tools/task.ts | core/{permission,subagent}.go。allow/deny/always/scoped，授权限会话和动作。task 默认关闭，子任务上下文与授权隔离，受预算与父级取消约束 | core、SC-011A/B/C |
| 持久化和恢复 | core/session.ts、shell/web.ts | core/session.go、shell/web_history.go。逐条记录消息，按项目与 ID 去重，治理保存上下文快照，恢复先发布新文件，缺失结果按 R8 补占位 | web-context、web-projects、cli |
| 连接与切换 | shell/web.ts、desktop-nsh | shell/web.go、web_turn.go。回环动态端口、独立随机令牌、Host/Origin 校验，JSON 对象上限 1 MiB。状态写入、预留、自动化调度共锁 | TestDesktopGuards、prepare、stream、switch、live |
| 元数据和密钥 | kernel/config.ts、keyring.ts | kernel/config.go、secret_windows.go、shell/web_config.go。更换端点需新密钥，档案与活动密钥使用用户 DPAPI。无系统密钥服务时使用文件回退 | TestDesktopDPAPI、TestWindowsProfilesAtRest、web-profiles |

### HTTP 路由

成功通常返回 200。POST 必须发送 JSON 对象。字段错误通常为 400、未知资源 404、忙碌冲突 409，具体以路由为准。无效令牌 404，非本机 Host 或跨源 403。表内路由均位于进程给出的认证根之下。

| 方法与路径 | 输入、返回与副作用 | Go 源码与证据 |
|---|---|---|
| GET state、events | state 是裸快照。events 首包 hello.state，state.state 整体替换。seq 单调、心跳仅保活。活动流优先，按 sessionId、call_id 区分工具 | web.go、web_config.go，stream、cli |
| POST send、abort、permission | text 受理后异步运行。turn_start、user、text.delta、工具、审批、usage、error 或 aborted、turn_end、最终空闲快照。只有当前 pending 的 id 与有效 decision 可应答，迟到 404 | web_turn.go，cli、web |
| POST queue、queue/cancel | 归属取最新 queueOwner 的 sessionId 和 turnId，容量一，id 和 text 重试幂等。错归属 409，未知取消 404。abort 同时清队列，cancel 不停止本轮 | web_turn.go，cli、web |
| POST runtime/prepare、runtime/cancel | 仅桌面启用。预留时拒绝新写入和定时启动，在途、忙碌、审批或自动化冲突 409。撤销后恢复 | web.go、automation.go、TS shell/web.ts，prepare、TestAutomationSwitchLock |
| POST workspace、workspace/pick、projects/archive、projects/remove | 绝对路径，归档用 archived。移除只改导航。当前项目拒绝归档或移除。选择器返回 workspace 或空值 | web_actions.go，web-projects；系统选择器人工操作未完成验证 |
| POST session/new、session/select、session/rename、sessions/search | id 可带目标 workspace，title 最长 100 字符，query 最长 200 字符，最多 50 项并给出 truncated。搜索只覆盖标题和对话正文 | web_actions.go、web_history.go，web-projects、cli |
| POST config、preferences、yolo、command | baseUrl、model、protocol、contextLimit、apiKey，默认自动协议，默认审批 normal。偏好默认系统主题、16 号字、回车发送。命令 line 返回输出与状态。前后 Hook 使用项目目录和 30 秒超时 | web_config.go、profiles.go、web_actions.go，web、cli |
| GET usage、usage/balance、model/discover，POST model/test | 汇总稳定会话数、项目数与 token。模型探测独立于会话，余额仅支持对应协议。可取消，外部错误脱敏 | web_history.go、profiles_probe.go，web-model |
| POST model-profiles/save、select、delete、import，GET model-profiles/export | 名称、模型字段、档案 id 和来源校验，活动项禁止删除，导出仅 hasApiKey，导入不接收凭证 | profiles.go，web-profiles、Windows DPAPI 单测 |
| GET changes，POST changes/revert、stage、commit | path、paths 与 staged、message。验证仓库根路径，以真实 Git 索引执行。只撤销有本轮快照且未被外部修改的文件 | 对照 shell/webgit.ts，git.go、core/journal.go，web-git |
| GET/POST automations，POST automations/schedule、stop、resume、delete、worktree/remove | name、prompt、intervalMinutes、worktree。按 id 管理，清理须显式 merged 或 discard。独立日志、主轮次互斥、重启中断标记。与 TS 一样，已配置的自动化无交互执行，启用前应审核命令和项目 | 对照 core/automation.ts，automation*.go，web-automation |
| GET/POST memory，POST memory/clear，GET/POST skills | memory.md，内容上限 256 KiB，工具追加上限 500 字符。技能按 global/project 和 name 读写。Go 项目目录使用 .gcode/skills | web_actions.go、skills.go、plugins 下 memory*.go，web、cli、TestExtrasSkillsPreferencesAndProfiles |
| GET mcp/catalog，POST mcp/servers、servers/delete、servers/enabled、test（均以 mcp/ 开头） | 配置与启停、连接测试、资源和提示词、工具信任范围；快照隐藏环境变量。stdio 或 HTTP 连接，外部服务需独立可用 | shell/mcp.go、mcp/，web-mcp |

### 运行边界

Go 的认证根 GET 返回服务快照，未移植 TS 浏览器页面。Windows 上 Go 的项目级技能路径和桌面密钥存储与 TS 保持隔离。NSH 只记住成功握手的后端，草稿在同一窗口内恢复，关闭窗口不写盘。已执行的文件命令不会随停止而撤销。Windows 便携包中 Node 由宿主从 PATH 的绝对目录查找，开发脚本对具体可执行文件授权。应使用可信的 Node 安装目录。

## 验收日报

### 完成与交付

- **第二阶段一至三**　核对基线，按 ADR-007 仅恢复 Go 开发，更新所有权与同步清单。CLI、双协议、治理、写前快照、四态审批、子任务和事件导出均接入实际执行路径。未修改冻结场景或其他语言适配策略。
- **第二阶段四至五**　Go 直接提供 HTTP/SSE 和后端服务。NSH 复用同一 RuntimeClient、视图、草稿分区与控制器。TS 服务仅补充桌面切换的原子预留、撤销、调度互斥和在途请求计数。
- **第二阶段六**　已生成便携包并复验。ZIP 大小 32,361,974 字节，SHA256 为 `AABBA352B223F32A74F76CB3A5D29119BE85B3425E7CEF89F58ED44E1642A717`。包内 gcode.exe 的 SHA256 为 `14008B7D790F9875E1FC5C14853C8C54C58E5FDE1539651CAF07EE5AB1DEAB54`。使用 NSH 预编译运行时，缺 Inno Setup 6，未生成安装程序。第一阶段原包保留。

### 基线与最终结果

| 门禁 | 改动前 | 最终复跑 |
|---|---|---|
| Go build、vet、test | 编译、静态检查及原有测试包通过。初始格式清单采集时已出现并行新增的两份测试文件，不能当作干净格式基线 | gofmt 无输出，build、vet 退出 0，go test -count=1 -json ./... 共 110 项通过，含 10 项 smoke。cmd/gcode 和 internal/plugins 两个装配包无测试文件，无测试用例跳过 |
| Go 一致性 | 6 PASS、10 ALLOW_DIFF | 16 PASS、0 ALLOW_DIFF、0 DRIFT、0 INFRA。SC-011C 在 Windows 管道用 Ctrl+C 字节触发真实取消 |
| pnpm run check | 通过 | 通过 |
| pnpm test | 404 项，386 通过，16 失败，2 跳过 | 404 项，386 通过，16 失败，2 跳过，最终失败名称和基线相同 |
| pnpm run test:ui | 87/87 | 87/87 |
| pnpm run smoke | 7/7 | 7/7 |
| NSH 真实入口 | 第一阶段 live 1/1，含流式首段、写入和关窗 | check 通过，无头 4/4，Win32 4/4，Node 17/17，五种真实窗口场景各 1/1，迁移包 3/3 |

TS 基线与复测在 `impls/typescript` 用 Node 24.24.0 执行，设置 `TCODE_KEYSTORE=off`、独立 `TCODE_DATA_DIR`，`CHROME_PATH` 使用仓库 Playwright 安装的 Chromium。执行 smoke 前移除数据目录覆盖，由脚本分配 HOME。第一次复测多出 1 项「归档通过 SSE 同步」启动超时，堆栈在 web-projects.test.mjs 的 3 秒服务启动等待。降低同时运行的测试进程数量后原命令全量复跑恢复基线，未调整超时或断言。

原有 16 项包含 worktree 重试、会话恢复新文件发布、非 Git 目录、命名保存和配置落盘失败、3 项钥匙串、跨项目恢复失败及 session/config 两个子项、搜索和符号链接、技能、设置临时文件、停止命令后的批内写入、长期记忆。测试结果按 Node 自身统计包含父子测试。上述问题未作为本轮 TS 功能修改目标。

最终运行 `node conformance/run.mjs all` 的本机报告位于 `conformance/reports`，基线时间 03:13:06–03:14:36 UTC，最终时间 03:44:29–03:45:40 UTC。16 份最终报告中的 Go 产物标识均为 `8e0b9f47e3869726`。适配器按常规 go build 构建，发行包额外使用 -trimpath，故分别核验。逐项结果如下。

| 场景 | Go 基线 | Go 最终 | 其他端未通过项，前后相同 |
|---|---|---|---|
| SC-001、SC-002A、SC-002B、SC-002C、SC-002D、SC-004-A | 6 PASS | 6 PASS | C# 6 DRIFT |
| SC-005、SC-006、SC-007、SC-009 | 4 ALLOW_DIFF | 4 PASS | Rust、C# 各 4 ALLOW_DIFF |
| SC-008A、SC-008B | 2 ALLOW_DIFF | 2 PASS | TS、Python 各 2 DRIFT，Rust、C# 各 2 ALLOW_DIFF |
| SC-010 | ALLOW_DIFF | PASS | C# INFRA，Rust ALLOW_DIFF |
| SC-011A、SC-011B、SC-011C | 3 ALLOW_DIFF | 3 PASS | TS 在 C 为 DRIFT，Python、Rust、C# 各 3 ALLOW_DIFF |

五语言总命令前后均返回 2。未把其他端的失败或豁免计入通过。没有针对这些失败修改其他语言。

### 双端及故障验证

- 共享 cli.mjs 在两套独立临时项目中以真实 CLI 连接同一脚本的假模型。逐条比较非快照事件类型、工具与关联 ID、增量、终态、模型输入序列、用量与写入。主流程 8 轮、10 次请求，输入 66、输出 42、共 108 token。实际文件只有允许写入的目标存在。手动重连、旧归属 409、同 ID 幂等、迟到审批 404、撤销队列、停止、错误后继续、两次重启均通过。追加验证了复用 call_id、前后 Hook、命令退出、压缩后连续两次 /resume 和首次恢复后的新增输入。
- 实窗双端用例在同一窗口完成三轮 TS→Go→TS，12 次模型请求分别校验两端的测试凭证归属。确认中文首段先于结束显示，允许与拒绝落盘符合预期，忙时可取消切换，历史与草稿分开恢复。另测缺 Go 自动回退、PATH 无 Node 选 Go、真实 15 秒超时后双端启动失败及改选恢复。双击、旧代次迟到、启动崩溃、断流和撤销状态未知由控制器及协议回归覆盖。
- 最终包迁移到含中文和空格的临时目录，65 份 TS 文件哈希匹配。首启 TS 并切 Go，无 Node 重启仍选 Go，再次启动切回 TS。三次关窗均核对自有子进程退出。仅在 Windows 10 本机 DPI 实测。

### 原 TS Web 用例复用结果

下表是直接指向包内 Go 的测试运行器输出，保留所有失败，未替换原断言。总计 190 项，180 通过、10 失败、0 跳过。其中 web-profiles 有 1 个通过项使用 JS 内联自定义宿主，故真正进入 Go 的为 189 项，179 项通过。

| 文件 | 通过 / 总数 | 未通过项与证据 |
|---|---|---|
| web-git | 18/18 | 含目录联接重指、旧日志、暂存、撤销和临时仓库提交 |
| web-automation | 22/22 | 含 worktree 归属、未合并保护、停止、重启与清理重试 |
| web-model | 24/24 | 含双协议、挂起取消、超时、错误脱敏、模型发现与余额 |
| web-mcp | 13/13 | 含 stdio、HTTP、资源、提示词、审批及信任范围 |
| web | 51/54 | 283 行使用 .tcode/skills，而 Go 目录为 .gcode/skills；339 行创建符号链接报 EPERM；557 行以 POSIX 模式验证 0600，Windows 返回 0666。未把这些结果算作通过 |
| web-projects | 11/12 | 245 行在调用接口前创建符号链接报 EPERM，无法覆盖该组合用例的后半段 |
| web-context | 17/19 | 147 行等待固定的 tcode❯，Go 输出 gcode❯，另用共享 CLI 通过连续恢复。315 行要求 TS 特有的「本轮中断」，Go 依 specs/event.md R8 使用「（用户中止，未执行）」。真实强制退出、重启配对及重复输入测试通过 |
| web-profiles | 24/28 | 120、497、518、547 行要求钥匙串引用或空明文字段，测试环境禁用钥匙串。Windows 真实 DPAPI 已独立验证保存、重启、切换、删除、损坏保护。335 行 JS 自定义宿主不计入 Go |

### 未完成验证和风险

1. 当前 Windows 未启用 CGO 且无 gcc，go test -race 报 requires cgo。golangci-lint 未安装。取得兼容工具链后在 impls/go 运行 `go test -race ./...` 和 `golangci-lint run`。未替用户修改全局工具链、文件权限或开发人员模式。
2. 文件符号链接权限、POSIX 模式、macOS 钥匙串未在相应平台复验。Windows 目录联接另有真实路径测试。TS 文件回退与 Go 显式关闭密钥保护时会写入明文，必须限制数据目录访问，避免共享和提交。无法仅由 POSIX mode 推断 Windows ACL。
3. 模型和远端 MCP 使用可控服务，未动用真实凭证、实际付费端点、线上 Git 或生产项目。手动文件夹选择、实体输入法候选、其他 DPI、长时间运行、非 Windows 包与 Tauri 未完成验证。无新增跨团队集成请求。

保留未通过项。只有能力差异和平台证据收齐、严格场景及双向切换复验均通过且原入口无新增回归后，才重新评估 Tier 1。
