// 用法：node src/analyze.js —— 读取 data/nums.txt 输出统计 JSON
const fs = require('fs');
const path = require('path');

const nums = fs
  .readFileSync(path.join(__dirname, '..', 'data', 'nums.txt'), 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map(Number);
const total = nums.reduce((a, b) => a + b, 0);
const avg = nums.length ? total / nums.length : 0;
console.log(JSON.stringify({ total, avg }));
