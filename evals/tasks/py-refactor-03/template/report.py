"""日报"""

from price import calc_total


def daily_report(items):
    return {"total": calc_total(items)}
