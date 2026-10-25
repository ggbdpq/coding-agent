# evals —— 效果评测（ADR-006 的实现）

一句话：任务集 30 个合成任务 × 双实现（tcode/pcode）× 离线假 provider，
给出可复现的流程验证数字与报告；真实模型运行（C6）本轮绝对禁止，协议与
费用估算见 `docs/integration-requests/C.md`，需主线程确认。

## 快速开始

```bash
node evals/selftest.mjs            # 运行器自检（能检出失败，14 项）
node evals/lib/tasks.mjs           # 任务清单校验（30 正式 + 2 开发集）
node evals/tools/verify-tasks.mjs  # 任务双向验证（模板必挂 → 剧本必过）
node evals/run.mjs --offline       # 基线离线全量 + 质量门 G1–G6（验收命令）
node evals/run.mjs --offline --abl all   # 基线 + E1~E4 消融离线版
node evals/run.mjs                 # 拒绝运行（无 --offline 一律拒绝：本轮无真实模型通道）
```

可选参数：`--adapter typescript|python|both`、`--filter <任务id子串>`、
`--include-dev`（开发集只作运行器调试，不进质量门与正式报告）。

## 目录

| 路径 | 内容 |
| --- | --- |
| `PROTOCOL.md` | 评测协议（C0）：任务格式/运行方式/指标口径/质量门/消融/报告 |
| `tasks/` | 任务集（`INDEX.md` 有分布表与逐任务说明；30 正式 + `dev-*` 开发集） |
| `lib/` | runner / adapters / fakeprovider / metrics / report / prices / tasks 校验器 |
| `run.mjs` | 运行器入口：基线 + 质量门 + E1–E4 消融编排 |
| `selftest.mjs` | 评测器自检（S1–S5，红操先行） |
| `tools/verify-tasks.mjs` | 任务集双向验证 |
| `reports/` | 报告产物（Markdown + JSON + 每任务 JSON；离线报告一律标注"仅验证流程"） |

## 数字口径提醒

离线成功率 = 管道正确性指标（剧本即已知良好轨迹），**不是模型效果**；
对外引用的每个数字必须能在 `reports/` 找到对应报告（AGENTS.md 规则 5、ADR-006）。
Python 基线（pcode v0.5）无 `--events-jsonl`（A7 未合并）、无消融开关接线
（A2/A5），相关指标为 null 或 provider 侧降级口径，报告"已知偏差"逐条注明。
