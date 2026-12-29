# 第三阶段 · Windows 原生工作台与双后端对照

> 历史实验已停，以下包和测量坐标不适用于 Studio 0.3.0。2026-12-29 按用户选择保留旧数据并转为 [Studio 快速验收](.nsh/studio-quick-1625/验收.md)，没有重启旧版压测或修改默认后端。
>
> [首段记录](.nsh/phase3/series/full/)在应用更新前落盘 1,825 条。续跑核对两版包、后端与计划，复用了已完成组的 1,820 条，未收齐的空闲组重新预热。[续跑记录](.nsh/phase3/resumed/full/)包含复用数据，共 2,442/5,760 次，含预热与 1 次失败，不与首段累加。16:08 新版短问答中，探针无法读取进程句柄，取到的最后一帧仍是活动状态，驱动停止。后续检查未发现该进程仍在运行。不能据此断定程序泄漏或成功退出。未完成两端各两小时长稳、100 次往返、30 次开关窗、补充滚动和输入计时，未取得完整默认项判定数据。

**首装继续使用 TypeScript，已有用户沿用最后一次成功选择。Go 保持 Tier 2。** 这次只交付本地便携版。TS 在高负载下有一次延迟写入，Windows 五语言测试中 TS 仍有三项漂移。即使个别耗时指标达到门槛，也不能据此把默认改成 Go。性能门禁与实现分层独立。

## 包和回退

| 文件 | SHA-256 |
| --- | --- |
| [新版便携包](.nsh/phase3/new/Tcode.zip) | `9DDB2939F913FBA640445FA9A549C90DC23663799CCC37D735159407F669446C` |
| [旧界面配修复后后端](.nsh/phase3/old/Tcode.zip) | `DCE111AFF165A1BAE694D921AB5B687472189881D46551DE2C1B15E539146AC6` |
| [第二阶段原包](.nsh/phase2/Tcode.zip) | `AABBA352B223F32A74F76CB3A5D29119BE85B3425E7CEF89F58ED44E1642A717` |

2026-12-29 在 `codex/runtime-contracts@52ddbc17099d588e7747d16cc77728720de1a4e7` 就地工作。原有 145 条短状态，含未提交实现。保留[工作区清单](.nsh/phase3/evidence/status-before.txt)、[改造前输入](.nsh/phase3/evidence/inputs-before.txt)和[旧版视图源码](.nsh/phase3/old-src/)。输入清单 SHA-256 为 `5EC91D38F775FDC51709FC0D47FE596F3D765E81F5212A0613187AAC20D00AD9`。新旧包各有 65 个 TS 资源和 1 个 Go 程序，[旧清单](.nsh/phase3/evidence/old-backend.txt)和[新清单](.nsh/phase3/evidence/new-backend.txt)的哈希均为 `216D7C79444A9BB3C05354A855096B3E5F26510EA1D8BEF45630E553D1CFB6BE`。第二阶段原包只用于复现，性能两组使用修复过的同一对后端。

在 PowerShell 7 进入本目录并按 [README](README.md) 选用 Node 24.21+ 的 24.x 与 NSH 0.11.1。系统 PATH 默认 Node 26。Go 可独立运行，TS 需要 Node。打包需 Go 1.26 和 NSH 的 Windows 运行时。旧版源码为未提交快照，请随实验记录保存。重建会更新对应目录的包，复核历史实验请保留原 ZIP。

```powershell
./bench.ps1 build
& ./.nsh/phase3/new/Tcode/Tcode.exe
```

切回 TS 时先等当前任务和队列为空，点顶栏 TypeScript。界面故障时先关闭窗口，再用 `node ../bin/tcode.js web` 打开同一 TS 后端。旧版未必认识新密钥引用，不要复制配置或从另一端迁入授权和会话。

## 工作台改动

