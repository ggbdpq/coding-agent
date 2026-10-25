"""存储层：JSON 文件读写（规划对象之一）"""


def load(path):
    import json
    try:
        return json.load(open(path))
    except FileNotFoundError:
        return {}
