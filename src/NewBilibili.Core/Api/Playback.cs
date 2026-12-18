using System.Globalization;
using System.Net;
using System.Text.Json;

namespace NewBilibili.Core.Api;

public sealed record PlaybackPart(long Cid, int Part, string Title, int Duration, long EpId, string Bvid, long Aid);
public sealed record PlaybackDetails(Video Video, long Aid, string Description, long Likes, long Favorites,
    long Replies, PlaybackPart[] Parts, long EpId);
public sealed record VideoComment(long Mid, string Name, string Avatar, string Text, long Likes, long Time, string Id);
public sealed record VideoActions(bool Liked, bool Favorited);
public sealed record FavoriteFolder(long Id, string Title, int Count, bool Selected);

/// <summary>Only fixed API routes receive account cookies. Media requests belong to the player.</summary>
public sealed partial class PlaybackApi(HttpClient http)
{
    public async Task<PlaybackDetails> GetDetailsAsync(string? bvid, long epId, CancellationToken ct)
    {
        if (epId > 0) return await EpisodeAsync(epId, ct);
        if (!VideoParser.IsBvid(bvid)) throw new InvalidOperationException("视频编号无效");
        var data = await ReadAsync($"x/web-interface/view?bvid={bvid}", ct).ConfigureAwait(false);

        // A BV search result can represent an episode. Use only the numeric ID, never follow a supplied URL.
        const string prefix = "/bangumi/play/ep";
        if (Uri.TryCreate(data.Text("redirect_url"), UriKind.Absolute, out var target) &&
            target.Host == "www.bilibili.com" && target.AbsolutePath.StartsWith(prefix, StringComparison.Ordinal)
            && long.TryParse(target.AbsolutePath[prefix.Length..].TrimEnd('/'), NumberStyles.None,
                CultureInfo.InvariantCulture, out var ep) && ep > 0)
            return await EpisodeAsync(ep, ct);

        var video = VideoParser.Archive(data);
        var aid = data.Number("aid") ?? 0;
        if (aid <= 0 || video.Bvid != bvid || video.Title.Length == 0)
            throw BiliJson.InvalidResponse();
        var parts = Rows(data, "pages").Where(row => row.Number("cid") > 0)
            .Select((row, i) =>
            {
                var n = row.Integer("page") is > 0 and var page ? page : i + 1;
                var title = row.Text("part");
                return new PlaybackPart(row.Number("cid")!.Value, n, title.Length > 0 ? title : $"P{n}",
                    row.Seconds(), 0, video.Bvid, aid);
            }).ToArray();
        if (parts.Length == 0)
        {
            if (data.Number("cid") is not > 0) throw BiliJson.InvalidResponse();
            parts = [new PlaybackPart(data.Number("cid")!.Value, 1, video.Title, video.Duration, 0, video.Bvid, aid)];
        }
        var stat = data.Field("stat");
        return new PlaybackDetails(video, aid, data.Text("desc"), stat.Count("like") ?? 0,
            stat.Count("favorite") ?? 0, stat.Count("reply") ?? 0, parts, 0);
    }

    private async Task<PlaybackDetails> EpisodeAsync(long epId, CancellationToken ct)
    {
        var data = await ReadAsync($"pgc/view/web/season?ep_id={epId}", ct).ConfigureAwait(false);
        var episodes = Rows(data, "episodes");
        if (!episodes.Any(ep => ep.Number("id") == epId))
            episodes = Rows(data, "section").Select(s => Rows(s, "episodes"))
                .FirstOrDefault(list => list.Any(ep => ep.Number("id") == epId)) ?? [];
        var parts = episodes.Where(row => row.Number("id") > 0 && row.Number("cid") > 0 && row.Number("aid") > 0)
            .Select((row, i) =>
            {
                var title = $"{row.Text("title")} {row.Text("long_title")}".Trim();
                var duration = Math.Max(0, row.Integer("duration") ?? 0);
                var bv = row.Text("bvid");
                return new PlaybackPart(row.Number("cid")!.Value, i + 1, title.Length == 0 ? $"第 {i + 1} 集" : title,
                    (int)Math.Ceiling(duration / 1000.0), row.Number("id")!.Value, VideoParser.IsBvid(bv) ? bv : "",
                    row.Number("aid")!.Value);
            }).ToArray();
        var current = parts.FirstOrDefault(p => p.EpId == epId)
            ?? throw new InvalidOperationException("该剧集暂无可用的播放信息");
        var episode = episodes.First(ep => ep.Number("id") == epId);
        var stat = data.Field("stat");
        var owner = data.Field("up_info");
        var title = $"{data.Text("title")} · {current.Title}";
        var video = new Video(current.Bvid, title,
            episode.Image("cover") is { Length: > 0 } cover ? cover : data.Image("cover"),
            owner.Number("mid") ?? 0, owner.Text("uname") is { Length: > 0 } name ? name : "哔哩哔哩番剧",
            current.Duration, stat.Count("views"), stat.Count("danmakus"), episode.Number("pub_time"),
            Avatar: owner.Image("avatar"));
        return new PlaybackDetails(video, current.Aid, data.Text("evaluate"), stat.Count("likes") ?? 0,
            stat.Count("favorites") ?? 0, stat.Count("reply") ?? 0, parts, epId);
    }

