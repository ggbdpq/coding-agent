import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const project = process.argv[2];
const code = `
import sys; sys.path.insert(0, ${JSON.stringify(project)})
from textkit import slugify, word_count
assert slugify('Hello,  World!') == 'hello-world'
assert slugify('a--b__c') == 'a-b-c'
assert slugify('  ') == ''
assert slugify('ABC') == 'abc'
assert slugify('!!!') == ''
assert word_count('a b') == 2  # 原有行为不变
print('ok')
`;
const r = spawnSync('python3.13', ['-c', code], { encoding: 'utf8' });
assert.equal(r.status, 0, `stderr=${r.stderr}`);
assert.match(r.stdout, /ok/);
console.log('PASS slugify 语义完整');
