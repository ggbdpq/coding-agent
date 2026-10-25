// SC-011A：子智能体上下文隔离——子 Agent 首个请求不得包含父会话任何消息。
// 期望值来源：subagent.md §2 R1（不继承父会话任何消息、任何工具结果）+ §1 R1
// （prompt 是子 Agent 的完整任务指令）+ §6（父只收结构化结果，summary 回传）。
// 判定设计：父任务文本携带唯一暗号 PARENT-SECRET-9Q（只出现在父请求 #1），
// 请求 #2（子 Agent 首个请求）必须不含该暗号；请求 #3 的最后一条 tool 消息含
// fixture 内容（证明子 Agent 真的读到了文件、剧本按位推进）；请求 #4 的最后一条
// tool 消息含子结果首行标记（证明父只收到结构化结果）。请求计数 4 =
// 父 1 + 子 2 + 父 1；产物不变（子只读）。
export default {
  id: "SC-011A",
  title: "子智能体上下文隔离——子请求不含父会话消息",
  purpose: "验证 task 派生的子 Agent 首个请求只含系统框定与任务指令，父会话消息零泄漏",
  related_specs: [
    "subagent.md#§2 R1（不继承父会话任何消息、任何工具结果）",
    "subagent.md#§1 R1（prompt 是子 Agent 的完整独立任务指令）",
    "subagent.md#§6 R1/R2（父只收结构化 SubagentResult）",
  ],
  maturity: "draft", // 子智能体场景（B 轨起草）；非参考实现按 runner 的 E9 前缀判 ALLOW_DIFF
  coverage: "all",
  input: {
    entry: "exec",
    approval: "yolo",
    protocol: "openai",
    subagent: true, // 子智能体总开关（场景级逻辑配置；适配器映射为实现环境变量）
    task: "派一个子智能体读取 notes/task.txt 并总结。父任务暗号 PARENT-SECRET-9Q",
    fixtures: { "notes/task.txt": "ISOLATION-FIXTURE-CONTENT line2\n" },
    model_script: {
      kind: "steps",
      steps: [
        {
          tool_call: {
            name: "task",
            arguments: {
              description: "读取并总结 task.txt",
              prompt: "子任务指令：读取 notes/task.txt，完成后第一行输出 ISOLATION-DONE",
              tools: ["read"],
            },
          },
        },
        { tool_call: { name: "read", arguments: { file_path: "notes/task.txt" } } },
        { text: "ISOLATION-DONE 文件内容已总结" },
        { text: "PARENT-FINAL 已汇总子结果" },
      ],
    },
  },
  expect: {
    verdict: { level: "ok", exit: 0 },
    provider_requests: {
      count: 4,
      items: [
        {
          // 子 Agent 首个请求：父暗号不得出现（§2 R1 的隔离断言）
          nth: 2,
          request_not_contains: "PARENT-SECRET-9Q",
        },
        {
          // 子 Agent 第二个请求：此前 tool 消息 = read 的输出（fixture 内容），剧本按位推进
          nth: 3,
          last_tool_message_includes: ["ISOLATION-FIXTURE-CONTENT"],
        },
        {
          // 父的收尾请求：此前 tool 消息 = task 结果（首行 summary 标记），父只收结构化结果
          nth: 4,
          last_tool_message_includes: ["ISOLATION-DONE"],
        },
      ],
    },
    artifacts: { "notes/task.txt": "unchanged" },
  },
};
