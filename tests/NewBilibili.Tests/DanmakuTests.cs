using System.Net;
using System.Text;
using NewBilibili.Core.Api;
using Xunit;

namespace NewBilibili.Tests;

public sealed class DanmakuTests
{
    private sealed class Stub(byte[] result) : HttpMessageHandler
    {
        public List<(HttpMethod Method, string Url, string? Body)> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var uri = request.RequestUri!;
            Assert.Equal("https://api.bilibili.com", uri.GetLeftPart(UriPartial.Authority));
            Requests.Add((request.Method, uri.PathAndQuery,
                request.Content == null ? null : await request.Content.ReadAsStringAsync(ct)));
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = uri.AbsolutePath == "/x/web-interface/nav" ? new StringContent("""
                    {"data":{"wbi_img":{
                        "img_url":"https://i0.hdslb.com/bfs/wbi/0123456789abcdef0123456789abcdef.png",
                        "sub_url":"https://i0.hdslb.com/bfs/wbi/fedcba9876543210fedcba9876543210.png"
                    }}}
                    """) : new ByteArrayContent(result)
            };
        }
    }

    [Fact]
    public async Task ReadsOnlySafeTextModesAndSortsByMilliseconds()
    {
        // DmSegMobileReply including unknown fields and an unsupported advanced comment.
        var handler = new Stub([
            10, 17, 16, 0xac, 0x02, 24, 5, 40, 0xff, 0xff, 0xff, 7, 58, 3, 0xe5, 0xa5, 0xbd, 72, 5,
            10, 5, 24, 7, 58, 1, 65,
            10, 7, 8, 89, 24, 1, 58, 1, 66,
            29, 1, 2, 3, 4
        ]);
        using var client = new HttpClient(handler);
        var list = await new DanmakuApi(client).GetAsync(44_123_456_789, 2, default);
        Assert.Equal(HttpMethod.Get, Assert.Single(handler.Requests).Method);
        Assert.Equal("/x/v2/dm/web/seg.so?type=1&oid=44123456789&segment_index=2", handler.Requests[0].Url);
        Assert.Collection(list,
            item => Assert.Equal(new DanmakuItem(0, 1, 0, "B", Id: "89"), item),
            item => Assert.Equal(new DanmakuItem(300, 5, 0xffffff, "好"), item));
    }

    [Fact]
    public async Task KeepsPerMessageSizeAndDefaultsMalformedSizesToStandard()
    {
        using var client = new HttpClient(new Stub([
            10, 9, 16, 1, 24, 1, 32, 18, 58, 1, 65,
            10, 9, 16, 2, 24, 1, 32, 36, 58, 1, 66,
            10, 9, 16, 3, 24, 5, 32, 99, 58, 1, 67
        ]));
        var rows = await new DanmakuApi(client).GetAsync(10, 1, default);
        Assert.Equal(new[] {18, 36, 25}, rows.Select(item => item.FontSize));
    }

    [Fact]
    public async Task SamplesHugeBurstsWithoutLosingTheTailOrSenderControls()
    {
        using var data = new MemoryStream();
        for (var i = 0; i < 210_000; i++) data.Write([10, 9, 8, 89, 24, 1, 58, 3, 65, 66, 67]);
        data.Write([10, 15, 16, 0x80, 0x7d, 24, 1, 58, 1, 68, 50, 3, 65, 66, 67, 64, 55]);
        using var client = new HttpClient(new Stub(data.ToArray()));
        var rows = await new DanmakuApi(client).GetAsync(10, 1, default);
        Assert.InRange(rows.Count, 2, 100);
        Assert.Equal(16000, rows[^1].Progress);
        Assert.Equal(55, rows[^1].Time);
        Assert.Equal(24, rows[^1].Sender!.Length);
    }

    [Theory]
    [InlineData(true, "op=1")]
    [InlineData(false, "op=2")]
    public async Task LikesUseStringIdsAndMakeOneWrite(bool add, string op)
    {
        var handler = new Stub(Encoding.UTF8.GetBytes("""{"code":0}"""));
        using var http = new HttpClient(handler);
        await new PlaybackApi(http).SetDanmakuLikeAsync(123, "9007199254740993", add, "mock", default);
        var call = Assert.Single(handler.Requests);
        Assert.Equal("/x/v2/dm/thumbup/add", call.Url);
        Assert.Equal(HttpMethod.Post, call.Method);
        Assert.Contains("oid=123", call.Body);
        Assert.Contains("dmid=9007199254740993", call.Body);
        Assert.Contains(op, call.Body);
    }

    [Theory]
    [InlineData("0A0908")]
    [InlineData("0AFFFFFFFFFFFFFFFFFFFF01")]
    [InlineData("0A04FFFFFFFF")]
    [InlineData("0A012F")]
    [InlineData("00")]
    public async Task InvalidFramesNeverOverrunTheEnclosingMessage(string hex)
    {
        using var client = new HttpClient(new Stub(Convert.FromHexString(hex)));
        await Assert.ThrowsAsync<InvalidOperationException>(() => new DanmakuApi(client).GetAsync(2, 1, default));
    }

    [Fact]
    public async Task InvalidSegmentsAndWritesAreRejectedBeforeAnyRequest()
    {
        var handler = new Stub([]);
        using var client = new HttpClient(handler);
        var api = new DanmakuApi(client);
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetAsync(1, 0, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetAsync(0, 1, default));
        foreach (var (time, mode, color, text, csrf) in new[] {
            (-1,1,255,"hello","ok"), (0,7,255,"hello","ok"), (0,1,0x1000000,"hi","ok"),
            (0,5,1,"","ok"), (0,5,1,"hi\nthere","ok"), (0,1,1,new string('a',101),"ok"), (0,1,1,"hi","")
        })
            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                api.SendAsync(2, 1, time, mode, color, text, csrf, default));
        Assert.Empty(handler.Requests);
    }

    [Fact]
    public async Task SendsOnlyTheRequestedPartWithMsAndPrivateFieldsInForm()
    {
        var handler = new Stub("""{"code":0,"data":{"dmid_str":"1234567"}}"""u8.ToArray());
        using var client = new HttpClient(handler);
        Assert.True(await new DanmakuApi(client).SendAsync(2, 7, 15555, 4, 0xff0044, "hi & +", "token", default));
        var post = Assert.Single(handler.Requests, r => r.Method == HttpMethod.Post);
        Assert.StartsWith("/x/v2/dm/post?", post.Url);
        Assert.Contains("w_rid=", post.Url);
        Assert.DoesNotContain("token", post.Url);
        var fields = post.Body!.Split('&');
        foreach (var value in new[] {"type=1", "aid=2", "oid=7", "msg=hi+%26+%2B",
                                    "progress=15555", "color=16711748", "mode=4", "csrf=token"})
            Assert.Contains(value, fields);
    }

    [Theory]
    [InlineData("bad response", "未确认")]
    [InlineData("""{"code":36703,"message":"private details"}""", "频繁")]
    [InlineData("""{"code":-111}""", "登录")]
    public async Task NoDuplicatePostOrEchoedServerContent(string payload, string hint)
    {
        var handler = new Stub(Encoding.UTF8.GetBytes(payload));
        using var client = new HttpClient(handler);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            new DanmakuApi(client).SendAsync(1, 2, 1000, 1, 255, "hello", "token", default));
        Assert.Contains(hint, error.Message);
        Assert.DoesNotContain("private", error.Message);
        Assert.Single(handler.Requests, r => r.Method == HttpMethod.Post);
    }
}