参考 [Apache Maka 3772529 的工作台组件](https://github.com/apache/maka/tree/3772529f8aca7b4509ca3c101c23f8d4f134c8c2/products/maka/workbench/app) 和 [desktop-workers.png](https://github.com/apache/maka/blob/3772529f8aca7b4509ca3c101c23f8d4f134c8c2/website/src/assets/desktop-workers.png)。Workbench 与 SessionTree 用于确定会话导航和焦点的归属，MessageRow 与 WorkbenchInput 用于分开任务、回复和常用操作。SessionApprovalRequest 把授权放到当前任务旁，TrajectoryLedger 将执行细节与正文分开。附件 HTML 只用来核对交互。客户端继续用 NSH 原生控件、同一 RuntimeClient 和两端互斥协议，没有引入 WebView、品牌图或生产依赖。Tauri 的 [backend.rs](../desktop/src-tauri/src/backend.rs) 启动同一个 TS Web 服务，沿用 [web.html](../src/shell/web.html) 页面，两入口保留。

- 左栏宽 240，正文与输入区居中，窄窗折叠。会话树搜索、新建与设置，顶部显示当前后端和对话／轨迹，诊断按需展开。
- 用户消息右对齐，工具结果按真实调用关联。正文与轨迹各自保留位置。可选中文本复制。编辑工具展示服务提供的差异，批量补丁仅有文件清单时不虚构逐行差异。
- 一次允许和拒绝直接可见，扩大范围须确认。输入区切模型和审批方式，组合输入期间禁止发送。草稿只在当前窗口内按后端、项目、会话隔离。主题切换也仅在本次运行有效。
- 新版在已配置的空会话里，点输入并点发送共两次，查看轨迹一次，允许一次或拒绝一次，扩大授权需先展开并选择后再确认。旧版无独立轨迹页。自动化耗时含驱动与回环等待，不代表人工操作速度。

[脱敏实窗截图](.nsh/phase3/screens/)包含旧／新界面、两端、空态、对话、审批、历史以及新版轨迹和暗色。实际 Windows 10 桌面是 1920×1080、96 DPI。外窗设为 1366×768 和 1920×1080 后，客户区实测 1350×729 和 1904×1041，另测窄窗。窗口尺寸调整不等于改变物理显示模式。

| 操作 | 旧版 | 新版 |
| --- | --- | --- |
| 短问答 | [旧对话](.nsh/phase3/screens/old-ts-short.png) | [新对话](.nsh/phase3/screens/new-ts-short.png) · [暗色](.nsh/phase3/screens/new-ts-short-dark.png) |
| 审批 | [旧审批](.nsh/phase3/screens/old-ts-approval.png) | [新审批](.nsh/phase3/screens/new-ts-approval.png) · [窄窗](.nsh/phase3/screens/new-ts-approval-870.png) |
| 执行过程 | [工具摘要](.nsh/phase3/screens/old-ts-tool.png) | [轨迹](.nsh/phase3/screens/new-ts-trajectory.png) |

## 功能复验

后端逐项复现、根因和等价测试见 [PHASE3-checks](../../go/PHASE3-checks.md)。路径均相对于当前工作台目录，[原始日志](.nsh/phase3/evidence/)分开保留基线、调试失败和复跑。

| 命令或组 | 实际结果 |
| --- | --- |
| Go 的 `gofmt -l .`、`go build ./...`、`go vet ./...`、`go test -count=1 -json ./...` | 格式无输出，构建与 vet 成功，110 → 111 项通过。新增空配置不再误报配置错误 |
| `node conformance/run.mjs all` | 两次总退出码 2。Go 16/16 严格通过。TS 13 通过，SC-008A/B、SC-011C 漂移。Python 11 通过、3 宽容、2 漂移。Rust 6 通过、10 宽容。C# 9 宽容、6 漂移、1 基础设施失败。其他语言策略、冻结场景未改 |
| 复用 TS 原 Web 测试 | 前后均 180/190，扣除 JS 自定义宿主后真实 Go 为 179/189。目录、符号链接、POSIX 文件模式、提示符、R8 文案及钥匙串的 10 项失败仍保留 |
| TS `pnpm run check`、`pnpm test`、`pnpm run test:ui`、`pnpm run smoke` | 类型检查成功。原 404 项中本轮基线 387 通过、15 失败、2 跳过，最终 388 通过、14 失败、2 跳过。UI 复跑 87/87，冒烟 7/7 |
| Windows 命令与密钥 | [独立检查](.nsh/phase3/evidence/windows-backend-final.log) 6/6。真实 DPAPI、配置发布失败、技能与 ACL、延迟写和授权。独立控制台向自有 CLI 投递 CTRL_C_EVENT，两端均取消并正常退出。TS 不响应管道 Ctrl+C 字节，不能据控制台测试改判 SC-011C |
| NSH | Node 组合门禁 28/28，`nsh check` 通过，`nsh test` 和 `nsh test --target windows` 均 9/9。第一次 Windows 新增用例直接键入换行触发发送，按真实 Shift+Enter 逐行输入后原断言通过 |
| 真实后端及窗口 | `node --test bench/http-test.mjs` 18/18。live、dual、errors、no-node、timeout 五组 5/5，含同窗三轮切换、审批、队列、缺可执行文件、15 秒启动超时与回退。迁移到临时中文空格目录，65 份 TS 资源匹配，三次开关窗口均成功，含无 Node 的 Go 和回切 TS |

TS 基线无 Git 边界，临时目录被主目录 Git 仓影响。最终测试设置 `GIT_CEILING_DIRECTORIES=$env:TEMP`，两个 Git 失败消失。默认 cmd 环境没有 sleep，停止用例在 80ms 之前已返回 completed，原断言仍失败。对同一原用例单独指向已安装的 Git Bash 后通过，见 [stop-bash.log](.nsh/phase3/evidence/stop-bash.log)。曾尝试自动寻找注册表 Git Bash，导致 Windows 的 cd 行为改变，原会话目录测试失败，已移除此自动发现并复测 12/12。TS Web UI 未设 CHROME_PATH 时 87 个浏览器测试均未正常初始化，手动停止挂起的测试驱动，未用于证明无泄漏。指向已安装 Chromium 后首次 86/87，项目树相对时间断言失败，最终全量 87/87。

## 实验命令与统计口径

```powershell
./bench.ps1 pilot -Layer http -Scenario short
./bench.ps1 full -Layer new -Scenario configured
./bench.ps1 screens
./bench.ps1 suite -Output ./.nsh/phase3/series-next
./bench.ps1 report -Output ./.nsh/phase3/series/full
node --test bench/decision.test.mjs
```

完整实测使用 `suite`，依序跑 full、soak 和 stability。输出目录必须全新。只复算已有记录时用 report，不启动后端，不写应用偏好。未安装源码依赖时可直接对照 CSV 与 JSONL。报告中的路径是本地实验产物，未进入客户端压缩包。

- [运行环境](.nsh/phase3/series/environment.json)和[清单](.nsh/phase3/series/full/manifest.json)记录电源、硬件、版本、文件哈希与计划顺序。Windows 10 x64 19045，i7-7700，8 逻辑核，约 32 GiB，平衡电源，Node 24.24.0、Go 1.26.5、NSH 0.11.1。未控制系统文件缓存，不作冷盘结论。
- 隔离 HOME、用户目录、数据目录和项目，关闭真实密钥库，临时随机假凭证与回环模型。两界面均直接启动发行程序，按后端偏好分别启动。服务端分空配置、已配置、千条历史、首轮和同进程第二轮。握手、用量、事件序列、调用次数与磁盘结果均在 HTTP 层核对，协议差异不靠录制真实凭证分析。
- 使用单调时钟。HTTP 从创建进程到解析地址、有效 hello 和状态就绪，交互从发出请求到接收对应事件。在客户端从启动到探针捕获第一个可截取窗口、看到活动后端，再输入任务并观察发送按钮可用。frameProxyMs 只表示可截取窗口。paintMs 从点击到 PrintWindow 捕获固定助手首字区域像素，含轮询延迟，不能精确表示显示器扫描完成。idleMs 在实窗中同时要求完整输出落盘和界面恢复可操作。切换样本按出发后端分组，由点击到目标高亮并能输入发送。模型等待按请求体到达至末片写出计算，本地余量仍含回环与驱动开销。
- 资源探针每 200ms 采样一次，保留 PID、创建时间、进程名、工作集、Private Bytes、线程、句柄和累计 CPU。整树峰值为同一时刻之和，工作集可能共享页面。processCpuMs 含进程启动和关闭，cpuMs 为交互 CPU 增量，cpuPercent 按逻辑核归一。探针耗时及自身 CPU 单列，不计入整树。短进程在两个采样点间开始又退出可能漏记。空闲 60 秒采用每次最后 250 个有效采样的中位数，样本不足不代填。
- 预先设定种子 20261229，普通组每批各端预热 5 次，均衡 AB/BA 两批各 30 对。参与 P95 判定的短问答、长流和工具实窗组每批 100 对。HTTP 慢流、故障和空闲为专项。原始记录中负数 pair 为预热。按轮配对重采样 2000 次，P50 用中位数，P95 用最近秩，最大值独立报告。A 为 TS、B 为 Go；同后端界面对照 A 为旧、B 为新。diff 为 B−A，value 为差值占 A 的百分比，零基线留空。区间列 absLo/absHi 为绝对差，lo/hi 为百分比。失败保留原行并列失败率，缺少有效配对不补样本。
- 判定脚本要求两批同样的至少两项主指标降低至少 15%，且相对区间上界严格小于 0。其余主项和逐项保护指标不得恶化超过 5%。任何关键功能、严格场景、风险或完整性证据缺失均保留 TS。合成边界用例独立执行，未写入实测。
