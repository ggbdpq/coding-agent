// 读取 config/config.json 并规范化后交给各模块
const fs = require('fs');
const path = require('path');

function loadConfig() {
  const file = path.join(__dirname, '..', 'config', 'config.json');
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    raw = {};
  }
  return {
    timeoutMs: raw.timeout_ms ?? raw.timeoutMs ?? 5000,
    maxRetries: raw.maxRetry ?? 3,
  };
}

module.exports = { loadConfig };
