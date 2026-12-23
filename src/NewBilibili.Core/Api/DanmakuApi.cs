using System.Globalization;
using System.Text.Json;

namespace NewBilibili.Core.Api;

// Progress is always measured from the beginning of the current part, in milliseconds.
public sealed record DanmakuItem(int Progress, int Mode, int Color, string Text, int FontSize = 25, string? Id = null,
    string? Sender = null, long? Time = null);

public sealed class DanmakuApi(HttpClient http)
{
    private const string Endpoint = "https://api.bilibili.com/x/v2/dm/";

    public async Task<IReadOnlyList<DanmakuItem>> GetAsync(long cid, int segment, CancellationToken ct)
    {
        if (cid <= 0 || segment is < 1 or > 5966) throw new InvalidOperationException("弹幕分段无效");
        var url = $"{Endpoint}web/seg.so?type=1&oid={cid}&segment_index={segment}";
        using var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct)
            .ConfigureAwait(false);
        response.EnsureSuccessStatusCode();

        // Never forward raw protobuf, scripts, sender identifiers or HTML/JSON errors to the UI.
        if (response.Content.Headers.ContentType?.MediaType is "application/json" or "text/html")
            throw new InvalidOperationException("暂时无法获取弹幕");
        await response.Content.LoadIntoBufferAsync(48 * 1024 * 1024)
            .WaitAsync(TimeSpan.FromSeconds(30), ct).ConfigureAwait(false);
        var bytes = await response.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
        return DanmakuSegment.Parse(bytes);
    }

    public async Task<bool> SendAsync(long aid, long cid, int progress, int mode, int color,
        string text, string csrf, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(csrf)) throw new InvalidOperationException("登录后才能发送弹幕");
        if (aid <= 0 || cid <= 0 || progress < 0 || mode is not (1 or 4 or 5) || color is < 0 or > 0xffffff)
            throw new InvalidOperationException("弹幕参数无效");
        if (string.IsNullOrWhiteSpace(text) || text.Length > 100 || text.Any(char.IsControl))
            throw new InvalidOperationException("请输入 1 到 100 个字符的单行弹幕");

        var query = await ExploreWbi.QueryAsync(http, new() { ["web_location"] = "1315873" }, ct);
        static string Digits(long value) => value.ToString(CultureInfo.InvariantCulture);
        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["type"] = "1", ["oid"] = Digits(cid), ["aid"] = Digits(aid),
            ["progress"] = Digits(progress), ["color"] = Digits(color), ["mode"] = Digits(mode),
            ["pool"] = "0", ["fontsize"] = "25", ["msg"] = text.Trim(),
            ["rnd"] = Digits((DateTime.UtcNow.Ticks - DateTime.UnixEpoch.Ticks) / 10),
            ["csrf"] = csrf
        });

        // A lost response can follow a successful write. Never replay the POST.
        const string unknown = "弹幕发送结果未确认，请勿重复发送";
        try
        {
            using var response = await http.PostAsync(Endpoint + "post?" + query, form, ct);
            response.EnsureSuccessStatusCode();
            using var doc = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct));
            var code = doc.RootElement.Integer("code");
            if (code == 0) return true;
            throw new InvalidOperationException(code switch
            {
                -101 or -111 => "登录已失效，请重新登录",
                36701 => "弹幕内容未通过审核，请修改后再发送",
                36702 => "弹幕内容过长",
                36703 => "弹幕发送过于频繁，请稍后再试",
                36705 => "当前账号等级不足，暂时无法发送弹幕",
                >= 36706 and <= 36710 => "暂时无法使用此弹幕样式，请尝试白色滚动弹幕",
                36704 or 36711 or 36713 => "该视频暂时无法发送弹幕",
                36712 => "当前账号只能发送 20 个字符以内的弹幕",
                36714 => "请调整播放位置后再发送",
                36715 => "今天的弹幕发送数量已达上限",
                null => unknown,
                _ => $"弹幕发送失败（{code}）"
            });
        }
        catch (Exception e) when (!ct.IsCancellationRequested &&
                                   e is HttpRequestException or JsonException or OperationCanceledException)
        {
            throw new InvalidOperationException(unknown);
        }
    }
}
