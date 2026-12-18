using System.Text.Json;

namespace NewBilibili.Core.Api;

public sealed partial class ExploreApi
{
    private async Task<object> CatalogAsync(string? category, int page, CancellationToken ct)
    {
        category = string.IsNullOrEmpty(category) ? "1" : category;
        if (category is not ("1" or "2" or "3" or "4" or "5" or "7")) throw new ArgumentException();
        var data = await ReadAsync(Api + $"pgc/season/index/result?season_type={category}&order=3&sort=0&page={page}&pagesize=24&type=1", ct);
        var rows = data.Rows("list");
        var items = rows.Where(row => row.Number("season_id") > 0 && !row.Flag("is_ad")).Select(row => new
        {
            Id = row.Number("season_id"), Title = row.Text("title"), Tag = row.Text("badge"),
            Cover = row.Image("cover"), Status = row.Text("index_show"), Score = row.Text("score")
        }).DistinctBy(row => row.Id).ToArray();
        return new { Items = items, Next = Next(page, rows.Length > 0 && data.Flag("has_next")) };
    }

    private async Task<object> SeasonAsync(long id, CancellationToken ct)
    {
        var data = await ReadAsync(Api + $"pgc/view/web/season?season_id={id}", ct);
        var episodes = List(data, "episodes").Where(row => row.Number("id") > 0).Select(row => new
        {
            Id = row.Number("id"), Name = row.Text("title"), Title = row.Text("long_title"), Tag = row.Text("badge")
        }).DistinctBy(row => row.Id).ToArray();
        var seasons = List(data, "seasons").Where(row => row.Number("season_id") > 0).Select(row => new
        {
            Id = row.Number("season_id"), Name = First(row, "season_title", "title")
        }).DistinctBy(row => row.Id).ToArray();
        return new
        {
            Title = data.Text("title"), Cover = data.Image("cover"), Description = data.Text("evaluate"),
            Status = data.Field("new_ep").Text("desc"), Score = data.Field("rating").Text("score"),
            Episodes = episodes, Seasons = seasons
        };
    }

    private async Task<object> LiveIndexAsync(CancellationToken ct)
    {
        var data = await ReadAsync(Live + "xlive/web-interface/v1/index/getList?platform=web", ct);
        var rows = List(data, "recommend_room_list").Concat(List(data, "room_list").SelectMany(group => List(group, "list")));
        return rows.Where(row => row.Number("roomid") > 0 && row.Text("title").Length > 0 &&
            !row.Flag("is_ad") && !row.Flag("show_ad_icon") && !row.Flag("ad") &&
            row.Field("ad_info").ValueKind != JsonValueKind.Object)
            .Select(row => new
            {
                Id = row.Number("roomid"), Title = row.Text("title"), Author = row.Text("uname"),
                Area = row.Text("area_v2_name"), Category = row.Text("area_v2_parent_name"),
                Cover = row.Image("cover") is { Length: > 0 } cover ? cover : row.Image("keyframe"),
                Avatar = row.Image("face"), Watched = row.Field("watched_show").Number("num")
            }).DistinctBy(row => row.Id).ToArray();
    }

    private async Task<object> RoomInfoAsync(long id, CancellationToken ct)
    {
        var data = await ReadAsync(Live + $"room/v1/Room/get_info?room_id={id}", ct);
        return new { Title = data.Text("title"), Area = data.Text("area_name"), Cover = data.Image("user_cover") };
    }

    private async Task<object> RoomAsync(long id, string? quality, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(quality)) quality = "10000";
        if (quality.Length > 6 || Digits(quality) == "0") throw new ArgumentException();
        var data = await ReadAsync(Live + "xlive/web-room/v2/index/getRoomPlayInfo?" +
            $"room_id={id}&protocol=0,1&format=0,1,2&codec=0&qn={quality}&platform=web&ptype=8", ct);
        if (data.Flag("is_hidden") || data.Flag("is_locked") || (data.Flag("encrypted") && !data.Flag("pwd_verified")))
            throw new InvalidOperationException("当前账号无法观看这个直播间。");
        if (data.Integer("live_status") != 1) throw new InvalidOperationException("主播暂未开播。");
        var play = data.Field("playurl_info").Field("playurl");
        var streams = List(play, "stream").Where(row => row.Text("protocol_name") == "http_hls")
            .SelectMany(row => List(row, "format"))
            .Where(row => row.Text("format_name") is "fmp4" or "ts")
            .OrderByDescending(row => row.Text("format_name") == "fmp4")
            .SelectMany(row => List(row, "codec"))
            .Where(codec => codec.Text("codec_name") == "avc" && codec.Integer("current_qn") > 0)
            .Select(codec => (Codec: codec, Urls: List(codec, "url_info")
                .Select(info => info.Text("host") + codec.Text("base_url") + info.Text("extra"))
                .Where(IsPlaylist).ToArray()))
            .Where(item => item.Urls.Length > 0).ToArray();
        if (streams.Length == 0) throw new InvalidOperationException("当前直播间没有可用的 H.264 直播流。");
        var best = streams[0].Codec;
        var current = best.Integer("current_qn")!.Value;
        var urls = streams.Where(item => item.Codec.Integer("current_qn") == current)
            .SelectMany(item => item.Urls).Distinct().ToArray();
        var allowed = List(best, "accept_qn").Select(item => item.ToString()).ToHashSet();
        var qualities = List(play, "g_qn_desc")
            .Where(item => item.Integer("qn") > 0 && (item.Integer("qn") == current || allowed.Contains(item.Text("qn"))))
            .Select(item => new { Id = item.Integer("qn"), Label = item.Text("desc") }).ToArray();
        return new { RoomId = data.Number("room_id") ?? id, Mid = data.Number("uid"), Current = current, Urls = urls, Qualities = qualities };
    }

    private static bool IsPlaylist(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort &&
        uri.IdnHost.EndsWith(".bilivideo.com", StringComparison.Ordinal) && uri.UserInfo.Length == 0 &&
        uri.AbsolutePath.EndsWith(".m3u8", StringComparison.OrdinalIgnoreCase);
}
