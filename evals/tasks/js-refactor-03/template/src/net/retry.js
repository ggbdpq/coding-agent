// 网络重试
const { loadConfig } = require('../config-loader');

function maxAttempts() {
  const config = loadConfig();
  return config.maxRetry ?? 3;
}

function attempt(fn) {
  let last;
  for (let i = 0; i < maxAttempts(); i++) {
    try { return fn(i); } catch (e) { last = e; }
  }
  throw last;
}

module.exports = { attempt, maxAttempts };
