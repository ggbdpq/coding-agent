"""主入口（顶层 import worker 是循环的一半）"""

from .helpers import normalize
from . import worker


def run_job(name):
    return f"job:{normalize(name)}"
