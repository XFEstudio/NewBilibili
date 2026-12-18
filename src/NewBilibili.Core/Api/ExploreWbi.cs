using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace NewBilibili.Core.Api;

// WBI uses the public image names returned by nav, not an account password or session secret.
internal static class ExploreWbi
{
    private static readonly int[] Mix = [
        46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
        27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13
    ];

    public static async Task<string> QueryAsync(HttpClient http, Dictionary<string,string> fields, CancellationToken ct)
    {
        using var response = await http.GetAsync("https://api.bilibili.com/x/web-interface/nav", ct);
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct));
        var images = doc.RootElement.Field("data").Field("wbi_img");
        var keys = FileName(images.Text("img_url")) + FileName(images.Text("sub_url"));
        var salt = new string(Mix.Select(index => keys[index]).ToArray());
        var values = new SortedDictionary<string,string>(fields, StringComparer.Ordinal)
        {
            ["wts"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture)
        };
        var query = string.Join('&', values.Select(item =>
            Uri.EscapeDataString(item.Key) + "=" +
            Uri.EscapeDataString(string.Concat(item.Value.Where(c => !"'!()*".Contains(c))))));
        var digest = MD5.HashData(Encoding.UTF8.GetBytes(query + salt));
        return query + "&w_rid=" + Convert.ToHexString(digest).ToLowerInvariant();
    }

    private static string FileName(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) throw BiliJson.InvalidResponse();
        var stem = Path.GetFileNameWithoutExtension(uri.AbsolutePath);
        return stem.Length == 32 && stem.All(char.IsAsciiHexDigit) ? stem : throw BiliJson.InvalidResponse();
    }
}
