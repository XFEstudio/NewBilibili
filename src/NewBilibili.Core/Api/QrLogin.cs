using System.Net;
using System.Text.Json;
using System.Web;

namespace NewBilibili.Core.Api;

/// <summary>One short-lived QR challenge. The native caller renders the code locally
/// and creates a fresh instance on refresh. No browser or existing account is used.</summary>
public sealed class QrLogin : IDisposable
{
    private static readonly Uri Passport = new("https://passport.bilibili.com/x/passport-login/web/qrcode/");
    private readonly HttpClient _http;
    private readonly object _gate = new();
    private string? _key;
    private string? _terminal;
    private bool _busy;
    private bool _disposed;

    public IReadOnlyList<Cookie> Cookies { get; private set; } = [];

    public QrLogin(string userAgent) : this(userAgent, new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        CookieContainer = new CookieContainer(),
        AutomaticDecompression = DecompressionMethods.All
    }) { }

    public QrLogin(string userAgent, HttpMessageHandler handler)
    {
        _http = new HttpClient(handler) { BaseAddress = Passport, Timeout = TimeSpan.FromSeconds(12) };
        _http.DefaultRequestHeaders.Referrer = new Uri("https://www.bilibili.com/");
        _http.DefaultRequestHeaders.UserAgent.ParseAdd(userAgent);
    }

    public async Task<string> GenerateAsync(CancellationToken ct)
    {
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (_busy || _key != null || _terminal != null) throw new InvalidOperationException("请重新生成二维码");
            _busy = true;
        }
        try
        {
            var (data, _) = await RequestAsync("generate", ct);
            var url = data.Text("url");
            var key = data.Text("qrcode_key");
            if (key.Length != 32 || !key.All(char.IsAsciiHexDigit) ||
                !Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme != "https" ||
                !uri.IsDefaultPort || uri.UserInfo.Length != 0 || uri.Fragment.Length != 0 ||
                uri.IdnHost != "account.bilibili.com" || uri.AbsolutePath != "/h5/account-h5/auth/scan-web" ||
                HttpUtility.ParseQueryString(uri.Query)["qrcode_key"] != key)
                throw new InvalidOperationException("登录二维码无效，请刷新");
            lock (_gate)
            {
                ct.ThrowIfCancellationRequested();
                ObjectDisposedException.ThrowIf(_disposed, this);
                _key = key;
                return url;
            }
        }
        finally { lock (_gate) _busy = false; }
    }

    public async Task<string> PollAsync(CancellationToken ct)
    {
        string key;
        lock (_gate)
        {
            ct.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (_terminal != null) return _terminal;
            if (_busy || _key == null) throw new InvalidOperationException("二维码暂不可用");
            key = _key;
            _busy = true;
        }
        try
        {
            var (data, headers) = await RequestAsync("poll?qrcode_key=" + key, ct);
            lock (_gate)
            {
                ct.ThrowIfCancellationRequested();
                ObjectDisposedException.ThrowIf(_disposed, this);
                switch (data.Integer("code"))
                {
                    case 86101: return "waiting";
                    case 86090: return "scanned";
                    case 86038:
                        _key = null;
                        return _terminal = "expired";
                    case 0:
                        _key = null;
                        Cookies = ConfirmedCookies(headers);
                        return _terminal = "confirmed";
                    default: throw new InvalidOperationException("无法确认扫码状态，请刷新二维码");
                }
            }
        }
        finally { lock (_gate) _busy = false; }
    }

    private static Cookie[] ConfirmedCookies(string[] headers)
    {
        // Import only the cookies issued by this successful response. Never follow or
        // parse the cross-domain callback URL, or persist the response's refresh token.
        var confirmed = new CookieContainer();
        foreach (var header in headers)
        {
            try { confirmed.SetCookies(Passport, header); }
            catch (CookieException) { /* Ignore invalid or out-of-scope cookies. */ }
        }
        var result = confirmed.GetCookies(new Uri("https://api.bilibili.com/")).Cast<Cookie>()
            .Where(c => c.Domain.TrimStart('.') == "bilibili.com" && c.Path == "/" &&
                        !c.Expired && !string.IsNullOrWhiteSpace(c.Value) &&
                        c.Name is "SESSDATA" or "bili_jct" or "DedeUserID" or "DedeUserID__ckMd5" or "sid")
            .ToArray();
        if (!result.Any(c => c.Name == "SESSDATA") || !result.Any(c => c.Name == "bili_jct"))
            throw new InvalidOperationException("未收到完整的登录信息，请刷新二维码后重试");
        return result;
    }

    private async Task<(JsonElement Data, string[] Cookies)> RequestAsync(string route, CancellationToken ct)
    {
        const string limited = "请求过于频繁，请稍后再扫码登录";
        try
        {
            using var response = await _http.GetAsync(route, ct);
            if (response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.PreconditionFailed or HttpStatusCode.TooManyRequests)
                throw new InvalidOperationException(limited);
            response.EnsureSuccessStatusCode();
            using var doc = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct));
            var root = doc.RootElement;
            if (root.Integer("code") is -352 or -412 or -509 or -799) throw new InvalidOperationException(limited);
            if (root.Integer("code") != 0 || root.Field("data").ValueKind != JsonValueKind.Object)
                throw new InvalidOperationException("扫码登录暂不可用，请稍后重试");
            return (root.Field("data").Clone(), response.Headers.TryGetValues("Set-Cookie", out var headers)
                ? headers.ToArray() : []);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new InvalidOperationException("登录请求超时，请检查网络后重试");
        }
        catch (HttpRequestException)
        {
            throw new InvalidOperationException("无法连接哔哩哔哩登录服务，请稍后重试");
        }
        catch (JsonException)
        {
            throw BiliJson.InvalidResponse();
        }
    }

    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            Cookies = [];
            _key = null;
        }
        _http.Dispose();
    }
}
