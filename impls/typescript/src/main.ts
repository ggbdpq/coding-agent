// 入口：装配——注册内置插件 → 创建 App → 起 shell（repl/web）或 headless(exec)。
// 缺配置给中文指路，不甩堆栈。
import path from 'node:path';
import { openSync, readSync, closeSync, statSync } from 'node:fs';
import { loadConfig } from './kernel/config.ts';
import { Registry } from './kernel/registry.ts';
import { createApp, VERSION } from './kernel/app.ts';
import { builtinPlugins } from './plugins/index.ts';
import { buildSystemPrompt } from './core/systemprompt.ts';
import { runUserTurn } from './core/turn.ts';
import { expandAtRefs } from './core/atrefs.ts';
import { SessionStore } from './core/session.ts';
import { createEventsJsonlSink } from './core/eventsjsonl.ts';
import createTaskTool from './plugins/tools/task.ts';

const USAGE = [
  'tcode —— 极简本地优先 coding agent',
  '',
  '用法：tcode [exec "任务"] [web] [--continue] [--yolo] [--approval normal|never] [--events-jsonl <path>] [--help] [--version]',
  '',
  '  exec "任务"  无交互执行单个任务后退出（CI/脚本用；必须配合 --yolo）',
  '  web          启动浏览器版（本地服务，打印地址后用浏览器打开）',
  '  --continue   启动时恢复最近一次会话',
  '  --yolo       跳过写文件/执行命令的逐次确认（会话内可用 /yolo 切换）',
  '  --events-jsonl <path>  exec 模式把事件流逐行追加写入该文件（评测/审计用）',
  '  --help       显示本帮助',
  '  --version    显示版本',
  '',
  '环境变量：TCODE_API_KEY / TCODE_BASE_URL / TCODE_MODEL / TCODE_PROTOCOL / TCODE_APPROVAL',
  '          （或写 ~/.tcode/config.json）',
].join('\n');

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
if (args.includes('--version')) {
  console.log(`tcode v${VERSION}`);
  process.exit(0);
}

// 参数规整：带值参数（--approval / --events-jsonl）的值不落入位置参数
const clean: string[] = [];
let eventsJsonlPath: string | undefined;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--approval') {
    const v = args[i + 1];
    if (v !== undefined && !v.startsWith('--')) i++;
    continue;
  }
  if (args[i] === '--events-jsonl') {
    const v = args[i + 1];
    if (!v?.trim() || v.startsWith('--')) {
      console.error('--events-jsonl 需要日志文件路径，例如 --events-jsonl events.jsonl');
      process.exit(1);
    }
    eventsJsonlPath = v;
    i++;
    continue;
  }
  clean.push(args[i]);
}
const yolo = clean.includes('--yolo');
const cont = clean.includes('--continue');
const extra = clean.filter((a) => !a.startsWith('--'));
const shellName = extra[0] === 'web' || extra[0] === 'exec' ? extra[0] : 'repl';
const rest = extra.slice(shellName === 'repl' ? 0 : 1);
if (shellName === 'repl' && rest.length > 0) {
  console.log(`提示：忽略多余参数：${rest.join(' ')}`);
}

/** 供 @引用 读取的封顶读文件（1MB 内全读，超出截断） */
function cappedRead(p: string): string | null {
  try {
    const abs = path.resolve(p);
    const st = statSync(abs);
    if (st.isDirectory()) return null;
    const fd = openSync(abs, 'r');
    const buf = Buffer.alloc(Math.min(st.size, 1024 * 1024));
    const n = readSync(fd, buf, 0, buf.length, 0);
    closeSync(fd);
    return buf.toString('utf8', 0, n);
  } catch {
    return null;
  }
}

