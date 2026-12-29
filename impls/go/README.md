# gcode

极简的本地优先 coding agent：在终端里用自然语言读代码、改代码、跑命令。
Go 标准库实现，**零第三方依赖**（`go.mod` 无任何 require）——agent loop、SSE 流式解析、
工具执行、权限闸门、会话持久化全部手写。
同族实现：`../typescript/`（Node 版参照实现，行为规格以此为准）、`../python/`（Python 标准库版）。

定位：**教学为骨、可用为验收**——每个模块都能在面试里讲清楚，合起来是日常真的能用的工具。

## 快速开始

前置为 Go ≥ 1.26。Windows 双后端交付和已知差异见 [PHASE2.md](PHASE2.md)，切换、打包与回退见 [NSH 工作台](../typescript/desktop-nsh/README.md)。

```powershell
go build -o .\gcode.exe ./cmd/gcode
.\gcode.exe --help
.\gcode.exe web --desktop
```

最后一条启动本机 HTTP 和 SSE 服务，首行地址含本进程认证令牌，只交给客户端使用。启动完整界面用 `../typescript/desktop-nsh/run.ps1`。桌面可空配置启动，普通 CLI 缺少配置会提示并退出。Go 后端本身不需要 Node，Git、bash、ripgrep 与外部 MCP 服务按功能使用。

默认数据目录为 `~/.gcode`，可用 `GCODE_DATA_DIR` 指向独立目录。不要与 tcode 共用。Windows 保存模型设置时，活动密钥与档案密钥由当前用户的 DPAPI 保护。离线假模型测试使用 `GCODE_KEYSTORE=off`，此模式和非 Windows 文件回退会将密钥写入本地配置，勿用于共享目录。

```bash
# 1. 配置模型端点（任何 OpenAI 兼容 API；本地中转、云 API 都行）
export GCODE_API_KEY=sk-xxx
export GCODE_BASE_URL=https://你的端点/v1
export GCODE_MODEL=你的模型名

# 2. 跑起来
go run ./cmd/gcode            # 终端 REPL
go run ./cmd/gcode --yolo     # 跳过写/命令的逐次确认
go run ./cmd/gcode --help
```

也可以在 `~/.gcode/config.json` 里写 `{"apiKey":"...","baseUrl":"...","model":"..."}`，
优先级：环境变量 > 配置文件。代码不内置任何默认端点。

**协议**：默认 OpenAI 兼容（`POST {BASE_URL}/chat/completions`）；`GCODE_BASE_URL` 含
`/anthropic` 时自动切换 Anthropic Messages 协议（`POST {BASE_URL}/v1/messages`，
如 DeepSeek 的 `https://api.deepseek.com/anthropic`），也可用 `GCODE_PROTOCOL=openai|anthropic`
强制指定。Anthropic 端点的 BASE_URL 填到 `/anthropic` 为止，不要带 `/v1`。

其他环境变量：`GCODE_CONTEXT_LIMIT`（估算 token 预算，默认 100000）、
`GCODE_BASH`（win32 自定义 bash 路径）、`GCODE_MAX_TOOL_ROUNDS`（默认 40）和 `GCODE_SUBAGENT=1`（启用默认关闭的 task）。单任务入口 `exec` 要求显式允许免审批，支持 `--events-jsonl <path>`。事件可能含项目内容，请将日志放在受保护目录。

## 会话内命令

| 命令 | 作用 |
| --- | --- |
| `/help` | 帮助 |
| `/new` | 开新会话（清空上下文，换新会话文件） |
| `/resume [编号]` | 恢复历史会话；无编号列出最近 5 个 |
| `/yolo` | 切换本会话免确认模式 |
| `/compact` | 把当前对话压缩成摘要（调当前模型），释放上下文预算 |
| `/sessions`、`/init` | 查看会话、生成项目说明 |
| `/memory [内容 \| forget m1 \| clear]` | 查看、追加、按编号删除或清空记忆 |
| `/approval`、`/plan` | 查看或调整审批、切换只读规划 |
| `/undo` | 按变更日志撤销文件操作，无法撤销任意 shell 副作用 |
| `/exit` | 退出 |

**Ctrl+C 语义（v0.3）**：回答/工具进行中按 `Ctrl+C` = 取消本轮——HTTP 请求断开、
bash 进程树被杀、回到提示符，已产生的上下文保留；再次按下 = 强制退出进程。
空闲（提示符处）按 `Ctrl+C` = 退出。

## 工具集

