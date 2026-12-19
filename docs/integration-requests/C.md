# 集成请求 —— 子智能体 C（效果评测）

> 规则：需要改所有权之外文件时，停止修改，在此追加条目（新的加在文件末尾），
> 并用本地替身绕过。**真实模型调用前必须先在此登记费用估算并等主线程确认。**

## 条目

### C-REQ-1（2026-10-25）开通真实模型运行通道（C6/C8 真实版）——等确认，未获确认前不发起任何真实调用

- 需求：授权 `node evals/run.mjs --model <name>` 真实模型通道（代码占位已留，未获确认前 run.mjs 无 --offline 一律拒绝运行）；并确认模型选型。
- 模型选型建议：**deepseek-flash**（定价页 api-docs.deepseek.com/quick_start/pricing，抓取 2026-10-25 已无 deepseek-chat 条目，应为旧命名；off-peak 输入 $0.15 / 输出 $0.60 per 1M，peak 双倍）。备选 deepseek-v4-pro（off-peak $0.66/$1.98）。
- 费用估算（任务书 C6：每配置 3 轮）：
  - 配置数 9：baseline、E1 on/off、E2 full/counts、E3 40/10、E4 plan-first/direct（E5 依赖 I3 接线由主线程跑；E6 真实版 Python 侧 Token 依赖 A7，先行版只报成功率/墙钟）
  - 任务数 30（测试集；开发集不参与）；每配置 3 轮 → 30×3×9 = **810 次任务运行**
  - 每任务模型请求数：离线实测均值 5.5（P95=15），真实模型按 2 倍余量取 **11 请求/任务** → 约 **8.9k 次请求**
  - 每请求 token：按保守 **8k 输入 / 300 输出**（任务模板小、上下文随轮增长）→ 输入 ≈ 71M tokens，输出 ≈ 2.7M tokens
  - 金额：deepseek-flash off-peak ≈ **$12**、peak ≈ **$25**；v4-pro off-peak ≈ **$52**；波动余量 ×2 后建议预算上限 **$25（flash）/ $105（pro）**
  - 运行时长估计：按离线节奏（64 次运行 12s 为纯本地开销，真实瓶颈是 API 延迟），810 次任务运行 × 约 11 请求 × 串行 2-4s/请求 ≈ **7-10 小时**（可按配置分批跑）
- 原因：运行通道与费用审批超出 evals/** 所有权（硬约束：真实模型调用绝对禁止，连小样本试跑也不行）。
- 绕过：本轮全部结论来自离线假 provider（报告已标注"仅验证流程，不代表模型效果"）；C6 相关协议与占位写在 evals/PROTOCOL.md §7。
- 附带依赖（已在 A 任务书计划内，无需新授权，仅登记）：Python 侧真实版 Token 指标依赖 A7（--events-jsonl）；E1/E3 的 Python 消费依赖 A2/A5（PCODE_* 开关）。
- 主线程回复：（待填：接受 / 拒绝 / 改期，理由）

<!-- 模板
### C-REQ-<n>（日期）
- 需求：要改的文件与内容 / 需要的能力
- 原因：为什么所有权内的方案不够
- 绕过：当前用的本地替身
- （真实模型运行时）费用估算：模型 × 配置数 × 任务数 × 轮次的调用数与预估金额
- 主线程回复：（待填：接受 / 拒绝 / 改期，理由）
-->


### C-REQ-09（2026-12-19，SC-009 反例与 E9 适用范围）

- `docs/conformance-normalization-policy.md:41` 写明 SC-005…010“对非 TS 版本判 ALLOW_DIFF”，并要求 2026-11-18 到期未清空即开裁决。`docs/adr/ADR-004-实现分层.md:15–19` 区分 Tier 1 和三种冻结实现，`docs/arch-refactor/five-lang-sync.md:5,18–20` 登记 Python 已同步上限，子任务例外见 `specs/subagent.md:159–169`、ADR-005。旧 `conformance/run.mjs:14–21` 用 runtime !== "typescript" 覆盖两种情形。
- `node --test --test-name-pattern=09 conformance/runtime.test.mjs` 的隔离样本只把 SC-009 第三次出站请求的 has_tools 从 false 变为 true。原始两端 PASS，变异后严格 diff 均 DRIFT，原政策下 TS DRIFT、Python ALLOW_DIFF，恢复两端 PASS。模拟冻结实现同差异为 ALLOW_DIFF，超时为 INFRA。
- 另一个独立反例只移除一次 limit。按 `specs/agent-loop.md:109–114` 必须失败，现有 S1–S4 均未变，v1 判定仍 PASS。`docs/conformance-schema.md:17–24` 未采集机器事件，`conformance/scenarios/SC-009-round-limit.mjs:7–9` 只锁请求和退出。独立 JSONL 契约检查检出遗漏，未变更冻结场景。
- 用户已裁决，SC-005 至 010 仅三种冻结实现保留 E9，Python 与 TS 同样判 DRIFT。SC-011A/B/C 保持 draft，对 Python 及冻结实现保留例外。判定函数移至 `conformance/lib/diff.mjs` 供运行器与反例共用。后续仍需裁决是否将独立 JSONL 检查纳入统一门禁及同步政策原文。
