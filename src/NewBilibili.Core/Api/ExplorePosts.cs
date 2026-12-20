using System.Text.Json;

namespace NewBilibili.Core.Api;

public sealed partial class ExploreApi
{
    private sealed record Attachment(string Title, string Cover, string? Bvid = null, long? RoomId = null,
        long? EpisodeId = null, long? SeasonId = null);
    private sealed record Post(string Id, string Name, long Mid, string Avatar, long? Published, string Action,
        string Text, string[] Images, Attachment? Media, Post? Original, Dictionary<string, string>? Emotes);

    private async Task<Page<Post>> AllPostsAsync(string? cursor, CancellationToken ct, long mid = 0)
    {
        var offset = string.IsNullOrEmpty(cursor) ? "" : "&offset=" + Digits(cursor);
        var path = mid == 0 ? "all?type=all" : $"space?host_mid={mid}";
        var data = await ReadAsync(Api + "x/polymer/web-dynamic/v1/feed/" + path + offset, ct);
        var posts = data.Rows("items").Select(row => ParsePost(row)).OfType<Post>()
            .DistinctBy(post => post.Id).ToArray();
        var next = data.Text("offset");
        var more = data.Flag("has_more") && next is not ("" or "0") && next != cursor &&
                   next.Length <= 32 && next.All(char.IsAsciiDigit);
        return new Page<Post>(posts, more ? next : null);
    }

    private static bool Promotional(JsonElement item) =>
        item.Flag("ad") || item.Flag("is_ad") || item.Flag("is_advertisement") || item.Number("spread_id") > 0 ||
        item.Field("ad_info").ValueKind == JsonValueKind.Object ||
        item.Field("business_info").ValueKind == JsonValueKind.Object ||
        item.Field("badge").Text("text") is "推广" or "广告" or "商业推广" or "赞助";

    private static Post? ParsePost(JsonElement row, bool nested = false)
    {
        var modules = row.Field("modules");
        var author = modules.Field("module_author");
        var content = modules.Field("module_dynamic");
        var major = content.Field("major");
        var archive = major.Field("archive");
        if (Promotional(row) || Promotional(major) || Promotional(archive) ||
            modules.Field("module_ad").ValueKind == JsonValueKind.Object ||
            content.Field("additional").Text("type") is "ADDITIONAL_TYPE_GOODS" or "ADDITIONAL_TYPE_UPOWER_LOTTERY")
            return null;
        var id = First(row, "id_str", "id");
        if (id.Length == 0 || !id.All(char.IsAsciiDigit) ||
            row.Text("type") is not ("DYNAMIC_TYPE_WORD" or "DYNAMIC_TYPE_DRAW" or "DYNAMIC_TYPE_AV" or
                "DYNAMIC_TYPE_ARTICLE" or "DYNAMIC_TYPE_FORWARD" or "DYNAMIC_TYPE_PGC" or
                "DYNAMIC_TYPE_LIVE_RCMD" or "DYNAMIC_TYPE_LIVE" or "DYNAMIC_TYPE_OPUS"))
            return null;
        var emotes = new Dictionary<string, string>();
        string Text(JsonElement desc)
        {
            var nodes = List(desc, "rich_text_nodes");
            foreach (var node in nodes)
            {
                var emoji = node.Field("emoji");
                var key = First(node, "text", "orig_text");
                if (key.Length > 0 && emoji.Image("icon_url") is { Length: > 0 } url) emotes[key] = url;
            }
            return desc.Text("text") is { Length: > 0 } text ? text :
                string.Concat(nodes.Select(node => First(node, "text", "orig_text")));
        }
        var body = Text(content.Field("desc"));
        var images = new List<string>();
        Attachment? media = null;
        Post? original = null;
        switch (major.Text("type"))
        {
            case "MAJOR_TYPE_ARCHIVE":
                if (body.Length == 0) body = archive.Text("desc");
                if (VideoParser.IsBvid(archive.Text("bvid")))
                    media = new(archive.Text("title"), archive.Image("cover"), Bvid: archive.Text("bvid"));
                break;
            case "MAJOR_TYPE_DRAW":
                images.AddRange(List(major.Field("draw"), "items").Select(img => img.Image("src")));
                break;
            case "MAJOR_TYPE_OPUS":
            {
                var opus = major.Field("opus");
                var summary = Text(opus.Field("summary"));
                body = Combine(opus.Text("title"), summary.Length > 0 ? summary : body);
                images.AddRange(List(opus, "pics").Select(img => img.Image("url")));
                break;
            }
            case "MAJOR_TYPE_ARTICLE":
            {
                var article = major.Field("article");
                body = Combine(article.Text("title"), First(article, "desc", "summary"));
                break;
            }
            case "MAJOR_TYPE_PGC":
            {
                var episode = major.Field("pgc");
                var ep = episode.Number("epid") ?? episode.Number("ep_id");
                var ss = episode.Number("season_id");
                if (ep > 0 || ss > 0)
                    media = new(episode.Text("title"), episode.Image("cover"),
                        EpisodeId: ep > 0 ? ep : null, SeasonId: ss > 0 ? ss : null);
                break;
            }
            case "MAJOR_TYPE_LIVE":
            case "MAJOR_TYPE_LIVE_RCMD":
                media = LiveAttachment(major);
                break;
            case "":
            case "MAJOR_TYPE_NONE":
                break;
            default: return null;
        }
        if (row.Text("type") == "DYNAMIC_TYPE_FORWARD")
        {
            if (nested) return null;
            original = ParsePost(row.Field("orig"), nested: true);
            if (original == null) return null;
        }
        var pics = images.Where(img => img.Length > 0).Distinct().Take(18).ToArray();
        if (body.Length == 0 && media == null && pics.Length == 0 && original == null) return null;
        // PGC accounts can use a season identifier in place of an uploader's MID.
        var mid = author.Text("type") == "AUTHOR_TYPE_PGC" ? 0 : author.Number("mid") ?? 0;
        return new(id, author.Text("name"), mid, author.Image("face"), author.Number("pub_ts"),
            author.Text("pub_action"), body, pics, media, original, emotes.Count > 0 ? emotes : null);
    }

    private static string Combine(string title, string body) =>
        title.Length == 0 || title == body ? body : (title + "\n" + body).Trim();

    private static Attachment? LiveAttachment(JsonElement major)
    {
        static Attachment? Parse(JsonElement live)
        {
            var room = live.Number("room_id") ?? live.Number("roomid") ?? live.Number("id");
            return room > 0 ? new(live.Text("title"), live.Image("cover"), RoomId: room) : null;
        }
        var raw = major.Field("live_rcmd").Text("content");
        if (raw.Length == 0) return Parse(major.Field("live"));
        try
        {
            using var doc = JsonDocument.Parse(raw);
            return Parse(doc.RootElement.Field("live_play_info"));
        }
        catch (JsonException) { return null; }
    }
}
