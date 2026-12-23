using System.Globalization;
using System.Net;
using System.Text.Json;

namespace NewBilibili.Core.Api;

/// <summary>All endpoints are fixed. The desktop host supplies a client scoped to HostFor(source).</summary>
public sealed partial class ExploreApi(HttpClient http)
{
    private const string Api = "https://api.bilibili.com/";
    private const string Live = "https://api.live.bilibili.com/";
    private const string Messages = "https://message.bilibili.com/";

    public static string HostFor(string? source) => source switch
    {
        "live" or "room" or "liveChat" or "liveSend" => Live,
        "system" => Messages,
        _ => Api
    };

    public async Task<object> GetAsync(string source, long id, string? cursor, string? query, CancellationToken ct)
    {
        try
        {
            return source switch
            {
                "live" when id > 0 => await RoomInfoAsync(id, ct),
                "live" => await LiveIndexAsync(ct),
                "room" when id > 0 => await RoomAsync(id, query, ct),
                "liveChat" when id > 0 => await LiveChatAsync(id, ct),
                "bangumi" => await CatalogAsync(query, PageNumber(cursor), ct),
                "season" when id > 0 => await SeasonAsync(id, ct),
                "space" when id > 0 => await CreatorAsync(id, ct),
                "recent" when id > 0 && query is { Length: > 0 and <= 256 } => await RecentAsync(id, query, ct),
                "uploads" when id > 0 => await UploadsAsync(id, PageNumber(cursor), query == "click" ? "click" : "pubdate", ct),
                "hot" => await TrendingAsync(ct),
                "posts" when id > 0 => await PostsAsync(id, cursor, ct),
                "collections" when id > 0 => await CollectionsAsync(id, PageNumber(cursor), ct),
                "series" or "collection" when id > 0 => await CollectionVideosAsync(id, query, source == "series", PageNumber(cursor), ct),
                "spacePosts" when id > 0 => await AllPostsAsync(cursor, ct, id),
                "allPosts" => await AllPostsAsync(cursor, ct),
                "upsearch" when query is { Length: > 0 and <= 256 } => await SearchAsync(query, PageNumber(cursor), ct),
                "reply" or "like" or "at" or "system" => await NotificationsAsync(source, cursor, ct),
                "account" => await AccountAsync(ct),
                _ => throw new ArgumentException()
            };
        }
        catch (JsonException) { throw BiliJson.InvalidResponse(); }
    }

    private static int PageNumber(string? cursor)
    {
        if (string.IsNullOrEmpty(cursor)) return 1;
        return int.TryParse(cursor, NumberStyles.None, CultureInfo.InvariantCulture, out var n) && n is > 0 and <= 10000
            ? n : throw new ArgumentException();
    }

    private static string? Next(int page, bool hasMore) =>
        hasMore && page < 10000 ? (page + 1).ToString(CultureInfo.InvariantCulture) : null;

    private static string Digits(string value) => value.Length is > 0 and <= 32 && value.All(char.IsAsciiDigit)
        ? value : throw new ArgumentException();

    private static JsonElement[] List(JsonElement parent, string key) => parent.Field(key).ValueKind == JsonValueKind.Array
        ? parent.Rows(key) : [];

    private static string First(JsonElement row, params string[] keys) =>
        keys.Select(key => row.Text(key)).FirstOrDefault(text => text.Length > 0) ?? "";

    private static void Check(JsonElement root)
    {
        switch (root.Integer("code"))
        {
            case 0: return;
            case -101 or -111: throw new InvalidOperationException("请登录哔哩哔哩后重试。");
            case -404: throw new InvalidOperationException("内容不存在或已失效。");
            case -403: throw new InvalidOperationException("当前账号无权查看该内容。");
            case -352 or -412 or -509 or -799: throw Limited();
            case null: throw BiliJson.InvalidResponse();
            case int code: throw new InvalidOperationException($"哔哩哔哩暂时无法提供数据（{code}）。");
        }
    }

