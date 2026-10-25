# v0.6.0 发布说明（草案——发布动作等主线程与用户确认，未打标签）

> 状态：草稿。确认发布后：① `kernel/app.ts` VERSION → 0.6.0（桌面 desktop/package.json
> 版本同步）；② 打 tag；③ GitHub Release 粘贴本说明（数字以 evals/reports/ 为准，
> 真实模型消融未完成前相关栏留空并如实标注）。

## v0.6.0 —— 分层实现、子智能体与效果评测

**一句话**：TS 与 Python 升级为一等实现（Tier 1），Go / Rust / C# 冻结在 v0.5
能力线（Tier 2，可逆）；新增规范先行的子智能体（TS）；新增语言中立的效果评测
框架与合成任务集；一致性场景从 5 个 frozen 扩到 13 个 frozen。

### Tier 1 能力线（ADR-003 六规则 + 事件导出，TS 与 Python 双实现）

- 每次模型调用前的上下文治理：清理旧工具输出 → 压缩 → 裁剪（阈值 80%，
  压缩摘要保留工具名/参数/结果片段，同轮最多 2 次）
- 非法 / 截断的工具参数不再静默变 `{}`：拒绝执行、回灌固定话术、发 `tool_error`
  事件（`finish_reason=length` 视为截断）
- 四态权限：allow / deny / always / scoped（本会话允许此类；复合 shell 命令不可 scoped）
- 轮次上限可配（缺省 40）：触发先发 `limit` 事件再强制总结（总结请求不带 tools）
- 逐条落盘 + 加载断尾修复（同一修复函数家族文案）
- `exec --events-jsonl <path>`：事件流逐行导出（AgentEvent + ts/session_id/depth/
  parent_call_id），评测与审计用
- Python 同步映射表：`impls/python/docs/parity-map.md`；五语言同步清单转为
  分层口径（docs/arch-refactor/five-lang-sync.md）

### 子智能体（TS 实现，ADR-005 / specs/subagent.md）

- `task` 工具：上下文隔离（不继承父会话消息）、权限只降不升（有效工具集 =
  声明集 ∩ 父当前可用集）、独立预算（轮次/Token/墙钟）、取消级联、只读子任务
  ≤3 并行、结构化结果回传；`TCODE_SUBAGENT=on` 启用，默认 off 行为不变
- 审批冒泡到父级审批闸；父 yolo / always / scoped 不作子免审依据；exec 下需
  审批工具直接拒绝
- 一致性场景 SC-011A/B/C（draft）：隔离 / 权限不升级 / 取消级联

### 效果评测（evals/，ADR-006）

- 30 个合成代码任务（标注合成）+ 2 个开发集任务：缺陷修复 10 / 小功能 8 /
  多文件重构 5 / 搜索定位 4 / 陷阱 3；JS 与 Python 各半
- 运行器 adapter 同时驱动 TS 与 Python；离线全流程质量门 G1–G6（越界写入=0、
  usage 对账、事件契约校验）
- 消融开关契约（specs/README.md 附录）：TCODE_MIDTURN_GOVERNANCE /
  TCODE_COMPACT_SUMMARY / TCODE_MAX_TOOL_ROUNDS / TCODE_PLAN_FIRST /
  TCODE_SUBAGENT，默认值 = 现行为
- 消融矩阵 E1–E4 离线版已入库 `evals/reports/`；真实模型运行（E1–E6）待预算确认，
  【发布时如实填写或标注未完成】

### 一致性与质量证据

- frozen 场景 5 → 13：SC-004A～SC-010 于 2026-10-25 以 TS 与 Python 双实现
  红操演练转红后冻结（docs/conformance-lessons.md「I5 红操记录」）
- 测试：TS npm test 376/376；Python unittest 144/144；TS 冒烟 7/7、Python 冒烟 6/6；
  test:ui 87/87（超时上限 4s→15s 环境适配，记录见 docs/upgrade-v06/baseline.md）
- 已知限制：ccode 预构建产物在本机 arm64 崩溃（一致性 ccode 行 DRIFT/INFRA，
  baseline F2，CI 环境不受影响）；评测任务为自写合成集，面试/引用时只讲方法
  与消融、不讲绝对成功率
- 对抗式审查（2026-10-25，全新上下文）：核心安全设计攻击全部失败；发现的
  5×P1（评测探测/报告覆盖/usage 双计/陷阱死断言/web 审批缺口）已全部修复，
  其余登记为规格偏差（台账：docs/upgrade-v06/adversarial-review-2026-10-25.md）
