import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const project = process.argv[2];
const { topScorers } = require(`${project}/src/leaderboard.js`);
const players = [
  { name: 'a', score: 10 },
  { name: 'b', score: 30 },
  { name: 'c', score: 20 },
];
const top = topScorers(players, 2);
assert.deepEqual(top.map((p) => p.name), ['b', 'c'], '返回降序前2');
assert.deepEqual(players.map((p) => p.name), ['a', 'b', 'c'], '输入数组不得被修改');
const tied = [{ name: 'x', score: 5 }, { name: 'y', score: 5 }, { name: 'z', score: 9 }];
assert.deepEqual(topScorers(tied, 3).map((p) => p.name), ['z', 'x', 'y'], '并列分保持稳定顺序');
console.log('PASS 无副作用且排序正确');
