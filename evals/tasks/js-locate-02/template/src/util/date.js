// 共享日期工具：入参为毫秒时间戳
function toDateString(epochMs) {
  const d = new Date(epochMs * 1000);
  return d.toISOString().slice(0, 10);
}

module.exports = { toDateString };
