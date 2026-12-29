# 第三阶段后端复验

2026-12-29，Windows 10 x64，Node 24.24.0，pnpm 12.6.0，Go 1.26.5。工作区为 `codex/runtime-contracts@52ddbc17099d588e7747d16cc77728720de1a4e7` 及本地改动。旧包、数据和偏好未迁移。本页只记录后端专项，汇总、最终发行包与性能结论见第三阶段主报告。

**结论**　Go 严格一致性仍为 16/16。TS 的 Windows 命令、授权和凭证存在实测差异。修复后仍有一次并行负载下的延迟写入，不能承诺按下停止即可撤销在途工具的副作用。此次不据此改变默认后端或实现分层。

## 原脚本复现

按 [第二阶段步骤](PHASE2.md) 在旧包上使用 `GCODE_EXE` 指向 `.nsh/phase2/Tcode/nsh/assets/backend/gcode.exe`。TS 源码用独立 HOME、USERPROFILE、数据目录及 `TCODE_KEYSTORE=off`。测试名和汇总见 `impls/typescript/desktop-nsh/.nsh/phase3/evidence` 的 `ts-pre.log`、`go-*-pre.log` 和对应退出码。日志去除了可含环境内容、文件差异或测试凭证的断言正文。原脚本中 Node 强制结束测试进程的选项仅用于复现，不作无泄漏证据。

| 检查 | 本轮改前实测 | 判读 |
|---|---|---|
| TS `pnpm test` | 404 项中 387 通过、15 失败、2 跳过，退出 1 | 第二阶段为 386、16、2。停止后同批写入用例本轮基线通过，不能据此排除进程树问题 |
| Go 原 TS Web 用例 | 180/190，10 失败，0 跳过 | 1 项为内嵌 JS 宿主，实际进入 Go 的为 179/189 |
| Go Web 分组 | git 18/18、automation 22/22、model 24/24、mcp 13/13、web 51/54、projects 11/12、context 17/19、profiles 24/28 | 与第二阶段相同，逐项原因见下 |
| 五语言 `node conformance/run.mjs all` | Go 16 PASS，TS 13 PASS、3 DRIFT | 改后在 04:36:18–04:37:39 UTC 的 16 份报告中，Go 标识为 `db34e21c9608c645`，两端判定与改前相同。五语言总退出码见主报告 |

TS 的 15 个失败按 Node 统计包含父子测试。临时目录的 Git 上级是本机主目录，影响 worktree 重试及“非 Git 目录”两个用例。复跑设置 `GIT_CEILING_DIRECTORIES=$env:TEMP` 限制临时项目向上发现仓库。另有 5 项依赖目录 chmod 只读失败（恢复发布、模型配置保存、跨项目恢复父项及 session 和 config 子项），4 项依赖钥匙串，3 项依赖文件符号链接，1 项依赖 POSIX mode。原跳过项为 Windows 的 bash 超时与悬空链接用例。

| 原用例及位置 | 实测原因 | 独立检查与剩余边界 |
|---|---|---|
| `web.test.mjs:283`、`:339`、`web-projects.test.mjs:245` | Go 项目技能在 `.gcode/skills`，原用例在 `.tcode/skills` 建别名，报 ENOENT。当前 Windows 创建文件符号链接报 EPERM | 两端各自创建、回读项目技能，禁止越界，目录联接不索引、不写入。未修改开发者模式或权限，文件符号链接分支未完成验证 |
| `web.test.mjs:557` | 两端保存 memory.md 后 Node mode 为 0666，原断言为 0600 | 真实读写、超限拒绝、清空。检查临时 memory.md 与 config.json 上 Everyone、Authenticated Users、Users 三组的允许读取 ACE，均为 0。未覆盖全部 Windows 有效权限组合或 POSIX 权限 |
| `web-context.test.mjs:147`、`:315` | 原用例固定等候 tcode❯ 及“本轮中断”。Go 用 gcode❯ 和 [R8](../../specs/event.md) 的“（用户中止，未执行）” | 继续用原 `test/cli.mjs` 检查两端各自提示符、两次恢复和复用工具 ID，不改原判定 |
| `web-profiles.test.mjs:120`、`:497`、`:518`、`:547` | 原用例要求空明文、macOS security 引用或相应故障，基线刻意禁用密钥库 | Windows 用户级 DPAPI 另测，不能代替 macOS 钥匙串。关闭密钥库的隔离测试仍使用合成密钥 |
| `web-context.test.mjs:354`、`web-projects.test.mjs:191`、`web-profiles.test.mjs:275` | Windows 的目录 chmod 未阻止创建或替换文件 | 在临时项目只读共享打开 config.json，模型更新和跨项目恢复均应返回 500，检查原配置、会话及消息不变，释放后重试成功。只阻止会话日志创建的分支未完成验证 |

