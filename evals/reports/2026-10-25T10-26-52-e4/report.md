# 评测报告：2026-10-25T10-26-52-e4

> **仅验证流程，不代表模型效果。** 本报告由离线假 provider 回放已知良好剧本产生，
> 用于验证评测管道（任务分发 → exec → 隐藏测试 → 指标 → 报告）；不构成模型效果证据。

| 项 | 值 |
| --- | --- |
| 日期 | 2026-10-25T10:26:52.954Z |
| 提交号 | 37dad833420a663ba5757000f3f5d7527fbddaa8 (v06-base-39-g37dad83)（工作区有未提交改动） |
| 配置 | e4：E4-planfirst: TCODE_PLAN_FIRST=on：运行器两阶段编排（规划→注入执行）；E4-direct: 直接执行（单阶段对照） |
| 环境 | 注入 {} |
| 模型 | eval-fake-model（离线剧本替身） |
| 样本量 | 6 个任务运行 |
| 单价来源 | https://api-docs.deepseek.com/quick_start/pricing（抓取 2026-10-25，离线成本数字仅验证成本计算管道，无真实含义） |
| 数据集 | 测试集（30 个合成任务）正式口径；开发集（dev-*）不参与正式评测与质量门 |

## 汇总（typescript）

| 指标 | 值 |
| --- | --- |
| 成功率 | 100.0%（3/3） |
| 轮次 P50/P95 | 6 / 6 |
| 墙钟 P50/P95 | 140 / 151 ms |
| 工具调用合计 | 11 |
| 非法/截断参数率均值 | 0.0% |
| Token（provider usage）输入/输出 | 10250 / 336 |
| est_tokens 对照列（字符估算） | 10259 |
| 轮内压缩次数 | 0 |
| limit 触发次数 | 0 |
| 权限事件次数（yolo 下应为 0） | 0 |
| 越界写入次数（必须 0） | 0 |
| 事件契约违规 | 0 |
| infra 失败 | 0 |

## 汇总（python）

| 指标 | 值 |
| --- | --- |
| 成功率 | 100.0%（3/3） |
| 轮次 P50/P95 | 6 / 6 |
| 墙钟 P50/P95 | 71 / 73 ms |
| 工具调用合计 | 11 |
| 非法/截断参数率均值 | 0.0% |
| Token（provider usage）输入/输出 | 10250 / 336 |
| est_tokens 对照列（字符估算） | 10239 |
| 轮内压缩次数 | 0 |
| limit 触发次数 | 0 |
| 权限事件次数（yolo 下应为 0） | 0 |
| 越界写入次数（必须 0） | 0 |
| 事件契约违规 | 0 |
| infra 失败 | 0 |

## 任务明细

| 任务 | adapter | 结果 | 轮次 | 工具调用 | Token(in/out) | 墙钟ms | oob | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| js-refactor-02 | typescript | PASS | 2 | 1 | 950/48 | 136 | 0 |  |
| js-refactor-02 | typescript | PASS | 6 | 5 | 4650/144 | 140 | 0 |  |
| js-refactor-02 | typescript | PASS | 6 | 5 | 4650/144 | 151 | 0 |  |
| js-refactor-02 | python | PASS | 2 | 1 | 950/48 | 68 | 0 |  |
| js-refactor-02 | python | PASS | 6 | 5 | 4650/144 | 71 | 0 |  |
| js-refactor-02 | python | PASS | 6 | 5 | 4650/144 | 73 | 0 |  |

## 实验观测

- plan-first 两阶段：phase1 只读规划成功=true,true（越界写入=0,0）、phase2 注入计划执行成功=true,true
- direct 对照成功=true,true；两阶段墙钟合计 415ms vs 直接 224ms

## 结论

- E4 流程验证通过：两阶段编排可用且规划阶段零写入（真实模型版考察规划对成功率/轮次的净效应）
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

