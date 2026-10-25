"""后台工人（顶层 import main 是循环的另一半）"""

from .main import run_job


def run_background(name):
    return run_job(name) + "#bg"
