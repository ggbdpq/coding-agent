"""账单折扣计算"""


def discount_amount(subtotal, percent):
    return int(subtotal * percent / 100)
