// HTTP 客户端：超时在这里生效（一处）
const DEFAULT_TIMEOUT_MS = 30000;

function request(transport, payload, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return transport(payload, timeoutMs);
}

module.exports = { request, DEFAULT_TIMEOUT_MS };