    private static InvalidOperationException Limited() => new("哔哩哔哩暂时限制了请求，请稍后重试。");

    private async Task<JsonElement> ReadAsync(string url, CancellationToken ct)
    {
        using var response = await http.GetAsync(url, ct);
        if (response.StatusCode is HttpStatusCode.PreconditionFailed or HttpStatusCode.TooManyRequests) throw Limited();
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct));
        var root = doc.RootElement;
        Check(root);
        var data = root.Field("data");
        if (data.ValueKind == JsonValueKind.Undefined) data = root.Field("result");
        if (data.ValueKind == JsonValueKind.Undefined) throw BiliJson.InvalidResponse();
        return data.Clone();
    }

    public Task FollowAsync(long mid, bool add, string csrf, CancellationToken ct) =>
        RelationAsync(mid, add ? "1" : "2", csrf, ct);

    public Task BlockAsync(long mid, bool add, string csrf, CancellationToken ct) =>
        RelationAsync(mid, add ? "5" : "6", csrf, ct);

    private async Task RelationAsync(long mid, string action, string csrf, CancellationToken ct)
    {
        if (mid <= 0 || string.IsNullOrWhiteSpace(csrf)) throw new ArgumentException();
        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["fid"] = mid.ToString(CultureInfo.InvariantCulture), ["act"] = action,
            ["re_src"] = "11", ["csrf"] = csrf
        });
        // A timeout need not mean the mutation failed. Do not automatically replay this request.
        try
        {
            using var response = await http.PostAsync(Api + "x/relation/modify", form, ct);
            response.EnsureSuccessStatusCode();
            using var doc = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct));
            Check(doc.RootElement);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested &&
            ex is HttpRequestException or JsonException or OperationCanceledException)
        {
            throw new InvalidOperationException(action is "1" or "2" ? "关注状态未确认，请刷新空间后检查。" : "黑名单操作未确认，请先检查账号状态。");
        }
    }

    private async Task<object> CreatorAsync(long mid, CancellationToken ct)
    {
        var data = await ReadAsync(Api + $"x/web-interface/card?mid={mid}", ct);
        var card = data.Field("card");
        if (card.Number("mid") != mid) throw BiliJson.InvalidResponse();
        return new
        {
            Mid = mid, Name = card.Text("name"), Avatar = card.Image("face"), Bio = card.Text("sign"),
            Fans = data.Number("follower") ?? card.Number("fans") ?? 0, Likes = data.Number("like_num") ?? 0,
            Uploads = data.Number("archive_count") ?? 0, Following = data.Flag("following")
        };
    }

    private async Task<Page<Creator>> SearchAsync(string query, int page, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(query)) throw new ArgumentException();
        var data = await ReadAsync(Api + "x/web-interface/search/type?search_type=bili_user&keyword=" +
            Uri.EscapeDataString(query.Trim()) + $"&page={page}", ct);
        var creators = data.Rows("result")
            .Where(row => row.Text("type") == "bili_user" && !row.Flag("is_ad") && row.Number("mid") > 0)
            .Select(row => new Creator(row.Number("mid")!.Value,
                WebUtility.HtmlDecode(row.Text("uname").Replace("<em class=\"keyword\">", "")
                    .Replace("<em class='keyword'>", "").Replace("</em>", "")), row.Image("upic")))
            .DistinctBy(c => c.Mid).ToArray();
        return new Page<Creator>(creators, Next(page, page < data.Integer("numPages")));
    }

    // Search's exact creator card carries a small set of recent works even for guest sessions.
    private async Task<Page<Video>> RecentAsync(long mid, string name, CancellationToken ct)
    {
        var data = await ReadAsync(Api + "x/web-interface/search/type?search_type=bili_user&keyword=" +
            Uri.EscapeDataString(name.Trim()) + "&page=1", ct);
        var creator = data.Rows("result").FirstOrDefault(row => row.Number("mid") == mid && !row.Flag("is_ad"));
        var rows = List(creator, "res");
        return new Page<Video>(VideoParser.Parse(rows, row =>
            new Video(row.Text("bvid"), row.Text("title"), row.Image("pic"), mid, name,
                row.Seconds(), row.Count("play"), row.Count("dm"), row.Number("pubdate"), Avatar: creator.Image("upic"))));
    }

    private async Task<string[]> TrendingAsync(CancellationToken ct)
    {
        var data = await ReadAsync(Api + "x/web-interface/search/square?limit=10&platform=web", ct);
        return List(data.Field("trending"), "list").Select(row => row.Text("keyword").Trim())
            .Where(word => word.Length is > 0 and <= 100).Distinct().Take(10).ToArray();
    }

    private async Task<Page<Video>> UploadsAsync(long mid, int page, string order, CancellationToken ct)
    {
        const int size = 30;
        var qs = await ExploreWbi.QueryAsync(http, new()
        {
            ["mid"] = mid.ToString(CultureInfo.InvariantCulture), ["order"] = order,
            ["pn"] = page.ToString(CultureInfo.InvariantCulture), ["ps"] = size.ToString(CultureInfo.InvariantCulture)
        }, ct);
        var data = await ReadAsync(Api + "x/space/wbi/arc/search?" + qs, ct);
        var rows = data.Field("list").Rows("vlist");
        var videos = VideoParser.Parse(rows.Where(row => row.Number("mid") == mid).ToArray(), row =>
            new Video(row.Text("bvid"), row.Text("title"), row.Image("pic"), mid, row.Text("author"),
                row.Seconds("length"), row.Count("play"), row.Count("video_review"), row.Number("created")));
        var more = data.Field("page").Number("count") is long count ? page * size < count : rows.Length == size;
        return new Page<Video>(videos, Next(page, more && rows.Length > 0));
    }

    // Video posts are a separate timeline; keep its decimal offset and never mix it with upload page numbers.
    private async Task<Page<Video>> PostsAsync(long mid, string? cursor, CancellationToken ct)
    {
        var offset = string.IsNullOrEmpty(cursor) ? "" : "&offset=" + Digits(cursor);
        var data = await ReadAsync(Api + $"x/polymer/web-dynamic/v1/feed/space?host_mid={mid}&type=video{offset}", ct);
        var videos = VideoParser.Parse(data.Rows("items"), row =>
        {
            var modules = row.Field("modules");
            var author = modules.Field("module_author");
            var major = modules.Field("module_dynamic").Field("major");
            var archive = major.Field("archive");
            if (row.Text("type") != "DYNAMIC_TYPE_AV" || major.Text("type") != "MAJOR_TYPE_ARCHIVE" ||
                author.Number("mid") != mid || (archive.Field("owner").Number("mid") ?? mid) != mid ||
                modules.Field("module_ad").ValueKind == JsonValueKind.Object || archive.Flag("is_ad")) return null;
            var stats = archive.Field("stat");
            return new Video(archive.Text("bvid"), archive.Text("title"), archive.Image("cover"), mid,
                author.Text("name"), archive.Seconds("duration_text"), stats.Count("play"), stats.Count("danmaku"),
                author.Number("pub_ts"), author.Flag("following"), Avatar: author.Image("face"));
        });
        var next = data.Text("offset");
        return new Page<Video>(videos, data.Flag("has_more") && next is not ("" or "0") && next != cursor ? next : null);
    }

    private async Task<object> AccountAsync(CancellationToken ct)
    {
        var data = await ReadAsync(Api + "x/web-interface/nav", ct);
        var level = data.Field("level_info");
        return new
        {
            Level = level.Integer("current_level"), Exp = level.Integer("current_exp"), NextExp = level.Integer("next_exp"),
            Coins = data.Text("money"), Member = data.Field("vip_label").Text("text"),
            PhoneBound = data.Flag("mobile_verified"), EmailBound = data.Flag("email_verified")
        };
    }
}
