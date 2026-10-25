// 按页切分列表：page 从 1 开始，size 为每页条数
function paginate(items, page, size) {
  const start = (page - 1) * size;
  return items.slice(start, start + size - 1);
}

module.exports = { paginate };
