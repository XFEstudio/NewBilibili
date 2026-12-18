using System.Net;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using NewBilibili.Core.Api;

namespace NewBilibili;

/// <summary>Typed Bilibili API methods exposed only to the packaged UI.</summary>
internal sealed class ClientBridge : IDisposable
{
    private sealed record Request(long Id, string Method, Parameters? Params);
    private sealed record Parameters(
        string? Source, string? Cursor, string? Query, long Id, long Mid, string? Url, bool Dark,
        string? Bvid, bool? Add, Guid? Attempt);

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly AppWindow _window;
    private readonly CoreWebView2 _app;
    private LoginAttempt? _login;
    private CancellationTokenSource _session = new();
    private bool _disposed;

    // No shared CookieContainer. Each request uses only cookies scoped to api.bilibili.com
    // in this app's profile. Even a server redirect must not forward them to a different host.
    private readonly SocketsHttpHandler _transport = new()
    {
        UseCookies = false,
        AllowAutoRedirect = false,
        AutomaticDecompression = DecompressionMethods.All,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5)
    };

    public ClientBridge(AppWindow window, CoreWebView2 app)
    {
        _window = window;
        _app = app;
        _app.WebMessageReceived += OnRequest;
    }

    public void Notify(string name)
    {
        if (name == "authChanged")
        {
            CancelLogin();
            var old = _session;
            _session = new CancellationTokenSource();
            old.Cancel();
            old.Dispose();
        }
        Post(new { @event = name });
    }

    private void Post(object message)
    {
        if (_disposed) return;
        try
        {
            if (BrowserPolicy.IsAppPage(_app.Source))
                _app.PostWebMessageAsJson(JsonSerializer.Serialize(message, Json));
        }
        catch (InvalidOperationException) { /* WebView was closed. */ }
        catch (System.Runtime.InteropServices.COMException) { /* Browser process exited. */ }
    }

    private async void OnRequest(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (_disposed || !BrowserPolicy.IsAppPage(e.Source)) return;
        Request? request;
        try
        {
            var payload = e.WebMessageAsJson;
            if (payload.Length > 16_384) return;
            request = JsonSerializer.Deserialize<Request>(payload, Json);
        }
        catch (JsonException) { return; }
        if (request is null) return;
        var id = request.Id;
        try
        {
            var result = await ExecuteAsync(request, _session.Token);
            Post(new { id, result });
        }
        catch (OperationCanceledException) { Post(new { id, error = "请求已取消，请刷新后重试。" }); }
        catch (ArgumentException) { Post(new { id, error = "请求参数无效或不是哔哩哔哩站内链接。" }); }
        catch (HttpRequestException) { Post(new { id, error = "暂时无法连接哔哩哔哩，请检查网络后重试。" }); }
        catch (ApiError error) { Post(new { id, error = error.Message }); }
        catch (Exception) { Post(new { id, error = "请求失败，请稍后重试。" }); }
    }

    private async Task<object> ExecuteAsync(Request request, CancellationToken ct)
    {
        var p = request.Params;
        switch (request.Method)
        {
            case "windowState":
                return _window.WindowState == FormWindowState.Maximized;
            case "minimize" or "toggleMaximize" or "close":
                _window.RequestWindowCommand(request.Method);
                return true;
            case "theme":
                _window.SetTheme(p?.Dark == true);
                return true;
            case "open" when BrowserPolicy.IsOfficial(p?.Url):
                await _window.OpenSiteAsync(p!.Url!);
                return true;
            case "external" when BrowserPolicy.IsOfficial(p?.Url):
                BrowserPolicy.OpenExternal(p!.Url!);
                return true;
            case "startLogin" or "pollLogin" or "cancelLogin" when p?.Attempt is Guid attempt:
                return await SignInAsync(request.Method, attempt, ct);
            case "logout":
                CancelLogin();
                await _app.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.Cookies);
                if (!_disposed) Notify("authChanged");
                return true;
            case "profile" or "videos" or "following" or "folders" or "later":
                return await QueryAsync(request.Method, p, ct);
            default:
                throw new ArgumentException();
        }
    }

    private void CancelLogin()
    {
        var old = _login;
        _login = null;
        old?.Dispose();
    }

    private async Task<object> SignInAsync(string method, Guid id, CancellationToken ct)
    {
        if (method == "cancelLogin")
        {
            if (_login?.Id == id) CancelLogin();
            return true;
        }
        if (method == "startLogin")
        {
            CancelLogin();
            _login = new LoginAttempt(id, _app.Settings.UserAgent, ct);
        }
        var attempt = _login;
        if (attempt == null || attempt.Id != id) throw new OperationCanceledException();
        try
        {
            if (method == "startLogin") return await attempt.GenerateImageAsync();
            var state = await attempt.PollAsync(_app.CookieManager);
            if (attempt != _login) throw new OperationCanceledException();
            if (state == "confirmed") Notify("authChanged");
            else if (state == "expired") CancelLogin();
            return state;
        }
        catch (InvalidOperationException)
        {
            if (attempt == _login) CancelLogin();
            throw new ApiError("暂时无法完成扫码登录，请刷新二维码后重试。");
        }
    }

    private async Task<object> QueryAsync(string method, Parameters? p, CancellationToken ct)
    {
        var cookies = await _app.CookieManager.GetCookiesAsync(BrowserPolicy.Api);
        ct.ThrowIfCancellationRequested();
        using var http = new HttpClient(_transport, disposeHandler: false)
        {
            BaseAddress = new Uri(BrowserPolicy.Api),
            Timeout = TimeSpan.FromSeconds(15)
        };
        http.DefaultRequestHeaders.Referrer = new Uri("https://www.bilibili.com/");
        http.DefaultRequestHeaders.UserAgent.ParseAdd(_app.Settings.UserAgent);
        http.DefaultRequestHeaders.AcceptLanguage.ParseAdd("zh-CN,zh;q=0.9");
        if (cookies.Count > 0)
            http.DefaultRequestHeaders.Add("Cookie", string.Join("; ", cookies.Select(c => $"{c.Name}={c.Value}")));

        var api = new BiliApi(http);
        try
        {
            if (method == "later")
            {
                if (p?.Add is not bool add || p.Bvid is not { Length: 12 } bv ||
                    !bv.StartsWith("BV", StringComparison.Ordinal) || !bv.All(char.IsAsciiLetterOrDigit))
                    throw new ArgumentException();
                var csrf = cookies.FirstOrDefault(c => c.Name == "bili_jct")?.Value;
                if (string.IsNullOrEmpty(csrf) || !cookies.Any(c => c.Name == "SESSDATA" && c.Value.Length > 0))
                    throw new ApiError("登录后才能使用稍后再看。");
                await api.SetLaterAsync(bv, add, csrf, ct);
                return true;
            }
            object result = method switch
            {
                "profile" => await api.GetProfileAsync(ct),
                "videos" when p?.Source is not null =>
                    await api.GetVideosAsync(p.Source, p.Cursor, p.Query, p.Id, ct),
                "following" when p?.Mid > 0 => await api.GetFollowingAsync(p.Mid, p.Cursor, ct),
                "folders" when p?.Mid > 0 => await api.GetFoldersAsync(p.Mid, ct),
                _ => throw new ArgumentException()
            };
            ct.ThrowIfCancellationRequested();
            return result;
        }
        catch (InvalidOperationException ex) { throw new ApiError(ex.Message); }
    }

    private sealed class ApiError(string message) : Exception(message);

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        CancelLogin();
        _app.WebMessageReceived -= OnRequest;
        _session.Cancel();
        _session.Dispose();
        _transport.Dispose();
    }
}
