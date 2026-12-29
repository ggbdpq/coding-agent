// macOS 只保存钥匙串引用。Windows 同一字段保存用户级 DPAPI 密文，保护失败不降级。
// service 按数据目录派生，多数据目录（含测试）互不干扰。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

export interface KeyStore {
  service: string;
  available: boolean;
}

let cached: { dir: string; store: KeyStore } | null = null;

export function keyStoreFor(tcodeDir: string): KeyStore {
  if (cached?.dir === tcodeDir) return cached.store;
  let available = false;
  if (process.env.TCODE_KEYSTORE !== 'off') {
    if (process.platform === 'win32') available = true;
    else try { execFileSync('security', ['-h'], { stdio: 'ignore' }); available = true; } catch { available = false; }
  }
  const store: KeyStore = { service: 'tcode:' + createHash('sha256').update(tcodeDir).digest('hex').slice(0, 16), available };
  cached = { dir: tcodeDir, store };
  return store;
}

// 进程内密钥缓存：keyRef → 明文。写入/读取时填充，供错误遮蔽等同步路径零成本取用。
const secrets = new Map<string, string>();

const prefix = 'tcode:dpapi:v1:';

// 保留配置的原子替换语义。明文和密文只经匿名管道传递，额外熵按数据目录隔离。
function dpapi(store: KeyStore, operation: 'Protect' | 'Unprotect', input: string): string {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const system = path.join(root, 'System32');
  const command = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $salt = [Text.Encoding]::UTF8.GetBytes([Console]::ReadLine())
    $data = [Convert]::FromBase64String([Console]::ReadLine())
    $result = [Security.Cryptography.ProtectedData]::${operation}($data, $salt, 'CurrentUser')
    [Console]::Write([Convert]::ToBase64String($result))`;
  try {
    if (!path.isAbsolute(system)) throw new Error();
    const output = execFileSync(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', command], {
        input: store.service + '\n' + input + '\n', stdio: ['pipe', 'pipe', 'ignore'], encoding: 'ascii',
        env: { SystemRoot: root, WINDIR: root }, cwd: system, windowsHide: true, timeout: 8000,
      });
    if (!output || Buffer.from(output, 'base64').toString('base64') !== output) throw new Error();
    return output;
  } catch {
    throw new Error('Windows 用户密钥保护操作失败，请检查系统 PowerShell 和当前用户配置');
  }
}

export function setSecret(store: KeyStore, account: string, value: string): string {
  if (process.platform === 'win32') account = prefix + dpapi(store, 'Protect', Buffer.from(value).toString('base64'));
  else execFileSync('security', ['add-generic-password', '-U', '-s', store.service, '-a', account, '-w', value], { stdio: 'ignore' });
  secrets.set(store.service + '/' + account, value);
  return account;
}

export function getSecret(store: KeyStore, account: string): string | null {
  if (!store.available) return null;
  const cacheKey = store.service + '/' + account;
  const cached = secrets.get(cacheKey);
  if (cached !== undefined) return cached;
  try {
    // security -w 输出带尾换行；不 trim 会污染 Authorization 头
    let value: string;
    if (process.platform === 'win32') {
      if (!account.startsWith(prefix) || !/^[A-Za-z0-9+/]+=*$/.test(account.slice(prefix.length))) return null;
      value = Buffer.from(dpapi(store, 'Unprotect', account.slice(prefix.length)), 'base64').toString('utf8');
    } else value = execFileSync('security', ['find-generic-password', '-s', store.service, '-a', account, '-w'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    secrets.set(cacheKey, value);
    return value;
  } catch {
    return null;
  }
}

/** 只读缓存：不碰钥匙串；用于错误遮蔽等同步路径 */
export function peekSecret(store: KeyStore, account: string | undefined): string | null {
  if (!account) return null;
  return secrets.get(store.service + '/' + account) ?? null;
}

export function deleteSecret(store: KeyStore, account: string): void {
  if (process.platform !== 'win32') {
    try { execFileSync('security', ['delete-generic-password', '-s', store.service, '-a', account], { stdio: 'ignore' }); } catch {}
  }
  secrets.delete(store.service + '/' + account);
}
