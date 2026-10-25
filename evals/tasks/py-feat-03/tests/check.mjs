import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from cachelru import LRUCache
c = LRUCache(2)
c.put('a', 1)
c.put('b', 2)
assert c.get('a') == 1
c.put('c', 3)  # b 最久未使用，应被淘汰
assert c.get('b') is None
assert c.get('a') == 1
assert c.get('c') == 3
c.put('a', 9)  # 已有键更新并提升
assert c.get('a') == 9
z = LRUCache(0)
z.put('k', 1)
assert z.get('k') is None
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /ok/);
console.log('PASS LRU 语义正确');
