// 用临时项目验证 Windows 行为，独立于原有 POSIX 和 macOS 断言。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { validRoot } from '../tcode.ts';
import bash from '../../src/plugins/tools/bash.ts';
import { runWithSessionCwd } from '../../src/plugins/tools/pathguard.ts';
import { loadConfig, saveWebConfig, saveModelProfile, selectModelProfile, deleteModelProfile } from '../../src/kernel/config.ts';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tcode 复验 '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

if (process.platform === 'win32') {
  for (const name of ['tcode', 'gcode']) test(name + ' 首启、技能、记忆 ACL 与配置发布失败后跨项目恢复', async t => {
    const dir = temp(t), data = join(dir, 'data'), project = join(dir, '项目'), other = join(dir, '另一项目');
    const exe = name === 'tcode' ? process.execPath : process.env.GCODE_EXE || fileURLToPath(new URL('../.nsh/gcode.exe', import.meta.url));
    const args = name === 'tcode' ? [process.env.TCODE_ENTRY || fileURLToPath(new URL('../../bin/tcode.js', import.meta.url))] : [];
    const env = { HOME: dir, USERPROFILE: dir, TCODE_DATA_DIR: data, GCODE_DATA_DIR: data, TCODE_KEYSTORE: 'off', GCODE_KEYSTORE: 'off' };
    for (const field of ['SystemRoot', 'PATH', 'ComSpec', 'TEMP', 'TMP']) env[field] = process.env[field];
    for (const p of [data, project, other]) mkdirSync(p);
    const child = spawn(exe, [...args, 'web', '--desktop'], { cwd: dir, env, windowsHide: true });
    child.stderr.resume();
    const done = once(child, 'close');
    const firstLine = async (proc, accept) => {
      const lines = createInterface({ input: proc.stdout, signal: AbortSignal.timeout(15000) });
      for await (const line of lines) if (accept(line)) return line;
      throw Error('子进程未就绪');
    };
    let root;
    const request = async (path, body, status = 200) => {
      const response = await fetch(root + path, { method: body ? 'POST' : 'GET', redirect: 'error',
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000) });
      assert.equal(response.status, status, path);
      return response.json();
    };
    try {
      root = await firstLine(child, validRoot);
      assert.ok(validRoot(root));
      const start = await request('state');
      assert.equal(start.ready, false);
      assert.ok(!start.configError);
      await request('workspace', { workspace: project });
      await request('config', { baseUrl: 'http://127.0.0.1:1', model: 'offline', apiKey: randomUUID() });
      const initial = await request('state');
      assert.ok(initial.ready);
      assert.ok(initial.currentSessionId);
      const skill = { name: 'offline.md', scope: 'project', content: '# 本地验证' };
      await request('skills', skill);
      assert.equal(readFileSync(join(project, '.' + name, 'skills', skill.name), 'utf8'), skill.content);
      assert.equal((await request('skills?name=offline.md&scope=project')).content, skill.content);
      await request('skills', { ...skill, name: '../escape.md' }, 400);
      await request('memory', { content: '限定测试目录' });
      assert.equal((await request('memory')).content, '限定测试目录');
      await request('memory', { content: 'x'.repeat(256 * 1024 + 1) }, 400);
      const shell = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const options = { windowsHide: true, env, cwd: data };
      const acl = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', `
        $ErrorActionPreference = 'Stop'
        foreach ($file in 'memory.md','config.json') {
          $rules = (Get-Acl -LiteralPath $file).GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])
          $broad = @($rules | Where-Object {
            $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band 1) -and
            $_.IdentityReference.Value -in 'S-1-1-0','S-1-5-11','S-1-5-32-545'
          })
          [Console]::Write($broad.Count)
        }`], options);
      assert.equal(acl.toString(), '00', '文件不能向 Everyone、Authenticated Users 或 Users 普遍授予读取权');
      await request('memory/clear', {});
      assert.equal((await request('memory')).content, '');
      const outside = join(dir, 'outside');
      mkdirSync(join(outside, 'skills'), { recursive: true });
      writeFileSync(join(outside, 'skills', 'outside.md'), '# outside');
      symlinkSync(outside, join(other, '.' + name), 'junction');
      await request('workspace', { workspace: other });
      const state = await request('state');
      assert.ok(!state.capabilities.skills.some(s => s.name === 'outside.md'));
      await request('skills', skill, 400);
      assert.ok(!existsSync(join(outside, 'skills', skill.name)));

      // Windows 目录 chmod 不模拟写失败。短暂只读共享自己的临时文件，阻止原子替换。
      const target = { workspace: project, id: initial.currentSessionId };
      const disk = readFileSync(join(data, 'config.json'));
      const lock = spawn(shell, ['-NoProfile', '-NonInteractive', '-Command', `
        $ErrorActionPreference = 'Stop'
        $file = [IO.File]::Open((Join-Path $PWD 'config.json'), 'Open', 'Read', 'Read')
        try { [Console]::WriteLine('ready'); [void][Console]::ReadLine() } finally { $file.Dispose() }`], options);
      const released = once(lock, 'close');
      lock.stderr.resume();
      try {
        assert.equal(await firstLine(lock, line => line === 'ready'), 'ready');
        await request('config', { model: 'failed' }, 500);
        await request('session/select', target, 500);
        const after = await request('state');
        assert.equal(after.currentSessionId, state.currentSessionId);
        assert.deepEqual(after.config, state.config);
        assert.deepEqual(after.messages, state.messages);
        assert.ok(readFileSync(join(data, 'config.json')).equals(disk));
      } finally {
        lock.stdin.end('\n');
        await released;
      }
      await request('session/select', target);
      assert.equal((await request('state')).currentSessionId, target.id);
    } finally {
      try {
        if (root) {
          await request('command', { line: '/exit' });
          assert.deepEqual(await done, [0, null]);
        }
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }
    }
  });

  test('配置文件的密钥不随环境变量更换到其他端点', t => {
    const dir = temp(t);
    const original = process.env;
    process.env = { SystemRoot: original.SystemRoot, HOME: dir, USERPROFILE: dir, TCODE_DATA_DIR: dir, TCODE_BASE_URL: 'http://127.0.0.1:2' };
    t.after(() => { process.env = original; });
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ apiKey: randomUUID(), baseUrl: 'http://127.0.0.1:1', model: 'fixture' }));
    assert.throws(() => loadConfig(), /TCODE_API_KEY/);
    const cfg = loadConfig({ allowIncomplete: true, desktop: true });
    assert.equal(cfg.apiKey.length, 0);
    assert.ok(cfg.configError);
    process.env.TCODE_API_KEY = randomUUID();
    const override = loadConfig();
    assert.ok(override.apiKey === process.env.TCODE_API_KEY);
    saveWebConfig(override, { approval: 'normal' });
    assert.equal(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).baseUrl, 'http://127.0.0.1:1');
    assert.throws(() => saveWebConfig(override, { model: 'other' }), /API Key/);
  });

  test('停止命令后，子进程不能继续延迟写入', async t => {
    const dir = temp(t);
    writeFileSync(join(dir, 'delayed.cjs'), `const fs = require('node:fs');
      fs.writeFileSync('started', String(Date.now()));
      setTimeout(() => fs.writeFileSync('late', String(Date.now())), 1100);`);
    const controller = new AbortController();
    const task = runWithSessionCwd(dir, () => bash.run({ command: 'node delayed.cjs && echo done' }, controller.signal));
    const end = Date.now() + 5000;
    while (!existsSync(join(dir, 'started')) && Date.now() < end) await sleep(20);
    const requested = Date.now();
    controller.abort();
    assert.ok(existsSync(join(dir, 'started')));
    assert.match(await task, /^exit=aborted/);
    const finished = Date.now();
    await sleep(1300);
    const late = join(dir, 'late');
    t.diagnostic(`发出中止至工具返回 ${finished - requested}ms，延迟写入 ${existsSync(late) ? Number(readFileSync(late, 'utf8')) - requested + 'ms' : '无'}`);
    assert.equal(existsSync(late), false);
  });

  test('Windows 命令解释器和复合命令不提供按首词授权', () => {
    for (const command of ['cmd.exe /c echo ok', 'PowerShell -NoProfile', 'pwsh.exe', 'BASH.EXE', 'echo a && echo b']) {
      assert.equal(bash.grantKey({ command }), undefined, command);
    }
    assert.equal(bash.grantKey({ command: 'git status' }), 'bash:git');
  });

  test('TS 新密钥使用当前用户 DPAPI，重启、切换、删除、损坏及隔离目录均可复验', t => {
    const dir = temp(t), other = temp(t);
    const original = process.env;
    process.env = { SystemRoot: original.SystemRoot, TCODE_DATA_DIR: dir, HOME: dir, USERPROFILE: dir };
    t.after(() => { process.env = original; });
    const file = join(dir, 'config.json');
    const read = () => JSON.parse(readFileSync(file, 'utf8'));
    const key = randomUUID(), second = randomUUID();
    const fields = { model: 'test', baseUrl: 'http://127.0.0.1:1', contextLimit: 8000 };
    const load = () => loadConfig({ allowIncomplete: true });
    const check = (secret) => {
      assert.equal(readFileSync(file, 'utf8').includes(secret), false, '磁盘出现明文');
      assert.equal(read().apiKey, '');
      assert.ok(read().keyRef);
      const module = new URL('../../src/kernel/config.ts', import.meta.url).href;
      const script = `import {loadConfig} from "${module}";
        import {readFileSync} from 'node:fs';
        if (process.env.TCODE_DATA_DIR !== process.cwd()) throw Error("数据目录未隔离");
        process.exitCode = loadConfig().apiKey === readFileSync(0, 'utf8') ? 0 : 1;`;
      execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: process.env, input: secret, cwd: dir, windowsHide: true });
    };
    let config = saveWebConfig(load(), { ...fields, apiKey: key, workspace: dir });
    check(key);
    const before = readFileSync(file, 'utf8');
    process.env.SystemRoot = other;
    assert.throws(() => saveWebConfig(config, { apiKey: second }), /密钥保护操作失败/);
    assert.ok(readFileSync(file, 'utf8') === before);
    process.env.SystemRoot = original.SystemRoot;
    config = saveModelProfile(config, { ...fields, name: '甲', useActiveKey: true, sourceModelProfileId: null });
    const firstId = config.activeModelProfileId;
    config = saveModelProfile(config, { ...fields, name: '乙', apiKey: second });
    const secondId = config.activeModelProfileId;
    check(second);
    config = selectModelProfile(config, firstId);
    check(key);
    config = deleteModelProfile(config, secondId);
    assert.equal(read().modelProfiles.length, 1);
    config = saveWebConfig(config, { model: 'new' });
    assert.equal(load().activeModelProfileId, firstId);
    check(key);
    const saved = read();
    writeFileSync(join(other, 'config.json'), JSON.stringify(saved));
    process.env.TCODE_DATA_DIR = other;
    assert.equal(load().apiKey.length, 0);
    assert.ok(load().configError);
    process.env.TCODE_DATA_DIR = dir;
    writeFileSync(file, JSON.stringify({ ...saved, keyRef: saved.keyRef.slice(0, -6) + 'BROKEN' }));
    assert.equal(load().apiKey.length, 0);
    assert.ok(load().configError);
    const legacy = JSON.stringify({ ...fields, apiKey: key });
    writeFileSync(file, legacy);
    assert.ok(load().apiKey === key);
    assert.ok(readFileSync(file, 'utf8') === legacy, '载入不得自动迁移');
  });
}