try {
  const config = loadConfig({ allowIncomplete: shellName === 'web', desktop: args.includes('--desktop') });
  if (shellName === 'web' && config.workspace) {
    try { process.chdir(config.workspace); config.workspace = process.cwd(); }
    catch { config.configError = '上次选择的项目目录不可用，请在设置中重新选择'; config.workspace = ''; }
  }
  const skipApproval = yolo || config.approval === 'never';
  const taskText = rest.join(' ').trim();
  // 创建 App 会立即开新会话，入口校验失败时不能抢占 --continue。
  if (shellName === 'exec') {
    if (!skipApproval) {
      throw new Error('exec 模式必须配合 --yolo（无交互环境无法逐次确认写操作）。请直接运行 tcode 进入交互模式，逐次确认操作。');
    }
    if (!taskText) throw new Error('exec 需要任务描述：tcode exec "任务"');
  }
  const registry = new Registry().registerAll(builtinPlugins);
  const app = createApp(config, registry, {
    yolo: skipApproval,
    freshMessages: () => [{ role: 'system', content: buildSystemPrompt(process.cwd(), undefined, config.tcodeDir) }],
    store: new SessionStore(path.join(config.tcodeDir, 'sessions')),
  });

  if (cont) {
    const latest = app.store.listRecent(1)[0];
    if (latest) {
      const loaded = app.store.load(latest.file).filter((m) => m.role !== 'system');
      app.startSession({ resumedFrom: path.basename(latest.file) }, { messages: loaded });
      app.messages.push(...loaded);
      console.log(`已恢复最近会话（${loaded.length} 条消息）。`);
    } else {
      console.log('没有可恢复的会话，从新会话开始。');
    }
  }

  // 子智能体接线（B-REQ-2，第 4 阶段正式合并）：TCODE_SUBAGENT=on 才注册 task——
  // 不注册即不占工具位，既有行为逐字节不变（specs/subagent.md §1 R4）。
  // parentCallId：壳从父流 tool_call{name:'task'} 事件捕获（工具 run 契约不带 call_id）。
  let taskCallId: string | null = null;
  if (config.ablation?.subagent) {
    registry.register(
      createTaskTool({
        app,
        parentCallId: () => taskCallId ?? undefined,
        // R10：JSONL 导出只承诺 exec 壳——repl/web 下主壳不订阅事件，子流单独落盘会造成无父流对照的孤儿文件
        ...(eventsJsonlPath && shellName === 'exec'
          ? {
              eventsJsonl: {
                path: path.resolve(eventsJsonlPath),
                sessionId: (app.store as SessionStore).currentId ?? `exec-${Date.now()}`,
              },
            }
          : {}),
      })
    );
  }

  if (shellName === 'exec') {
    const task = expandAtRefs(taskText, cappedRead);
    // 事件 JSONL 导出（specs/event.md R10–R13）：只在 exec 壳订阅侧追加写，不改生产者
    const eventsSink = eventsJsonlPath
      ? createEventsJsonlSink(path.resolve(eventsJsonlPath), {
          id: (app.store as SessionStore).currentId ?? `exec-${Date.now()}`,
        })
      : null;
    let failed = false;
    try {
      await runUserTurn(app, task, {
        emit: (ev) => {
          eventsSink?.(ev);
          if (ev.type === 'tool_call' && ev.name === 'task') taskCallId = ev.call_id;
          switch (ev.type) {
            case 'text_delta':
              process.stdout.write(ev.delta);
              break;
            case 'tool_call':
              console.log(`\n[tool] ${ev.name} ${JSON.stringify(ev.args).slice(0, 160)}`);
              break;
            case 'tool_result':
              console.log(`[result] ${ev.summary.split('\n')[0]} (${ev.ms}ms)`);
              break;
            case 'turn_end':
              if (ev.reason !== 'completed') {
                console.error(`\n[turn:${ev.reason}]${ev.error ?? ''}`);
                failed = true;
              }
              break;
            default:
              break;
          }
        },
      });
      process.stdout.write('\n');
    } catch (e) {
      console.error(`错误：${(e as Error).message}`);
      failed = true;
    }
    process.exitCode = failed ? 1 : 0;
  } else {
    const shell = registry.shell(shellName);
    if (!shell) throw new Error(`找不到 shell 插件：${shellName}`);
    await shell.start(app);
  }
} catch (e) {
  console.error(`启动失败：${(e as Error).message}`);
  process.exit(1);
}
