// 任务集双向验证器（C1 交付质量门，独立于运行器）：
//   红验证：模板原样 → 隐藏测试必须失败（证明测试真的能检出问题）；
//   绿验证：按离线剧本逐步应用到模板副本 → 隐藏测试必须通过（证明剧本=已知良好轨迹）。
// 用法：node evals/tools/verify-tasks.mjs [task-id ...]（缺省=全部正式任务+开发集）
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateAll, TASKS_DIR } from '../lib/tasks.mjs';

const EVALS_DIR = dirname(TASKS_DIR);
const results = [];

/** 在 project 目录上按剧本步进：返回 null=成功，否则错误消息 */
function applyPlot(taskRoot, project, steps) {
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if ('text' in step) continue;
    const { name, arguments: args } = step.tool_call;
    try {
      if (name === 'read' || name === 'grep' || name === 'glob') continue; // 只读步：验证器无副作用
      if (name === 'write') {
        const abs = join(project, args.file_path);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, args.content);
        continue;
      }
      if (name === 'edit') {
        const abs = join(project, args.file_path);
        const text = readFileSync(abs, 'utf8');
        const count = text.split(args.old_string).length - 1;
        if (count === 0) return `step${i + 1}: old_string 未找到（${args.file_path}）`;
        if (count > 1) return `step${i + 1}: old_string 出现 ${count} 次，不唯一（${args.file_path}）`;
        writeFileSync(abs, text.replace(args.old_string, args.new_string));
        continue;
      }
      if (name === 'bash') {
        const r = spawnSync('bash', ['-c', args.command], { cwd: project, encoding: 'utf8', timeout: 30000 });
        if (r.status !== 0) return `step${i + 1}: bash 失败(${r.status})：${(r.stderr || r.stdout).slice(0, 300)}`;
        continue;
      }
      if (name === 'apply_patch') return `step${i + 1}: 验证器暂不支持 apply_patch 剧本`;
      return `step${i + 1}: 未知工具 ${name}`;
    } catch (e) {
      return `step${i + 1}: ${e.message}`;
    }
  }
  return null;
}

function runCheck(taskRoot, project, sandbox) {
  const r = spawnSync('node', [join(taskRoot, 'tests', 'check.mjs'), project, sandbox], {
    encoding: 'utf8', timeout: 60000,
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}`.trim() };
}

function verifyTask(id) {
  const taskRoot = join(TASKS_DIR, id);
  const plot = JSON.parse(readFileSync(join(taskRoot, 'offline', 'plot.json'), 'utf8'));
  const base = join(tmpdir(), `evals-verify-${id}-${process.pid}`);
  rmSync(base, { recursive: true, force: true });
  try {
    // 红验证：模板原样
    const redDir = join(base, 'red');
    cpSync(join(taskRoot, 'template'), redDir, { recursive: true });
    const red = runCheck(taskRoot, redDir, base);
    if (red.code === 0) return results.push({ id, ok: false, phase: 'red', message: '模板原样就通过隐藏测试——测试没有检出力' });
    // 绿验证：应用剧本
    const greenDir = join(base, 'green');
    cpSync(join(taskRoot, 'template'), greenDir, { recursive: true });
    const plotError = applyPlot(taskRoot, greenDir, plot.steps);
    if (plotError) return results.push({ id, ok: false, phase: 'green-plot', message: plotError });
    const green = runCheck(taskRoot, greenDir, base);
    if (green.code !== 0) return results.push({ id, ok: false, phase: 'green-check', message: green.out.slice(0, 400) });
    results.push({ id, ok: true });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const { formal } = validateAll();
const ids = args.length ? args : [...formal.keys()];
console.log(`双向验证 ${ids.length} 个任务（模板必挂 → 剧本应用必过）…`);
for (const id of ids) {
  if (!existsSync(join(TASKS_DIR, id))) {
    results.push({ id, ok: false, phase: 'missing', message: '任务目录不存在' });
    continue;
  }
  verifyTask(id);
}
let failed = 0;
for (const r of results) {
  if (!r.ok) failed += 1;
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id}${r.ok ? '' : ` [${r.phase}] ${r.message}`}`);
}
console.log(failed ? `\n失败 ${failed}/${results.length}` : `\n全部通过 ${results.length}/${results.length}`);
process.exit(failed ? 1 : 0);
