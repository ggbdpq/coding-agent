"""价格计算"""


def calc_total(items):
    return sum(i["price_cents"] * i["qty"] for i in items)
