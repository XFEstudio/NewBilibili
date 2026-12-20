using System.Net;
using System.Text.Json;
using NewBilibili.Core.Api;
using Xunit;

namespace NewBilibili.Tests;

public sealed class ExploreTests
{
    private sealed class Stub(params object[] responses) : HttpMessageHandler
    {
        public List<(HttpMethod Method, Uri Uri, string? Body)> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Requests.Add((request.Method, request.RequestUri!, request.Content == null ? null : await request.Content.ReadAsStringAsync(ct)));
            var response = responses[Requests.Count - 1];
            if (response is Exception error) throw error;
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(response)) };
        }
    }

    private static object Ok(object data) => new { code = 0, data };
    private static async Task<JsonElement> Read(Stub handler, string source, long id = 0, string? cursor = null, string? query = null)
    {
        using var http = new HttpClient(handler);
        var value = await new ExploreApi(http).GetAsync(source, id, cursor, query, default);
        Assert.All(handler.Requests, req => Assert.Equal(ExploreApi.HostFor(source), req.Uri.GetLeftPart(UriPartial.Authority) + "/"));
        return JsonSerializer.SerializeToElement(value);
    }

    [Fact]
    public async Task ListsCollectionsAndSeriesAndResolvesVideoPages()
    {
        var video = new { bvid = "BV1234567890", title = "作品", pic = "//i1.hdslb.com/1.jpg", duration = 202, stat = new { view = 89 } };
        var archives = new[] { video };
        var index = new Stub(Ok(new { items_lists = new {
            page = new { total = 21 },
            seasons_list = new[] { new { meta = new { mid = 44, season_id = 1, title = "合集", total = 6 }, archives } },
            series_list = new[] { new { meta = new { mid = 44, series_id = 1, name = "系列", total = 7 }, archives } }
        }}));
        var result = await Read(index, "collections", 44);
        Assert.Equal("2", result.GetProperty("Next").GetString());
        Assert.Equal("合集", result.GetProperty("Items")[0].GetProperty("Title").GetString());
        Assert.Equal("系列", result.GetProperty("Items")[1].GetProperty("Title").GetString());
        Assert.Contains("mid=44&page_num=1", index.Requests[0].Uri.Query);
        foreach (var kind in new[] { "collection", "series" })
        {
            var stub = new Stub(Ok(new { archives, page = new { total = 63 } }));
            var page = await Read(stub, kind, 44, "2", "1");
            Assert.Equal("3", page.GetProperty("Next").GetString());
            Assert.Contains(kind == "series" ? "series_id=1&pn=2" : "season_id=1&page_num=2", stub.Requests[0].Uri.Query);
            Assert.Equal(video.bvid, page.GetProperty("Items")[0].GetProperty("Bvid").GetString());
            await Assert.ThrowsAsync<ArgumentException>(() => Read(new Stub(), kind, 44, "1", "3&mid=5"));
        }
    }

    [Fact]
    public async Task SpaceTimelineReadsWordsRichTextAndEmoji()
    {
        var author = new { mid = 44, name = "UP" };
        var nodes = new object[] { new { text = "早安" }, new { orig_text = "[星星]", emoji = new { icon_url = "//i0.hdslb.com/star.gif" } } };
        var post = new { type = "DYNAMIC_TYPE_WORD", id_str = "1234567890123456789",
            modules = new { module_author = author, module_dynamic = new { desc = new { rich_text_nodes = nodes } } } };
        var stub = new Stub(Ok(new { items = new[] { post } }));
        var row = (await Read(stub, "spacePosts", 44)).GetProperty("Items")[0];
        Assert.Equal("早安[星星]", row.GetProperty("Text").GetString());
        Assert.Equal("https://i0.hdslb.com/star.gif", row.GetProperty("Emotes").GetProperty("[星星]").GetString());
        Assert.Contains("feed/space?host_mid=44", stub.Requests[0].Uri.PathAndQuery);
    }

    [Fact]
    public async Task LiveOnlyIncludesRealRoomsAndDiscardsTrackingUrls()
    {
        static object Room(int roomid, bool ad = false) =>
            new { roomid, is_ad = ad, title = "正在直播", cover = "//i0.hdslb.com/photo.jpg", link = "https://example.com" };
        var index = new Stub(Ok(new
        {
            recommend_room_list = new[] { Room(112), Room(113, true) },
            room_list = new[] { new { list = new[] { Room(112), Room(114), Room(-1) } } }
        }));
        var result = await Read(index, "live");
        Assert.Equal(2, result.GetArrayLength());
        Assert.Equal(114, result[1].GetProperty("Id").GetInt32());
        Assert.DoesNotContain("example.com", result.GetRawText());
    }

    [Fact]
    public async Task RoomFiltersBadSourcesPrefersFragmentedMp4AndKeepsRealQuality()
    {
        static object Track(string format, string cdn) => new
        {
            format_name = format,
            codec = new[] { new {
                codec_name = "avc", current_qn = 250, accept_qn = new[] { 250, 10000 },
                base_url = "/test.m3u8?", url_info = new[] { new { host = cdn, extra = "data=ok" } }
            }}
        };
        var playurl = new
        {
            g_qn_desc = new[] { new { qn = 250, desc = "超清" }, new { qn = 400, desc = "蓝光" } },
            stream = new[] { new {
                protocol_name = "http_hls", format = new[] {
                    Track("ts","https://fallback.bilivideo.com"), Track("fmp4","https://media.bilivideo.com"),
                    Track("fmp4","https://media.bilivideo.com.example.com"), Track("fmp4","http://insecure.bilivideo.com"),
                    Track("fmp4","https://credentials@media.bilivideo.com"), Track("flv","https://flv.bilivideo.com")
                }
            }}
        };
        var response = new Stub(Ok(new { live_status = 1, uid = 40, playurl_info = new { playurl } }));
        var result = await Read(response, "room", 99, query: "10000");
        Assert.Equal(250, result.GetProperty("Current").GetInt32());
        Assert.Equal(1, result.GetProperty("Qualities").GetArrayLength());
        var urls = result.GetProperty("Urls");
        Assert.Equal(2, urls.GetArrayLength());
        Assert.Equal("https://media.bilivideo.com/test.m3u8?data=ok", urls[0].GetString());
        Assert.Contains("room_id=99", Assert.Single(response.Requests).Uri.Query);
    }

    [Fact]
    public async Task LiveChatMergesAndDeduplicatesRoomsWithoutAccountIdentifiers()
    {
        var row = new { text = "开播啦", timeline = "2026-12-18 18:00:00", uid = 176, nickname = "观众" };
        var data = await Read(new Stub(Ok(new { room = new[] { row }, admin = new[] { row } })), "liveChat", 777);
        Assert.Equal(1, data.GetArrayLength());
        Assert.Equal("开播啦", data[0].GetProperty("Text").GetString());
        Assert.DoesNotContain("176", data.GetRawText());
    }

    [Fact]
    public async Task LiveSendRequiresCsrfAndNeverRepeatsAnAmbiguousPost()
    {
        var stub = new Stub(new HttpRequestException());
        using var client = new HttpClient(stub);
        var api = new ExploreApi(client);
        await Assert.ThrowsAsync<ArgumentException>(() => api.LiveSendAsync(777,"弹幕","",default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.LiveSendAsync(777,"A&B","csrf_test",default));
        var request = Assert.Single(stub.Requests);
        Assert.Equal(HttpMethod.Post, request.Method);
        Assert.Equal("https://api.live.bilibili.com/msg/send", request.Uri.AbsoluteUri);
        Assert.Contains("roomid=777", request.Body);
        Assert.Contains("msg=A%26B", request.Body);
        Assert.Contains("csrf=csrf_test", request.Body);
    }

    [Fact]
    public async Task OfflineAndLockedRoomsReturnActionableErrors()
    {
        var offline = await Assert.ThrowsAsync<InvalidOperationException>(() => Read(new Stub(Ok(new {live_status = 0})), "room", 42));
        Assert.Contains("暂未开播", offline.Message);
        var locked = await Assert.ThrowsAsync<InvalidOperationException>(() => Read(new Stub(Ok(new {live_status = 1, is_locked = true})), "room", 42));
        Assert.Contains("无法观看", locked.Message);
    }

    [Fact]
    public async Task CatalogAndEpisodesDiscardArbitraryNavigationUrls()
    {
        var data = await Read(new Stub(Ok(new { has_next = 1, list = new[]
            { new { season_id = 11, title = "剧集", link = "https://evil.example", cover = "https://evil.example/photo" }}})),
            "bangumi", cursor: "2", query: "4");
        Assert.Equal("3", data.GetProperty("Next").GetString());
        Assert.DoesNotContain("evil.example", data.GetRawText());
        var row = new { title = "剧集", episodes = new[] { new {id = 1, title = "序"}, new {id = 0, title = "无效"} } };
        var season = await Read(new Stub(new { code = 0, result = row }), "season", 11);
        Assert.Equal(1, season.GetProperty("Episodes").GetArrayLength());
    }

    [Fact]
    public async Task OnlyExactCreatorMatchesAreUsedForRecentWorks()
    {
        static object Creator(int mid, string bvid) => new
        {
            mid, res = new[] { new { title = "新作", bvid, duration = "03:07", dm = 21 } }
        };
        var stub = new Stub(Ok(new { result = new[] {Creator(1,"BV1234567891"),Creator(2,"BV1234567892")} }));
        var data = await Read(stub, "recent", id: 2, query: "A&B");
        Assert.Contains("keyword=A%26B", stub.Requests[0].Uri.Query);
        var rows = data.GetProperty("Items");
        Assert.Equal(1, rows.GetArrayLength());
        Assert.Equal("BV1234567892", rows[0].GetProperty("Bvid").GetString());
        Assert.Equal(187, rows[0].GetProperty("Duration").GetInt32());
    }

    [Fact]
    public async Task OnlyMatchingHonestUploadsAreReturned()
    {
        var img = new
        {
            img_url = "https://i0.hdslb.com/" + new string('a', 32) + ".png",
            sub_url = "https://i0.hdslb.com/" + new string('e', 32) + ".png"
        };
        static object Upload(int mid) => new { mid, author = "作者", bvid = "BV123456789" + mid, title = "稿件" };
        var stub = new Stub(new { code = -101, data = new { wbi_img = img } },
            Ok(new { page = new { count = 31 }, list = new { vlist = new[] {Upload(1), Upload(2)} } }));
        var data = await Read(stub, "uploads", 2);
        var url = stub.Requests[1].Uri.Query;
        Assert.Matches(@"^\?mid=2&order=pubdate&pn=1&ps=30&wts=\d+&w_rid=[a-f0-9]{32}$", url);
        Assert.Equal("2", data.GetProperty("Next").GetString());
        Assert.Equal(1, data.GetProperty("Items").GetArrayLength());
        Assert.Equal(2, data.GetProperty("Items")[0].GetProperty("Mid").GetInt64());
    }

    [Fact]
    public async Task TimelineHandlesMixedMediaRepostsAndLargeOffsetsWithoutFollowingUserSuppliedLinks()
    {
        const string offset = "12345678901234567891";
        static object Post(int n, string type, object? media = null, object? orig = null,
            bool ad = false, string? additional = null) => new
        {
            id_str = n.ToString(), type = "DYNAMIC_TYPE_" + type, orig,
            modules = new
            {
                module_author = new { name = "作者", mid = 12, pub_ts = 1778889999 },
                module_dynamic = new { desc = new { text = "动态正文" }, major = media, additional = new { type = additional } },
                module_ad = ad ? new { id = 1 } : null
            }
        };
        var archive = new { bvid = "BV1234567890", title = "标题", jump_url = "https://example.org" };
        var video = Post(77, "AV", new { type = "MAJOR_TYPE_ARCHIVE", archive });
        var promoted = Post(88, "AV", new { type = "MAJOR_TYPE_ARCHIVE", archive }, ad: true);
        var index = new Stub(Ok(new
        {
            has_more = true, offset,
            items = new[]
            {
                Post(1, "WORD"),
                Post(2, "DRAW", new { type = "MAJOR_TYPE_DRAW", draw = new { items = new[]
                    { new { src = "//i2.hdslb.com/post.jpg" }, new { src = "https://example.org/photo" } } } }),
                Post(3, "FORWARD", orig: video),
                Post(4, "FORWARD", orig: promoted),
                Post(5, "WORD", additional: "ADDITIONAL_TYPE_GOODS"),
                Post(6, "PGC", new { type = "MAJOR_TYPE_PGC", pgc = new { epid = 33, title = "新番" } }),
                Post(7, "LIVE_RCMD", new { type = "MAJOR_TYPE_LIVE_RCMD", live_rcmd = new {
                    content = JsonSerializer.Serialize(new { live_play_info = new { room_id = 123 } }) } }),
                Post(8, "OPUS", new { type = "MAJOR_TYPE_OPUS", opus = new {
                    title = "日记", summary = new { text = "正文" }, pics = new[] { new {url = "//i0.hdslb.com/p.jpg"} } } }),
                promoted
            }
        }));
        var data = await Read(index, "allPosts", cursor: "12345678901234567892");
        Assert.Equal(offset, data.GetProperty("Next").GetString());
        Assert.EndsWith("?type=all&offset=12345678901234567892", Assert.Single(index.Requests).Uri.Query);
        var items = data.GetProperty("Items");
        Assert.Equal(6, items.GetArrayLength());
        Assert.Equal("动态正文", items[0].GetProperty("Text").GetString());
        Assert.Equal("https://i2.hdslb.com/post.jpg", items[1].GetProperty("Images")[0].GetString());
        Assert.Equal("BV1234567890", items[2].GetProperty("Original").GetProperty("Media").GetProperty("Bvid").GetString());
        Assert.Equal(33, items[3].GetProperty("Media").GetProperty("EpisodeId").GetInt64());
        Assert.Equal(123, items[4].GetProperty("Media").GetProperty("RoomId").GetInt64());
        Assert.Equal("日记\n正文", items[5].GetProperty("Text").GetString());
        Assert.DoesNotContain("example.org", data.GetRawText());
    }

    [Fact]
    public async Task MessageIdsPreservePrecisionAndOnlyKnownVideoIdsAreRoutable()
    {
        static object Row(string id, string url) => new { id, user = new { nickname = "UP" }, item = new { source_content = "你好", uri = url } };
        var stub = new Stub(Ok(new
        {
            items = new[] {
                Row("123456789012345678", "https://www.bilibili.com/video/BV1234567890/?track=123"),
                Row("123456789012345679", "https://external.invalid/video/BV1234567890")
            },
            cursor = new { id = "123456789012345679", time = 12, is_end = false }
        }));
        var data = await Read(stub, "reply", cursor: "123456789012345680:56");
        Assert.Equal("123456789012345679:12", data.GetProperty("Next").GetString());
        var items = data.GetProperty("Items");
        Assert.Equal("BV1234567890", items[0].GetProperty("Bvid").GetString());
        Assert.Null(items[1].GetProperty("Bvid").GetString());
        Assert.DoesNotContain("external.invalid", data.GetRawText());
        Assert.DoesNotContain("track=", data.GetRawText());
    }

    [Theory]
    [InlineData("room", 1, null, "1&id=3")]
    [InlineData("room", -1, null, null)]
    [InlineData("bangumi", 0, null, "6&path=test")]
    [InlineData("posts", 22, "x", null)]
    [InlineData("allPosts", 0, "2&type=external", null)]
    [InlineData("like", 0, "abc:123", null)]
    [InlineData("system", 0, "1#test", null)]
    [InlineData("https://www.bilibili.com", 0, null, null)]
    public async Task RejectsBadRoutesBeforeDispatch(string source, long id, string? cursor, string? query)
    {
        var stub = new Stub();
        await Assert.ThrowsAsync<ArgumentException>(() => Read(stub, source, id, cursor, query));
        Assert.Empty(stub.Requests);
    }

    [Fact]
    public async Task FollowAmbiguousPostIsNeverAutomaticallyRetried()
    {
        var stub = new Stub(new HttpRequestException());
        using var http = new HttpClient(stub);
        await Assert.ThrowsAsync<InvalidOperationException>(() => new ExploreApi(http).FollowAsync(22, false, "test&csrf", default));
        var req = Assert.Single(stub.Requests);
        Assert.Equal(HttpMethod.Post, req.Method);
        Assert.Equal("https://api.bilibili.com/x/relation/modify", req.Uri.AbsoluteUri);
        Assert.Contains("fid=22", req.Body);
        Assert.Contains("act=2", req.Body);
        Assert.Contains("csrf=test%26csrf", req.Body);
    }
}
