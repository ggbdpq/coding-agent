# v0.6 基线登记（Z1）

- 日期：2026-10-25
- 基线提交：main@`3933fd8`（merge: ADR-003 架构重构（WP0-WP7）与 UI 改版合入 main）
- 执行环境：macOS arm64（darwin 24.6.0），Node v24.21.0，Python 3.13.11，Go 1.25.5，Rust cargo 1.92.0，**dotnet 缺失**，Chrome 已安装（CHROME_PATH 已设）

## 结果总表

| 套件 | 命令 | 结果 |
| --- | --- | --- |
| TS 全量单测 | `npm test`（impls/typescript） | **319/319 通过**，0 失败，约 76s |
| TS 浏览器 UI 测试 | `npm run test:ui` | **74/87 通过，13 失败**（登记见下） |
| TS 冒烟 | `npm run smoke` | **7/7 场景通过**（A/B/C/D/E1/E2/H） |
| Python 单测 | `python3.13 -m unittest discover -s test`（impls/python） | **61/61 通过**，约 1s |
| Python 冒烟 | `python3.13 test/smoke.py` | **6/6 场景通过**（A/B/C/D/F/H） |
| 一致性全量 | `node conformance/run.mjs all` | TS+Python+Go+Rust 全 PASS/ALLOW_DIFF；**6 DRIFT + 1 INFRA，全部由 ccode 引起**（登记见下） |

## 失败项登记（只登记，不修）

### F1 test:ui 13 红（共性问题：统一 ~4.35s 超时形态）

87 个用例中 13 个失败，耗时全部集中在 4334–4365ms（疑似浏览器自动化统一等待超时）：
排队响应重试、项目导航切换、配置行下钻、设置内选择保存配置、归档项目与恢复、
日常工作台导航、Git 变更暂存提交、自动化任务删除、MCP 服务器管理、长期记忆编辑、
worktree 清理失败刷新、缺模型 hero notice。

初步定性【待验证】：浏览器交互等待超时的共性问题，非单点功能回归。旁证：同一套
test:ui 在作者机器上于 2026-10-18（`5b58782`，"composer 模型位"提交正文）为
87/87 全绿，本机失败应是 Chrome 版本/交互时序的环境差异。**影响**：第 4 阶段集成
门（I3 起）要求 test:ui 全绿，此前必须先定性这 13 个（环境形态 vs 真实回归），
否则集成门无法按字面达成。

### F2 一致性 6 DRIFT：ccode 预构建二进制在本机启动即崩

SC-001、SC-002A/B/C/D、SC-004A 的 DRIFT **全部且仅**来自 csharp 一行：
`fresh sha256:cb6085f4…@2026-10-03 | failed/131 | exit 131 | provider_requests 0`。
其余四版（TS/Python/Go/Rust）在这些场景全部 PASS。exit 131 且零模型请求 =
进程启动即崩溃（预构建产物与本机 arm64 环境不兼容或产物损坏）。dotnet SDK 缺失
无法本机重建验证。SC-010 的 csharp 判 INFRA 同因。

### F3 一致性 SC-010：非 TS 版 ALLOW_DIFF（E9 过渡政策，非缺陷）

python/go/rust 在 SC-010 判 ALLOW_DIFF，依据 `conformance/run.mjs` 的 E9 条目
（ADR-003 TS 先行，复查日期 2026-11-18）。这是已登记的过渡政策，不计失败。

## 环境陷阱（影响所有后续命令）

1. **非交互 shell 的 `python3` 是 CommandLineTools 的 3.9**（`str | None` 语法直接
   ImportError；交互 shell 靠 alias 指到 3.13）。**一切脚本化调用必须显式
   `python3.13`**。conformance 适配器硬编码 `python`，PATH 上原本没有——已在
   `~/.local/bin/python` 建符号链接指向 `python3.13`（删除即回滚）。
2. zsh 配置有一组无害报错（`_encode/_decode command not found`），不影响命令语义。

## P1–P8 复核（计划 §2.4，2026-10-25）

| # | 问题 | 复核证据 | 结论 |
| --- | --- | --- | --- |
| P1 | 无效果评测 | 仓库无 eval/benchmark 目录 | 成立 |
| P2 | ADR-003 六条规则四版待同步 | five-lang-sync.md 六行均"四版待同步" | 成立 |
| P3 | 8 个场景 draft | SC-004A、SC-005~010 共 8 个 draft；frozen 5 个 | 成立 |
| P4 | 无子智能体 | src 无 subagent 命中；plugins/tools 无 task.ts | 成立 |
| P5 | README/CI 口径过时 | README.md:14 "全部对齐 v0.5.0"、:107 "权限三态"、:111 "超预算 80%"；ci.yml:105 "4 scenarios × 5 runtimes" | 成立 |
| P6 | 41 个过期 .js | 磁盘 41 个（git 跟踪 40 + 未跟踪 main.js）；src/*.js 最后提交 2026-09-27，src/*.ts 持续演进至 2026-10-05 之后 | 成立 |
| P7 | Token 字符估算 | trim.ts `estimateTokens` = ceil(chars/3) + 每条固定开销 | 成立 |
| P8 | 记忆无作用域/来源/撤销 | memory_append.ts 仅 32 行，无 scope/source/forget | 成立 |

## 基线结论

- TS / Python / Go / Rust 四版的单测与冒烟在基线上全绿；失败集中在 **test:ui（本机
  浏览器环境形态）** 与 **ccode（预构建产物崩溃）**，均非本轮工作引入，v06-base 带
  登记在案的已知问题出发。
- `v06-base` 标签包含本文件登记的全部已知失败；后续任何阶段不得把 F1/F2 当作
  本轮改动造成的回归，也不得在未定性 F1 前宣称"test:ui 全绿"。