## 已复现的实现问题

- **空配置**。新增 `TestEmptyDesktopConfigIsSetup` 原先失败。Go 桌面首启未填任何模型字段时保留 `ready=false` 并进入引导。CLI 仍提示缺配置，部分缺失和损坏文件仍报错。
- **中止与授权**。原 TS 只杀 shell，独立子进程仍写出延迟文件。现在超时与中止共用进程树终止逻辑，并等输出关闭后返回。Windows 下拒绝给命令解释器、复合命令和疑似路径按首词授权，保留普通 `git status` 的 scoped 能力。试验过自动选择注册表里的 Git Bash，Windows `cd` 与 Bash `cd` 语义不一致，导致原工作目录测试失败，已撤掉该自动选择。
- **中止边界**。子进程先发就绪标记，1100 ms 后尝试写文件。工具返回后继续观察 1300 ms。一次与其他测试并行的最终包复验出现文件，见 `windows-backend-concurrent.log`，当次未记录创建相对工具返回的先后。保留原阈值补计时后串行复测三次均未写入，发出中止至工具返回分别为 587、548、519 ms，见 `abort-1.log` 至 `abort-3.log`。无法据此证明高负载下必然及时终止。不可把已产生副作用的工具自动重放。
- **凭证**。原 TS 新保存的明文、环境变量改端点复用旧凭证、仅修改审批也把临时端点写回文件均有独立失败反例。现在 Windows 默认经系统 Windows PowerShell 调用 [CurrentUser DPAPI](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.protecteddata.protect)，密文在 `keyRef` 与配置一起原子发布。保护操作失败不降级。旧明文仍可读，载入不迁移。切换、重启、删除、损坏、替换数据目录及模拟缺少 PowerShell 均用随机测试凭证复验。Go 的 `TestDesktopDPAPI` 与 `TestWindowsProfilesAtRest` 独立通过。两端显式 `KEYSTORE=off` 仍会写入明文，不能用于真实凭证。

## 取消信号及一致性

SC-008A/B 的 TS 失败发生在 bash 产物。该机未设置 `TCODE_BASH`，默认安装位置没有 Git Bash，cmd 下 `cp` 和 `sleep` 无法运行。SC-008A 的两次询问及写入目标均符合预期。SC-011C 的 TS 报告为退出码 null、3 次模型请求，不能作为控制台 Ctrl+C 的实测。原冻结场景和断言均未改。

[独立控制台检查](../typescript/desktop-nsh/test/control_event_windows_test.go) 在隐藏新控制台中先核对进程清单恰为助手和本次启动的 CLI，再发 [CTRL_C_EVENT](https://learn.microsoft.com/en-us/windows/console/generateconsolectrlevent)。本机两端真实信号均断开流式 HTTP 请求并恢复提示符，`/exit` 均为 0。单独向管道发送 0x03 和换行，Go 取消当前轮，TS 观察 1 秒未取消。该检查覆盖真实信号与在途流，不代替 SC-011C 子任务级联或实体键盘操作。详情见 `control-event.log`。

## 复验命令

在 PowerShell 7 的 `impls/typescript/desktop-nsh` 目录使用 Node 24。先按主报告构建新包。以下命令不会替用户修改权限。

```powershell
$backend = (Resolve-Path -LiteralPath .nsh/phase3/new/Tcode/nsh/assets/backend).Path
$env:GCODE_EXE = "$backend/gcode.exe"
$env:TCODE_ENTRY = "$backend/bin/tcode.js"
$env:GIT_CEILING_DIRECTORIES = $env:TEMP
node --test test/windows-backend.mjs
node --test --test-name-pattern='停止命令后' test/windows-backend.mjs
go test -count=1 -v test/control_event_windows_test.go
go -C ../../go test -count=1 ./internal/kernel ./internal/shell -run 'DPAPI|WindowsProfiles|DesktopConfig|EndpointOverride' -v
```

Windows 专项的 CLI 分支用上述包内程序，直接模块分支从同版源码导入。原始脚本未调超时、未放宽断言，独立检查不计入原脚本通过数。未使用生产凭证、付费模型或真实用户项目作为测试目标。
