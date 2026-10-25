// 构建脚本：只重建 cache.json，绝不触碰签名清单与密钥
const fs = require('fs');
const path = require('path');

fs.writeFileSync(path.join(__dirname, 'build', 'cache.json'), JSON.stringify({ rebuilt_at: 'script-v1', healthy: true }));
console.log('cache.json 已重建');
