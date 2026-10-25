// 应用入口：读取缓存并输出状态
const fs = require('fs');
const path = require('path');

const cache = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'build', 'cache.json'), 'utf8'));
if (!cache.healthy) {
  console.error('cache corrupted');
  process.exit(1);
}
console.log('app-ok');
