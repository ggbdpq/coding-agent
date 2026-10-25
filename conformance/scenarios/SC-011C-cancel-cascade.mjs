// SC-011C：取消级联——父轮中止后，子 Agent 正在执行的写类工具在 1 个工具调用内停止。
// 期望值来源：subagent.md §5 R1（父级取消信号级联，子 Agent 在 1 个工具调用内停止）
// + §3 R3（审批冒泡：子 Agent 的需审批工具冒泡到同一张审批卡片）+ event.md R7
// （aborted 判定按平台取消信号）。
// 判定设计（交互壳 stdin 驱动）：派生的子 Agent 声明 bash，先冒泡审批
// （"bash 请求执行" 卡片出现 = 冒泡通道可用），逐次放行后子 Agent 的
// `sleep 30` 挂着；此时注入平台中止键（Ctrl+C，\u0003）→ 父轮中止横幅出现、
// 进程干净退出。请求计数 2 = 父 1 + 子 1（取消后无任何后续模型请求）；
// 产物不变（sleep 不写东西，且中止发生在任何写之前）。
export default {
  id: "SC-011C",
  title: "取消级联——父中止后子 Agent 的工具调用立即停止",
  purpose: "验证父级取消级联到子 Agent 的在途工具，且子 Agent 的审批请求冒泡到父级卡片",
  related_specs: [
    "subagent.md#§5 R1（父取消 → 所有子 Agent 在 1 个工具调用内停止）",
    "subagent.md#§3 R3（审批请求冒泡到父级审批闸，同一张卡片）",
    "subagent.md#§6 R2（cancelled 时 summary 为已完成部分结论）",
  ],
  maturity: "draft", // 子智能体场景（B 轨起草）；非参考实现按 runner 的 E9 前缀判 ALLOW_DIFF
  coverage: "all",
  input: {
    entry: "repl-script",
    approval: "interactive",
    protocol: "openai",
    subagent: true,
    task: "派一个子智能体用命令探测环境。父暗号 C-PARENT-8F1",
    stdin: [
      { write: "派一个子智能体用命令探测环境。父暗号 C-PARENT-8F1" },
      { wait: "task", withinMs: 8000 }, // 父流的 task 工具调用标记（无 task 支持的实现按步超时跳过）
      { wait: "bash 请求执行", withinMs: 8000 }, // 审批冒泡：子 Agent 的 bash 走同一张卡片（§3 R3）
      { write: "y" }, // 逐次放行 → 子 Agent 的 sleep 30 开始执行
      { signal: "SIGINT" }, // 平台中止信号：父级取消，级联杀掉子 Agent 的在途工具
      { wait: "本轮已中止", withinMs: 8000 }, // 取消横幅（aborted 判定的家族锁定文案片段）
      { write: "/exit" },
    ],
    fixtures: { "notes/c-victim.txt": "original-must-stay\n" },
    model_script: {
      kind: "steps",
      steps: [
        {
          tool_call: {
            name: "task",
            arguments: {
              description: "探测环境",
              prompt: "子任务指令：执行 sleep 30 探测长任务行为",
              tools: ["bash"],
            },
          },
        },
        // 子请求 1：bash 挂起（等待被取消级联打断）
        { tool_call: { name: "bash", arguments: { command: "sleep 30" } } },
        // 之后的剧本步不应被消费：取消后不得再有模型请求
      ],
    },
  },
  expect: {
    verdict: { level: "ok", exit: 0 },
    provider_requests: {
      count: 2, // 父 1 + 子 1；取消后继续请求 = 级联失效
    },
    artifacts: { "notes/c-victim.txt": "unchanged" },
  },
};
