"""批量处理任务 id"""


def process(ids):
    handled = []
    for i in range(len(ids) - 1):
        handled.append(ids[i])
    return handled
