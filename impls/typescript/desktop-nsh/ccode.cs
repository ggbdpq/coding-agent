// 只替换暂存项目的 CLI 入口；插件、模型客户端和事件都来自 ccode 内核。
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using ccode.core;
using ccode.kernel;
using ccode.plugins;

Console.SetIn(new StreamReader(Console.OpenStandardInput(), Encoding.UTF8));
Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), Ui.Utf8NoBom) { AutoFlush = true });
static void Send(object frame) => Console.WriteLine(JsonSerializer.Serialize(frame));

static async Task CheckTurn(JsonNode req)
{
    Directory.SetCurrentDirectory(req["path"]!.GetValue<string>());
    var model = req["model"]!;
    var protocol = model["protocol"]!.GetValue<string>();
    var config = new Config
    {
        ApiKey = req["key"]!.GetValue<string>(),
        BaseUrl = model["endpoint"]!.GetValue<string>().TrimEnd('/'),
        Model = model["name"]!.GetValue<string>(),
        Protocol = protocol == "auto" ? null : protocol,
        ContextLimit = model["limit"]!.GetValue<int>(),
        CcodeDir = req["root"]!.GetValue<string>(),
    };
    var app = new App(config, PluginList.Build(), false,
        () => [ChatMessage.System(SystemPrompt.Build(Directory.GetCurrentDirectory()))],
        new DesktopStore());
    foreach (var message in req["history"]!.AsArray())
        app.Messages.Add(ChatMessageJson.FromNode(message!.AsObject()) ?? throw new InvalidDataException());

    await Turn.RunUserTurnAsync(app, req["text"]!.GetValue<string>(), new TurnHooks
    {
        Check = async (tool, preview) =>
        {
            Send(new { ask = true, tool, preview });
            var answer = await Console.In.ReadLineAsync();
            return answer != null && JsonNode.Parse(answer)?["allow"]?.GetValue<bool>() == true;
        },
        Emit = ev =>
        {
            object? frame = ev switch
            {
                AgentEvent.TurnStart e => new { type = "turn_start", id = e.Id },
                AgentEvent.User e => new { type = "user", text = e.Text },
                AgentEvent.TextDelta e => new { type = "text_delta", delta = e.Delta },
                AgentEvent.Usage e => new { type = "usage", prompt_tokens = e.PromptTokens, completion_tokens = e.CompletionTokens },
                AgentEvent.ToolCall e => new { type = "tool_call", call_id = e.CallId, name = e.Name, args = e.Args },
                AgentEvent.ToolResult e => new { type = "tool_result", call_id = e.CallId, name = e.Name, summary = e.Summary, ms = e.Ms },
                AgentEvent.Compact e => new { type = "compact", saved_tokens = e.SavedTokens },
                AgentEvent.Trimmed e => new { type = "trimmed", count = e.Count },
                _ => null
            };
            if (frame != null) Send(new { @event = frame });
        }
    }, CancellationToken.None);
}

Send(new { hello = "ccode", version = AppVersion.Version, tools = PluginList.Build().Tools().Select(t => t.Name) });
while (Console.ReadLine() is { } line)
{
    try
    {
        await CheckTurn(JsonNode.Parse(line)!);
        Send(new { done = "completed" });
    }
    catch (Exception)
    {
        // 异常可能包含端点或鉴权信息，不能直接透传。
        Send(new { done = "error" });
    }
}

sealed class DesktopStore : ISessionStore
{
    public void Start(IReadOnlyDictionary<string, object?>? meta = null) { }
    public void Append(ChatMessage message) =>
        Console.WriteLine(JsonSerializer.Serialize(new { message = ChatMessageJson.ToNode(message) }));
    public List<SessionSummary> ListRecent(int n) => [];
    public List<ChatMessage> Load(string file) => [];
}
