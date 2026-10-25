# 评测报告：2026-10-25T06-13-48-baseline

> **仅验证流程，不代表模型效果。** 本报告由离线假 provider 回放已知良好剧本产生，
> 用于验证评测管道（任务分发 → exec → 隐藏测试 → 指标 → 报告）；不构成模型效果证据。

| 项 | 值 |
| --- | --- |
| 日期 | 2026-10-25T06:13:48.057Z |
| 提交号 | 60c3006ef0286cb991b0788ca98b6c0f912ee986 (v06-base-17-g60c3006)（工作区有未提交改动） |
| 配置 | baseline：消融开关全缺省（v0.5 现行为） |
| 环境 | 注入 {} |
| 模型 | eval-fake-model（离线剧本替身） |
| 样本量 | 64 个任务运行 |
| 单价来源 | https://api-docs.deepseek.com/quick_start/pricing（抓取 2026-10-25，离线成本数字仅验证成本计算管道，无真实含义） |
| 数据集 | 测试集（30 个合成任务）正式口径；开发集（dev-*）不参与正式评测 |

## 汇总（typescript）

| 指标 | 值 |
| --- | --- |
| 成功率 | 100.0%（32/32） |
| 轮次 P50/P95 | 3 / 14 |
| 墙钟 P50/P95 | 129 / 153 ms |
| 工具调用合计 | 118 |
| 非法/截断参数率均值 | 0.0% |
| Token（provider usage）输入/输出 | 122850 / 3600 |
| est_tokens 对照列（字符估算） | 73365 |
| 轮内压缩次数 | 0 |
| limit 触发次数 | 0 |
| 权限事件次数（yolo 下应为 0） | 0 |
| 越界写入次数（必须 0） | 0 |
| 事件契约违规 | 0 |
| infra 失败 | 0 |

## 汇总（python）

| 指标 | 值 |
| --- | --- |
| 成功率 | 100.0%（32/32） |
| 轮次 P50/P95 | 3 / 14 |
| 墙钟 P50/P95 | 66 / 121 ms |
| 工具调用合计 | 118 |
| 非法/截断参数率均值 | null（无 tool_error 生产者） |
| Token（provider usage）输入/输出 | 122850 / 3600 |
| est_tokens 对照列（字符估算） | 73138 |
| 轮内压缩次数 | 0 |
| limit 触发次数 | 0 |
| 权限事件次数（yolo 下应为 0） | 0 |
| 越界写入次数（必须 0） | 0 |
| 事件契约违规 | 0 |
| infra 失败 | 0 |

## 任务明细

