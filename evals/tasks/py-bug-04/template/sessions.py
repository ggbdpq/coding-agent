"""会话注册表：按过期集合清理"""


def cleanup(sessions, expired):
    """sessions: {sid: info}；expired: 需要移除的 sid 集合"""
    for sid, _info in sessions.items():
        if sid in expired:
            sessions.pop(sid)
    return sessions
