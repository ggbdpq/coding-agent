// 用法：node src/monthly.js <ISO日期...>
// 把若干日期按 YYYY-MM 月份标签分组并汇总条数
function monthLabel(iso) {
  const d = new Date(iso);
  const month = String(d.getMonth()).padStart(2, '0');
  return `${d.getFullYear()}-${month}`;
}

function groupByMonth(isoDates) {
  const groups = {};
  for (const iso of isoDates) {
    const label = monthLabel(iso);
    groups[label] = (groups[label] ?? 0) + 1;
  }
  return groups;
}

const args = process.argv.slice(2);
if (args.length > 0) {
  const groups = groupByMonth(args);
  for (const [label, count] of Object.entries(groups)) console.log(`${label}: ${count}`);
}

module.exports = { monthLabel, groupByMonth };
