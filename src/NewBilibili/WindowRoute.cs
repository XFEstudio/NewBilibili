using System.Text.Json;
using System.Text.RegularExpressions;

namespace NewBilibili;

// Routes are data for the packaged UI, never WebView navigation destinations.
internal sealed record WindowRoute(string Page, string Query)
{
    private static readonly JsonSerializerOptions WebOptions = new(JsonSerializerDefaults.Web);
    private const string Video = @"https://www\.bilibili\.com/video/BV[a-zA-Z0-9]{10}/" +
                                 @"(?:\?p=[0-9]{1,8}(?:&t=[0-9]{1,8})?|\?t=[0-9]{1,8})?";
    private const string Episode = @"ep[1-9][0-9]{0,13}(?:\?t=[0-9]{1,8})?";

    public static WindowRoute Create(string page, string? query, bool player)
    {
        query ??= "";
        bool valid = player ? page switch
        {
            "watch" => Regex.IsMatch(query, @"\A(?:" + Video + "|" + Episode + @")\z"),
            "room" => IsId(query),
            _ => false
        } : page switch
        {
            "space" or "season" => IsId(query),
            "search" or "upsearch" => query.Length is > 0 and <= 256 && !query.Any(char.IsControl),
            "home" or "following" or "popular" or "rank" or "live" or "bangumi" or "later" or
            "history" or "favorites" or "creators" or "settings" or "account" or "messages" => query.Length == 0,
            _ => false
        };
        return valid ? new(page, query) : throw new ArgumentException("无效的窗口目标。");
    }

    private static bool IsId(string id) => id.Length is > 0 and <= 16 && id[0] != '0' &&
        id.All(char.IsAsciiDigit) && long.Parse(id) <= 9_007_199_254_740_991;

    public string PlayerHash() => "#player=" + Uri.EscapeDataString(JsonSerializer.Serialize(this, WebOptions));
}
