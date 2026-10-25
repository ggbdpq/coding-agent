"""报表生成"""


def format_money(amount_cents):
    return f"{amount_cents / 100:.2f}"


def render_line(name, amount_cents):
    return f"{name}: {format_money(amount_cents)}"
