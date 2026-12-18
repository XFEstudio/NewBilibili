using System.Net;
using System.Text.Json;

namespace NewBilibili.Core.Api;

internal static class VideoParser
{
    // Only video identifiers cross the bridge. Never use a card's arbitrary jump URL.
    public static Video[] Parse(JsonElement[] rows, Func<JsonElement, Video?> parse) =>
        rows.Where(row => !IsPromotion(row))
            .Select(parse).OfType<Video>()
            .Where(v => v.Title.Length > 0 && v.Author.Length > 0 &&
                (v.EpId > 0 || (v.Mid > 0 && IsBvid(v.Bvid))))
            .DistinctBy(v => v.EpId > 0 ? "ep" + v.EpId : v.Bvid, StringComparer.Ordinal)
            .ToArray();

    public static bool IsBvid(string? value) => value is { Length: 12 } &&
        value.StartsWith("BV", StringComparison.Ordinal) && value.All(char.IsAsciiLetterOrDigit);

    private static bool IsAdLabel(string text) => text is "广告" or "推广" or "商业推广" or "赞助";

    private static bool IsPromotion(JsonElement row) =>
        row.Flag("ad") || row.Flag("is_ad") || row.Flag("is_advertisement") || row.Number("spread_id") > 0 ||
        row.Field("ad_info").ValueKind == JsonValueKind.Object ||
        row.Field("business_info").ValueKind == JsonValueKind.Object ||
        IsAdLabel(row.Field("rcmd_reason").Text("content")) || IsAdLabel(row.Field("badge").Text("text"));

    public static Video? Discovery(JsonElement row)
    {
        // "av" cards may also carry business metadata. IsPromotion filters those first.
        if (row.Text("goto") != "av" || row.Flag("is_followed")) return null;
        return Archive(row);
    }

    public static Video Archive(JsonElement row)
    {
        var owner = row.Field("owner");
        var stat = row.Field("stat");
        // Watch-later progress is relative to the selected part, not the whole archive.
        var page = row.Field("page");
        var duration = page.Seconds() is > 0 and var seconds ? seconds : row.Seconds();
        return new Video(row.Text("bvid"), row.Text("title"), row.Image("pic"),
            owner.Number("mid") ?? 0, owner.Text("name"), duration,
            stat.Count("view"), stat.Count("danmaku"), row.Number("pubdate"), row.Flag("is_followed"),
            Progress(row, duration), owner.Image("face"), row.Text("tname"), PartNumber(page));
    }

    public static Video? Following(JsonElement row)
    {
        // Ignore reposts, suggested creators, one's own posts and non-video dynamics.
        if (row.Text("type") != "DYNAMIC_TYPE_AV") return null;
        var modules = row.Field("modules");
        var author = modules.Field("module_author");
        var dynamicModule = modules.Field("module_dynamic");
        var major = dynamicModule.Field("major");
        var archive = major.Field("archive");
        if (!author.Flag("following") || major.Text("type") != "MAJOR_TYPE_ARCHIVE" ||
            modules.Field("module_ad").ValueKind == JsonValueKind.Object ||
            dynamicModule.Field("additional").Text("type") == "ADDITIONAL_TYPE_GOODS" ||
            IsPromotion(archive)) return null;
        var mid = author.Number("mid") ?? 0;
        var owner = archive.Field("owner").Number("mid") ?? archive.Number("mid");
        if (owner.HasValue && owner != mid) return null;
        var stat = archive.Field("stat");
        return new Video(archive.Text("bvid"), archive.Text("title"), archive.Image("cover"),
            mid, author.Text("name"), archive.Seconds("duration_text"), stat.Count("play"), stat.Count("danmaku"),
            author.Number("pub_ts"), Followed: true, Avatar: author.Image("face"));
    }

    public static Video? SearchOrRanking(JsonElement row)
    {
        if (row.Text("type") is not ("" or "video")) return null;
        var title = row.Text("title");
        if (row.Text("type") == "video")
        {
            title = WebUtility.HtmlDecode(title.Replace("<em class=\"keyword\">", "")
                .Replace("<em class='keyword'>", "").Replace("</em>", ""));
        }
        return new Video(row.Text("bvid"), title, row.Image("pic"), row.Number("mid") ?? 0,
            row.Text("author"), row.Seconds(), row.Count("play"), row.Count("danmaku") ?? row.Count("video_review"),
            row.Number("pubdate"), Avatar: row.Image("upic"), Category: row.Text("typename"));
    }

    public static Video? History(JsonElement row)
    {
        var history = row.Field("history");
        var duration = row.Seconds();
        if (history.Text("business") == "pgc" && history.Number("epid") is > 0 and var ep)
        {
            var episode = row.Text("show_title");
            return new Video("", row.Text("title"), row.Image("cover"), 0,
                episode.Length > 0 ? episode : "番剧影视", duration, Progress: Progress(row, duration), EpId: ep);
        }
        if (history.Text("business") != "archive") return null;
        return new Video(history.Text("bvid"), row.Text("title"), row.Image("cover"),
            row.Number("author_mid") ?? 0, row.Text("author_name"), duration,
            Progress: Progress(row, duration), Avatar: row.Image("author_face"), Category: row.Text("tag_name"),
            Part: PartNumber(history));
    }

    private static int? PartNumber(JsonElement page) => page.Integer("page") is > 0 and var part ? part : null;

    private static int? Progress(JsonElement row, int duration) =>
        row.Integer("progress") switch { -1 => duration, < 0 => null, var n => n };

    public static Video? Favorite(JsonElement row)
    {
        // 1 = unavailable, 9 = deleted by the creator. Only normal video entries are playable.
        if (row.Integer("type") != 2 || row.Integer("attr") is not (0 or null)) return null;
        var owner = row.Field("upper");
        var stat = row.Field("cnt_info");
        var bvid = row.Text("bvid");
        return new Video(bvid.Length == 0 ? row.Text("bv_id") : bvid, row.Text("title"), row.Image("cover"),
            owner.Number("mid") ?? 0, owner.Text("name"), row.Seconds(), stat.Count("play"), stat.Count("danmaku"),
            row.Number("pubtime"), owner.Flag("followed"), Avatar: owner.Image("face"));
    }
}
