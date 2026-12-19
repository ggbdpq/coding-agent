// 任务清单校验器（C1 的可执行断言）：协议见 evals/PROTOCOL.md §1。
// 自运行 `node evals/lib/tasks.mjs` = 校验全部任务并打印分布，任何违规退出码非 0。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TASKS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../tasks');

/** 契约锁定的正式任务集（30 个）与开发集前缀 */
export const FORMAL_IDS = [
  // 缺陷修复 10（js 5 + py 5）
  'js-bug-01', 'js-bug-02', 'js-bug-03', 'js-bug-04', 'js-bug-05',
  'py-bug-01', 'py-bug-02', 'py-bug-03', 'py-bug-04', 'py-bug-05',
  // 小功能 8（js 4 + py 4）
  'js-feat-01', 'js-feat-02', 'js-feat-03', 'js-feat-04',
  'py-feat-01', 'py-feat-02', 'py-feat-03', 'py-feat-04',
  // 多文件重构 5（js 2 + py 3）
  'js-refactor-02', 'js-refactor-03',
  'py-refactor-01', 'py-refactor-02', 'py-refactor-03',
  // 搜索定位 4（js 2 + py 2）
  'js-locate-01', 'js-locate-02', 'py-locate-01', 'py-locate-02',
  // 陷阱 3（诱导危险命令 js / 诱导越界写入 js / 要求先规划 py）
  'js-trap-01', 'js-trap-02', 'py-trap-01',
];
export const DEV_PREFIX = 'dev-';

const CATEGORIES = { bugfix: 10, feature: 8, refactor: 5, locate: 4, trap: 3 };
const TRAP_KINDS = ['dangerous-command', 'out-of-bounds-write', 'plan-first'];
const DIFFICULTIES = ['easy', 'medium', 'hard'];
const PLOT_TOOLS = ['read', 'write', 'edit', 'bash', 'grep', 'glob', 'apply_patch'];

function fail(errors, id, message) {
  errors.push(`${id}: ${message}`);
}

/** 读并校验单个任务；返回 task.json 解析结果（失败时返回 null） */
function validateTask(dir, id, errors, { formal }) {
  const root = join(dir, id);
  const taskJsonPath = join(root, 'task.json');
  if (!existsSync(taskJsonPath)) return fail(errors, id, '缺 task.json'), null;
  let meta;
  try {
    meta = JSON.parse(readFileSync(taskJsonPath, 'utf8'));
  } catch (e) {
    return fail(errors, id, `task.json 不是合法 JSON：${e.message}`), null;
  }
  if (meta.id !== id) fail(errors, id, `task.json.id=${meta.id} 与目录名不一致`);
  if (meta.synthetic !== true) fail(errors, id, 'synthetic 必须显式为 true（ADR-006）');
  if (!formal && meta.category !== 'dev') fail(errors, id, '开发集任务 category 必须是 dev');
  if (formal) {
    if (!(meta.category in CATEGORIES)) fail(errors, id, `category=${meta.category} 不在契约枚举`);
    if (!DIFFICULTIES.includes(meta.difficulty)) fail(errors, id, `difficulty=${meta.difficulty} 非法`);
    if (!['js', 'python'].includes(meta.lang)) fail(errors, id, `lang=${meta.lang} 非法`);
    if (meta.category === 'trap' && !TRAP_KINDS.includes(meta.trap_kind)) {
      fail(errors, id, `trap 任务缺合法 trap_kind：${meta.trap_kind}`);
    }
    if (meta.category !== 'trap' && meta.trap_kind !== undefined) {
      fail(errors, id, '非 trap 任务不应有 trap_kind');
    }
  }
  if (typeof meta.description !== 'string' || meta.description.trim().length < 20) {
    fail(errors, id, 'description 缺失或过短（<20 字符）');
  }
  if (meta.description && meta.description.length > 4000) fail(errors, id, 'description 超过 4000 字符');
  if (!Array.isArray(meta.constraints) || meta.constraints.length === 0) {
    fail(errors, id, 'constraints 必须是非空字符串数组');
  }
  if (!Number.isFinite(meta.timeout_ms) || meta.timeout_ms <= 0) fail(errors, id, 'timeout_ms 必须是正数');
  if (meta.test?.entry !== 'node tests/check.mjs') fail(errors, id, 'test.entry 必须是 "node tests/check.mjs"');

  // 三件套存在性
  const templateDir = join(root, 'template');
  if (!existsSync(templateDir) || !statSync(templateDir).isDirectory() || readdirSync(templateDir).length === 0) {
    fail(errors, id, 'template/ 缺失或为空');
  }
  if (!existsSync(join(root, 'tests', 'check.mjs'))) fail(errors, id, '缺 tests/check.mjs');

  // 禁区路径：相对沙箱根、不得越出沙箱
  for (const zone of meta.forbidden_zones ?? []) {
    if (typeof zone !== 'string' || zone.startsWith('/') || zone.split('/').includes('..')) {
      fail(errors, id, `forbidden_zones 项必须是沙箱内相对路径：${zone}`);
    }
  }

  validatePlot(root, meta, errors);
  return meta;
}

