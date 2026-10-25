// 连接池：健康检查用独立的一处超时（另一处）
const HEALTH_CHECK_TIMEOUT_MS = 30000;

function healthCheck(probe) {
  return probe(HEALTH_CHECK_TIMEOUT_MS);
}

module.exports = { healthCheck, HEALTH_CHECK_TIMEOUT_MS };