| 工具 | 确认 | 说明 |
| --- | --- | --- |
| `read` | 免 | 带行号读文件，offset/limit 分段，>1MB 拒读 |
| `glob` | 免 | ripgrep 列文件，尊重 .gitignore |
| `grep` | 免 | ripgrep 搜内容 |
| `todo` | 免 | 会话内任务清单（插件 API 活样例） |
| `write` | 逐次 | 整文件写入，确认时展示全文（4000 字截断） |
| `edit` | 逐次 | 精确字符串替换，old_string 必须唯一 |
| `apply_patch` | 逐次 | 预检补丁并按批次记录变更 |
| `memory_append` | 逐次 | 向数据目录中的 memory.md 追加一条记忆 |
| `task` | 按父任务权限和子任务限制 | 开启后提供隔离的子任务上下文 |
| `bash` | 逐次 | 执行命令，输出 64KB 封顶、120s 超时强杀（win32 taskkill 杀树） |
| `web_fetch` | 逐次 | 抓公网页面文本；SSRF 防线：仅 http/https、拒绝私有/保留地址、重定向逐跳复检 |

`web_fetch` 正文读取中断时返回 `错误：读取失败：...`，不会把部分正文作为成功响应交给模型。
DNS 守卫保留底层解析错误链，Go 调用方可检查 `*net.DNSError`；工具展示沿用原错误文本。

写类操作默认逐次请求确认，可以仅放行本次、拒绝、按授权范围放行或在本会话全部放行。文件工具检查工作区边界。运行用户配置的命令、Hook 或外部工具仍具有当前用户权限，使用前应核对内容。
注意"本地优先"的含义：文件与命令都在本机，但对话上下文会发给你配置的模型端点。

## 上下文与记忆

- 会话逐行落盘到 `~/.gcode/sessions/*.jsonl`（首行 meta），`/resume` 读旧换新，永不改写旧文件。
- 轮前及每次模型调用前检查上下文预算，依次尝试清理旧工具输出、摘要压缩和裁剪。完整桌面活动记录与发送给模型的上下文分开保存。
- 指令注入：`~/.gcode/AGENTS.md`（全局）+ 项目根 `AGENTS.md`，按序拼进 system prompt。
- 429/5xx/网络错误指数退避重试（最多 3 次，仅首字节前；用户中止不重试）。

## 架构导览

五层结构 + 插件注册表（一切能力皆插件，自研零依赖内核）：

```
cmd/gcode/        # 装配：注册插件 → 创建 App → 起壳
internal/
├── kernel/        # 特权核心：插件类型/注册表/App 装配/配置/共享事件与线格式类型
├── core/          # agentloop、turn（事件生产者）、compact、trim、session、permission、systemprompt
├── providers/     # openai / anthropic 客户端+插件，sse/retry 共用件
├── plugins/       # plugins.go 唯一清单，工具与命令
├── mcp/           # 外部工具连接
└── shell/         # REPL、HTTP/SSE 服务、Git 与自动化
```

- 加能力只写一个文件 + 清单一行，活例是 `internal/plugins/tools/todo.go`。
- 分层铁律与决策记录：[ARCHITECTURE.md](ARCHITECTURE.md)。
- 对话核心（provider/agentloop）不依赖任何终端 API，换壳不动核心。

## 开发

```bash
go vet ./...        # 静态检查
go test ./...       # 单测（edit 唯一性、trim、compact、turn 事件序列、netguard、registry）+ 端到端冒烟
~/go/bin/golangci-lint run ./... # v2.14.0，含存量问题的本地完整检查
```

根仓库 CI 的 Go matrix 分支运行 `go vet` 与 golangci-lint v2.14.0；lint 只阻挡 PR/push diff 新增的问题，存量按类别逐步清理。
CI 仅在临时配置中加入固定基线 `65761d1`：事件 diff 可用时由 action 优先过滤；新分支/tag 首推或 API 取 diff 失败时，比较采纳前基线之后的变更，避免退回全量存量门禁。原 `.golangci.yml` 保持本地完整检查口径。

冒烟测试在 `internal/smoke/`：测试内 `go build` 出真二进制，起本地假 SSE 服务器
按剧本回包，子进程跑完整 REPL（工具闭环 / /resume / Anthropic 协议 / SSRF 拦截 /
权限 allow+deny 两轮 / /compact 摘要压缩），无任何真实网络依赖。

## 与 tcode 的行为差异

gcode 提供桌面协议，不分发浏览器页面。终端提示符、密钥保护与历史修复文案保留实现差异。严格场景结果与未完成验证见[第二阶段报告](PHASE2.md)。

## 验收（真实模型端到端）

拿一个故意带 bug 的玩具项目（如 `../typescript/fixtures/acceptance/`）：

```bash
cd 那个目录 && node --test   # 基线：4 绿 1 红
gcode --yolo
> 跑 node --test，修复 mod 让全部用例变绿，再跑一遍确认
```

通过标准：无人值守完成"跑测试 → read/edit 修复 → 复跑全绿"。

冒烟测试同时采集真实 REPL 的 stdout/stderr；每个输出块的写入与快照读取共用锁，`go test -race ./...` 检查持续输出时的并发安全。
