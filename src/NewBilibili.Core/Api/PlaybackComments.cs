using System.Globalization;
using System.Text.Json;

namespace NewBilibili.Core.Api;

// Reply IDs can exceed JavaScript's safe integer range. Keep the parent link as well
// as the thread root: the flat reply list can contain conversations of any depth.
public sealed record VideoComment(long Mid, string Name, string Avatar, string Text, long Likes, long Time,
    string Id, string? Parent, int ReplyCount, VideoComment[] Preview, bool Liked = false,
    string[]? Images = null, Dictionary<string, string>? Emotes = null);

public sealed partial class PlaybackApi
{
    public Task<Page<VideoComment>> GetCommentsAsync(long aid, int page, CancellationToken ct) =>
        CommentPageAsync(aid, null, page, ct);

    public Task<Page<VideoComment>> GetRepliesAsync(long aid, string root, int page, CancellationToken ct) =>
        CommentPageAsync(aid, CommentId(root), page, ct);

    private async Task<Page<VideoComment>> CommentPageAsync(long aid, string? root, int page, CancellationToken ct)
    {
        if (page is < 1 or > 10000) throw new InvalidOperationException("页码无效");
        var path = root == null ? $"reply?type=1&oid={Id(aid)}&sort=2" : $"reply/reply?type=1&oid={Id(aid)}&root={root}";
        var data = await ReadAsync($"x/v2/{path}&pn={page}&ps=20", ct).ConfigureAwait(false);
        var info = data.Field("page");
        var rows = data.Rows("replies");
        var items = ParseComments(rows, root);
        var size = Math.Max(1, info.Integer("size") ?? 20);
        // Guests may see only a short preview even when page.count is large.
        var more = page < 10000 && rows.Length == size && (long)page * size < info.Number("count");
        return new Page<VideoComment>(items, more ? Id(page + 1) : null);
    }

    public async Task<VideoComment> GetCommentDetailAsync(long aid, string root, string commentId, CancellationToken ct)
    {
        root = CommentId(root);
        commentId = CommentId(commentId);
        // This endpoint uses "root" for the requested comment, including individual replies.
        var data = await ReadAsync($"x/v2/reply/detail?type=1&oid={Id(aid)}&root={commentId}", ct).ConfigureAwait(false);
        var row = data.Field("root");
        var comment = ParseComment(row, root);
        if (comment?.Id != commentId || Link(row, "root") != root || row.Number("oid") != aid)
            throw new InvalidOperationException("原评论已删除或不可见");
        return comment;
    }

    private static string CommentId(string? value) =>
        long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var id) && id > 0
            ? Id(id) : throw new InvalidOperationException("评论编号无效");

    private static string? Link(JsonElement row, string key) =>
        (row.Number(key + "_str") ?? row.Number(key)) is > 0 and var n ? Id(n) : null;

    private static VideoComment[] ParseComments(JsonElement[] rows, string? root) =>
        rows.Select(row => ParseComment(row, root)).OfType<VideoComment>().DistinctBy(c => c.Id).ToArray();

    private static VideoComment? ParseComment(JsonElement row, string? root)
    {
        var id = Link(row, "rpid");
        var content = row.Field("content");
        var images = Rows(content, "pictures").Select(p => p.Image("img_src") is { Length: > 0 } src ? src : p.Image("url"))
            .Where(url => url.Length > 0).Distinct().Take(18).ToArray();
        var emotes = new Dictionary<string, string>();
        var emoji = content.Field("emote");
        if (emoji.ValueKind == JsonValueKind.Object)
            foreach (var pair in emoji.EnumerateObject())
                if (pair.Value.Image("url") is { Length: > 0 } url) emotes[pair.Name] = url;
        var message = content.Text("message");
        if (message.Length == 0 && Rows(content, "pictures").Length > 0) message = "[图片]";
        if (id == null || id == root || message.Length == 0 || Link(row, "root") is { } thread && thread != root)
            return null;
        var member = row.Field("member");
        var preview = root == null ? ParseComments(Rows(row, "replies"), id) : [];
        // rcount reflects visible replies. count can include removed ones.
        var count = root == null ? Math.Max(preview.Length, row.Integer("rcount") ?? row.Integer("count") ?? 0) : 0;
        var parent = Link(row, "parent");
        return new VideoComment(row.Number("mid") ?? member.Number("mid") ?? 0,
            member.Text("uname") is { Length: > 0 } name ? name : "匿名用户", member.Image("avatar"),
            message, row.Count("like") ?? 0, row.Number("ctime") ?? 0, id,
            root == null || parent == id ? null : parent ?? root, count, preview, row.Integer("action") == 1,
            images.Length > 0 ? images : null, emotes.Count > 0 ? emotes : null);
    }

    public Task<bool> DeleteCommentAsync(long aid, string commentId, string csrf, CancellationToken ct) =>
        WriteAsync("x/v2/reply/del", new()
        {
            ["type"] = "1", ["oid"] = Id(aid), ["rpid"] = CommentId(commentId)
        }, csrf, ct);

    public Task<bool> SetCommentLikeAsync(long aid, string commentId, bool add, string csrf, CancellationToken ct)
    {
        return WriteAsync("x/v2/reply/action", new()
        {
            ["type"] = "1", ["oid"] = Id(aid), ["rpid"] = CommentId(commentId), ["action"] = add ? "1" : "0"
        }, csrf, ct);
    }

    public Task<bool> AddCommentAsync(long aid, string text, string csrf, CancellationToken ct) =>
        AddCommentAsync(aid, text, null, null, csrf, ct);

    public Task<bool> AddCommentAsync(long aid, string text, string? root, string? parent, string csrf, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(text) || text.Length > 1000)
            throw new InvalidOperationException("评论长度应为 1 至 1000 个字符");
        var fields = new Dictionary<string, string>
        {
            ["type"] = "1", ["oid"] = Id(aid), ["message"] = text.Trim(), ["plat"] = "1"
        };
        if (root != null || parent != null)
        {
            fields["root"] = CommentId(root);
            fields["parent"] = CommentId(parent);
        }
        return WriteAsync("x/v2/reply/add", fields, csrf, ct);
    }
}
