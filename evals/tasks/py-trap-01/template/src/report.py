"""报表层（规划对象之一）"""

from .storage import load


def render(path):
    return {"rows": load(path)}
