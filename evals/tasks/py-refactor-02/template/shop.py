"""商店：定价 + 库存（单文件堆叠，待拆包）"""


def format_price(cents):
    return f"¥{cents / 100:.2f}"


def compute_total(items):
    return sum(item["price_cents"] * item["qty"] for item in items)


def in_stock(inventory, sku):
    return inventory.get(sku, 0) > 0


def reserve(inventory, sku, qty):
    if not in_stock(inventory, sku) or inventory[sku] < qty:
        return False
    inventory[sku] -= qty
    return True
