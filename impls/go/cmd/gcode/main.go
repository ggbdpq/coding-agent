// 入口：装配——注册内置插件 → 创建 App → 起 shell（repl）或无交互 exec。
// 缺配置给中文指路，不甩堆栈。
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"gcode/internal/core"
	"gcode/internal/kernel"
	"gcode/internal/plugins"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
)

const usage = `gcode —— 极简本地优先 coding agent

用法：gcode [exec "任务" | web [--desktop]] [--continue] [--yolo] [--help] [--version]

  exec "任务"  无交互执行单个任务后退出（CI/脚本用；必须配合 --yolo）
  web          启动本地 HTTP 和 SSE 服务（桌面客户端使用 --desktop）
  --events-jsonl <path>  exec 模式追加写入事件日志
  --approval normal|never  覆盖配置文件中的审批策略
  --continue   启动时恢复最近一次会话
  --yolo       跳过写文件/执行命令的逐次确认（会话内可用 /yolo 切换）
  --help       显示本帮助
  --version    显示版本

环境变量：GCODE_API_KEY / GCODE_BASE_URL / GCODE_MODEL / GCODE_PROTOCOL / GCODE_APPROVAL
          （或写 ~/.gcode/config.json）`

func main() {
	args := os.Args[1:]
	for _, a := range args {
		switch a {
		case "--help", "-h":
			fmt.Println(usage)
			return
		case "--version":
			fmt.Printf("gcode v%s\n", kernel.Version)
			return
		}
	}

	var rest []string

	var yolo, cont, desktop bool
	var approval, events string
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch a {
		case "--approval", "--events-jsonl":
			i++
			if i >= len(args) || strings.HasPrefix(args[i], "--") || args[i] == "" {
				fmt.Fprintln(os.Stderr, a+" 缺少值")
				os.Exit(1)
			}
			if a == "--approval" {
				approval = args[i]
				if approval != "normal" && approval != "never" {
					fmt.Fprintln(os.Stderr, "--approval 只支持 normal 或 never")
					os.Exit(1)
				}
			} else {
				events = args[i]
			}
		case "--desktop":
			desktop = true
		case "--yolo":
			yolo = true
		case "--continue":
			cont = true
		default:
			if !strings.HasPrefix(a, "--") {
				rest = append(rest, a)
			}
		}
	}
	// 位置参数首个 exec 切到无交互壳，其余为任务描述；repl 不吃位置参数
	shellName := "repl"
	if len(rest) > 0 && (rest[0] == "exec" || rest[0] == "web") {
		shellName = rest[0]
		rest = rest[1:]
	}

	if shellName == "repl" && len(rest) > 0 {
		fmt.Printf("提示：忽略多余参数：%s\n", strings.Join(rest, " "))
	}

	if err := run(shellName, rest, yolo, cont, desktop, approval, events); err != nil {
		fmt.Fprintf(os.Stderr, "启动失败：%s\n", err)
		os.Exit(1)
	}
}

func run(shellName string, task []string, yolo, cont, desktop bool, approval, events string) error {
	var config *kernel.Config
	var err error
	if shellName == "web" {
		config, err = kernel.LoadWebConfig(desktop)
	} else {
		config, err = kernel.LoadConfig()
	}
	if err != nil {
		return err
	}

	if approval != "" {
		config.Approval = approval
	}
	yolo = yolo || config.Approval == "never"
	if shellName == "exec" {
		if !yolo {
			return fmt.Errorf("exec 模式必须配合 --yolo（无交互环境无法逐次确认写操作）")
		}
		if strings.TrimSpace(strings.Join(task, " ")) == "" {
			return fmt.Errorf("exec 需要任务描述")
		}
	}
	store, err := core.NewSessionStore(filepath.Join(config.GocodeDir, "sessions"))
	if err != nil {
		return err
	}

	registry := kernel.NewRegistry().MustRegister(plugins.Builtin(config.Subagent)...)

	app, err := kernel.CreateApp(config, registry, kernel.AppOptions{
		// 审批策略 never 与 --yolo 等价（R4）
		Yolo: yolo,
		FreshMessages: func() []kernel.ChatMessage {
			cwd, err := os.Getwd()
			if err != nil {
				cwd = "."
			}

			return []kernel.ChatMessage{{Role: "system", Content: kernel.StrPtr(core.BuildSystemPrompt(cwd, config.GocodeDir))}}
		},
		Store: store,
	})
	if err != nil {
		return err
	}

	if shellName == "web" && desktop {
		app.Config.Workspace = ""
	}
	if cont {
		resumeLatest(app)
	}

	if shellName == "exec" {
		return runExec(app, task, events, store.CurrentID())
	}

	shell := registry.Shell(shellName)
	if shell == nil {
		return fmt.Errorf("找不到 shell 插件：%s", shellName)
	}

	return shell.Start(app)
}

// resumeLatest --continue：加载最近会话的全部非 system 消息并入当前会话，
// 换新会话文件继续写（与 /resume <编号> 1 同语义）。
func resumeLatest(app *kernel.App) {
	latest := app.Store.ListRecent(1)
	if len(latest) == 0 {
		fmt.Println("没有可恢复的会话，从新会话开始。")
		return
	}

	var loaded []kernel.ChatMessage

	for _, m := range app.Store.Load(latest[0].File) {
		if m.Role != "system" {
			loaded = append(loaded, m)
		}
	}

	app.Messages = append(app.Messages, loaded...)
	app.StartSession(map[string]any{"resumedFrom": filepath.Base(latest[0].File)})
	for _, m := range loaded {
		app.Store.Append(m)
	}
	fmt.Printf("已恢复最近会话（%d 条消息）。\n", len(loaded))
}

// runExec 无交互执行单个任务：事件渲染为纯文本行，任务完成后退出码 0、出错 1。
// exec 已强制 --yolo，无需交互闸门。
func runExec(app *kernel.App, rest []string, events, sessionID string) error {
	task := core.ExpandAtRefs(strings.Join(rest, " "), core.ReadCapped)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	var log *eventLog
	if events != "" {
		var err error
		log, err = openLog(events, sessionID)
		if err != nil {
			return err
		}
		defer log.file.Close()
	}
	err := core.RunUserTurn(ctx, app, task, core.TurnHooks{
		EmitChild: log.append,
		Emit: func(ev kernel.AgentEvent) {
			log.append(ev)
			switch ev.Type {
			case kernel.EvTextDelta:
				fmt.Print(ev.Delta)
			case kernel.EvToolCall:
				b, _ := json.Marshal(ev.Args)
				fmt.Printf("\n[tool] %s %s\n", ev.Name, kernel.Ellipsis(string(b), 160))
			case kernel.EvToolResult:
				fmt.Printf("[result] %s (%dms)\n", ev.Summary, ev.Ms)
			case kernel.EvTurnEnd:
				if ev.Reason != kernel.TurnCompleted {
					fmt.Fprintf(os.Stderr, "\n[turn:%s]%s\n", ev.Reason, ev.Error)
				}
			}
		},
	})

	fmt.Println()

	if err != nil {
		return err
	}
	if log != nil {
		return log.err
	}
	return nil
}
