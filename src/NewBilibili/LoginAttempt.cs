using Microsoft.Web.WebView2.Core;
using NewBilibili.Core.Api;
using QRCoder;

namespace NewBilibili;

/// <summary>One in-memory sign-in attempt. Only a locally rendered PNG and status names cross the bridge.</summary>
internal sealed class LoginAttempt : IDisposable
{
    private readonly QrLogin _client;
    private readonly CancellationTokenSource _cancel;
    private readonly CancellationToken _token;
    private bool _ready;
    private bool _polling;
    public Guid Id { get; }

    public LoginAttempt(Guid id, string userAgent, CancellationToken session)
    {
        Id = id;
        _client = new QrLogin(userAgent);
        _cancel = CancellationTokenSource.CreateLinkedTokenSource(session);
        _token = _cancel.Token;
    }

    public async Task<string> GenerateImageAsync()
    {
        var url = await _client.GenerateAsync(_token);
        _token.ThrowIfCancellationRequested();
        using var data = QRCodeGenerator.GenerateQrCode(url, QRCodeGenerator.ECCLevel.M);
        using var image = new PngByteQRCode(data);
        var png = image.GetGraphic(8);
        _ready = true;
        return "data:image/png;base64," + Convert.ToBase64String(png);
    }

    public async Task<string> PollAsync(CoreWebView2CookieManager manager)
    {
        _token.ThrowIfCancellationRequested();
        if (!_ready || _polling) throw new OperationCanceledException();
        _polling = true;
        try
        {
            var state = await _client.PollAsync(_token);
            _token.ThrowIfCancellationRequested();
            if (state != "confirmed") return state;

            // Stage all cookies before committing the session. Never accept cookies from the UI.
            var cookies = _client.Cookies.Where(c => !c.Expired &&
                c.Domain.TrimStart('.').Equals("bilibili.com", StringComparison.OrdinalIgnoreCase) &&
                c.Path == "/").Select(c =>
            {
                var cookie = manager.CreateCookie(c.Name, c.Value, ".bilibili.com", "/");
                cookie.IsSecure = true;
                cookie.IsHttpOnly = c.HttpOnly || c.Name == "SESSDATA";
                if (c.Expires != DateTime.MinValue) cookie.Expires = c.Expires.ToUniversalTime();
                return cookie;
            }).ToList();
            if (!cookies.Any(c => c.Name == "SESSDATA" && c.Value.Length > 0))
                throw new InvalidOperationException();
            // Stay on the UI thread until authChanged is sent. A close or refresh
            // must not interrupt a committed session between these writes and the profile reload.
            foreach (var cookie in cookies.OrderBy(c => c.Name == "SESSDATA"))
                manager.AddOrUpdateCookie(cookie);
            return "confirmed";
        }
        finally
        {
            _polling = false;
        }
    }

    public void Dispose()
    {
        _cancel.Cancel();
        _cancel.Dispose();
        _client.Dispose();
    }
}
