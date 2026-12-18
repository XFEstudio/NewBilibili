using System.Net;
using System.Text.Json;
using NewBilibili.Core.Api;
using Xunit;

namespace NewBilibili.Tests;

// These tests only talk to the in-memory handler, including all write requests.
public sealed class ApiTests
{
    private sealed class Stub(params string[] results) : HttpMessageHandler
    {
        public List<(HttpMethod Method, string Path, string? Body)> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var uri = request.RequestUri!;
            Assert.Equal("https://api.bilibili.com", uri.GetLeftPart(UriPartial.Authority));
            var body = request.Content == null ? null : await request.Content.ReadAsStringAsync(ct);
            Requests.Add((request.Method, uri.PathAndQuery, body));
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(results[Requests.Count - 1]) };
        }
    }

    private static string Response(object data) => JsonSerializer.Serialize(new { code = 0, data });

    [Fact]
    public async Task FollowingRequiresFollowedUploaderAndOriginalVideoAndKeepsPreciseCursor()
    {
        static object Card(string bvid, bool? following = true, string type = "DYNAMIC_TYPE_AV", long owner = 25,
            bool goods = false, string major = "MAJOR_TYPE_ARCHIVE")
            => new
            {
                type,
                modules = new
                {
                    module_author = new { mid = 25, name = "星空", following, pub_ts = 1766666666 },
                    module_dynamic = new
                    {
                        additional = goods ? new { type = "ADDITIONAL_TYPE_GOODS" } : null,
                        major = new
                        {
                            type = major,
                            archive = new
                            {
                                bvid, owner = new { mid = owner }, title = "观测",
                                duration_text = "01:02:15", cover = "//i0.hdslb.com/test.jpg",
                                stat = new { play = "3.8万", danmaku = "902" }
                            }
                        }
                    }
                }
            };

        const string offset = "913245612349876543";
        var handler = new Stub(Response(new
        {
            items = new[]
            {
                Card("BV1234567890"), Card("BV1234567890"), Card("BV1234567891", false),
                Card("BV1234567892", null), Card("BV1234567893", type: "DYNAMIC_TYPE_FORWARD"),
                Card("BV1234567894", owner: 99), Card("BV1234567895", goods: true),
                Card("BV1234567896", major: "MAJOR_TYPE_LIVE"),
            },
            has_more = true, offset
        }), Response(new { items = Array.Empty<object>(), has_more = true, offset }));
        using var client = new HttpClient(handler);
        var api = new BiliApi(client);
        var page = await api.GetVideosAsync("following", null, null, 0, default);
        Assert.Equal(offset, page.Next);
        var video = Assert.Single(page.Items);
        Assert.Equal("BV1234567890", video.Bvid);
        Assert.True(video.Followed);
        Assert.Equal(3735, video.Duration);
        Assert.Equal(38000, video.Views);
        Assert.Equal(902, video.Danmaku);
        Assert.Equal("https://i0.hdslb.com/test.jpg", video.Cover);
        var next = await api.GetVideosAsync("following", page.Next, null, 0, default);
        Assert.Null(next.Next);
        Assert.EndsWith("?type=video&offset=" + offset, handler.Requests[1].Path);
    }

    [Fact]
    public async Task DiscoveryRejectsBusinessCardsAdsAlreadyFollowedAndNonVideos()
    {
        const string response = """
            {"code":0,"data":{"item":[
                {"goto":"av","bvid":"BV1234567890","owner":{"mid":1,"name":"A"},"title":"a","pic":"http://i2.hdslb.com/a.png"},
                {"goto":"av","bvid":"BV1234567891","owner":{"mid":2,"name":"B"},"title":"b","business_info":{}},
                {"goto":"av","bvid":"BV1234567892","owner":{"mid":3,"name":"C"},"title":"c","ad_info":{}},
                {"goto":"av","bvid":"BV1234567893","owner":{"mid":4,"name":"D"},"title":"d","is_ad":true},
                {"goto":"live","bvid":"BV1234567894","owner":{"mid":5,"name":"E"},"title":"e"},
                {"goto":"av","bvid":"BV1234567895","owner":{"mid":6,"name":"F"},"title":"f","is_followed":1},
                {"goto":"av","bvid":"BV1234567896","owner":{"mid":7,"name":"G"},"title":"g","rcmd_reason":{"content":"推广"}},
                {"goto":"av","bvid":"BV12&4567897","owner":{"mid":8,"name":"H"},"title":"h"}
            ]}}
            """;
        using var client = new HttpClient(new Stub(response));
        var page = await new BiliApi(client).GetVideosAsync("discover", null, null, 0, default);
        Assert.Equal("2", page.Next);
        Assert.Equal("https://i2.hdslb.com/a.png", Assert.Single(page.Items).Cover);
    }

    [Fact]
    public async Task SearchEscapesQueryStripsEmphasisAndRejectsForeignImages()
    {
        var handler = new Stub(Response(new
        {
            result = new[] { new
            {
                type = "video", bvid = "BV1234567890", mid = 10, author = "测试",
                title = "<em class=\"keyword\">A</em>&amp;B", pic = "//i0.hdslb.com.invalid/a.jpg", duration = "68:01"
            }},
            numPages = 3
        }));
        using var client = new HttpClient(handler);
        var page = await new BiliApi(client).GetVideosAsync("search", "3", "A&B#C", 0, default);
        Assert.Contains("keyword=A%26B%23C&page=3", Assert.Single(handler.Requests).Path);
        var video = Assert.Single(page.Items);
        Assert.Equal("A&B", video.Title);
        Assert.Equal(4081, video.Duration);
        Assert.Empty(video.Cover);
        Assert.Null(page.Next);
    }

    [Fact]
    public async Task HistoryResumesFromCursorAndMapsCompletedProgress()
    {
        const string response = """
            {"code":0,"data":{"cursor":{"max":8,"view_at":1234,"business":"pgc"},"list":[
                {"history":{"business":"archive","bvid":"BV1234567890","page":4},"author_mid":2,"author_name":"Z","title":"z","duration":120,"progress":-1},
                {"history":{"business":"pgc","epid":22},"author_mid":8,"author_name":"D","title":"d"}
            ]}}
            """;
        var handler = new Stub(response);
        using var client = new HttpClient(handler);
        var page = await new BiliApi(client).GetVideosAsync("history", "archive:10:5678", null, 0, default);
        Assert.Equal("pgc:8:1234", page.Next);
        Assert.EndsWith("&business=archive&max=10&view_at=5678", Assert.Single(handler.Requests).Path);
        Assert.Equal(2, page.Items.Count);
        Assert.Equal(22, page.Items[1].EpId);
        var video = page.Items[0];
        Assert.Equal(4, video.Part);
        Assert.Equal(120, video.Progress);
    }

    [Fact]
    public async Task WatchLaterResumesAtSelectedPart()
    {
        var row = new
        {
            title = "动画入门", bvid = "BV1234567890", owner = new { mid = 45, name = "小明" }, duration = 4500,
            page = new { page = 8, duration = 130 }, progress = 70
        };
        using var client = new HttpClient(new Stub(Response(new { list = new[] { row } })));
        var later = await new BiliApi(client).GetVideosAsync("later", null, null, 0, default);
        var video = Assert.Single(later.Items);
        Assert.Equal(8, video.Part);
        Assert.Equal(130, video.Duration);
        Assert.Equal(70, video.Progress);
    }

    [Fact]
    public async Task GuestsGetAnonymousProfileAndPrivateFeedFailsWithoutEchoingResponse()
    {
        const string error = """{"code":-101,"message":"private text"}""";
        using var client = new HttpClient(new Stub(error, error));
        var api = new BiliApi(client);
        Assert.False((await api.GetProfileAsync(default)).LoggedIn);
        var e = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            api.GetVideosAsync("following", null, null, 0, default));
        Assert.Contains("登录", e.Message);
        Assert.DoesNotContain("private text", e.Message);
    }

    [Fact]
    public async Task ProfileFollowingAndFavoritesKeepLargeIdsAndRejectUnavailableMedia()
    {
        const long mid = 3123456789123456;
        const long folderId = 4100012345;
        var handler = new Stub(
            Response(new { isLogin = true, mid, uname = "小明", level_info = new { current_level = 5 } }),
            Response(new { total = 65, list = new[] { new { mid = 45, uname = "演奏家" } } }),
            Response(new { list = new[] { new { id = folderId, title = "音乐", media_count = 4 } } }),
            """
            {"code":0,"data":{"has_more":false,"medias":[
                {"type":2,"attr":0,"upper":{"mid":45,"name":"演奏家"},"bv_id":"BV1234567890","title":"合奏","cnt_info":{"play":5678}},
                {"type":2,"attr":9,"upper":{"mid":45,"name":"演奏家"},"bvid":"BV1234567891","title":"已删除"},
                {"type":2,"attr":1,"upper":{"mid":45,"name":"演奏家"},"bvid":"BV1234567893","title":"已失效"},
                {"type":12,"attr":0,"upper":{"mid":45,"name":"演奏家"},"bvid":"BV1234567892","title":"音乐"}
            ]}}
            """);
        using var client = new HttpClient(handler);
        var api = new BiliApi(client);
        var profile = await api.GetProfileAsync(default);
        Assert.Equal(new Profile(true, mid, "小明", "", 5), profile);
        var creators = await api.GetFollowingAsync(profile.Mid, null, default);
        Assert.Equal(45, Assert.Single(creators.Items).Mid);
        Assert.Equal("2", creators.Next);
        var folder = Assert.Single(await api.GetFoldersAsync(profile.Mid, default));
        Assert.Equal(new Folder(folderId, "音乐", 4), folder);
        var videos = await api.GetVideosAsync("favorites", null, null, folder.Id, default);
        Assert.Null(videos.Next);
        Assert.Equal(5678, Assert.Single(videos.Items).Views);
        Assert.Contains("media_id=4100012345", handler.Requests.Last().Path);
    }

    [Theory]
    [InlineData("following", "1&host_mid=4")]
    [InlineData("history", "archive:1:2&business=live")]
    [InlineData("discover", "-1")]
    [InlineData("https://other.invalid", null)]
    public async Task InvalidSourceOrCursorCannotChangeTheRequest(string source, string? cursor)
    {
        var handler = new Stub();
        using var client = new HttpClient(handler);
        var api = new BiliApi(client);
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetVideosAsync(source, cursor, null, 0, default));
        Assert.Empty(handler.Requests);
    }

    [Fact]
    public async Task WatchLaterOnlyPostsOneSpecifiedVideoAndUsesBodyForCsrf()
    {
        const string ok = """{"code":0}""";
        var handler = new Stub(ok, Response(new
        {
            list = new[] { new { bvid = "BV1234567891", aid = 10 }, new { bvid = "BV1234567890", aid = 11 } }
        }), ok);
        using var client = new HttpClient(handler);
        var api = new BiliApi(client);
        await api.SetLaterAsync("BV1234567890", true, "test", default);
        await api.SetLaterAsync("BV1234567890", false, "test", default);
        Assert.Equal(3, handler.Requests.Count);
        Assert.Equal((HttpMethod.Post, "/x/v2/history/toview/add", "csrf=test&bvid=BV1234567890"), handler.Requests[0]);
        Assert.Equal(HttpMethod.Get, handler.Requests[1].Method);
        Assert.Equal((HttpMethod.Post, "/x/v2/history/toview/del", "csrf=test&aid=11"), handler.Requests[2]);
    }

    [Fact]
    public async Task WatchLaterCannotDeleteUnknownItemOrRetryOnUncertainResult()
    {
        var handler = new Stub(Response(new { list = Array.Empty<object>() }), "<html>error</html>");
        using var client = new HttpClient(handler);
        var api = new BiliApi(client);
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.SetLaterAsync("BV1234567890", false, "test", default));
        Assert.Equal(HttpMethod.Get, Assert.Single(handler.Requests).Method);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => api.SetLaterAsync("BV1234567890", true, "test", default));
        Assert.Contains("未确认", error.Message);
        Assert.Equal(2, handler.Requests.Count);
    }
}
