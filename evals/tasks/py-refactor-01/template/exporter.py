"""CSV 导出"""


def format_money(amount_cents):
    return f"{amount_cents / 100:.2f}"


def export_row(name, amount_cents):
    return f"{name},{format_money(amount_cents)}"
