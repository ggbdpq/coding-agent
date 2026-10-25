// API 客户端
const { loadConfig } = require('../config-loader');

function send(transport, payload) {
  const retries = loadConfig().retries ?? 2;
  let last;
  for (let i = 0; i <= retries; i++) {
    try { return transport(payload, i); } catch (e) { last = e; }
  }
  throw last;
}

module.exports = { send };
