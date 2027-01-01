# Tcode 原生工作台（macOS、Linux、Windows）

首装默认 TypeScript，在「设置 → 通用 → 运行后端」切换 TypeScript、Go、Python、Rust 或 C#。所有平台均将 rcode 和自包含的 ccode 随包分发，无需用户另装 .NET。macOS、Linux 包自带 Node、gcode 和 CPython 3.13，Windows 便携包自带 gcode.exe 和 CPython 3.13，使用 TypeScript 时另需本机 Node **>=24.21.0 且 <25**。构建使用 Go 1.26、NSH 0.11.1 和对应系统的运行时。请避免多个进程同时写入同一个后端的数据目录。

**凭证提醒**　Windows 的 TypeScript 和 Go 新保存的密钥默认由各自后端使用当前用户的 DPAPI 保护。TypeScript 通过系统 Windows PowerShell 调用，见 [keyring.ts](../src/kernel/keyring.ts)。旧明文配置可继续读取，不自动迁移。显式关闭密钥库会写入明文，仅供临时目录中的隔离测试。不要分享数据目录或把配置纳入项目。

`GCODE_KEYSTORE=off` 和 `TCODE_KEYSTORE=off` 只用于隔离测试。两端独立使用 `GCODE_DATA_DIR`、`TCODE_DATA_DIR`，默认对应用户目录下的 `.gcode`、`.tcode`。切到另一端需单独选择项目和配置模型，共享项目里的真实文件。会话、用量、自动化、授权与密钥不迁移。非活动端暂停调度。

## Python、Rust 和 C# 后端

桌面壳 [pcode_nsh.py](pcode_nsh.py) 使用仓库原有的 pcode 插件、会话存储、审批闸门和运行循环，走独占进程管道，不开放 HTTP 端口。目录默认为 `~/.pcode/desktop`，可用 `PCODE_DATA_DIR` 指定独立位置，不读取或迁移 CLI 的密钥和会话。点“选择项目”后填写现有目录的绝对路径。用 `/tools` 可在不连接模型的情况下核对工具，`/help` 查看命令。

[build_native.py](build_native.py) 在临时目录装配原有 Rust 和 C# 源码，仅用 [rcode.rs](rcode.rs) 和 [ccode.cs](ccode.cs) 替换临时副本中的 CLI 入口。构建机还需同架构 Rust/Cargo（建议 1.96 或更新）、系统链接器和 .NET 8 SDK。首次构建按 Cargo.lock 下载依赖并恢复 .NET 运行时包。Linux 上运行 C# 需 ICU（Debian 13 为 libicu76）。

Rust / C# 共用 Python 桌面壳管理项目和会话。壳只从自身目录启动固定的 rcode 或 ccode/ccode（Windows 加 .exe），读取各自真实插件注册表后才确认上线。推理、工具执行和审批来自对应的原生内核，不回退到 Python 推理。数据目录分别为 `~/.rcode/desktop`、`~/.ccode/desktop`，可分别用 `RCODE_DATA_DIR`、`CCODE_DATA_DIR` 覆盖；不要指向同一目录。停止原生任务会终止对应工作进程，下一轮重新握手，不会重放请求。

模型参数、项目、会话和固定/归档状态独立保存。这三个后端的 API Key 只保留在当前进程，切回后需重填；请使用 HTTPS 或本机回环地址。写操作逐次审批；Python 停止是协作式的，阻塞调用可能要等到返回。这三个后端暂不提供自动化、排队、Git 差异撤销或免审批模式。以下双后端的具体功能与历史测试记录仅适用于 TypeScript 和 Go。

## 工作台 0.3.0

NSH 三端共用页面。macOS 由系统绘制窗口按钮，使用 ⌘（例如 ⌘K 搜索、⌘, 设置），Linux 保留桌面原生标题栏并加宽会话树，Windows 和 Linux 使用 Ctrl。侧栏收起时，顶栏可直接搜索或新建会话。从顶栏搜索后按 Esc 返回原布局。切换后端期间，未发送的新会话草稿按后端和项目临时保留，关闭应用后不保留。

首次启动使用 TypeScript。升级沿用上次成功连接的后端。Ctrl+J 或 Ctrl+N 新建会话，Ctrl+K 搜索，Ctrl+B 收起或展开侧栏，Ctrl+, 打开设置。客户区宽度不超过 840 时，左上角按钮打开抽屉。点顶栏「轨迹」查看工具执行，从「查看差异」返回原消息。右下角显示连接和任务状态。「设置 → 外观」可调整主题、字号、对话宽度、侧栏时间和新会话提示。外观及「通用」里的发送快捷键在本机保存，三个后端共用。恢复默认只重置外观。

