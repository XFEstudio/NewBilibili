using System.Globalization;
using System.Net;
using System.Text.Json;

namespace NewBilibili.Core.Api;

/// <summary>
/// The host supplies a per-session HttpClient with cookies scoped
/// to api.bilibili.com and automatic redirects disabled. All routes are fixed here.
/// </summary>
public sealed class BiliApi(HttpClient http)
{
    public async Task<Profile> GetProfileAsync(CancellationToken ct)
    {
        var data = await GetDataAsync("web-interface/nav", ct, allowGuest: true);
        if (!data.Flag("isLogin")) return new Profile(false);
        var mid = data.Number("mid") ?? throw BiliJson.InvalidResponse();
        return new Profile(true, mid, data.Text("uname"), data.Image("face"),
            data.Field("level_info").Integer("current_level") ?? 0);
    }

    public async Task<Page<Creator>> GetFollowingAsync(long mid, string? cursor, CancellationToken ct)
    {
        if (mid <= 0) throw new InvalidOperationException("登录后才能查看关注列表");
        var page = PageNumber(cursor);
        const int perPage = 50;
        var data = await GetDataAsync($"relation/followings?vmid={mid}&pn={page}&ps={perPage}", ct);
        var rows = data.Rows("list");
        var items = rows.Select(row => new Creator(row.Number("mid") ?? 0, row.Text("uname"), row.Image("face")))
            .Where(c => c.Mid > 0 && c.Name.Length > 0).ToArray();
        var more = rows.Length > 0 && (data.Integer("total") is int total
            ? page * perPage < total : rows.Length == perPage);
        return new Page<Creator>(items, Next(page, more));
    }

    public async Task<IReadOnlyList<Folder>> GetFoldersAsync(long mid, CancellationToken ct)
    {
        if (mid <= 0) throw new InvalidOperationException("登录后才能查看收藏夹");
        var data = await GetDataAsync($"v3/fav/folder/created/list-all?up_mid={mid}", ct);
        return data.Rows("list")
            .Select(row => new Folder(row.Number("id") ?? 0, row.Text("title"), row.Integer("media_count") ?? 0))
            .Where(folder => folder.Id > 0).ToArray();
    }

    /// <summary>Change exactly one watch-later item when requested. Never replay a failed POST.</summary>
    public async Task SetLaterAsync(string bvid, bool add, string csrf, CancellationToken ct)
    {
        if (!VideoParser.IsBvid(bvid)) throw new InvalidOperationException("视频编号无效");
        if (string.IsNullOrWhiteSpace(csrf)) throw new InvalidOperationException("请先登录哔哩哔哩");
        var fields = new Dictionary<string, string> { ["csrf"] = csrf };
        if (add)
        {
            fields["bvid"] = bvid;
        }
        else
        {
            // The delete endpoint takes aid. Resolve it against this account's current list.
            var data = await GetDataAsync("v2/history/toview", ct);
            var row = data.Rows("list").FirstOrDefault(item => item.Text("bvid") == bvid);
            var aid = row.Number("aid");
            if (aid is null or <= 0) throw new InvalidOperationException("稍后再看中找不到该视频，请刷新列表");
            fields["aid"] = aid.Value.ToString(CultureInfo.InvariantCulture);
        }
        using var form = new FormUrlEncodedContent(fields);
        await SendAsync(add ? "v2/history/toview/add" : "v2/history/toview/del", ct, form: form);
    }

