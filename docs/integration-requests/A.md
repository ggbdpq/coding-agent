# 集成请求 —— 子智能体 A（Python 一等公民）

> 规则：需要改所有权之外文件时，停止修改，在此追加条目（新的加在文件末尾），
> 并用本地替身绕过。主线程每天处理并回复。

## 条目

<!-- 模板
### A-REQ-<n>（日期）
- 需求：要改的文件与内容
- 原因：为什么所有权内的替身方案不够
- 绕过：当前用的本地替身（测试里怎么组装的）
- 主线程回复：（待填：接受 / 拒绝 / 改期，理由）
-->

### A-REQ-1（2026-10-25）
- 需求：`conformance/adapters/python.mjs` 的 `scenarioEnv()` 增加一行映射——
  `const rounds = scenario.input.max_tool_rounds; return { ..., ...(rounds ? { PCODE_MAX_TOOL_ROUNDS: String(rounds) } : {}) }`
  （与 typescript.mjs 对 `TCODE_MAX_TOOL_ROUNDS` 的映射同构）。
- 原因：SC-009 的场景级配置 `max_tool_rounds: 2` 依赖适配器映射到实现的环境变量。
  pcode 侧 `PCODE_MAX_TOOL_ROUNDS` 入口已落地（A2，`pcode/kernel/config.py`，缺省 40、
  非法值报错不静默），但 python.mjs 现只映射 `context_limit`——python 行第 3 次请求仍带
  tools schema，SC-009 无法实质 PASS。适配器不在 A 的所有权内（主线程第 4 阶段写）。
- 绕过：单测层面已锁行为（`test/test_limit.py`：`max_rounds=2` 时第 3 请求
  `has_tools=false`；配置解析 5 例含非法值报错）。SC-009 在本轮以 python 行逐条
  check 报告实际差异，不计入 PASS 宣称。
- 主线程回复：（待填：接受 / 拒绝 / 改期，理由）
