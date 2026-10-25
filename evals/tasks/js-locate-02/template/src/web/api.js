// Web 层：角标同样使用毫秒时间戳
const { toDateString } = require('../util/date');

function badge(epochMs) {
  return toDateString(epochMs);
}

module.exports = { badge };
