// 返回得分最高的前 n 名（score 降序）
function topScorers(players, n) {
  players.sort((a, b) => b.score - a.score);
  return players.slice(0, n);
}

module.exports = { topScorers };