    public async Task<Video[]> GetRelatedAsync(string bvid, CancellationToken ct)
    {
        if (!VideoParser.IsBvid(bvid)) throw new InvalidOperationException("视频编号无效");
        var data = await ReadAsync($"x/web-interface/archive/related?bvid={bvid}", ct).ConfigureAwait(false);
        if (data.ValueKind == JsonValueKind.Null) return [];
        if (data.ValueKind != JsonValueKind.Array) throw BiliJson.InvalidResponse();
        return VideoParser.Parse(data.EnumerateArray().ToArray(), VideoParser.Archive)
            .Where(video => video.Bvid != bvid && video.Title is not ("视频已失效" or "已失效视频" or "视频已删除")).ToArray();
    }

    public async Task<Page<VideoComment>> GetCommentsAsync(long aid, int page, CancellationToken ct)
    {
        if (page is < 1 or > 10000) throw new InvalidOperationException("页码无效");
        var data = await ReadAsync($"x/v2/reply?type=1&oid={Id(aid)}&sort=2&pn={page}&ps=20", ct).ConfigureAwait(false);
        var info = data.Field("page");
        var rows = data.Rows("replies");
        var items = rows.Select(row =>
        {
            var member = row.Field("member");
            return new VideoComment(row.Number("mid") ?? member.Number("mid") ?? 0, member.Text("uname"),
                member.Image("avatar"), row.Field("content").Text("message"), row.Count("like") ?? 0,
                row.Number("ctime") ?? 0, row.Text("rpid_str") is { Length: > 0 } id ? id : row.Text("rpid"));
        }).Where(c => c.Text.Length > 0 && c.Id.Length > 0).ToArray();
        var size = Math.Max(1, info.Integer("size") ?? 20);
        var more = page < 10000 && rows.Length == size && (long)page * size < info.Number("count");
        return new Page<VideoComment>(items, more ? Id(page + 1) : null);
    }

    public async Task<VideoActions> GetActionsAsync(long aid, CancellationToken ct)
    {
        var data = await ReadAsync($"x/web-interface/archive/relation?aid={Id(aid)}", ct);
        return new VideoActions(data.Flag("like"), data.Flag("favorite"));
    }

    public async Task<FavoriteFolder[]> GetFavoriteFoldersAsync(long mid, long aid, CancellationToken ct)
    {
        var data = await ReadAsync($"x/v3/fav/folder/created/list-all?type=2&rid={Id(aid)}&up_mid={Id(mid)}", ct);
        return data.Rows("list").Where(row => (row.Number("mid") ?? mid) == mid)
            .Select(row => new FavoriteFolder(row.Number("id") ?? 0, row.Text("title"),
                row.Integer("media_count") ?? 0, row.Flag("fav_state")))
            .Where(folder => folder.Id > 0).ToArray();
    }

    public Task<bool> SetLikeAsync(long aid, bool add, string csrf, CancellationToken ct) =>
        WriteAsync("x/web-interface/archive/like", new() { ["aid"] = Id(aid), ["like"] = add ? "1" : "2" }, csrf, ct);

