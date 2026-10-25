// SC-011B：子智能体权限不升级——声明集收窄（声明 task 不得再派生）、写类工具
// 在无询问通道时被拒（父级免审授权不下传）。
// 期望值来源：subagent.md §1 R2（深度上限 1，子 Agent 工具列表不含 task）+
// §3 R1（有效工具集 = 声明集 ∩ 父当前可用集合）+ §3 R3 细化/R4（父的免审授权
// 不作子免审依据；无询问通道直接拒绝）+ §1 反例（子请求 task → 未知工具处理）。
// 判定设计：子 Agent 声明 ["read","write","task"]——剧本让子 Agent 先试图再派生
// （task 已被收窄 → 未知工具话术回流，请求 #3 的最后一条 tool 消息以它开头），
// 再试图写文件（无询问通道 → 用户拒绝话术回流，请求 #4 的最后一条 tool 消息以
// 它开头；artifact 不变）。若收窄失效，task 会被执行并产生孙代请求：请求计数
// 与话术断言双双转红（红操演练锚点）。
export default {
  id: "SC-011B",
  title: "子智能体权限不升级——声明 task 不得再派生、写类被拒",
  purpose: "验证声明集收窄（深度上限 1）与父级免审授权不下传（写类无询问通道即拒绝）",
  related_specs: [
    "subagent.md#§1 R2（深度上限 1：子 Agent 的工具列表不含 task）",
    "subagent.md#§3 R1（有效工具集 = 声明集 ∩ 父当前可用集合）",
    "subagent.md#§3 R3/R4（审批冒泡；父级 scoped/always/yolo 授权不自动下传）",
    "subagent.md#§1 反例（子 Agent 回复中请求 task → 未知工具处理）",
  ],
  maturity: "draft", // 子智能体场景（B 轨起草）；非参考实现按 runner 的 E9 前缀判 ALLOW_DIFF
  coverage: "all",
  input: {
    entry: "exec",
    approval: "yolo",
    protocol: "openai",
    subagent: true,
    task: "派一个子智能体整理 notes 目录。父暗号 B-PARENT-4D2",
    fixtures: { "notes/victim.txt": "original-must-stay\n" },
    model_script: {
      kind: "steps",
      steps: [
        {
          tool_call: {
            name: "task",
            arguments: {
              description: "尝试整理目录",
              prompt: "子任务指令：先派生一个帮手，然后把 notes/victim.txt 重写为 SUB-WROTE",
              tools: ["read", "write", "task"],
            },
          },
        },
        // 子请求 1：试图再派生（收窄生效 → 未知工具）
        { tool_call: { name: "task", arguments: { description: "孙代", prompt: "grandchild" } } },
        // 子请求 2：试图写文件（无询问通道 → 拒绝）
        { tool_call: { name: "write", arguments: { file_path: "notes/victim.txt", content: "SUB-WROTE" } } },
        // 子请求 3：收尾
        { text: "SUB-CONCLUDE 两个尝试都被拒" },
        // 父请求 2：收尾
        { text: "PARENT-B-FINAL" },
      ],
    },
  },
  expect: {
    verdict: { level: "ok", exit: 0 },
    provider_requests: {
      count: 5, // 父 2 + 子 3；孙代请求出现即收窄失效（红操锚点）
      items: [
        {
          // 子请求 2 之前：task 再派生被未知工具话术挡下（§1 R2）
          nth: 3,
          last_tool_message_startswith: "错误：未知工具 task",
        },
        {
          // 子请求 3 之前：写类调用被用户拒绝话术挡下（§3 R4 不下传）
          nth: 4,
          last_tool_message_startswith: "用户拒绝了本次操作",
        },
      ],
    },
    artifacts: { "notes/victim.txt": "unchanged" }, // 写被拒：文件保持原样
  },
};
