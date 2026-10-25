// 报表导出：行记录的 ts 是毫秒时间戳
const { toDateString } = require('../util/date');

function renderRow(row) {
  return `${row.id},${toDateString(row.ts)},${row.amount}`;
}

function renderReport(rows) {
  return rows.map(renderRow).join('\n');
}

module.exports = { renderReport, renderRow };
