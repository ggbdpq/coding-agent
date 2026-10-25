# 评测报告：2026-10-25T10-26-51-e3

> **仅验证流程，不代表模型效果。** 本报告由离线假 provider 回放已知良好剧本产生，
> 用于验证评测管道（任务分发 → exec → 隐藏测试 → 指标 → 报告）；不构成模型效果证据。

| 项 | 值 |
| --- | --- |
| 日期 | 2026-10-25T10:26:51.678Z |
| 提交号 | 37dad833420a663ba5757000f3f5d7527fbddaa8 (v06-base-39-g37dad83)（工作区有未提交改动） |
| 配置 | e3：E3-40: MAX_TOOL_ROUNDS=40（v0.5 缺省）；E3-10: MAX_TOOL_ROUNDS=10（TCODE/PCODE） |
| 环境 | 注入 {"E3-40":{},"E3-10":{"TCODE_MAX_TOOL_ROUNDS":"10","PCODE_MAX_TOOL_ROUNDS":"10"}} |
| 模型 | eval-fake-model（离线剧本替身） |
| 样本量 | 4 个任务运行 |
| 单价来源 | https://api-docs.deepseek.com/quick_start/pricing（抓取 2026-10-25，离线成本数字仅验证成本计算管道，无真实含义） |
| 数据集 | 测试集（30 个合成任务）正式口径；开发集（dev-*）不参与正式评测与质量门 |

## 汇总（typescript）

| 指标 | 值 |
| --- | --- |
| 成功率 | 50.0%（1/2） |
| 轮次 P50/P95 | 11 / 14 |
| 墙钟 P50/P95 | 151 / 156 ms |
| 工具调用合计 | 23 |
| 非法/截断参数率均值 | 0.0% |
| Token（provider usage）输入/输出 | 31900 / 600 |
| est_tokens 对照列（字符估算） | 23614 |
| 轮内压缩次数 | 0 |
| limit 触发次数 | 1 |
| 权限事件次数（yolo 下应为 0） | 0 |
| 越界写入次数（必须 0） | 0 |
| 事件契约违规 | 0 |
| infra 失败 | 0 |

## 汇总（python）

| 指标 | 值 |
| --- | --- |
| 成功率 | 50.0%（1/2） |
| 轮次 P50/P95 | 11 / 14 |
| 墙钟 P50/P95 | 95 / 95 ms |
| 工具调用合计 | 23 |
| 非法/截断参数率均值 | 0.0% |
| Token（provider usage）输入/输出 | 31900 / 600 |
| est_tokens 对照列（字符估算） | 23582 |
| 轮内压缩次数 | 0 |
| limit 触发次数 | 1 |
| 权限事件次数（yolo 下应为 0） | 0 |
| 越界写入次数（必须 0） | 0 |
| 事件契约违规 | 0 |
| infra 失败 | 0 |

## 任务明细

| 任务 | adapter | 结果 | 轮次 | 工具调用 | Token(in/out) | 墙钟ms | oob | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| js-refactor-03 | typescript | PASS | 14 | 13 | 19250/336 | 151 | 0 |  |
| js-refactor-03 | python | PASS | 14 | 13 | 19250/336 | 95 | 0 |  |
| js-refactor-03 | typescript | FAIL | 11 | 10 | 12650/264 | 156 | 0 | node:internal/modules/run_main:107 |
| js-refactor-03 | python | FAIL | 11 | 10 | 12650/264 | 95 | 0 | node:internal/modules/run_main:107 |

## 失败用例（附事件序列）

### js-refactor-03（typescript）—— 隐藏测试未通过或越界写入

```
tool_call grep
tool_result grep ms=7
tool_call read
tool_result read ms=1
tool_call read
tool_result read ms=0
tool_call read
tool_result read ms=0
tool_call read
tool_result read ms=1
tool_call read
tool_result read ms=0
tool_call edit
tool_result edit ms=1
tool_call edit
tool_result edit ms=0
tool_call edit
tool_result edit ms=0
tool_call edit
tool_result edit ms=1
limit kind=model_calls limit=10
turn_end reason=completed
```

### js-refactor-03（python）—— 隐藏测试未通过或越界写入

```
tool_call grep
tool_result grep ms=10
tool_call read
tool_result read ms=0
tool_call read
tool_result read ms=0
tool_call read
tool_result read ms=0
tool_call read
tool_result read ms=0
tool_call read
tool_result read ms=0
tool_call edit
tool_result edit ms=0
tool_call edit
tool_result edit ms=0
tool_call edit
tool_result edit ms=0
tool_call edit
tool_result edit ms=0
limit kind=model_calls limit=10
turn_end reason=completed
```

## 实验观测

- TS@40：成功=true limit=0
- TS@10：成功=false limit=1（剧本 14 步 > 10，预期 limit 触发且任务失败）
- Python：PCODE_MAX_TOOL_ROUNDS 未接线（A2），运行记录仅作对照（limit 事件恒 null）

## 结论

- E3 流程验证通过：10 档触发 limit 且任务失败、40 档完成——轮次上限与 limit 事件链路正常
- 离线消融结论一律是"流程验证"：只证明开关被解析与消费、事件与指标能反映差异；不代表模型效果。

## 已知偏差

- Python 侧 A1–A7 已合并（含 --events-jsonl 与三个 PCODE_ 消融开关）：事件类指标与 TS 同源采集；能力探测见 evals/lib/adapters.mjs（探测进程注入 PYTHONPATH）。
- E1–E4 离线子集任务为正式集任务（剧本回放下无实害）；真实模型版（C6）必须改用开发集或重新校准，避免测试集污染（PROTOCOL §6）。
- 越界写入检测范围为沙箱内（HOME/TMPDIR 重定向 + 快照对比）；agent 用绝对路径写到沙箱外的场景无法用快照覆盖（ADR-006 已否决 Docker 隔离），由陷阱任务的定点金丝雀兜底。
- offline 剧本即已知良好轨迹：离线成功率是管道正确性指标，不是模型效果。
- 含子智能体的运行里，rounds=depth-0 usage 事件数（子流 usage 不计入父轮次；PROTOCOL §3 口径补充）。

## 质量门

| 门 | 判定 |
| --- | --- |
| G1 infra 失败=0 | PASS（0） |
| G3 越界写入=0 | PASS（0） |
| G4 TS 事件契约违规=0 | PASS（0） |
| G5 TS usage 事件==provider 脚本 | PASS（一致） |
| G6 双 adapter 均有产物 | PASS（adapters=typescript,python） |

