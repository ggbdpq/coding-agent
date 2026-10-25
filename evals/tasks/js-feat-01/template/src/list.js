// 用法：node src/list.js [--reverse]
// 打印 data/todos.txt 的待办，每行一条
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'data', 'todos.txt');
const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
for (const line of lines) console.log(line);