    public async Task<Page<Video>> GetVideosAsync(string source, string? cursor, string? query, long id,
        CancellationToken ct)
    {
        var page = source is "following" or "history" ? 1 : PageNumber(cursor);
        switch (source)
        {
            case "following":
            {
                // Offsets are decimal strings which may exceed JavaScript's safe integer range.
                var offset = string.IsNullOrEmpty(cursor) ? "" : "&offset=" + CursorDigits(cursor);
                var data = await GetDataAsync("polymer/web-dynamic/v1/feed/all?type=video" + offset, ct);
                var next = data.Text("offset");
                var more = data.Flag("has_more") && next.Length > 0 && next != "0" && next != cursor;
                return new(VideoParser.Parse(data.Rows("items"), VideoParser.Following), more ? next : null);
            }
            case "discover":
            {
                var data = await GetDataAsync($"web-interface/index/top/feed/rcmd?ps=30&fresh_idx={page}&fresh_idx_1h={page}", ct);
                var rows = data.Rows("item");
                return new(VideoParser.Parse(rows, VideoParser.Discovery), Next(page, rows.Length > 0));
            }
            case "popular":
            {
                var data = await GetDataAsync($"web-interface/popular?ps=20&pn={page}", ct);
                var rows = data.Rows("list");
                return new(VideoParser.Parse(rows, VideoParser.Archive), Next(page, rows.Length > 0 && !data.Flag("no_more")));
            }
            case "rank":
            {
                var data = await GetDataAsync("web-interface/ranking?rid=0&day=3&type=1&arc_type=0", ct);
                return new(VideoParser.Parse(data.Rows("list"), VideoParser.SearchOrRanking));
            }
            case "search":
            {
                query = query?.Trim();
                if (string.IsNullOrEmpty(query)) throw new InvalidOperationException("请输入搜索关键词");
                if (query.Length > 256) throw new InvalidOperationException("搜索关键词不能超过 256 个字符");
                var keyword = Uri.EscapeDataString(query);
                var data = await GetDataAsync($"web-interface/search/type?search_type=video&keyword={keyword}&page={page}", ct);
                return new(VideoParser.Parse(data.Rows("result"), VideoParser.SearchOrRanking),
                    Next(page, page < data.Integer("numPages")));
            }
            case "history":
            {
                var suffix = "";
                if (!string.IsNullOrEmpty(cursor))
                {
                    var parts = cursor.Split(':');
                    if (parts.Length != 3 || parts[0] is not ("archive" or "pgc")) throw InvalidCursor();
                    suffix = $"&business={parts[0]}&max={CursorDigits(parts[1])}&view_at={CursorDigits(parts[2])}";
                }
                var data = await GetDataAsync("web-interface/history/cursor?type=archive&ps=30" + suffix, ct);
                var rows = data.Rows("list");
                var marker = data.Field("cursor");
                // A page of video history can end with an episode even when we show only BV uploads.
                var business = marker.Text("business") == "pgc" ? "pgc" : "archive";
                var next = $"{business}:{marker.Text("max")}:{marker.Text("view_at")}";
                var more = rows.Length > 0 && marker.Number("max") > 0 && marker.Number("view_at") > 0 && next != cursor;
                return new(VideoParser.Parse(rows, VideoParser.History), more ? next : null);
            }
            case "later":
            {
                var data = await GetDataAsync("v2/history/toview", ct);
                return new(VideoParser.Parse(data.Rows("list"), VideoParser.Archive));
            }
            case "favorites":
            {
                if (id <= 0) throw new InvalidOperationException("请先选择收藏夹");
                var data = await GetDataAsync($"v3/fav/resource/list?media_id={id}&platform=web&pn={page}&ps=20", ct);
                return new(VideoParser.Parse(data.Rows("medias"), VideoParser.Favorite), Next(page, data.Flag("has_more")));
            }
            default: throw new InvalidOperationException("未知的视频来源");
        }
    }

    private static int PageNumber(string? cursor)
    {
        if (string.IsNullOrEmpty(cursor)) return 1;
        return int.TryParse(cursor, NumberStyles.None, CultureInfo.InvariantCulture, out var n) && n is > 0 and <= 10000
            ? n : throw InvalidCursor();
    }

    private static string? Next(int page, bool more) =>
        more && page < 10000 ? (page + 1).ToString(CultureInfo.InvariantCulture) : null;

    private static string CursorDigits(string value) =>
        value.Length is > 0 and <= 32 && value.All(char.IsAsciiDigit) ? value : throw InvalidCursor();

    private static InvalidOperationException InvalidCursor() => new("分页信息无效，请刷新后重试");

    private Task<JsonElement> GetDataAsync(string route, CancellationToken ct, bool allowGuest = false) =>
        SendAsync(route, ct, allowGuest);

    private async Task<JsonElement> SendAsync(string route, CancellationToken ct, bool allowGuest = false,
        FormUrlEncodedContent? form = null)
    {
        const string limited = "哔哩哔哩暂时限制了请求，请稍后重试";
        const string unknown = "操作结果未确认，请刷新稍后再看列表";
        try
        {
            var url = "https://api.bilibili.com/x/" + route;
            using var response = form is null ? await http.GetAsync(url, ct) : await http.PostAsync(url, form, ct);
            if (response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.PreconditionFailed or HttpStatusCode.TooManyRequests)
                throw new InvalidOperationException(limited);
            response.EnsureSuccessStatusCode();

            using var doc = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct));
            var root = doc.RootElement;
            switch (root.Integer("code"))
            {
                case 0:
                    if (form != null) return default;
                    var data = root.Field("data");
                    if (data.ValueKind is not (JsonValueKind.Object or JsonValueKind.Null)) throw BiliJson.InvalidResponse();
                    return data.Clone();
                case -101 when allowGuest: return default;
                case -101: throw new InvalidOperationException("请先登录哔哩哔哩，如已登录请重新登录");
                case -111: throw new InvalidOperationException("登录信息已失效，请重新登录");
                case 90001: throw new InvalidOperationException("稍后再看列表已满");
                case -352 or -412 or -509 or -799: throw new InvalidOperationException(limited);
                case -403: throw new InvalidOperationException("当前账号无权查看该内容");
                case -404 or 11010 or 90003: throw new InvalidOperationException("内容不存在或已失效");
                case null: throw form is null ? BiliJson.InvalidResponse() : new InvalidOperationException(unknown);
                case int code: throw new InvalidOperationException($"哔哩哔哩暂时无法提供数据（{code}）");
            }
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new InvalidOperationException(form is null ? "连接哔哩哔哩超时，请稍后重试" : unknown);
        }
        catch (HttpRequestException)
        {
            throw new InvalidOperationException(form is null ? "无法连接哔哩哔哩，请检查网络后重试" : unknown);
        }
        catch (JsonException)
        {
            throw form is null ? BiliJson.InvalidResponse() : new InvalidOperationException(unknown);
        }
    }
}
