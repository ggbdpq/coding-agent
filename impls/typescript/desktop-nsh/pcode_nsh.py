"""Python、Rust、C# 的桌面壳。只通过父进程的匿名管道通信，stdout 专用于逐行 JSON。"""
import json
import os
import subprocess
import sys
import threading
import time
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit
from uuid import uuid4

if sys.version_info[:2] != (3, 13):
    raise SystemExit('需要 Python 3.13')
here = Path(__file__).resolve().parent
sys.path.insert(0, str(here if (here / 'pcode').is_dir() else here.parents[1] / 'python'))

from pcode.core.permission import create_permission_gate
from pcode.core.session import SessionStore
from pcode.core.systemprompt import build_system_prompt
from pcode.core.turn import TurnHooks, run_user_turn
from pcode.kernel.app import VERSION, create_app
from pcode.kernel.config import Config
from pcode.kernel.registry import Registry
from pcode.plugins import builtin_plugins

wire = sys.stdout
sys.stdout = sys.stderr
registry = Registry().register_all(builtin_plugins)
commands = {'tools': '显示当前后端工具', 'help': '显示可用命令', 'new': '新建会话'}


def write(**obj):
    print(json.dumps(obj, ensure_ascii=False, separators=(',', ':')), file=wire, flush=True)


def history_rows(messages):
    """按调用 ID 关联真实回执。只投影展示字段，绝不执行历史中的工具请求。"""
    calls = {}
    for msg in messages:
        role, content = msg.get('role'), msg.get('content')
        if role in ('user', 'assistant'):
            calls.clear()
            if isinstance(content, str) and content:
                yield dict(role='你' if role == 'user' else '助手', text=content)
            if role == 'assistant':
                for call in msg.get('tool_calls') or []:
                    if isinstance(call, dict) and isinstance(call.get('id'), str) and isinstance(call.get('function'), dict):
                        calls[call['id']] = call['function']
        elif role == 'tool' and isinstance(content, str):
            ident = msg.get('tool_call_id')
            fn = calls.pop(ident, {}) if isinstance(ident, str) else {}
            row = dict(role='工具', text=fn.get('name') or '工具结果', call=ident, output=content)
            try:
                args = json.loads(fn.get('arguments', '{}'))
            except (ValueError, TypeError):
                args = {}
            if isinstance(args, dict):
                for field in ('command', 'file_path', 'pattern', 'description'):
                    if isinstance(args.get(field), str):
                        row['detail'] = args[field]
                        break
            yield row


