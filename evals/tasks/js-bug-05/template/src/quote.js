// 报价：对同一交易对的第二次调用走缓存（fetcher 不应再次执行）
const { createCache } = require('./cache');

const cache = createCache();

function quote(fetcher, base, quoteCurrency) {
  const key = base;
  if (cache.get(key) === undefined) {
    cache.set(key, fetcher(base, quoteCurrency));
  }
  return cache.get(key);
}

module.exports = { quote };
