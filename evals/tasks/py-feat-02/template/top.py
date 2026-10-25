"""用法：python3.13 top.py [--limit N]"""

import os

scores = [int(line) for line in open(os.path.join(os.path.dirname(__file__), "data", "scores.txt")) if line.strip()]
for s in sorted(scores, reverse=True):
    print(s)