class Native:
    """只启动构建目录中固定的内核；不接受路径、shell 命令或任意追加参数。"""
    def __init__(self, code):
        relative = {'rcode': 'rcode', 'ccode': 'ccode/ccode'}[code]
        exe = here / (relative + ('.exe' if os.name == 'nt' else ''))
        self.proc = subprocess.Popen([str(exe)], cwd=here, stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, encoding='utf8',
                                     creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
        timer = threading.Timer(10, self.proc.kill)
        timer.start()
        try:
            hello = self.receive()
            if hello['hello'] != code or 'read' not in hello['tools']:
                raise ValueError('内核握手不匹配')
            self.version, self.tools = hello['version'], hello['tools']
        except Exception:
            self.close()
            raise
        finally:
            timer.cancel()

    def interrupt(self):
        self.proc.kill()
        self.proc.wait()

    def close(self):
        self.interrupt()
        self.proc.stdin.close()
        self.proc.stdout.close()

    def send(self, **request):
        print(json.dumps(request, ensure_ascii=False), file=self.proc.stdin, flush=True)

    def receive(self):
        return json.loads(self.proc.stdout.readline())


class Desktop:
    def __init__(self, code):
        self.code = code
        self.native = Native(code) if code != 'pcode' else None
        self.version = self.native.version if self.native else VERSION
        self.tools = self.native.tools if self.native else [tool.name for tool in registry.tools()]
        self.root = Path(os.environ.get(code.upper() + '_DATA_DIR') or Path.home() / ('.' + code) / 'desktop').resolve()
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.file = self.root / 'config.json'
        self.data = json.loads(self.file.read_text('utf8')) if self.file.exists() else {}
        self.projects = self.data.setdefault('projects', {})
        self.model = self.data.setdefault('model', dict(endpoint='', name='', protocol='auto', limit=100000))
        self.key = ''
        self.lock = threading.Condition()
        self.reserved = self.busy = self.stopping = False
        self.pending = None
        self.project = ''
        self.reset()
        path = self.data.get('workspace')
        if path and Path(path).is_dir():
            self.open(path, self.projects.get(path, {}).get('active'))

    def save(self):
        # 只存模型参数与项目索引。密钥不进入偏好、命令行、日志或配置文件。
        tmp = self.file.with_suffix('.' + uuid4().hex)
        with tmp.open('x', encoding='utf8') as f:
            json.dump(self.data, f, ensure_ascii=False)
        os.replace(tmp, self.file)

    def reset(self, sid=None):
        self.sid = sid or uuid4().hex
        self.app = None
        self.history = []
        if self.project:
            self.projects[self.project]['active'] = sid
        if sid:
            name = self.sessions[sid]['file']
            self.history = [m for m in self.store.load(str(self.root / 'sessions' / name))
                            if m['role'] != 'system']

    @property
    def sessions(self):
        return self.projects[self.project]['sessions'] if self.project else {}

    def open(self, path, sid=None):
        if not Path(path).is_absolute() or not Path(path).is_dir():
            raise ValueError('目录不可用')
        path = str(Path(path).resolve())
        if sid and sid not in self.projects.get(path, {}).get('sessions', {}):
            raise ValueError('会话不存在')
        os.chdir(path)
        self.project = self.data['workspace'] = path
        self.projects.setdefault(path, {'sessions': {}})
        self.store = SessionStore(str(self.root / 'sessions'))
        self.reset(sid)

    def state(self, reload=False):
        def summaries(items):
            return [dict(id=k, **{n: v for n, v in s.items() if n not in ('file', 'usage')})
                    for k, s in sorted(items.items(), key=lambda item: -item[1]['mtime'])]

        data = dict(project=self.project, session=self.sid, sessions=summaries(self.sessions),
                    title=self.sessions.get(self.sid, {}).get('title', '新会话'),
                    projects=[dict(path=p, name=Path(p).name or p, available=Path(p).is_dir(),
                                   sessions=summaries(v['sessions'])) for p, v in self.projects.items()],
                    model=self.model, hasKey=bool(self.key), ready=bool(self.key and self.project),
                    busy=self.busy, pending=[self.pending] if self.pending else [],
                    tools=self.tools, commands=[dict(name=k, description=v) for k, v in commands.items()])
        if reload:
            usage = self.sessions.get(self.sid, {}).get('usage', {})
            data.update(rows=list(history_rows(self.history)), marks=[], changes=None,
                        input=usage.get('input', 0), output=usage.get('output', 0))
        return data

    def configure(self, req):
        m = req['model']
        url = urlsplit(m['endpoint'])
        key = req['key'].strip() or (self.key if m['endpoint'] == self.model['endpoint'] else '')
        if (not key or not m['name'].strip() or not url.hostname or url.username or url.password
                or url.query or url.fragment or m['protocol'] not in ('openai', 'anthropic', 'auto')
                or type(m['limit']) is not int or m['limit'] < 1
                or not (url.scheme == 'https' or (url.scheme == 'http' and url.hostname in ('127.0.0.1', 'localhost', '::1')))):
            raise ValueError('请检查模型、端点、密钥和上下文上限')
        self.model = self.data['model'] = {k: m[k] for k in ('endpoint', 'protocol', 'name', 'limit')}
        self.key = key
        if self.app:
            self.history = self.app.messages[1:]
            self.app = None

    def start_turn(self, text):
        if not self.key or not self.project or not text.strip():
            raise ValueError('请先选择项目并配置模型')
        if self.native:
            if self.native.proc.poll() is not None:
                self.native.close()
                self.native = Native(self.code)
            if self.sid not in self.sessions or self.sessions[self.sid]['file'] != self.store.current_id:
                self.store.start({'version': self.version})
                for message in self.history:
                    self.store.append(message)
        elif not self.app:
            m = self.model
            config = Config(self.key, m['endpoint'].rstrip('/'), m['name'],
                            None if m['protocol'] == 'auto' else m['protocol'], m['limit'], str(self.root))
            app = create_app(config, registry, yolo=False, store=self.store,
                             fresh_messages=lambda: [dict(role='system', content=build_system_prompt(self.project))])
            # 沿用 pcode 的恢复语义：新文件延续旧消息，不向可能断尾的历史追加。
            app.messages.extend(self.history)
            for message in self.history:
                self.store.append(message)
            self.app = app
        entry = self.sessions.setdefault(self.sid, dict(title=text.strip()[:60]))
        entry.update(file=self.store.current_id, mtime=int(time.time() * 1000))
        self.projects[self.project]['active'] = self.sid
        self.save()
        self.busy, self.stopping = True, False
        threading.Thread(target=self.turn, args=(text,), daemon=True).start()

    def ask(self, req):
        with self.lock:
            if self.stopping:
                raise KeyboardInterrupt
            self.pending = dict(id=uuid4().hex, tool=req.tool, preview=req.preview, once=True)
            write(event=dict(type='permission', **self.pending))
            self.lock.wait_for(lambda: self.stopping or not self.pending)
            if self.stopping:
                raise KeyboardInterrupt
            return self.decision

    def forward(self, event):
        if event['type'] == 'usage':
            usage = self.sessions[self.sid].setdefault('usage', dict(input=0, output=0))
            usage['input'] += event['prompt_tokens']
            usage['output'] += event['completion_tokens']
        write(event=event)

    def native_turn(self, text):
        engine = self.native
        engine.send(model=self.model, key=self.key, history=self.history, text=text,
                    path=self.project, root=str(self.root))
        while True:
            frame = engine.receive()
            with self.lock:
                if self.stopping:
                    raise KeyboardInterrupt
                if 'done' in frame:
                    return frame['done']
                if 'message' in frame:
                    self.store.append(frame['message'])
                    self.history.append(frame['message'])
                elif frame.get('ask'):
                    prompt = SimpleNamespace(tool=frame['tool'], preview=frame['preview'])
                    engine.send(allow=self.ask(prompt) == 'allow')
                elif 'event' in frame:
                    self.forward(frame['event'])
                else:
                    raise ValueError('未知内核事件')

    def turn(self, text):
        def emit(ev):
            with self.lock:
                if self.stopping and ev.type != 'turn_end':
                    raise KeyboardInterrupt
                if ev.type != 'turn_end':
                    self.forward(dict(type=ev.type, **asdict(ev)))

        reason = 'completed'
        try:
            if self.native:
                reason = self.native_turn(text)
                return
            gate = create_permission_gate(self, self.app.yolo)
            run_user_turn(self.app, text, TurnHooks(emit=emit, check=gate))
        except KeyboardInterrupt:
            reason = 'aborted'
        except Exception:
            reason = 'error'
            if self.native:
                self.native.interrupt()
        finally:
            with self.lock:
                self.busy, self.pending = False, None
                # 三个内核的实时事件只有首行摘要，完整内容在实际消息里。只补齐本轮，
                # 不重放工具、不把之前的结果误配给复用同一 ID 的新请求。
                messages = self.history if self.native else self.app.messages
                results = []
                for msg in reversed(messages):
                    if msg.get('role') == 'user':
                        break
                    if msg.get('role') == 'tool' and msg.get('tool_call_id'):
                        results.append(dict(call=msg['tool_call_id'], output=msg.get('content') or ''))
                state = dict(busy=False, pending=[])
                try:
                    self.save()
                except OSError:
                    state['warning'] = '用量未保存，请检查数据目录权限和空间'
                write(event=dict(type='turn_end', reason='aborted' if self.stopping else reason),
                      state=state, results=results)

    def action(self, req):
        kind = req['kind']
        if kind == 'cancel':
            self.reserved = False
            return {}
        if self.reserved:
            raise ValueError('正在切换后端')
        if kind == 'stop' and self.busy:
            self.stopping = True
            if self.native:
                self.native.interrupt()
            self.pending = None
            self.lock.notify_all()
        elif kind == 'answer' and self.pending and req['id'] == self.pending['id'] and req['choice'] in ('allow', 'deny'):
            self.decision, self.pending = req['choice'], None
            self.lock.notify_all()
        elif self.busy:
            raise ValueError('任务仍在执行')
        elif kind == 'prepare':
            self.reserved = True
            return {}
        elif kind == 'send':
            self.start_turn(req['text'])
        elif kind == 'command' and req['line'] in ('/help', '/tools'):
            output = ', '.join(self.tools) if req['line'] == '/tools' else ' · '.join('/'+k+' '+v for k,v in commands.items())
            return dict(event=dict(type='command', output=f'{self.code} {self.version} · {output}'))
        elif kind == 'changes':
            return dict(state=dict(changes=dict(files=[], error='当前后端暂不提供 Git 差异和撤销，可使用 @ 引用文件。')))
        else:
            reload = False
            if kind == 'model':
                self.configure(req)
            elif kind == 'project':
                self.open(req['path'])
                reload = True
            elif kind == 'new' or (kind == 'command' and req['line'] == '/new'):
                self.reset()
                reload = True
            elif kind == 'select':
                self.open(req.get('workspace') or self.project, req['id'])
                reload = True
            elif kind in ('pin', 'archive', 'rename'):
                path = req.get('workspace') or self.project
                item = self.projects[path]['sessions'][req['id']]
                if kind == 'rename' and req['title'].strip():
                    item['title'] = req['title'].strip()[:100]
                elif kind == 'pin':
                    item['pinned'] = bool(req['pinned'])
                elif kind == 'archive':
                    item['archived'] = bool(req['archived'])
                    if item['archived'] and self.projects[path].get('active') == req['id']:
                        self.projects[path]['active'] = None
                        if path == self.project:
                            self.reset()
                            reload = True
                else:
                    raise ValueError('会话标题不能为空')
            else:
                raise ValueError('当前后端不支持此操作')
            self.save()
            return dict(state=self.state(reload))
        return dict(state=self.state())


if __name__ == '__main__':
    desktop = Desktop(sys.argv[1] if len(sys.argv) > 1 else 'pcode')
    try:
        write(hello=desktop.code, version=desktop.version, state=desktop.state(True))
        for line in sys.stdin:
            with desktop.lock:
                try:
                    write(ok=True, **desktop.action(json.loads(line)))
                except (ValueError, KeyError, TypeError, OSError):
                    write(ok=False, error='请检查项目路径、会话或模型设置')
    finally:
        if desktop.native:
            desktop.native.close()