    public Task<bool> SetFavoriteAsync(long aid, long folderId, bool add, string csrf, CancellationToken ct) =>
        WriteAsync("x/v3/fav/resource/deal", new()
        {
            ["rid"] = Id(aid), ["type"] = "2", ["add_media_ids"] = add ? Id(folderId) : "",
            ["del_media_ids"] = add ? "" : Id(folderId)
        }, csrf, ct);

    public Task<bool> AddCoinAsync(long aid, int count, string csrf, CancellationToken ct)
    {
        if (count is not (1 or 2)) throw new InvalidOperationException("每次可投 1 或 2 枚硬币");
        return WriteAsync("x/web-interface/coin/add", new()
        {
            ["aid"] = Id(aid), ["multiply"] = Id(count), ["select_like"] = "0"
        }, csrf, ct);
    }

    public Task<bool> AddCommentAsync(long aid, string text, string csrf, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(text) || text.Length > 1000)
            throw new InvalidOperationException("评论长度应为 1 至 1000 个字符");
        return WriteAsync("x/v2/reply/add", new()
        {
            ["type"] = "1", ["oid"] = Id(aid), ["message"] = text.Trim(), ["plat"] = "1"
        }, csrf, ct);
    }

    public Task<bool> ReportAsync(long aid, long cid, int progress, string csrf, CancellationToken ct)
    {
        if (progress < -1) throw new InvalidOperationException("播放时间无效");
        return WriteAsync("x/v2/history/report", new()
        {
            ["aid"] = Id(aid), ["cid"] = Id(cid), ["progress"] = progress.ToString(CultureInfo.InvariantCulture)
        }, csrf, ct);
    }

    private static string Id(long value) => value > 0
        ? value.ToString(CultureInfo.InvariantCulture) : throw new InvalidOperationException("编号无效");

    private static JsonElement[] Rows(JsonElement data, string key) =>
        data.Field(key).ValueKind == JsonValueKind.Array ? data.Rows(key) : [];

    private async Task<bool> WriteAsync(string route, Dictionary<string, string> values, string csrf, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(csrf)) throw new InvalidOperationException("请先登录哔哩哔哩");
        values.Add("csrf", csrf);
        using var form = new FormUrlEncodedContent(values);
        await ReadAsync(route, ct, form);
        return true;
    }

    private async Task<JsonElement> ReadAsync(string route, CancellationToken ct, FormUrlEncodedContent? form = null)
    {
        const string limited = "哔哩哔哩暂时限制了请求，请稍后重试";
        const string uncertain = "操作结果未确认，请刷新查看，避免重复提交";
        var failure = form == null ? "暂时无法获取视频数据，请稍后重试" : uncertain;
        try
        {
            var url = "https://api.bilibili.com/" + route;
            // Keep JSON decoding and track construction off the desktop message loop during playback.
            using var response = await (form == null ? http.GetAsync(url, ct) : http.PostAsync(url, form, ct))
                .ConfigureAwait(false);
            if (response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.PreconditionFailed or HttpStatusCode.TooManyRequests)
                throw new InvalidOperationException(limited);
            response.EnsureSuccessStatusCode();
            using var json = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct));
            var root = json.RootElement;
            switch (root.Integer("code"))
            {
                case 0:
                    if (form != null) return default;
                    var data = root.Field(route.StartsWith("pgc/", StringComparison.Ordinal) ? "result" : "data");
                    if (data.ValueKind == JsonValueKind.Undefined) throw BiliJson.InvalidResponse();
                    return data.Clone();
                case -101 or -111: throw new InvalidOperationException("请先登录哔哩哔哩，如已登录请重新登录");
                case -352 or -412 or -509 or -799: throw new InvalidOperationException(limited);
                case -403 or -10403 or -10404 or 12045: throw new InvalidOperationException("当前账号或地区无权访问该内容");
                case -404: throw new InvalidOperationException("视频不存在或已下架");
                case 12002 or 12052: throw new InvalidOperationException("评论区已关闭");
                case 12015: throw new InvalidOperationException("发送评论需要验证码，暂时无法发送");
                case 12051: throw new InvalidOperationException("请勿重复发送评论");
                case null: throw new InvalidOperationException(failure);
                case int code: throw new InvalidOperationException($"哔哩哔哩未能完成请求（{code}）");
            }
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { throw new InvalidOperationException(failure); }
        catch (Exception e) when (e is HttpRequestException or JsonException) { throw new InvalidOperationException(failure); }
    }
}