点项目名只展开或收起会话，点会话才切换。鼠标移到项目行可新建会话；移到会话行，点时间位置的「…」可固定、重命名或归档。固定的会话集中显示在「项目」上方的「已固定」分组，按最近活动排序，并标明所属项目。点「… → 取消固定」放回原项目。搜索仍包含固定会话。展开「已归档」，点「恢复」会保留此前的固定状态。归档当前会话时右侧保持打开，也可直接点「恢复会话」。两端各自保存标题、固定和归档状态，不删除消息。

输入 `/` 查看后端提供的命令。用输入框内的加号选择 Git 变更文件，其他文件可直接输入 `@相对路径`。模型通过当前后端的 read 工具读取引用。运行测试会请求模型核对并执行项目命令，结果以工具回执为准。只读规划下不能撤销或运行测试。只有后端提供写前快照时才显示撤销，需再次确认。扩大审批范围也需要确认。

点停止后先等服务恢复空闲，再核对项目文件。已开始的命令可能在终止前写入。撤销排队与停止当前轮分开操作。

## macOS 与 Linux 启动、打包

在目标系统上安装同架构 NSH 0.11.1（保留相邻 runtime 目录）、Go 1.26 和官方 Node 24 二进制发行包（>=24.21.0、<25，保留 bin 同级的 LICENSE）。另需可重定位的 CPython 3.13（macOS 实测 uv 的独立发行版，Linux 实测 Debian 13 系统包），将上述命令和 `python3.13` 加入 PATH。在本目录执行：

```sh
node unix.mjs run      # 开发启动；使用本机 Node 和当次构建的 gcode
node unix.mjs test     # 真实窗口、验证五后端 20 个方向切换、草稿和三个管道后端的 /tools，不调用模型
node unix.mjs package  # 打包当前系统与架构，不跨平台编译
```

- macOS：打开 `.nsh/macos/Tcode.app`。仅本机临时签名，未公证。
- Linux：需要 GTK 4 和图形会话。解压 `.nsh/linux/Tcode.tar.gz`，保留整个目录，运行 `./Tcode/Tcode`。无桌面的 GTK 验证可用 `dbus-run-session -- xvfb-run -a node unix.mjs test`。
- test 在临时数据目录中使用当前 TypeScript 和 Python 项目，不读写日常后端配置。握手、偏好和草稿断言通过后，截图位于 `.nsh/macos/` 或 `.nsh/linux/` 下的 `typescript.png`、`go.png`、`python.png`、`rust.png`、`csharp.png`、`return.png`、`tools.png`、`rust-tools.png`、`csharp-tools.png`。未配置模型时可以切换后端，不能发起推理。
- 打包仅带入 CLI、运行时及资源，不带本机数据。临时清单只授权开发用的五个绝对执行路径；发行包在自身资源中找五个程序，不依赖终端 PATH。Windows 入口仍使用下方 PowerShell 脚本。

## 五后端真实对话验收（可选）

先启动支持 OpenAI 流式工具调用的可信本机模型。以下示例使用已加载的 Qwen3-4B-Instruct-2507，端口和模型名按实际服务替换。测试固定访问 `http://127.0.0.1:<端口>/v1`，使用非敏感占位值 `local-only`，不需要云端密钥，也不会自动下载模型。普通切换测试不访问模型。

```sh
node unix.mjs test --dialogue 8080 Qwen3-4B-Instruct-2507
```

```powershell
.\run.ps1 -Test -DialoguePort 8080 -Model Qwen3-4B-Instruct-2507
```

每端使用独立临时项目和数据目录：先做口算，再让模型调用 read 读取随机六位交接编号。关闭宿主并移走原文件后，重新启动并追问编号。检查完整工具卡片和 JSONL 中的调用 ID、回执、轮数，确认没有重复读取。截图在 `.nsh/<平台>/dialogue-*/`。测试不授予写权限，不自动同意任何审批；回复格式不符、模型不遵循工具调用要求或接口异常均会导致测试失败。

## Windows 启动

以下命令在本目录使用 PowerShell 7 运行。构建需同架构 CPython 3.13 完整安装版（支持 `python3.13.exe` 或 `py -3.13`；也可将 `PCODE_NSH_PYTHON` 指向该解释器的绝对路径）。检查 `node -v`，确保 PATH 中排第一的是符合要求的版本。本次机器默认 Node 26.12.1，当前会话可这样切到已安装的 24.x。

