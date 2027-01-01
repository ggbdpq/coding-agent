// 在临时构建树中替代 CLI 的 main。桌面统一管理会话文件，内核只追加本轮消息。
#![allow(dead_code)]
mod core;
mod kernel;
mod plugins;
mod providers;
mod shell;

use core::systemprompt::build_system_prompt;
use core::turn::{run_user_turn, TurnHooks};
use kernel::app::{create_app, AppOptions, SessionStoreLike, SessionSummary, VERSION};
use kernel::config::Config;
use kernel::plugin::Registry;
use kernel::types::{AgentEvent::*, ChatMessage, Protocol};
use serde_json::{json, Value};
use std::{cell::RefCell, io, rc::Rc};

fn send(frame: Value) {
    println!("{frame}");
}

fn receive() -> Option<Value> {
    let mut line = String::new();
    io::stdin().read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok()
}

struct DesktopStore;
impl SessionStoreLike for DesktopStore {
    fn start(&mut self, _: Value) {}
    fn append(&mut self, message: &ChatMessage) {
        send(json!({"message": message.to_value()}));
    }
    fn list_recent(&self, _: usize) -> Vec<SessionSummary> {
        vec![]
    }
    fn load(&self, _: &str) -> Vec<ChatMessage> {
        vec![]
    }
}

fn registry() -> Result<Registry, String> {
    let mut registry = Registry::new();
    registry.register_all(plugins::builtin_plugins())?;
    Ok(registry)
}

fn turn(req: &Value) -> Result<(), String> {
    let path = req["path"].as_str().ok_or("path")?.to_owned();
    std::env::set_current_dir(&path).map_err(|_| "path")?;
    let m = &req["model"];
    let config = Config {
        api_key: req["key"].as_str().ok_or("key")?.into(),
        base_url: m["endpoint"]
            .as_str()
            .ok_or("endpoint")?
            .trim_end_matches('/')
            .into(),
        model: m["name"].as_str().ok_or("name")?.into(),
        protocol: match m["protocol"].as_str() {
            Some("openai") => Some(Protocol::OpenAI),
            Some("anthropic") => Some(Protocol::Anthropic),
            Some("auto") => None,
            _ => return Err("protocol".into()),
        },
        context_limit: m["limit"].as_u64().ok_or("limit")? as usize,
        rcode_dir: req["root"].as_str().ok_or("root")?.into(),
        approval: None,
        allow_write_dirs: vec![],
    };
    let opts = AppOptions {
        yolo: false,
        fresh_messages: Box::new(move || vec![ChatMessage::system(build_system_prompt(&path))]),
        store: Rc::new(RefCell::new(DesktopStore)),
    };
    let mut app = create_app(config, registry()?, opts)?;
    for msg in req["history"].as_array().ok_or("history")? {
        app.messages
            .push(ChatMessage::from_value(msg).ok_or("message")?);
    }
    let hooks = TurnHooks {
        check: Some(Rc::new(|tool, preview| {
            send(json!({"ask":true, "tool":tool, "preview":preview}));
            receive().is_some_and(|v| v["allow"] == true)
        })),
    };
    run_user_turn(
        &mut app,
        req["text"].as_str().ok_or("text")?,
        &hooks,
        &mut |event| {
            let frame = match event {
                TurnStart { id } => json!({"type":"turn_start","id":id}),
                User { text } => json!({"type":"user","text":text}),
                TextDelta { delta } => json!({"type":"text_delta","delta":delta}),
                Usage {
                    prompt_tokens,
                    completion_tokens,
                } => {
                    json!({"type":"usage","prompt_tokens":prompt_tokens,"completion_tokens":completion_tokens})
                }
                ToolCall {
                    call_id,
                    name,
                    args,
                } => json!({"type":"tool_call","call_id":call_id,"name":name,"args":args}),
                ToolResult {
                    call_id,
                    name,
                    summary,
                    ms,
                } => {
                    json!({"type":"tool_result","call_id":call_id,"name":name,"summary":summary,"ms":ms})
                }
                Trimmed { count } => json!({"type":"trimmed","count":count}),
                Compact { saved_tokens } => json!({"type":"compact","saved_tokens":saved_tokens}),
                TurnEnd { .. } | Permission { .. } => return,
            };
            send(json!({"event":frame}));
        },
    )
}

fn main() -> Result<(), String> {
    let tools: Vec<_> = registry()?.tools().iter().map(|t| t.name).collect();
    send(json!({"hello":"rcode","version":VERSION,"tools":tools}));
    while let Some(req) = receive() {
        let reason = if turn(&req).is_ok() {
            "completed"
        } else {
            "error"
        };
        send(json!({"done":reason}));
    }
    Ok(())
}
