using System.Net;
using System.Text.Json;
using NewBilibili.Core.Api;
using Xunit;

namespace NewBilibili.Tests;

// Synthetic challenges only. No traffic leaves this test handler.
public sealed class QrLoginTests
{
    private const string Key = "00000000000000000000000000000000";
    private const string Scan = "https://account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key=" + Key;
    private const string Session = "SESSDATA=fixture; Domain=.bilibili.com; Path=/; Secure; HttpOnly";
    private const string Csrf = "bili_jct=fixture; Domain=.bilibili.com; Path=/; Max-Age=3600";

    private sealed class Stub(params HttpResponseMessage[] results) : HttpMessageHandler
    {
        public int Requests { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var uri = request.RequestUri!;
            Assert.Equal(HttpMethod.Get, request.Method);
            Assert.Equal("https://passport.bilibili.com", uri.GetLeftPart(UriPartial.Authority));
            var endpoint = Requests == 0 ? "generate" : "poll?qrcode_key=" + Key;
            Assert.Equal("/x/passport-login/web/qrcode/" + endpoint, uri.PathAndQuery);
            return Task.FromResult(results[Requests++]);
        }
    }

    private static HttpResponseMessage Reply(object data, params string[] headers)
    {
        var result = new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(JsonSerializer.Serialize(new { code = 0, data }))
        };
        foreach (var header in headers) result.Headers.TryAddWithoutValidation("Set-Cookie", header);
        return result;
    }

    private static HttpResponseMessage Challenge(string url = Scan, string key = Key) =>
        Reply(new { url, qrcode_key = key });

    [Fact]
    public async Task TransfersOnlyConfirmedBilibiliSessionCookiesAndDoesNotReplay()
    {
        var handler = new Stub(Challenge(), Reply(new { code = 86101 }, Session),
            Reply(new { code = 86090 }, Csrf),
            Reply(new { code = 0, url = "https://example.org/", refresh_token = "unused" }, Session, Csrf,
                "DedeUserID=42; Domain=bilibili.com; Path=/",
                "DedeUserID__ckMd5=test; Domain=example.org; Path=/",
                "sid=only-for-passport; Path=/", "analytics=unused; Domain=.bilibili.com; Path=/"));
        using var login = new QrLogin("Test/1", handler);
        await Assert.ThrowsAsync<InvalidOperationException>(() => login.PollAsync(default));
        Assert.Equal(Scan, await login.GenerateAsync(default));
        Assert.Empty(login.Cookies);
        Assert.Equal("waiting", await login.PollAsync(default));
        Assert.Empty(login.Cookies);
        Assert.Equal("scanned", await login.PollAsync(default));
        Assert.Empty(login.Cookies);
        Assert.Equal("confirmed", await login.PollAsync(default));
        Assert.Equal(3, login.Cookies.Count);
        Assert.Contains(login.Cookies, c => c.Name == "SESSDATA" && c.HttpOnly && c.Secure);
        Assert.Contains(login.Cookies, c => c.Name == "bili_jct" && c.Expires > DateTime.Now);
        Assert.Contains(login.Cookies, c => c.Name == "DedeUserID");
        Assert.Equal("confirmed", await login.PollAsync(default));
        Assert.Equal(4, handler.Requests);
        login.Dispose();
        Assert.Empty(login.Cookies);
        await Assert.ThrowsAsync<ObjectDisposedException>(() => login.PollAsync(default));
    }

    [Fact]
    public async Task ExpiryStopsPolling()
    {
        var handler = new Stub(Challenge(), Reply(new { code = 86038 }, Session, Csrf));
        using var login = new QrLogin("Test/1", handler);
        await login.GenerateAsync(default);
        Assert.Equal("expired", await login.PollAsync(default));
        Assert.Equal("expired", await login.PollAsync(default));
        Assert.Equal(2, handler.Requests);
        Assert.Empty(login.Cookies);
    }

    [Theory]
    [InlineData("https://example.org/login")]
    [InlineData("https://account.bilibili.com.evil.test/h5/account-h5/auth/scan-web?qrcode_key=" + Key)]
    [InlineData("https://other@account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key=" + Key)]
    [InlineData("http://account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key=" + Key)]
    [InlineData("https://account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key=different")]
    [InlineData(Scan + "&qrcode_key=other")]
    public async Task RestrictsScanTargetAndRequiresMatchingChallenge(string target)
    {
        using var login = new QrLogin("Test/1", new Stub(Challenge(target)));
        await Assert.ThrowsAsync<InvalidOperationException>(() => login.GenerateAsync(default));
        Assert.Empty(login.Cookies);
    }

    [Fact]
    public async Task RejectsUnusableOrInjectedChallengeKey()
    {
        using var login = new QrLogin("Test/1", new Stub(Challenge(Scan, Key + "&other=1")));
        await Assert.ThrowsAsync<InvalidOperationException>(() => login.GenerateAsync(default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => login.PollAsync(default));
    }

    [Fact]
    public async Task DoesNotImportStaleOrPartialCookies()
    {
        using var login = new QrLogin("Test/1", new Stub(Challenge(),
            Reply(new { code = 86101 }, Session),
            Reply(new { code = 0, url = "https://example.org/?SESSDATA=unexpected" }, Csrf)));
        await login.GenerateAsync(default);
        await login.PollAsync(default);
        await Assert.ThrowsAsync<InvalidOperationException>(() => login.PollAsync(default));
        Assert.Empty(login.Cookies);
    }

    [Fact]
    public async Task UnexpectedPollStatusNeverSignsInOrReturnsServerMessage()
    {
        using var login = new QrLogin("Test/1", new Stub(Challenge(),
            Reply(new { code = 123456, message = "sensitive" }, Session, Csrf)));
        await login.GenerateAsync(default);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => login.PollAsync(default));
        Assert.DoesNotContain("sensitive", error.Message);
        Assert.Empty(login.Cookies);
    }

    [Theory]
    [InlineData(200, "not-json")]
    [InlineData(200, "{\"code\":-412,\"message\":\"sensitive\"}")]
    [InlineData(302, "redirect")]
    [InlineData(429, "limited")]
    [InlineData(503, "unavailable")]
    public async Task HandlesTransportAndServiceErrors(int status, string content)
    {
        var response = new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(content) };
        var handler = new Stub(response);
        using var login = new QrLogin("Test/1", handler);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => login.GenerateAsync(default));
        Assert.DoesNotContain("sensitive", error.Message);
        Assert.Empty(login.Cookies);
        Assert.Equal(1, handler.Requests);
    }

    [Fact]
    public async Task CancellationBeforePollDoesNotContactServer()
    {
        var handler = new Stub(Challenge());
        using var login = new QrLogin("Test/1", handler);
        await login.GenerateAsync(default);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => login.PollAsync(new CancellationToken(true)));
        Assert.Empty(login.Cookies);
        Assert.Equal(1, handler.Requests);
    }
}
