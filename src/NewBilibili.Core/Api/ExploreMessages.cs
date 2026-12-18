using System.Text.Json;

namespace NewBilibili.Core.Api;

public sealed partial class ExploreApi
{
    private async Task<object> NotificationsAsync(string source, string? cursor, CancellationToken ct)
    {
        if (source == "system")
        {
            var offset = string.IsNullOrEmpty(cursor) ? "" : "&cursor=" + Digits(cursor);
            var data = await ReadAsync(Messages + "x/sys-msg/query_user_notify?page_size=20&build=0&mobi_app=web" + offset, ct);
            var rows = data.ValueKind == JsonValueKind.Array ? data.EnumerateArray().ToArray() :
                data.Field("system_notify_list").ValueKind == JsonValueKind.Array
                    ? data.Rows("system_notify_list") : List(data, "list");
            var items = rows.Select(row => new
            {
                Id = First(row, "id", "cursor", "sys_msg_id"), Name = First(row, "title", "name"),
                Text = First(row, "content", "text", "message"), Time = row.Number("time") ?? row.Number("ctime")
            }).ToArray();
            var next = rows.LastOrDefault().Text("cursor");
            return new { Items = items, Next = rows.Length >= 20 && next.Length > 0 && cursor != next ? next : null };
        }
        var suffix = "";
        if (!string.IsNullOrEmpty(cursor))
        {
            var pair = cursor.Split(':');
            if (pair.Length != 2) throw new ArgumentException();
            suffix = $"&id={Digits(pair[0])}&{source}_time={Digits(pair[1])}";
        }
        var page = await ReadAsync(Api + $"x/msgfeed/{source}?platform=web&build=0&mobi_app=web" + suffix, ct);
        if (source == "like") page = page.Field("total");
        var messages = page.Rows("items").Select(row =>
        {
            var user = source == "like" ? List(row, "users").FirstOrDefault() : row.Field("user");
            var item = row.Field("item");
            return new
            {
                Id = row.Text("id"), Name = First(user, "nickname", "name", "uname"), Mid = user.Number("mid"),
                Avatar = user.Image("avatar"), Time = row.Number(source + "_time"),
                Text = First(item, "source_content", "content", "title", "desc", "target_reply_content"),
                Quote = First(item, "target_reply_content", "root_reply_content", "title"),
                Bvid = MessageVideo(item)
            };
        }).ToArray();
        var marker = page.Field("cursor");
        var stamp = First(marker, "time", source + "_time");
        var more = !marker.Flag("is_end") && messages.Length > 0 &&
            marker.Text("id").Length > 0 && stamp.Length > 0;
        var value = marker.Text("id") + ":" + stamp;
        return new { Items = messages, Next = more && value != cursor ? value : null };
    }

    private static string? MessageVideo(JsonElement row)
    {
        var id = row.Text("bvid");
        if (VideoParser.IsBvid(id)) return id;
        if (Uri.TryCreate(row.Text("uri"), UriKind.Absolute, out var url) &&
            url.IdnHost is "www.bilibili.com" or "m.bilibili.com" && url.AbsolutePath.StartsWith("/video/", StringComparison.Ordinal))
        {
            var candidate = url.AbsolutePath.Split('/')[2];
            if (VideoParser.IsBvid(candidate)) return candidate;
        }
        return null;
    }
}
