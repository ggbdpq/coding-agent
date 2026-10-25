# 同步清单（ADR-003：TS 参考实现先行 → ADR-004：分层后本清单 = Python 同步进度 + Tier 2 恢复清单）

> 依据 04-测试与验收 §5：ADR-003 各 WP 合并时在此登记（规则编号、TS 提交、其他版状态）。
> 场景级差异由 conformance 的 E 条目（ALLOW_DIFF）登记，规则级漂移登记在此。
> **2026-10-25（ADR-004 分层）**：Python 已完成 ADR-003 能力线同步（Tier 1）；
> Go / Rust / C# 冻结在 v0.5 能力线（Tier 2），下表"冻结版状态"列即恢复同步时的
> 待办清单，恢复条件见 ADR-004。

## 规则状态

| 规则编号 | 规则摘要 | TS 提交/分支 | Python（Tier 1） | 冻结版 go/rs/cs（Tier 2） | 登记来源 |
|---|---|---|---|---|---|
| permission R2/R3b | scoped 第四态（"本会话允许此类"）：进程内 Set<grantKey> 会话记忆；复合 shell 命令不可 scoped | feat/wp4-permission-scope | 已同步（A6，b160806；测试 test_scoped.py） | 冻结 v0.5，待同步 | WP4 |
| session-turn | 落盘时机+加载断尾修复 | feat/wp6-incremental-persist | 已同步（A3，66414f1；同一修复函数 test_crash_resume.py） | 冻结 v0.5，待同步 | WP6 |
| event R8 | 断尾占位文案家族统一（ts 长文案为登记偏差，待收敛） | 集成分支 | 已对齐家族文案（A3 用「（用户中止，未执行）」） | rs 已登记、go/cs 冻结核对 | WP6 合并时裁定 |
| agent-loop R9 | 中间件管线：planMode → 用户中间件 → permission（固定最内层，注册时断言）+ beforeModel/afterModel/wrapToolCall 洋葱 | feat/wp1-middleware | 已同步（A4，ed8b564；test_middleware.py） | 冻结 v0.5，待同步 | WP1 |
| context 触发点+摘要输入 | 治理挂轮前+每次模型调用前（清理→压缩→裁剪，压缩摘要输入含工具名/参数 200/结果 300） | feat/wp2-midturn-governance | 已同步（A5，4037ff5；test_governance.py） | 冻结 v0.5，待同步 | WP2 |
| agent-loop R2 | 上限可配（缺省 40）+ 触发先发 limit 事件 + 强制总结调用前 beforeModel | feat/wp5-limits | 已同步（A2，f51da26；PCODE_MAX_TOOL_ROUNDS） | 冻结 v0.5，待同步 | WP5 |
| 事件导出 R10–R13 | exec --events-jsonl（specs/event.md 增补） | ca991de | 已同步（A7，d934da0；逐字段同构） | 冻结，待同步 | v0.6 Z5/Z6 |
| subagent（ADR-005） | task 工具：隔离/权限交集/预算/取消级联/SC-011 | feat/subagent（B 轨） | 仅 TS 实现；python 登记 ALLOW_DIFF（SC-011 走 E9 前缀，复查 2026-11-18）；MCP stdio（A8）未移植，定性见 impls/python/docs/parity-map.md | 冻结，不排期 | v0.6 B |
