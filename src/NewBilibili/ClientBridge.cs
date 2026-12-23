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
        string? Source, string? Cursor, string? Query, long Id, long Mid, bool Dark,
        string? Bvid, bool? Add, Guid? Attempt, long Aid, long Cid, long EpId, int Quality, bool Mp4,
        int Segment, int Mode, int Color, string? Text, int Progress, JsonElement Page, int Count,
        string? Root, string? Parent, string? CommentId, int? Reason, int Version)
    {
        public int PageNumber => Page.ValueKind == JsonValueKind.Number && Page.TryGetInt32(out var number)
            ? number : throw new ArgumentException();
    }

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly AppWindow _window;
    private readonly CoreWebView2 _app;
    private readonly Dictionary<long, CancellationTokenSource> _downloads = new();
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

    private HttpClient MediaClient()
    {
        var client = new HttpClient(_transport, false);
        client.DefaultRequestHeaders.Referrer = new Uri("https://www.bilibili.com/");
        client.DefaultRequestHeaders.UserAgent.ParseAdd(_app.Settings.UserAgent);
        return client;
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

    private async Task<object> QueryAsync(string method, Parameters? p, CancellationToken ct)
    {
        var origin = method switch
        {
            "explore" => ExploreApi.HostFor(p?.Source),
            "liveSend" => ExploreApi.HostFor("liveSend"),
            _ => BrowserPolicy.Api
        };
        var cookies = await _app.CookieManager.GetCookiesAsync(origin);
        ct.ThrowIfCancellationRequested();
        using var http = new HttpClient(_transport, disposeHandler: false)
        {
            BaseAddress = new Uri(origin),
            Timeout = TimeSpan.FromSeconds(15)
        };
        http.DefaultRequestHeaders.Referrer = new Uri("https://www.bilibili.com/");
        http.DefaultRequestHeaders.UserAgent.ParseAdd(_app.Settings.UserAgent);
        http.DefaultRequestHeaders.AcceptLanguage.ParseAdd("zh-CN,zh;q=0.9");
        if (cookies.Count > 0)
            http.DefaultRequestHeaders.Add("Cookie", string.Join("; ", cookies.Select(c => $"{c.Name}={c.Value}")));

        var api = new BiliApi(http);
        var player = new PlaybackApi(http);
        string Csrf()
        {
            var csrf = cookies.FirstOrDefault(c => c.Name == "bili_jct")?.Value;
            if (string.IsNullOrWhiteSpace(csrf) || !cookies.Any(c => c.Name == "SESSDATA" && c.Value.Length > 0))
                throw new ApiError("请先登录哔哩哔哩。");
            return csrf;
        }
        try
        {
            if (method == "later")
            {
                if (p?.Add is not bool add || p.Bvid is not { Length: 12 } bv ||
                    !bv.StartsWith("BV", StringComparison.Ordinal) || !bv.All(char.IsAsciiLetterOrDigit))
                    throw new ArgumentException();
                await api.SetLaterAsync(bv, add, Csrf(), ct);
                return true;
            }
            if (method == "blockUser" && p?.Add is bool block && p.Mid > 0)
            {
                await new ExploreApi(http).BlockAsync(p.Mid, block, Csrf(), ct);
                return true;
            }
            if (method == "follow" && p?.Add is bool follow && p.Id > 0)
            {
                await new ExploreApi(http).FollowAsync(p.Id, follow, Csrf(), ct);
                return true;
            }
            if (method == "downloadVideo" && p?.Cid > 0)
            {
                using var job = CancellationTokenSource.CreateLinkedTokenSource(ct);
                if (!_downloads.TryAdd(p.Cid, job)) throw new ApiError("当前视频已在下载");
                try
                {
                    var streams = await player.GetStreamsAsync(p.Bvid, p.Cid, p.EpId, p.Quality, true, job.Token);
                    using var client = MediaClient();
                    var progress = new Progress<int>(percent => Post(new { @event = "download", p.Cid, percent }));
                    var path = await new MediaFiles(client).SaveVideoAsync(streams, p.Text ?? p.Cid.ToString(),
                        MediaFolder(true), progress, job.Token);
                    return new { path, streams.Label };
                }
                finally { _downloads.Remove(p.Cid); }
            }
            object result = method switch
            {
                "liveSend" when p?.Text != null => await new ExploreApi(http).LiveSendAsync(p.Id, p.Text, Csrf(), ct),
                "explore" when p?.Source != null =>
                    await new ExploreApi(http).GetAsync(p.Source, p.Id, p.Cursor, p.Query, ct),
                "details" when p != null => await player.GetDetailsAsync(p.Bvid, p.EpId, ct),
                "streams" when p?.Cid > 0 => await player.GetStreamsAsync(p.Bvid, p.Cid, p.EpId, p.Quality, p.Mp4, ct),
                "related" when p?.Bvid != null => await player.GetRelatedAsync(p.Bvid, ct),
                "comments" when p?.Aid > 0 => await player.GetCommentsAsync(p.Aid, p.PageNumber, ct),
                "replies" when p?.Aid > 0 && p.Root != null => await player.GetRepliesAsync(p.Aid, p.Root, p.PageNumber, ct),
                "commentDetail" when p?.Aid > 0 && p.Root != null && p.CommentId != null =>
                    await player.GetCommentDetailAsync(p.Aid, p.Root, p.CommentId, ct),
                "actions" when p?.Aid > 0 => await player.GetActionsAsync(p.Aid, ct),
                "like" when p?.Add is bool like => await player.SetLikeAsync(p.Aid, like, Csrf(), ct),
                "favoriteFolders" when p?.Mid > 0 => await player.GetFavoriteFoldersAsync(p.Mid, p.Aid, ct),
                "favorite" when p?.Add is bool save => await player.SetFavoriteAsync(p.Aid, p.Id, save, Csrf(), ct),
                "coin" when p?.Aid > 0 => await player.AddCoinAsync(p.Aid, p.Count, Csrf(), ct),
                "reportReasons" when p?.Source != null => await player.ReportReasonsAsync(p.Source, ct),
                "submitReport" when p?.Source != null && p.Reason is int reason =>
                    await player.SubmitReportAsync(p.Source, p.Aid, p.Cid, p.Mid, p.CommentId, reason, p.Version, p.Text, Csrf(), ct),
                "deleteComment" when p?.Aid > 0 && p.CommentId != null =>
                    await player.DeleteCommentAsync(p.Aid, p.CommentId, Csrf(), ct),
                "commentLike" when p?.Aid > 0 && p.Add is bool commentLike && p.CommentId != null =>
                    await player.SetCommentLikeAsync(p.Aid, p.CommentId, commentLike, Csrf(), ct),
                "comment" when p?.Text != null => await player.AddCommentAsync(p.Aid, p.Text, p.Root, p.Parent, Csrf(), ct),
                "report" when p?.Aid > 0 => await player.ReportAsync(p.Aid, p.Cid, p.Progress, Csrf(), ct),
                "danmakuLike" when p?.Cid > 0 && p.Add is bool dmLike && p.CommentId != null =>
                    await player.SetDanmakuLikeAsync(p.Cid, p.CommentId, dmLike, Csrf(), ct),
                "danmaku" when p?.Cid > 0 => await new DanmakuApi(http).GetAsync(p.Cid, p.Segment, ct),
                "sendDanmaku" when p?.Text != null => await new DanmakuApi(http).SendAsync(
                    p.Aid, p.Cid, p.Progress, p.Mode, p.Color, p.Text, Csrf(), ct),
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