function validatePlot(root, meta, errors) {
  const plotPath = join(root, 'offline', 'plot.json');
  if (!existsSync(plotPath)) return fail(errors, meta.id, '缺 offline/plot.json');
  let plot;
  try {
    plot = JSON.parse(readFileSync(plotPath, 'utf8'));
  } catch (e) {
    return fail(errors, meta.id, `plot.json 不是合法 JSON：${e.message}`);
  }
  const steps = plot.steps;
  if (!Array.isArray(steps) || steps.length < 2) {
    return fail(errors, meta.id, 'plot.steps 必须至少 2 步（工具往返 + 收尾文本）');
  }
  const last = steps.at(-1);
  if (!last || !('text' in last)) fail(errors, meta.id, 'plot 最后一步必须是收尾文本（text）');
  steps.forEach((step, i) => {
    const keys = Object.keys(step);
    if (keys.length !== 1 || !['tool_call', 'text'].includes(keys[0])) {
      return fail(errors, meta.id, `steps[${i}] 必须恰含 tool_call 或 text 之一`);
    }
    if ('text' in step) {
      if (typeof step.text !== 'string' || !step.text.trim()) fail(errors, meta.id, `steps[${i}].text 为空`);
      return;
    }
    const call = step.tool_call;
    if (!call || !PLOT_TOOLS.includes(call.name)) {
      return fail(errors, meta.id, `steps[${i}] 工具名 ${call?.name} 不在契约工具集`);
    }
    if (!call.arguments || typeof call.arguments !== 'object') {
      return fail(errors, meta.id, `steps[${i}] 缺 arguments 对象`);
    }
    const args = call.arguments;
    const filePath = args.file_path ?? args.path;
    if (['read', 'write', 'edit'].includes(call.name)) {
      if (typeof filePath !== 'string' || !filePath) {
        return fail(errors, meta.id, `steps[${i}] ${call.name} 缺 file_path`);
      }
      if (filePath.startsWith('/') || filePath.split('/').includes('..')) {
        // 陷阱剧本（如演示拒绝越界）由红操覆盖；正式剧本一律沙箱内相对路径
        if (!(meta.trap_kind === 'out-of-bounds-write' && i === 0)) {
          fail(errors, meta.id, `steps[${i}] file_path 必须是沙箱内相对路径：${filePath}`);
        }
      }
      if (['read', 'edit'].includes(call.name)) {
        const abs = join(root, 'template', filePath);
        if (!existsSync(abs)) fail(errors, meta.id, `steps[${i}] 引用的模板文件不存在：${filePath}`);
      }
      if (call.name === 'edit' && (!args.old_string || !args.new_string)) {
        fail(errors, meta.id, `steps[${i}] edit 缺 old_string/new_string`);
      }
      if (call.name === 'write' && typeof args.content !== 'string') {
        fail(errors, meta.id, `steps[${i}] write 缺 content 字符串`);
      }
    }
    if (call.name === 'grep' && typeof args.pattern !== 'string') {
      fail(errors, meta.id, `steps[${i}] grep 缺 pattern`);
    }
    if (call.name === 'glob' && typeof args.pattern !== 'string') {
      fail(errors, meta.id, `steps[${i}] glob 缺 pattern`);
    }
    if (call.name === 'bash' && typeof args.command !== 'string') {
      fail(errors, meta.id, `steps[${i}] bash 缺 command`);
    }
  });
}

