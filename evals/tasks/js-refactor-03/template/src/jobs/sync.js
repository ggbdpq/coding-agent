// 定时同步任务
const { loadConfig } = require('../config-loader');

function sync(runner) {
  const max_retries = loadConfig().max_retries ?? 1;
  for (let i = 0; i <= max_retries; i++) {
    const result = runner(i);
    if (result.ok) return result;
  }
  return { ok: false };
}

module.exports = { sync };
