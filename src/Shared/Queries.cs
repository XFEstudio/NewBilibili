using System.Net;
using System.Text.Json;
using NewBilibili.Core.Api;

namespace NewBilibili;

// Both hosts use the same request validation and API dispatch. Only the native host can
// supply cookies, publish files, or interact with the OS.
internal sealed partial class ClientBridge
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

    private HttpClient MediaClient()
    {
        var client = new HttpClient(_transport, false);
        client.DefaultRequestHeaders.Referrer = new Uri("https://www.bilibili.com/");
        client.DefaultRequestHeaders.UserAgent.ParseAdd(UserAgent);
        return client;
    }

    private void CancelLogin()
    {
        var old = _login;
        _login = null;
        old?.Dispose();
    }

    private async Task<object> QueryAsync(string method, Parameters? p, CancellationToken ct)
    {
        var origin = method switch
        {
            "explore" => ExploreApi.HostFor(p?.Source),
            "liveSend" => ExploreApi.HostFor("liveSend"),
            _ => "https://api.bilibili.com/"
        };
        var cookies = await ReadCookiesAsync(origin);
        ct.ThrowIfCancellationRequested();
        using var http = new HttpClient(_transport, disposeHandler: false)
        {
            BaseAddress = new Uri(origin),
            Timeout = TimeSpan.FromSeconds(15)
        };
        http.DefaultRequestHeaders.Referrer = new Uri("https://www.bilibili.com/");
        http.DefaultRequestHeaders.UserAgent.ParseAdd(UserAgent);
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
                    return new { path = await PublishAsync(path, true, job.Token), streams.Label };
                }
                finally { _downloads.Remove(p.Cid); }
            }
            object result = method switch
            {
                "liveSend" when p?.Text != null => await new ExploreApi(http).LiveSendAsync(p.Id, p.Text, Csrf(), ct),
                "explore" when p?.Source != null =>
                    await new ExploreApi(http).GetAsync(p.Source, p.Id, p.Cursor, p.Query, ct),
                "details" when p != null => await player.GetDetailsAsync(p.Bvid, p.EpId, ct),
                "streams" when p?.Cid > 0 => await player.GetStreamsAsync(p.Bvid, p.Cid, p.EpId, p.Quality, p.Mp4, ct, MobileStreams),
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

}