```powershell
$node24 = Get-Command node.exe -All | Where-Object { $_.Version.Major -eq 24 -and $_.Version.Minor -ge 21 } | Select-Object -First 1
if (!$node24) { throw '请先安装 Node 24.21+ 的 24.x 版本' }
$env:PATH = (Split-Path $node24.Source) + ';' + $env:PATH
node -v
```

**便携版**　把 `Tcode.zip` 完整解压，保留 `Tcode.exe` 同级的 `nsh` 目录。在解压目标目录执行 `& .\Tcode\Tcode.exe`。本次构建的可执行文件也能直接运行。

```powershell
& .\.nsh\studio\Tcode\Tcode.exe
```

**开发版**　下载 [NSH v0.11.1 Windows x64](https://github.com/longbridge/nsh/releases/tag/v0.11.1)，用发布页的 SHA256 核对压缩包，解压并将含 `nsh.exe` 的 bin 目录放入 PATH，保留相邻的 runtime。本机验收时只在当前 PowerShell 进程引入临时工具目录，未全局安装。

```powershell
$cli = Join-Path $env:TEMP 'tcode-nsh-0111\cli\nsh\bin'
if (Test-Path -LiteralPath "$cli/nsh.exe") { $env:PATH = "$cli;$env:PATH" }
nsh -V
.\run.ps1 -Test  # 真实 Win32 窗口，五后端切换及 /tools，截图在 .nsh/windows/
.\run.ps1
```

按 Ctrl+, 打开设置，Ctrl+F 聚焦搜索框。例如搜“字号”可直接修改并预览，搜“归档”后回车可进入会话管理。点「已修改」只看偏离默认值的本地偏好，点行尾还原图标可单独复位，不改模板、模型或权限。Esc 先退出搜索或筛选，再关闭设置。

- 「个性化」可编辑四个快捷任务的名称和提示词，逐项保存。自定义任务只填入草稿，不会自动发送。模板以普通本地偏好保存，三个后端共用，不要写入密钥。
- 「项目管理」支持按路径查找和切换项目、隐藏不可用项目、调整侧栏每个项目默认显示的会话数。「会话管理」可跨项目搜索、固定、取消固定、归档和恢复，不会跳离当前会话。
- 「工具与权限」展示当前后端上报的工具和命令，可设置默认展开工具结果。调整审批仍须回到对话确认。「用量统计」显示当前会话累计输入和输出 Token，不是账户额度或上下文占用。

首次使用点左栏「项目」旁的加号，再打开「模型设置」，填写端点、模型、协议、上下文和密钥。换端点要重填密钥。默认 Enter 发送，Shift+Enter 换行。切换到 Ctrl+Enter 发送后，单按 Enter 换行。执行中可排队一条，取消排队不停止当前轮。断线后等「已连接」，先看消息和队列再决定是否重发。

开发脚本从自身目录解析 CLI，在独立目录编译 Go、Rust 和 C# 并为本次运行的绝对路径授权。打包入口使用 `asset:/backend/bin/tcode.js` 、`asset:/backend/gcode.exe` 和 `asset:/backend/python/python3.13.exe`。Node 从宿主 PATH 的绝对目录解析 `node.exe`，请将可信的 Node 24 放在首位。启动参数为数组。子进程只继承 NSH 基础环境和清单授权的变量。

任务、排队或审批未完成时不能切换；可从设置返回任务处理。服务端确认空闲并暂停调度后客户端才回收自有进程。新后端须在 15 秒内启动并通过 hello 校验。失败后自动尝试原后端，目标和原后端均不可用可重试或改选。上次成功的选择会保留。草稿按后端、项目和会话隔离，恢复后不会自动发送。切换或关窗前请核对实际文件，停止任务不会撤销已执行的命令。

在本目录设好上述 PATH 后，一键构建并启动便携版。

```powershell
.\package.ps1
if ($?) { & .\.nsh\studio\Tcode\Tcode.exe }
```

[第三阶段实验记录](PHASE3.md)对应历史包和旧探针坐标。新包单独输出到 `.nsh/studio`，保留 `.nsh/phase3` 的实验产物。压测期间普通包与旧包共用单实例 ID。此时用 `.\package.ps1 -Isolated` 和 `.\test\package.ps1 -Isolated` 验收，产物在 `.nsh/studio-isolated`。该选项只分开应用实例和后端选择偏好。手动并行启动前，须为两端指定独立的数据目录。

回退可直接在「设置 → 通用」选择 TypeScript。如果工作台不可用，关闭它后在本目录运行 `node ..\bin\tcode.js web`。第一阶段和第二阶段原包分别保留在 `.nsh/out/Tcode.zip` 和 `.nsh/phase2/Tcode.zip`。旧版本未必支持新密钥，请优先在新版设置中切回 TypeScript。无需复制、删除或合并数据。

## Windows 离线验证与打包

使用仓库原有的 TypeScript 7.0.2 或 NSH 管理的编译器。本机首次 `nsh check` 自动下载后找不到 `package/lib/tsc.exe`（os error 3），通过 `NSH_TSC` 指向父工程现有编译器。离线环境须先备好 CLI、Windows runtime、Node 与编译器。

```powershell
$tsc = Get-Item -Path '../node_modules/.pnpm/@typescript+typescript-win32-x64@7.0.2/node_modules/@typescript/typescript-win32-x64/lib/tsc.exe' -ErrorAction SilentlyContinue
if ($tsc) { $env:NSH_TSC = $tsc.FullName }
go build -C ../../go -o "$PWD/.nsh/gcode.exe" ./cmd/gcode
$env:GIT_CEILING_DIRECTORIES = $env:TEMP
node --test --test-concurrency=1 test/protocol.mjs test/stream.mjs test/switch.mjs test/prepare.mjs test/cli.mjs test/trajectory.mjs test/windows-backend.mjs test/visual/pixels.test.mjs bench/decision.test.mjs
nsh check
nsh test
nsh test --target windows
node test/live.mjs
node test/live.mjs --dual
node test/live.mjs --errors
node test/live.mjs --no-node
node test/live.mjs --timeout
.\package.ps1
.\test\package.ps1
$env:TCODE_BENCH_DIR = (Resolve-Path -LiteralPath .nsh/studio/Tcode).Path
node --test bench/http-test.mjs
```

- Node 测试使用独立临时项目、`TCODE_DATA_DIR`、`TCODE_KEYSTORE=off` 和回环假模型。覆盖裸快照、SSE 分包、旧序号、缺口、错误帧、断线恢复、重定向、写入失败、审批与队列、会话重启和进程回收。超时分支用 5 ms 注入时限测试，正常启动等待 15 秒。
- `nsh test` 与 Windows 测试共享替身。真实窗口测试 `node test/live.mjs` 在临时目录预选空项目，调用 `nsh test --target windows`，由 NSH 启动真实 CLI。只有模型响应由本地服务器提供。与替身共用 [conversation](test/contract.ts)，再验证授权文件、会话文件、关窗取消和草稿隔离。
- 打包时使用发行版预编译运行时，暂存 bin、src、package.json 和 gcode.exe，输出 `.nsh/studio/Tcode.zip`。包内无需源码检出、node_modules 或 NSH CLI。发行验证把 ZIP 解压到含中文和空格的独立路径，检查资源、偏好、无 Node 运行 Go 和三次关闭后的进程状态。
- 自动化只使用测试数据。如需手工验收真实文件夹选择，在新 PowerShell 中把 `$env:TCODE_DATA_DIR` 设为新建的临时目录，运行 `.\run.ps1`。选项目 A，再次打开选择器后取消，确认仍为 A。重启后核对最近项目。

## 第二阶段验收

见 [Go 与 tcode 能力对比及日报](../../go/PHASE2.md)。以下保留第一阶段原始基线，旧包和旧数字仅供追溯。

## 2026-12-29 第一阶段验收记录

在分支 `codex/runtime-contracts`，HEAD `52ddbc17099d588e7747d16cc77728720de1a4e7` 上就地测试。开始时已有 60 个状态条目，包含 Python、TypeScript、测试增删与审计稿，均保留。Windows 10 x64 19045，Node 24.24.0，pnpm 12.6.0，NSH 0.11.1（9b9260c），Git 2.55.0.windows.4，Rust/Cargo 1.100.1。

| 本目录检查 | 实测 |
|---|---|
| node --test | 6/6。实际文件允许后存在，拒绝与停止后不存在，迟到审批 404，旧队列归属 409，重启恢复用量和历史 |
| nsh check | 无类型错误 |
| nsh test | 无头 3/3 |
| nsh test --target windows | Win32 窗口 3/3。1,000 条历史，50 次列表更新，上翻后输入、草稿保留和回到底部通过。该用例 10.1 秒，含测试驱动和等待，不代表帧耗时 |
| node test/live.mjs | Win32 窗口 1/1。模型间隔 1.8 秒返回两段，结束前可见首段中文与 emoji，第二轮审批写入成功，切换会话恢复草稿 |
| 开发宿主与便携包 | 开发宿主完整重载后 PID 更换，关闭后旧、新进程均退出。ZIP 迁移开关 3/3，65 个后端文件逐个 SHA256 一致 |

父目录对照命令如下。UI 使用 Playwright 已安装的 Chromium 151.0.7922.34。测试前后均使用同一 Node、pnpm 和原有工作树内容。UI 和 smoke 修正运行环境后，前一组用不含 desktop-nsh 的临时副本复跑，后一组在工作区执行。

```powershell
Push-Location ..
$env:CHROME_PATH = node --input-type=module -e "import {chromium} from 'playwright'; console.log(chromium.executablePath())"
$env:TCODE_KEYSTORE = 'off'
$env:TCODE_DATA_DIR = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid()))).FullName
pnpm run check
pnpm test
pnpm run test:ui
Remove-Item -LiteralPath Env:TCODE_DATA_DIR
pnpm run smoke
Pop-Location
```

| 父工程 | 基线 | 复测 |
|---|---|---|
| pnpm run check | 通过 | 通过 |
| pnpm test | 404 项，386 过，16 失败，2 跳过 | 404 项，387 过，15 失败，2 跳过 |
| pnpm run test:ui | 87/87 | 87/87 |
| pnpm run smoke | 7/7 | 7/7 |

`pnpm test` 已含 `test:web` 的 8 个测试文件。对照失败名称，未发现新增失败。共同失败涉及 worktree 重试、恢复新文件发布失败、非 Git 目录、模型配置命名保存及写盘失败、三项钥匙串、跨项目恢复失败（含 session 与 config 子项）、搜索上限和符号链接、技能创建、设置防符号链接与长期记忆。仅基线失败的「停止正在执行的命令后，同批后续写入工具不会执行」复测通过，未归因于本次改动。

初跑 UI 缺 `chromium_headless_shell-1234`，浏览器启动失败后测试服务未退出，终止了这两次测试的子进程。改用上述 CHROME_PATH 后重测。初跑 smoke 强制共用一个数据目录，E1 等不到 tool_result，移除覆盖后由脚本为各场景分配独立 HOME。未改旧测试。Tauri 的 `cargo test --locked --offline --manifest-path desktop/src-tauri/Cargo.toml` 因缺少缓存的 `rfd` 报错 101。未完成验证的还有手动系统文件夹选择、实体输入法候选窗、不同 DPI 与长时间内存占用。输入法组合事件和按键已由 NSH 在 Win32 上驱动验证。缺 Inno Setup 6，仅有便携 ZIP 和 .iss，未生成安装器。

## 视觉复验

独立实例用于回归，运行前关闭手动打开的独立实例。先在父工程安装已声明的开发依赖和 Playwright Chromium，将原型放在下载目录，再在本目录执行 `pwsh -NoProfile -File .\test\visual.ps1 -Build`。可通过 `-Prototype` 指定原型路径。两轮 PNG 和指标保存在 `.nsh/visual`。脚本保留原始像素阈值，超差或缺少 125% 环境将返回非零，不更改系统缩放。

## 边界与回退

[Workbench.tsx](Workbench.tsx) 只消费 [RuntimeClient 与状态](runtime.ts)。[host.ts](host.ts) 和 [lifetime.ts](lifetime.ts) 管子进程，[tcode.ts](tcode.ts) 负责认证、协议、投影与重连。只有授权前缀下的回环 GET/POST 可用，拒绝重定向。新连接等待 hello，快照替换历史，流式文本按 32 ms 合并。断线只重连，写请求不自动重放。审批、工具、持久化及队列的最终决定在后端。分工参考 [Maka 的产品装配](https://github.com/apache/maka/tree/main/products/maka) 和 NSH 0.11.1 的 [CLI](https://github.com/longbridge/nsh/blob/v0.11.1/website/docs/cli.md)、[进程](https://github.com/longbridge/nsh/blob/v0.11.1/website/modules/standard-modules.md)、[网络](https://github.com/longbridge/nsh/blob/v0.11.1/website/docs/networking.md)、[测试](https://github.com/longbridge/nsh/blob/v0.11.1/website/docs/testing-and-trace.md)与[打包](https://github.com/longbridge/nsh/blob/v0.11.1/website/docs/packaging.md)。

第二阶段按 [ADR-007](../../../docs/adr/ADR-007-Go恢复同步.md) 恢复 Go 开发。[switch.ts](switch.ts) 串行管理进程代次、空闲预留与回退。[tcode.ts](tcode.ts) 是 TypeScript 和 Go 共用的协议实现，Python、Rust 和 C# 使用 [pcode.ts](pcode.ts)，按连接代次、会话与工具调用 ID 丢弃过期响应。

回退时先结束当前任务并关闭 NSH。使用原 CLI、Web 或 desktop/ 下的 Tauri 入口。无需更改父工程、迁移会话或清除用户数据。若需要对照两版，请为测试进程另设独立数据目录。
