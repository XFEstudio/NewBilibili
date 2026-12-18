using System.Globalization;
using System.Text.Json;

namespace NewBilibili.Core.Api;

public sealed partial class ExploreApi
{
    private async Task<object> LiveChatAsync(long id, CancellationToken ct)
    {
        var data = await ReadAsync(Live + $"xlive/web-room/v1/dM/gethistory?roomid={id}", ct);
        return data.Rows("room").Concat(List(data, "admin")).Select(row => new
        {
            Name = row.Text("nickname"), Text = row.Text("text"), Time = row.Text("timeline")
        }).Where(line => line.Text.Length != 0).Distinct()
            .OrderBy(line => line.Time, StringComparer.Ordinal).TakeLast(20).ToArray();
    }

    public async Task<bool> LiveSendAsync(long id, string text, string csrf, CancellationToken ct)
    {
        if (id <= 0 || string.IsNullOrWhiteSpace(csrf)) throw new ArgumentException();
        if (string.IsNullOrWhiteSpace(text) || text.Length > 100 || text.Any(char.IsControl))
            throw new InvalidOperationException("请输入 1 到 100 个字符的单行直播弹幕。");
        using var form = new FormUrlEncodedContent(new Dictionary<string,string>
        {
            ["roomid"] = id.ToString(CultureInfo.InvariantCulture), ["msg"] = text.Trim(),
            ["csrf"] = csrf, ["csrf_token"] = csrf, ["mode"] = "1", ["color"] = "16777215", ["fontsize"] = "25",
            ["rnd"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture)
        });
        const string unknown = "直播弹幕发送结果未确认，请勿重复发送。";
        try
        {
            using var response = await http.PostAsync(Live + "msg/send", form, ct);
            response.EnsureSuccessStatusCode();
            using var doc = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct));
            var root = doc.RootElement;
            return root.Integer("code") switch
            {
                0 when First(root, "message", "msg") is "" or "0" or "OK" or "ok" or "success" => true,
                0 => throw new InvalidOperationException("直播间未接受这条弹幕，请检查发言限制。"),
                -101 or -111 => throw new InvalidOperationException("请重新登录后再发送。"),
                1003212 => throw new InvalidOperationException("直播弹幕超过当前等级的字数限制。"),
                10031 => throw new InvalidOperationException("发送过快，请稍后再试。"),
                null => throw new InvalidOperationException(unknown),
                int code => throw new InvalidOperationException($"直播弹幕发送失败（{code}）。")
            };
        }
        catch (Exception ex) when (!ct.IsCancellationRequested &&
            ex is HttpRequestException or JsonException or OperationCanceledException)
        {
            // Never replay a message with unknown delivery status.
            throw new InvalidOperationException(unknown);
        }
    }
}
