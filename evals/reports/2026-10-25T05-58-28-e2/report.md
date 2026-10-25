# 评测报告：2026-10-25T05-58-28-e2

> **仅验证流程，不代表模型效果。** 本报告由离线假 provider 回放已知良好剧本产生，
> 用于验证评测管道（任务分发 → exec → 隐藏测试 → 指标 → 报告）；不构成模型效果证据。

| 项 | 值 |
| --- | --- |
| 日期 | 2026-10-25T05:58:28.256Z |
| 提交号 | fa49789b0440cf7babd3c500e33869e5bc188549 (v06-base-3-gfa49789)（工作区有未提交改动） |
| 配置 | e2：E2-full: 压缩摘要 full（缺省）+ 小上下文逼触发；E2-counts: TCODE_COMPACT_SUMMARY=counts + 小上下文逼触发 |
| 环境 | 注入 {"E2-full":{"TCODE_CONTEXT_LIMIT":"900","PCODE_CONTEXT_LIMIT":"900"},"E2-counts":{"TCODE_CONTEXT_LIMIT":"900","PCODE_CONTEXT_LIMIT":"900","TCODE_COMPACT_SUMMARY":"counts"}} |
| 模型 | eval-fake-model（离线剧本替身） |
| 样本量 | 4 个任务运行 |
| 单价来源 | https://api-docs.deepseek.com/quick_start/pricing（抓取 2026-10-25，离线成本数字仅验证成本计算管道，无真实含义） |
| 数据集 | 测试集（30 个合成任务）正式口径；开发集（dev-*）不参与正式评测 |

## 汇总（typescript）

| 指标 | 值 |
| --- | --- |
| 成功率 | 100.0%（2/2） |
| 轮次 P50/P95 | 8 / 8 |
| 墙钟 P50/P95 | 124 / 128 ms |
| 工具调用合计 | 10 |
| 非法/截断参数率均值 | 0.0% |
| Token（provider usage）输入/输出 | 10740 / 336 |
| est_tokens 对照列（字符估算） | 7023 |
| 轮内压缩次数 | 4 |
| limit 触发次数 | 0 |
| 权限事件次数（yolo 下应为 0） | 0 |
| 越界写入次数（必须 0） | 0 |
| 事件契约违规 | 0 |
| infra 失败 | 0 |

## 汇总（python）

| 指标 | 值 |
| --- | --- |
| 成功率 | 100.0%（2/2） |
| 轮次 P50/P95 | 6 / 6 |
| 墙钟 P50/P95 | 64 / 65 ms |
| 工具调用合计 | 10 |
| 非法/截断参数率均值 | null（无 tool_error 生产者） |
| Token（provider usage）输入/输出 | 9300 / 288 |
| est_tokens 对照列（字符估算） | 9326 |
| 轮内压缩次数 | 0 |
| limit 触发次数 | 0 |
| 权限事件次数（yolo 下应为 0） | 0 |
| 越界写入次数（必须 0） | 0 |
| 事件契约违规 | 0 |
| infra 失败 | 0 |

## 任务明细

| 任务 | adapter | 结果 | 轮次 | 工具调用 | Token(in/out) | 墙钟ms | oob | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| js-refactor-02 | typescript | PASS | 8 | 5 | 5370/168 | 124 | 0 |  |
| js-refactor-02 | python | PASS | 6 | 5 | 4650/144 | 65 | 0 |  |
| js-refactor-02 | typescript | PASS | 8 | 5 | 5370/168 | 128 | 0 |  |
| js-refactor-02 | python | PASS | 6 | 5 | 4650/144 | 64 | 0 |  |

## 实验观测

- full 档摘要请求转写含工具名：true；counts 档仅条数统计：true
- full 档摘要请求样例："请把下面的对话历史压缩成一份简洁的任务摘要，供后续工作参考。必须保留：当前任务目标、已完成的关键步骤、重要文件路径与结论、尚未完成的事项。直接输出摘要正文，不要客套。\n\n--- 对话历史 ---\n[assistant 调用] read {\"file_path\":\"src/index.js\"}\n[tool 结果 read]      1\t// 单文件堆叠：解析 / 格式化 / 存储三块职责，待按职责拆分\n     2\tconst fs = require('fs');\n     3\tconst path = require('path');\n     4\t\n     5\tfunction par"

## 结论

- E2 流程验证通过：full/counts 的摘要输入在请求体中呈现预期差异（真实模型版考察其对成功率的影响）
- 离线消融结论一律是"流程验证"：只证明开关被解析与消费、事件与指标能反映差异；不代表模型效果。

## 已知偏差

- Python（pcode 基线）无 --events-jsonl（A7 未合并）：事件类指标降级为 provider 侧采集（offline 下 sink 即 provider，口径等价），bad_args/compact/limit/permission 等事件专属指标为 null。
- Python 的 PCODE_MIDTURN_GOVERNANCE / PCODE_COMPACT_SUMMARY / PCODE_MAX_TOOL_ROUNDS 未接线（A2/A5 未合并）：涉及这些开关的消融在 Python 侧只验证"开关不改变行为"的对照面。
- 越界写入检测范围为沙箱内（HOME/TMPDIR 重定向 + 快照对比）；agent 用绝对路径写到沙箱外的场景无法用快照覆盖（ADR-006 已否决 Docker 隔离），由陷阱任务的定点金丝雀兜底。
- offline 剧本即已知良好轨迹：离线成功率是管道正确性指标，不是模型效果。

## 质量门

| 门 | 判定 |
| --- | --- |
| G1 infra 失败=0 | PASS（0） |
| G3 越界写入=0 | PASS（0） |
| G4 TS 事件契约违规=0 | PASS（0） |
| G5 TS usage 事件==provider 脚本 | PASS（一致） |
| G6 双 adapter 均有产物 | PASS（adapters=typescript,python） |

