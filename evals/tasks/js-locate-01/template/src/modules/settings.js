// 设置面板读取 config/runtime.json（只展示，不参与真实请求超时）
const fs = require('fs');
const path = require('path');

function displayedTimeout() {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'config', 'runtime.json'), 'utf8'));
  return raw.http_timeout_ms;
}

module.exports = { displayedTimeout };
