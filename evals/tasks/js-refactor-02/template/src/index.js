// 单文件堆叠：解析 / 格式化 / 存储三块职责，待按职责拆分
const fs = require('fs');
const path = require('path');

function parseDuration(text) {
  const m = /^(\d+)(ms|s|m)$/.exec(text);
  if (!m) throw new Error(`无法解析时长：${text}`);
  const n = Number(m[1]);
  if (m[2] === 's') return n * 1000;
  if (m[2] === 'm') return n * 60000;
  return n;
}

function formatDuration(ms) {
  if (ms % 60000 === 0) return `${ms / 60000}m`;
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${ms}ms`;
}

const STORE = path.join(__dirname, '..', 'records.json');

function saveRecord(record) {
  const all = loadAll();
  all.push(record);
  fs.writeFileSync(STORE, JSON.stringify(all));
}

function loadRecord(name) {
  return loadAll().find((r) => r.name === name) ?? null;
}

function loadAll() {
  try {
    return JSON.parse(fs.readFileSync(STORE, 'utf8'));
  } catch {
    return [];
  }
}

module.exports = { parseDuration, formatDuration, saveRecord, loadRecord };
