// CSV 工具：parseCsv 已有，toCsv 待实现（见任务描述）
function parseCsv(text) {
  return text.split('\n').map((line) => line.split(','));
}

module.exports = { parseCsv };
