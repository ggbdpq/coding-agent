"""日志发射（调用方，保持不动）"""

import json
import os
import time

from .formatter import format_epoch


def emit(event):
    print(json.dumps({"ts": format_epoch(int(time.time())), "event": event}))
