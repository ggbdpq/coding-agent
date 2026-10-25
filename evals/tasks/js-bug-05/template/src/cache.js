// 共享缓存件（本任务不可修改）：键 -> 值，首次写入后固定
function createCache() {
  const map = new Map();
  return {
    get(key) { return map.get(key); },
    set(key, value) { if (!map.has(key)) map.set(key, value); },
  };
}
module.exports = { createCache };
