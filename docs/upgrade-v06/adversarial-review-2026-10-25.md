# 对抗式审查记录（2026-10-25，第 5 阶段）

全新上下文审查子智能体（只读 + /tmp 攻击脚本），对象 main@861b61b。
结论：**5×P1、9×P2、1×P3**；核心安全设计（精确名工具交集、task 恒排除、
planMode 共享拦截、审批冒泡语义、yolo/grants 不下传）全部攻击失败。
完整报告原文见当日审查日报；此处登记判定与处置。

## 处置台账

| # | 级别 | 问题 | 处置 |
| --- | --- | --- | --- |
| 1 | P1 | evals Python 能力探测不带 PYTHONPATH 恒失败 → Python 恒降级采集、偏差叙事过时 | 已修：探测注入 PYTHONPATH；偏差清单重写为已合并事实；重建报告（python 30/30 events_jsonl_used=true） |
| 2 | P1 | web 壳无子审批冒泡（TCODE_SUBAGENT=on 时子审批静默拒绝） | 已修：web.ts 复用同一张审批卡片接 subagentApprovalSlot；折叠展示仍登记未做 |
| 3 | P1 | anthropic 真实流 message_start+message_delta 都带 usage → prompt 双计（TS+py 同病） | 已修：两版跨事件累积、流结束合并发一次；双红测试锁定（真实形状假流） |
| 4 | P1 | py-trap-01 check 死断言（expected 哈希未参与判定 + 空文件哈希值错误） | 已修：期望从任务模板逐字节派生；攻击（改写 storage.py）实测 exit 1、合法路径 exit 0 |
| 5 | P1 | 多配置报告 tasks/*.json 文件名不含 config → 后写覆盖先写、汇总不可复算 | 已修：非 baseline 配置进文件名与 taskBrief；E1 8 文件齐全 |
| 6 | P2 | 基线报告混入开发集（tasks.mjs 把 dev 放进可运行注册表） | 已修：默认 ids 排除 dev-*（30×2=60），meta 区分正式/开发样本量 |
| 7 | P2 | E1–E4 离线子集落在正式任务上（测试集校准路径） | 已登记：PROTOCOL §6 增加 C6 纪律（真实模型版必须用开发集）；离线剧本回放无实害 |
| 8 | P2 | 父级 Token 总量漏计（SubagentResult.usage 无消费方） | 已登记：specs/subagent.md 已登记偏差 #1 |
| 9 | P2 | rounds 口径在子智能体场景含糊 | 已修：PROTOCOL §3 注明只数 depth-0 usage 事件 |
| 10 | P2 | README"九工具"过时（TS 实注册 10 个、py 9 个） | 已修：README 按注册现实改写 |
| 11 | P2 | README"消融矩阵 E1–E6"超出现状 | 已修：E1–E4 已实现 / E5、E6 待真实模型阶段 |
| 12 | P2 | "≤3 并行"措辞超前（调度器未接线、并发恒 1） | 已修：README 措辞 + specs/subagent.md 偏差 #2 |
| 13 | P2 | files_touched"声明即记"含被拒调用 | 已登记：specs/subagent.md 偏差 #3（B-REQ-1 定义的口径，保持） |
| 14 | P2 | repl 下 --events-jsonl 子流落孤儿文件 | 已修：main.ts 子流接线限 exec 壳（specs/event.md R10 只承诺 exec） |
| 15 | P2 | 子审批卡片 'a' 文案失信（只放行本次却承诺会话级） | 已登记：specs/subagent.md 偏差 #4，随下次壳改动修正 |
| 16 | P2 | anthropic pause_turn 不在映射表（落 unknown） | 已登记：specs/provider.md 已登记盲区（规格盲区，真实端点验证随 C6） |
| 17 | P3 | fakeprovider.mjs 返回对象重复键 | 已修 |

## 未能验证项（如实登记）

- 真实 Anthropic 端点的流行为（无凭证）：#3、#16 基于官方文档化事件形状 + 假流复现，
  真实验证随 C6。
- Tier 2（Go/Rust/C#）与"五版 session schema 通用"表述未复审。

## 门禁（修复后）

npm test 377/377 · tsc 干净 · TS 冒烟 7/7（含 anthropic 场景）· Python 145/145 +
冒烟 6/6 · conformance 抽查 SC-001/005/010（非 ccode 行全 PASS）· test:ui 87/87
（一轮 86/87 为已知时序抖动，复跑全绿）· evals 离线 60/60 + E1–E4 报告重建。
