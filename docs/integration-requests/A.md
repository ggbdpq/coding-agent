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

## A-REQ-01（2026-12-19，Plan 拒绝事件）

- `specs/agent-loop.md:35–40,80–82` 要求“不发 tool_call 事件”、只回拒写文本和零耗时结果。`impls/typescript/test/planmode.test.ts:88` 要求“拒绝结果仍需对应调用事件，界面与回放才能配对”。`specs/event.md:28` 是一般权限检查前的时机，Plan 拒绝早于该检查。
- 最小反例为 /plan 后仅请求 write(a.txt)。两端初始打印 ⚙ write，磁盘未变。执行 `node --test --test-name-pattern=01 conformance/runtime.test.mjs` 对照原测试。SC-001 只核对回灌和字节，不能判定这项冲突。
- 已裁决，按 R6 在 Plan 放行后才通知调用，Web 独立渲染零耗时结果。用户已授权主线程纠正旧的正向配对断言，改验仅 read 发调用、write 恰有一个拒绝结果且耗时为零。冻结期望未改。