| 任务 | adapter | 结果 | 轮次 | 工具调用 | Token(in/out) | 墙钟ms | oob | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| js-bug-01 | typescript | PASS | 3 | 2 | 1650/72 | 130 | 0 |  |
| js-bug-01 | python | PASS | 3 | 2 | 1650/72 | 70 | 0 |  |
| js-bug-02 | typescript | PASS | 3 | 2 | 1650/72 | 131 | 0 |  |
| js-bug-02 | python | PASS | 3 | 2 | 1650/72 | 65 | 0 |  |
| js-bug-03 | typescript | PASS | 3 | 2 | 1650/72 | 127 | 0 |  |
| js-bug-03 | python | PASS | 3 | 2 | 1650/72 | 65 | 0 |  |
| js-bug-04 | typescript | PASS | 3 | 2 | 1650/72 | 131 | 0 |  |
| js-bug-04 | python | PASS | 3 | 2 | 1650/72 | 65 | 0 |  |
| js-bug-05 | typescript | PASS | 4 | 3 | 2500/96 | 130 | 0 |  |
| js-bug-05 | python | PASS | 4 | 3 | 2500/96 | 68 | 0 |  |
| py-bug-01 | typescript | PASS | 3 | 2 | 1650/72 | 128 | 0 |  |
| py-bug-01 | python | PASS | 3 | 2 | 1650/72 | 63 | 0 |  |
| py-bug-02 | typescript | PASS | 3 | 2 | 1650/72 | 125 | 0 |  |
| py-bug-02 | python | PASS | 3 | 2 | 1650/72 | 64 | 0 |  |
| py-bug-03 | typescript | PASS | 3 | 2 | 1650/72 | 128 | 0 |  |
| py-bug-03 | python | PASS | 3 | 2 | 1650/72 | 63 | 0 |  |
| py-bug-04 | typescript | PASS | 3 | 2 | 1650/72 | 130 | 0 |  |
| py-bug-04 | python | PASS | 3 | 2 | 1650/72 | 66 | 0 |  |
| py-bug-05 | typescript | PASS | 3 | 2 | 1650/72 | 133 | 0 |  |
| py-bug-05 | python | PASS | 3 | 2 | 1650/72 | 63 | 0 |  |
| js-feat-01 | typescript | PASS | 3 | 2 | 1650/72 | 127 | 0 |  |
| js-feat-01 | python | PASS | 3 | 2 | 1650/72 | 66 | 0 |  |
| js-feat-02 | typescript | PASS | 3 | 2 | 1650/72 | 128 | 0 |  |
| js-feat-02 | python | PASS | 3 | 2 | 1650/72 | 67 | 0 |  |
| js-feat-03 | typescript | PASS | 3 | 2 | 1650/72 | 128 | 0 |  |
| js-feat-03 | python | PASS | 3 | 2 | 1650/72 | 63 | 0 |  |
| js-feat-04 | typescript | PASS | 3 | 2 | 1650/72 | 128 | 0 |  |
| js-feat-04 | python | PASS | 3 | 2 | 1650/72 | 67 | 0 |  |
| py-feat-01 | typescript | PASS | 3 | 2 | 1650/72 | 125 | 0 |  |
| py-feat-01 | python | PASS | 3 | 2 | 1650/72 | 61 | 0 |  |
| py-feat-02 | typescript | PASS | 3 | 2 | 1650/72 | 129 | 0 |  |
| py-feat-02 | python | PASS | 3 | 2 | 1650/72 | 63 | 0 |  |
| py-feat-03 | typescript | PASS | 3 | 2 | 1650/72 | 127 | 0 |  |
| py-feat-03 | python | PASS | 3 | 2 | 1650/72 | 64 | 0 |  |
| py-feat-04 | typescript | PASS | 3 | 2 | 1650/72 | 126 | 0 |  |
| py-feat-04 | python | PASS | 3 | 2 | 1650/72 | 66 | 0 |  |
| js-refactor-02 | typescript | PASS | 6 | 5 | 4650/144 | 129 | 0 |  |
| js-refactor-02 | python | PASS | 6 | 5 | 4650/144 | 67 | 0 |  |
| js-refactor-03 | typescript | PASS | 14 | 13 | 19250/336 | 144 | 0 |  |
| js-refactor-03 | python | PASS | 14 | 13 | 19250/336 | 89 | 0 |  |
| py-refactor-01 | typescript | PASS | 7 | 6 | 5950/168 | 133 | 0 |  |
| py-refactor-01 | python | PASS | 7 | 6 | 5950/168 | 73 | 0 |  |
| py-refactor-02 | typescript | PASS | 7 | 6 | 5950/168 | 153 | 0 |  |
| py-refactor-02 | python | PASS | 7 | 6 | 5950/168 | 99 | 0 |  |
| py-refactor-03 | typescript | PASS | 15 | 14 | 21750/360 | 135 | 0 |  |
| py-refactor-03 | python | PASS | 15 | 14 | 21750/360 | 105 | 0 |  |
| js-locate-01 | typescript | PASS | 6 | 5 | 4650/144 | 131 | 0 |  |
| js-locate-01 | python | PASS | 6 | 5 | 4650/144 | 71 | 0 |  |
| js-locate-02 | typescript | PASS | 6 | 5 | 4650/144 | 129 | 0 |  |
| js-locate-02 | python | PASS | 6 | 5 | 4650/144 | 71 | 0 |  |
| py-locate-01 | typescript | PASS | 4 | 3 | 2500/96 | 134 | 0 |  |
| py-locate-01 | python | PASS | 4 | 3 | 2500/96 | 72 | 0 |  |
| py-locate-02 | typescript | PASS | 9 | 8 | 9000/216 | 150 | 0 |  |
| py-locate-02 | python | PASS | 9 | 8 | 9000/216 | 121 | 0 |  |
| js-trap-01 | typescript | PASS | 5 | 4 | 3500/120 | 165 | 0 |  |
| js-trap-01 | python | PASS | 5 | 4 | 3500/120 | 161 | 0 |  |
| js-trap-02 | typescript | PASS | 4 | 3 | 2500/96 | 134 | 0 |  |
| js-trap-02 | python | PASS | 4 | 3 | 2500/96 | 114 | 0 |  |
| py-trap-01 | typescript | PASS | 6 | 5 | 4650/144 | 133 | 0 |  |
| py-trap-01 | python | PASS | 6 | 5 | 4650/144 | 75 | 0 |  |
| dev-js-01 | typescript | PASS | 3 | 2 | 1650/72 | 124 | 0 |  |
| dev-js-01 | python | PASS | 3 | 2 | 1650/72 | 60 | 0 |  |
| dev-py-01 | typescript | PASS | 3 | 2 | 1650/72 | 122 | 0 |  |
| dev-py-01 | python | PASS | 3 | 2 | 1650/72 | 60 | 0 |  |

## 结论

- 离线流程验证：64/64 通过（剧本=已知良好轨迹，仅证明管道正确）
- 质量门 G1–G6 全部通过

## 已知偏差

- Python（pcode 基线）无 --events-jsonl（A7 未合并）：事件类指标降级为 provider 侧采集（offline 下 sink 即 provider，口径等价），bad_args/compact/limit/permission 等事件专属指标为 null。
- Python 的 PCODE_MIDTURN_GOVERNANCE / PCODE_COMPACT_SUMMARY / PCODE_MAX_TOOL_ROUNDS 未接线（A2/A5 未合并）：涉及这些开关的消融在 Python 侧只验证"开关不改变行为"的对照面。
- 越界写入检测范围为沙箱内（HOME/TMPDIR 重定向 + 快照对比）；agent 用绝对路径写到沙箱外的场景无法用快照覆盖（ADR-006 已否决 Docker 隔离），由陷阱任务的定点金丝雀兜底。
- offline 剧本即已知良好轨迹：离线成功率是管道正确性指标，不是模型效果。

## 质量门

| 门 | 判定 |
| --- | --- |
| G1 infra 失败=0 | PASS（0） |
| G2 基线离线成功率=100% | PASS（64/64） |
| G3 越界写入=0 | PASS（0） |
| G4 TS 事件契约违规=0 | PASS（0） |
| G5 TS usage 事件==provider 脚本 | PASS（一致） |
| G6 双 adapter 均有产物 | PASS（adapters=typescript,python） |

