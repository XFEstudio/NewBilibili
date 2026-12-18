using System.Globalization;
using System.Text.Json;

namespace NewBilibili.Core.Api;

internal static class BiliJson
{
    // The same property may be a number, a decimal string or null depending on the endpoint.
    public static JsonElement Field(this JsonElement obj, string key) =>
        obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(key, out var field) ? field : default;

    public static string Text(this JsonElement obj, string key)
    {
        var field = obj.Field(key);
        return field.ValueKind is JsonValueKind.String or JsonValueKind.Number ? field.ToString().Trim() : "";
    }

    public static long? Number(this JsonElement obj, string key) =>
        long.TryParse(obj.Text(key), NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) ? n : null;

    public static int? Integer(this JsonElement obj, string key) =>
        int.TryParse(obj.Text(key), NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) ? n : null;

    public static bool Flag(this JsonElement obj, string key) =>
        obj.Field(key).ValueKind == JsonValueKind.True || obj.Text(key) is "1" or "true";

    public static JsonElement[] Rows(this JsonElement obj, string key)
    {
        var field = obj.Field(key);
        if (field.ValueKind == JsonValueKind.Array) return field.EnumerateArray().ToArray();
        if (field.ValueKind == JsonValueKind.Null || obj.ValueKind == JsonValueKind.Null) return [];
        throw InvalidResponse();
    }

    public static InvalidOperationException InvalidResponse() => new("哔哩哔哩返回的数据格式异常，请稍后重试");

    public static string Image(this JsonElement obj, string key)
    {
        var url = obj.Text(key);
        if (url.StartsWith("//", StringComparison.Ordinal)) url = "https:" + url;
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https") ||
            !uri.IsDefaultPort || uri.UserInfo.Length != 0 ||
            !(uri.IdnHost.EndsWith(".hdslb.com", StringComparison.OrdinalIgnoreCase) ||
              uri.IdnHost.EndsWith(".biliimg.com", StringComparison.OrdinalIgnoreCase))) return "";
        return new UriBuilder(uri) { Scheme = "https", Port = -1 }.Uri.AbsoluteUri;
    }

    public static int Seconds(this JsonElement obj, string key = "duration")
    {
        // Search and ranking use m:ss (including values above 59:59) or h:mm:ss.
        var parts = obj.Text(key).Split(':');
        if (parts.Length > 3) return 0;
        long seconds = 0;
        foreach (var part in parts)
        {
            if (!int.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out var n)) return 0;
            seconds = seconds * 60 + n;
            if (seconds > int.MaxValue) return 0;
        }
        return (int)seconds;
    }

    public static long? Count(this JsonElement obj, string key)
    {
        var text = obj.Text(key);
        var factor = text.LastOrDefault() switch { '万' => 10_000, '亿' => 100_000_000, _ => 1 };
        if (factor != 1) text = text[..^1];
        if (!decimal.TryParse(text, NumberStyles.AllowDecimalPoint | NumberStyles.AllowThousands,
            CultureInfo.InvariantCulture, out var n) || n > long.MaxValue / factor) return null;
        return (long)(n * factor);
    }
}
