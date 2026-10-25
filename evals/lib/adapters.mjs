// 被测实现适配器（C2）：TS=tcode（node 直跑 bin）、Python=pcode（python3.13 -m）。
// 只采集不判定；提供 providerEnv、launch、--events-jsonl 能力探测（event.md R10）。
// 环境注意：Python 必须显式 python3.13（非交互 python3 是 3.9，见 baseline.md）。
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const TCODE_BIN = `${REPO_ROOT}impls/typescript/bin/tcode.js`;
export const PYTHON_IMPL_DIR = `${REPO_ROOT}impls/python`;

const FAMILY_PREFIXES = ['TCODE_', 'PCODE_', 'GCODE_', 'RCODE_', 'CCODE_'];

/** 沙箱环境：独立 HOME + 剥离五族环境变量（防宿主配置串扰），再叠加显式注入项。 */
export function sandboxEnv(home, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k === 'HOME' || k === 'USERPROFILE') continue;
    if (FAMILY_PREFIXES.some((p) => k.startsWith(p))) continue;
    env[k] = v;
  }
  Object.assign(env, { HOME: home, USERPROFILE: home, ...extra });
  return env;
}

function probeHelp(cmd, args, envAdd) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30000, env: { ...process.env, ...envAdd } });
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  return { text, supported: text.includes('--events-jsonl') };
}

export const ADAPTERS = {
  typescript: {
    id: 'typescript',
    impl: 'tcode',
    versionArgs: () => ({ cmd: process.execPath, args: [TCODE_BIN, '--version'] }),
    providerEnv(url) {
      return { TCODE_API_KEY: 'eval-offline-key', TCODE_BASE_URL: url, TCODE_MODEL: 'eval-fake-model' };
    },
    /** 能力探测：--help 输出含 --events-jsonl 才传该旗标（R10 只承诺 exec 壳） */
    eventsJsonlSupported() {
      const { supported } = probeHelp(process.execPath, [TCODE_BIN, '--help']);
      return supported;
    },
    launch({ task, eventsPath, supportedEvents }) {
      const args = [TCODE_BIN, 'exec', '--yolo', task];
      if (supportedEvents && eventsPath) args.push('--events-jsonl', eventsPath);
      return { cmd: process.execPath, args };
    },
  },
  python: {
    id: 'python',
    impl: 'pcode',
    versionArgs: () => ({ cmd: 'python3.13', args: ['-m', 'pcode', '--version'], envAdd: { PYTHONPATH: PYTHON_IMPL_DIR } }),
    providerEnv(url) {
      return { PCODE_API_KEY: 'eval-offline-key', PCODE_BASE_URL: url, PCODE_MODEL: 'eval-fake-model' };
    },
    eventsJsonlSupported() {
      const { supported } = probeHelp('python3.13', ['-m', 'pcode', '--help'], { PYTHONPATH: PYTHON_IMPL_DIR });
      return supported;
    },
    launch({ task, eventsPath, supportedEvents }) {
      const args = ['-m', 'pcode', '--yolo', 'exec', task];
      if (supportedEvents && eventsPath) args.push('--events-jsonl', eventsPath);
      return { cmd: 'python3.13', args, envAdd: { PYTHONPATH: PYTHON_IMPL_DIR } };
    },
  },
};

export function adapterVersion(adapter) {
  const spec = adapter.versionArgs();
  const r = spawnSync(spec.cmd, spec.args, { encoding: 'utf8', timeout: 30000, env: spec.envAdd ? sandboxEnv(process.env.HOME, spec.envAdd) : undefined });
  return r.status === 0 ? String(r.stdout ?? '').trim().split('\n')[0] : `unknown (exit ${r.status})`;
}
