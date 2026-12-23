using System.Net;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using NewBilibili.Core.Api;

namespace NewBilibili;

/// <summary>Typed Bilibili API methods exposed only to the packaged UI.</summary>
internal sealed partial class ClientBridge : IDisposable
{
    private LoginAttempt? _login;
    private void CancelLogin()
    {
        var old = _login;
        _login = null;
        old?.Dispose();
    }

    private readonly AppWindow _window;
    private readonly CoreWebView2 _app;
    private const bool MobileStreams = false;
    private string UserAgent => _app.Settings.UserAgent;
    private Task<List<CoreWebView2Cookie>> ReadCookiesAsync(string origin) => _app.CookieManager.GetCookiesAsync(origin);
    private static Task<string> PublishAsync(string path, bool video, CancellationToken ct) => Task.FromResult(path);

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

    public void SendRoute(WindowRoute route) => Post(new { @event = "route", route });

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
        catch (InvalidDataException) { Post(new { id, error = "未获取到有效的媒体文件。" }); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        { Post(new { id, error = "保存失败，请检查磁盘空间和目录权限。" }); }
        catch (ArgumentException) { Post(new { id, error = "请求参数无效。" }); }
        catch (HttpRequestException) { Post(new { id, error = "暂时无法连接哔哩哔哩，请检查网络后重试。" }); }
        catch (ApiError error) { Post(new { id, error = error.Message }); }
        catch (Exception) { Post(new { id, error = "请求失败，请稍后重试。" }); }
    }

    private async Task<object> ExecuteAsync(Request request, CancellationToken ct)
    {
        var p = request.Params;
        switch (request.Method)
        {
            case "cancelDownload" when p?.Cid > 0:
                if (_downloads.TryGetValue(p.Cid, out var download)) download.Cancel();
                return true;
            case "openFolder" when p?.Source is "video" or "image":
                var folder = MediaFolder(p.Source == "video");
                Directory.CreateDirectory(folder);
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(folder) { UseShellExecute = true });
                return true;
            case "saveImage" when p?.Query != null:
                using (var client = MediaClient())
                    return await new MediaFiles(client).SaveImageAsync(p.Query, MediaFolder(false), ct);
            case "desktopState":
                return _window.DesktopState();
            case "startup" or "closeAction" or "resolveClose" or "shortcut" or "pinTaskbar":
                return await _window.DesktopCommandAsync(request.Method, p?.Source, p?.Add);
            case "windowState":
                return _window.WindowState == FormWindowState.Maximized;
            case "routeReady":
                _window.RoutesReady();
                return true;
            case "openMain" when p == null || p.Page.ValueKind == JsonValueKind.Undefined:
                _window.OpenWindow(false, null);
                return true;
            case "openMain" or "openPlayer" when p?.Page.ValueKind == JsonValueKind.String:
                bool player = request.Method == "openPlayer";
                _window.OpenWindow(player, WindowRoute.Create(p.Page.GetString()!, p.Query, player));
                return true;
            case "closePlayer":
                _window.ClosePlayer();
                return true;
            case "minimize" or "toggleMaximize" or "close":
                _window.RequestWindowCommand(request.Method);
                return true;
            case "theme":
                _window.SetTheme(p?.Dark == true);
                return true;
            case "compact":
                return _window.SetCompact(p?.Add == true);
            case "startLogin" or "pollLogin" or "cancelLogin" when p?.Attempt is Guid attempt:
                return await SignInAsync(request.Method, attempt, ct);
            case "logout":
                CancelLogin();
                await _app.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.Cookies);
                _window.AuthenticationChanged();
                return true;
            case "downloadVideo" or "profile" or "videos" or "following" or "folders" or "later" or "explore" or "follow" or "liveSend"
                or "details" or "streams" or "actions" or "related" or "comments" or "replies" or "commentDetail" or "like" or "coin"
                or "favoriteFolders" or "favorite" or "comment" or "commentLike" or "submitReport" or "reportReasons" or "report" or "danmaku" or "deleteComment" or "blockUser" or "danmakuLike" or "sendDanmaku":
                return await QueryAsync(request.Method, p, ct);
            default:
                throw new ArgumentException();
        }
    }

    private static string MediaFolder(bool video)
    {
        var path = Environment.GetFolderPath(video ? Environment.SpecialFolder.MyVideos : Environment.SpecialFolder.MyPictures,
            Environment.SpecialFolderOption.Create);
        if (string.IsNullOrEmpty(path)) throw new IOException();
        return Path.Combine(path, "NewBilibili");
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
            var state = await attempt.PollAsync(c =>
            {
                var manager = _app.CookieManager;
                var cookie = manager.CreateCookie(c.Name, c.Value, ".bilibili.com", "/");
                cookie.IsSecure = true;
                cookie.IsHttpOnly = c.HttpOnly || c.Name == "SESSDATA";
                if (c.Expires != DateTime.MinValue) cookie.Expires = c.Expires.ToUniversalTime();
                manager.AddOrUpdateCookie(cookie);
            });
            if (attempt != _login) throw new OperationCanceledException();
            if (state == "confirmed") _window.AuthenticationChanged();
            else if (state == "expired") CancelLogin();
            return state;
        }
        catch (InvalidOperationException)
        {
            if (attempt == _login) CancelLogin();
            throw new ApiError("暂时无法完成扫码登录，请刷新二维码后重试。");
        }
    }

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
