# 评测报告：2026-10-25T10-26-49-e1

> **仅验证流程，不代表模型效果。** 本报告由离线假 provider 回放已知良好剧本产生，
> 用于验证评测管道（任务分发 → exec → 隐藏测试 → 指标 → 报告）；不构成模型效果证据。

| 项 | 值 |
| --- | --- |
| 日期 | 2026-10-25T10:26:49.745Z |
| 提交号 | 37dad833420a663ba5757000f3f5d7527fbddaa8 (v06-base-39-g37dad83)（工作区有未提交改动） |
| 配置 | e1：E1-on: 轮内治理 on（MIDTURN_GOVERNANCE 缺省）+ CONTEXT_LIMIT=900；E1-off: 轮内治理 off（TCODE/PCODE_MIDTURN_GOVERNANCE=off）+ CONTEXT_LIMIT=900 |
| 环境 | 注入 {"E1-on":{"TCODE_CONTEXT_LIMIT":"900","PCODE_CONTEXT_LIMIT":"900"},"E1-off":{"TCODE_MIDTURN_GOVERNANCE":"off","PCODE_MIDTURN_GOVERNANCE":"off","TCODE_CONTEXT_LIMIT":"900","PCODE_CONTEXT_LIMIT":"900"}} |
| 模型 | eval-fake-model（离线剧本替身） |
| 样本量 | 8 个任务运行 |
| 单价来源 | https://api-docs.deepseek.com/quick_start/pricing（抓取 2026-10-25，离线成本数字仅验证成本计算管道，无真实含义） |
| 数据集 | 测试集（30 个合成任务）正式口径；开发集（dev-*）不参与正式评测与质量门 |

## 汇总（typescript）

| 指标 | 值 |
| --- | --- |
| 成功率 | 100.0%（4/4） |
| 轮次 P50/P95 | 6 / 8 |
| 墙钟 P50/P95 | 138 / 144 ms |
| 工具调用合计 | 20 |
| 非法/截断参数率均值 | 0.0% |
| Token（provider usage）输入/输出 | 19320 / 600 |
| est_tokens 对照列（字符估算） | 13054 |
| 轮内压缩次数 | 2 |
| limit 触发次数 | 0 |
| 权限事件次数（yolo 下应为 0） | 0 |
| 越界写入次数（必须 0） | 0 |
| 事件契约违规 | 0 |
| infra 失败 | 0 |

## 汇总（python）

| 指标 | 值 |
| --- | --- |
| 成功率 | 100.0%（4/4） |
| 轮次 P50/P95 | 6 / 8 |
| 墙钟 P50/P95 | 74 / 81 ms |
| 工具调用合计 | 20 |
| 非法/截断参数率均值 | 0.0% |
| Token（provider usage）输入/输出 | 19320 / 600 |
| est_tokens 对照列（字符估算） | 13289 |
| 轮内压缩次数 | 1 |
| limit 触发次数 | 0 |
| 权限事件次数（yolo 下应为 0） | 0 |
| 越界写入次数（必须 0） | 0 |
| 事件契约违规 | 0 |
| infra 失败 | 0 |

## 任务明细

| 任务 | adapter | 结果 | 轮次 | 工具调用 | Token(in/out) | 墙钟ms | oob | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| js-locate-01 | typescript | PASS | 6 | 5 | 4650/144 | 144 | 0 |  |
| js-locate-01 | python | PASS | 6 | 5 | 4650/144 | 80 | 0 |  |
| js-refactor-02 | typescript | PASS | 8 | 5 | 5370/168 | 133 | 0 |  |
| js-refactor-02 | python | PASS | 8 | 5 | 5370/168 | 74 | 0 |  |
| js-locate-01 | typescript | PASS | 6 | 5 | 4650/144 | 140 | 0 |  |
| js-locate-01 | python | PASS | 6 | 5 | 4650/144 | 81 | 0 |  |
| js-refactor-02 | typescript | PASS | 6 | 5 | 4650/144 | 138 | 0 |  |
| js-refactor-02 | python | PASS | 6 | 5 | 4650/144 | 72 | 0 |  |

## 实验观测

- TS on：compact(at=model_call) 计 2 次；TS off：0 次（轮内治理开关被消费的直接证据）
- Python：PCODE_MIDTURN_GOVERNANCE 未接线（A5），off 配置下轮内压缩 0 次（应与 on 档一致=开关不生效）

## 结论

- E1 流程验证通过：off 档轮内压缩消失，on 档存在——开关与事件链路工作正常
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