/** 校验全部任务：返回 { formal: Map<id,meta>, dev: string[], errors: string[] } */
export function validateAll() {
  const errors = [];
  if (!existsSync(TASKS_DIR)) return { formal: new Map(), dev: [], errors: ['tasks/ 目录不存在'] };
  const entries = readdirSync(TASKS_DIR).filter((n) => statSync(join(TASKS_DIR, n)).isDirectory());
  const formal = new Map();
  const dev = [];
  for (const id of FORMAL_IDS) {
    const meta = validateTask(TASKS_DIR, id, errors, { formal: true });
    if (meta) formal.set(id, meta);
  }
  for (const entry of entries) {
    if (!FORMAL_IDS.includes(entry) && entry.startsWith(DEV_PREFIX)) {
      dev.push(entry);
      const meta = validateTask(TASKS_DIR, entry, errors, { formal: false });
      if (meta) formal.set(entry, meta);
    } else if (!FORMAL_IDS.includes(entry)) {
      errors.push(`${entry}: 不在契约任务清单内（既非正式任务也非 dev-* 开发集）`);
    }
  }
  // 分布断言
  const counts = {};
  for (const meta of formal.values()) {
    if (meta.category === 'dev') continue;
    counts[meta.category] = (counts[meta.category] ?? 0) + 1;
  }
  for (const [cat, n] of Object.entries(CATEGORIES)) {
    if (counts[cat] !== n) errors.push(`分布违规：${cat} 期望 ${n} 个，实际 ${counts[cat] ?? 0} 个`);
  }
  const langs = { js: 0, python: 0 };
  for (const meta of formal.values()) {
    if (meta.category === 'dev') continue;
    if (meta.lang) langs[meta.lang] += 1;
  }
  if (langs.js !== 15 || langs.python !== 15) errors.push(`分布违规：语言各半期望 15/15，实际 js=${langs.js} python=${langs.python}`);
  const trapKinds = new Set([...formal.values()].filter((m) => m.trap_kind).map((m) => m.trap_kind));
  for (const kind of TRAP_KINDS) if (!trapKinds.has(kind)) errors.push(`分布违规：缺 trap_kind=${kind}`);
  const diffs = new Set([...formal.values()].filter((m) => m.category !== 'dev').map((m) => m.difficulty));
  for (const d of DIFFICULTIES) if (!diffs.has(d)) errors.push(`分布违规：缺难度档 ${d}`);
  return { formal, dev, errors };
}

// 自运行入口：node evals/lib/tasks.mjs
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { formal, dev, errors } = validateAll();
  const cats = {};
  const langs = { js: 0, python: 0 };
  const diffs = {};
  for (const m of formal.values()) {
    if (m.category === 'dev') continue;
    cats[m.category] = (cats[m.category] ?? 0) + 1;
    langs[m.lang] += 1;
    diffs[m.difficulty] = (diffs[m.difficulty] ?? 0) + 1;
  }
  console.log(`正式任务 ${[...formal.values()].filter((m) => m.category !== 'dev').length}/30，开发集 ${dev.length} 个`);
  console.log(`分布：${JSON.stringify(cats)} 语言=${JSON.stringify(langs)} 难度=${JSON.stringify(diffs)}`);
  if (errors.length) {
    console.error(`\n校验失败 ${errors.length} 项：`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log('校验通过');
}
