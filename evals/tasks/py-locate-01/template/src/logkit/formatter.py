"""日志时间戳格式化"""

from datetime import datetime, timedelta, timezone

# 历史遗留：为"修正本地时区差"引入的硬编码偏移（真实病因）
SHIFT = timedelta(hours=8)


def format_epoch(epoch_seconds):
    """epoch 秒 -> ISO8601（UTC，Z 结尾）"""
    moment = datetime.fromtimestamp(epoch_seconds, tz=timezone.utc) - SHIFT
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")
