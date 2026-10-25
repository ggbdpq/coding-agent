"""批次投递：transport.send(msg) 抛异常表示该条失败"""


def dispatch(transport, items, max_rounds=3):
    delivered = []
    for _round in range(max_rounds):
        try:
            for msg in items:
                transport.send(msg)
                delivered.append(msg)
            return delivered
        except BaseException:
            continue
    return delivered
