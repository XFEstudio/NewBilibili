namespace NewBilibili.Core.Api;

public sealed record ReportReason(int Id, string Name, int Version = 0);

public sealed partial class PlaybackApi
{
    public Task<bool> SetDanmakuLikeAsync(long cid, string itemId, bool add, string csrf, CancellationToken ct) =>
        WriteAsync("x/v2/dm/thumbup/add", new()
        {
            ["oid"] = Id(cid), ["dmid"] = CommentId(itemId), ["op"] = add ? "1" : "2",
            ["platform"] = "web_player"
        }, csrf, ct);

    public async Task<ReportReason[]> ReportReasonsAsync(string source, CancellationToken ct)
    {
        if (source == "video")
        {
            var tags = await ReadAsync("x/web-interface/archive/appeal/tags", ct);
            if (tags.ValueKind != System.Text.Json.JsonValueKind.Array) throw BiliJson.InvalidResponse();
            // Do not offer categories requiring additional structured evidence.
            return tags.EnumerateArray().Where(t => t.Integer("state") == 1 && t.Integer("tid") > 0 &&
                !Rows(t, "controls").Any(c => c.Flag("required")))
                .Select(t => new ReportReason(t.Integer("tid")!.Value, t.Text("name"))).ToArray();
        }
        if (source is "user" or "postAuthor")
        {
            var options = await ReadAsync("x/space/report/options", ct);
            var scene = source == "user" ? 1 : 4;
            return options.Rows("reason_list").Where(r => r.Integer("reason") > 0 &&
                Rows(r, "scene_list").Any(s => s.Integer("scene") == scene))
                .Select(r => new ReportReason(r.Integer("reason")!.Value, r.Text("reason_text"),
                    options.Integer("tag_version") ?? 1)).ToArray();
        }
        string[] names = source switch
        {
            "comment" => ["其他", "垃圾广告", "色情", "刷屏", "引战", "剧透", "政治", "人身攻击", "无关内容", "违法违规",
                "低俗", "非法网站", "赌博诈骗", "不实信息", "怂恿教唆", "侵犯隐私", "抢楼", "青少年不良信息"],
            "danmaku" => ["", "违法违禁", "色情低俗", "赌博诈骗", "人身攻击", "侵犯隐私", "垃圾广告",
                "引战", "剧透", "恶意刷屏", "无关内容", "其他", "青少年不良信息"],
            _ => throw new ArgumentException()
        };
        return names.Select((name, i) => new ReportReason(i, name)).Where(item => item.Name.Length > 0).ToArray();
    }

    public Task<bool> SubmitReportAsync(string source, long aid, long cid, long mid, string? itemId,
        int reason, int version, string? description, string csrf, CancellationToken ct)
    {
        var text = description?.Trim() ?? "";
        if (text.Length > 200 || (source == "comment" && reason == 0 || source == "danmaku" && reason == 11) && text.Length == 0)
            throw new InvalidOperationException("请填写 1 到 200 字的举报说明");
        var tag = reason.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return source switch
        {
            "comment" when reason is >= 0 and <= 17 => WriteAsync("x/v2/reply/report", new()
            {
                ["type"] = "1", ["oid"] = Id(aid), ["rpid"] = CommentId(itemId), ["reason"] = tag, ["content"] = text
            }, csrf, ct),
            "danmaku" when reason is >= 1 and <= 12 => WriteAsync("x/dm/report/add", new()
            {
                ["cid"] = Id(cid), ["dmid"] = CommentId(itemId), ["reason"] = tag, ["content"] = text
            }, csrf, ct),
            "video" when reason > 0 => WriteAsync("x/web-interface/appeal/v2/submit", new()
            {
                ["aid"] = Id(aid), ["tid"] = tag, ["desc"] = text, ["attach"] = "", ["meta"] = "", ["block_author"] = "false"
            }, csrf, ct),
            "user" or "postAuthor" when reason > 0 => WriteAsync("x/space/report", new()
            {
                ["mid"] = Id(mid), ["reason"] = tag, ["scene"] = source == "user" ? "1" : "4", ["tag_version"] = Id(version)
            }, csrf, ct),
            _ => throw new InvalidOperationException("请选择有效的举报原因")
        };
    }
}
