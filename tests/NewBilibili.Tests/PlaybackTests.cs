using System.Net;
using System.Text.Json;
using NewBilibili.Core.Api;
using Xunit;

namespace NewBilibili.Tests;

public sealed class PlaybackTests
{
    private const string Bv = "BV1234567890";
    private static string Nav => Response(new { wbi_img = new
    {
        img_url = "https://i0.hdslb.com/" + new string('1',32) + ".png",
        sub_url = "https://i0.hdslb.com/" + new string('2',32) + ".png"
    }});
    private const string Ok = """{"code":0}""";
    private static string Response(object data) => JsonSerializer.Serialize(new { code = 0, data });

    // No account, CDN or API requests leave this handler, including actions that spend coins.
    private sealed class Stub(params string[] responses) : HttpMessageHandler
    {
        public List<(HttpMethod Method, string Path, string? Form)> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var uri = request.RequestUri!;
            Assert.Equal("https://api.bilibili.com", uri.GetLeftPart(UriPartial.Authority));
            Requests.Add((request.Method, uri.PathAndQuery,
                request.Content == null ? null : await request.Content.ReadAsStringAsync(ct)));
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(responses[Requests.Count - 1]) };
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task MobileSelectsHtml5WithoutChangingDesktopOrAllowingRestrictedTracks(bool mobile)
    {
        var stub = new Stub(Nav, Response(new { is_drm = true }));
        using var http = new HttpClient(stub);
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            new PlaybackApi(http).GetStreamsAsync(Bv, 3, 0, 80, false, default, mobile));
        Assert.Equal(mobile, stub.Requests.Last().Path.Contains("platform=html5"));
    }

    [Fact]
    public async Task OrientationUsesEachPartAndFallsBackToDecodedSizeForMissingDimensions()
    {
        var stub = new Stub(Response(new
        {
            bvid = Bv, aid = 42, title = "方向", dimension = new { width = 1080, height = 1920 },
            pages = new object[] {
                new { cid = 1 },
                new { cid = 2, dimension = new { width = 1920, height = 1080 } },
                new { cid = 3, dimension = new { width = 1920, height = 1080, rotate = 90 } },
                new { cid = 4, dimension = new { width = 1080, height = 1080 } },
                new { cid = 5, dimension = new { width = 0, height = 1920 } }
            }
        }));
        using var http = new HttpClient(stub);
        var details = await new PlaybackApi(http).GetDetailsAsync(Bv, 0, default);
        Assert.Equal(new bool?[] { true, false, true, false, null }, details.Parts.Select(part => part.Portrait));
    }

    [Fact]
    public async Task MultiPartArchivePreservesPerPartIdsAndIgnoresForeignRedirects()
    {
        var stub = new Stub(Response(new
        {
            bvid = Bv, aid = 42, title = "分集", owner = new { name = "作者", mid = 15 },
            desc = "介绍", stat = new { like = 35, reply = 7, favorite = 6 },
            redirect_url = "https://www.bilibili.com.invalid/bangumi/play/ep34",
            pages = new[] { new { cid = 3L, part = "第一部分", page = 1, duration = 13 },
                            new { cid = 12345678901, part = "第二部分", page = 2, duration = 18 } }
        }));
        using var http = new HttpClient(stub);
        var details = await new PlaybackApi(http).GetDetailsAsync(Bv, 0, default);
        Assert.Equal((35, 7, 6), (details.Likes, details.Replies, details.Favorites));
        Assert.Equal("介绍", details.Description);
        Assert.Equal(new PlaybackPart(12345678901, 2, "第二部分", 18, 0, Bv, 42), details.Parts[1]);
        Assert.Equal("/x/web-interface/view?bvid=" + Bv, Assert.Single(stub.Requests).Path);
    }

    [Fact]
    public async Task OfficialEpisodeRedirectUsesNumericIdAndCurrentEpisode()
    {
        var stub = new Stub(Response(new { redirect_url = "https://www.bilibili.com/bangumi/play/ep222?from=test" }),
            """
            {"code":0,"result":{"title":"示例","episodes":[
              {"id":221,"aid":41,"cid":81,"bvid":"BV1234567891","title":"1","duration":130000},
              {"id":222,"aid":42,"cid":82,"bvid":"BV1234567890","title":"2","long_title":"第二集","duration":126490}
            ]}}
            """);
        using var http = new HttpClient(stub);
        var details = await new PlaybackApi(http).GetDetailsAsync(Bv, 0, default);
        Assert.Equal(222, details.EpId);
        Assert.Equal(42, details.Aid);
        Assert.Equal(127, details.Video.Duration);
        Assert.Equal(Bv, details.Video.Bvid);
        Assert.Equal("2 第二集", details.Parts[1].Title);
        Assert.Equal("/pgc/view/web/season?ep_id=222", stub.Requests[1].Path);
    }

    [Fact]
    public async Task DashPreservesAdvertisedTiersAndAuthorizedCodecVariantsWithSafeUrls()
    {
        const string valid = "https://a.bilivideo.com/path.m4s?test=1&v=2";
        static object Track(int id, string codec, string url, string index = "71-300", string[]? backups = null)
            => new
            {
                id, codecs = codec, base_url = url, backup_url = backups,
                width = 854, height = 480, bandwidth = 400000,
                segment_base = new { initialization = "0-70", index_range = index }
            };
        var stub = new Stub(Nav, Response(new
        {
            timelength = 42001, quality = 80,
            accept_quality = new[] {120, 116, 80, 64, 32, 16},
            accept_description = new[] {"4K 超高清", "1080P 60帧"},
            support_formats = new[] { new { quality = 80, new_description = "1080P 高清" },
                                      new { quality = 32, new_description = "480P 标清" } },
            dash = new
            {
                video = new[]
                {
                    Track(80, "hev1.1.22", valid),
                    Track(80, "av01.0.08M.08", valid),
                    Track(80, "hvc1.1.6.L120.90", valid),
                    Track(80, "avc1.640033", valid),
                    Track(64, "unknown.1", valid),
                    Track(64, "avc1.64001F", "https://a.bilivideo.com.attacker.invalid/"),
                    Track(64, "avc1.64001F", valid, "80-1"),
                    Track(32, "avc1.64001F", "http://cdn.bilivideo.com/video", backups:
                        ["https://evil@a.bilivideo.com/", "https://a.bilivideo.com:8000/", valid, valid]),
                    Track(16, "avc1.64001E", valid)
                },
                audio = new[] { new { id = 30232, codecs = "mp4a.40.2", bandwidth = 90000,
                    baseUrl = "https://x.bilivideo.cn/audio", SegmentBase = new { Initialization = "0-40", indexRange = "41-500" } } }
            }
        }));
        using var http = new HttpClient(stub);
        var streams = await new PlaybackApi(http).GetStreamsAsync(Bv, 123, 0, 80, false, default);
        Assert.Equal(42.001, streams.Duration);
        Assert.Equal(80, streams.Quality);
        Assert.Equal("1080P 高清", streams.Label);
        Assert.Equal(new[] { 120, 116, 80, 64, 32, 16 }, streams.Qualities.Select(q => q.Id));
        Assert.Equal(new[] { 120, 116 }, streams.Qualities.Where(q => q.NeedVip).Select(q => q.Id));
        Assert.Equal("720P 准高清", streams.Qualities.Single(q => q.Id == 64).Label);
        Assert.Equal(4, streams.Video.Count(v => v.Id == 80));
        Assert.DoesNotContain(streams.Video, v => v.Id is 120 or 116 or 64);
        var backup = streams.Video.Single(v => v.Id == 32);
        Assert.Equal(valid, Assert.Single(backup.Urls));
        Assert.Equal("71-300", backup.Index);
        Assert.Equal("0-40", Assert.Single(streams.Audio).Init);
        Assert.Empty(streams.Mp4);
        Assert.StartsWith("/x/player/wbi/playurl?", stub.Requests[1].Path);
        Assert.Contains("w_rid=", stub.Requests[1].Path);
        Assert.Contains("fnval=4048", stub.Requests[1].Path);
        Assert.Contains("fourk=1", stub.Requests[1].Path);
    }

    [Fact]
    public async Task FallsBackToSingleMp4WhenDashIsMissing()
    {
        var stub = new Stub(Response(new { }), Response(new {accept_quality = new[] {120, 80, 64}}), Response(new
        {
            format = "mp4720", quality = 64, timelength = 42000,
            durl = new[] { new { url = "https://cdn.bilivideo.com/a.mp4" } }
        }));
        using var http = new HttpClient(stub);
        var streams = await new PlaybackApi(http).GetStreamsAsync(Bv, 44, 0, 64, false, default);
        Assert.Empty(streams.Video);
        Assert.Equal(64, streams.Quality);
        Assert.Equal("https://cdn.bilivideo.com/a.mp4", Assert.Single(streams.Mp4));
        Assert.Equal(new[] {120, 80, 64}, streams.Qualities.Select(q => q.Id));
        Assert.True(streams.Qualities.Single(q => q.Id == 80).DashOnly);
        Assert.False(streams.Qualities.Single(q => q.Id == 64).DashOnly);
        Assert.Equal(3, stub.Requests.Count);
        Assert.StartsWith("/x/player/playurl?", stub.Requests[1].Path);
        Assert.Contains("qn=64", stub.Requests[2].Path);
        Assert.Contains("fnval=1&platform=html5", stub.Requests[2].Path);
    }

    [Theory]
    [InlineData("""{"code":0,"result":{"is_drm":true}}""")]
    [InlineData("""{"code":0,"result":{"is_preview":1}}""")]
    [InlineData("""{"code":-10403,"message":"sensitive"}""")]
    public async Task NeverRetriesProtectedOrRestrictedEpisodesWithAnotherFormat(string response)
    {
        var stub = new Stub(response);
        using var http = new HttpClient(stub);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            new PlaybackApi(http).GetStreamsAsync(null, 19, 40, 0, false, default));
        Assert.DoesNotContain("sensitive", error.Message);
        Assert.StartsWith("/pgc/player/web/playurl?ep_id=40&cid=19", Assert.Single(stub.Requests).Path);
    }

    [Fact]
    public async Task RelatedFiltersSelfAndAdsAndCommentPaginationPreservesLargeIds()
    {
        static object Related(string bvid, bool ad = false) =>
            new { bvid, title = "示例", owner = new { name = "用户", mid = 11 }, is_ad = ad };
        var stub = new Stub(Response(new[] { Related(Bv), Related("BV1234567891", true), Related("BV1234567892") }),
            Response(new { page = new { size = 1, count = 4 }, replies = new[] {
                new { rpid_str = "987654321123456789", mid = 44, member = new { uname = "用户" },
                    content = new { message = "这是一条评论" }, like = 15 }
            } }));
        using var http = new HttpClient(stub);
        var api = new PlaybackApi(http);
        Assert.Equal("BV1234567892", Assert.Single(await api.GetRelatedAsync(Bv, default)).Bvid);
        var comments = await api.GetCommentsAsync(44, 1, default);
        Assert.Equal("2", comments.Next);
        Assert.Equal("987654321123456789", Assert.Single(comments.Items).Id);
    }

    [Fact]
    public async Task FetchesThreadPreviewsAndPagesWithoutRoundingReplyOrParentIds()
    {
        const string root = "987654321123456789";
        const string parent = "987654321123456790";
        var child = new
        {
            rpid = 987654321123456791L, root_str = root, parent_str = parent, parent = 99,
            mid = 1, member = new { uname = "小白" }, content = new { message = "回复 @楼下 :确实" }
        };
        var stub = new Stub(
            Response(new { page = new { size = 20, count = 100 }, replies = new[] {
                new { rpid_str = root, count = 42, rcount = 32, content = new { message = "主题" }, replies = new[] { child } }
            } }),
            Response(new { page = new { size = 2, count = 5 }, replies = new object[] {
                new { rpid_str = parent, root_str = root, parent_str = root, content = new { message = "楼下" } }, child
            } }),
            Response(new { page = new { size = 2, count = 5 }, replies = new[] {
                new { rpid = 10, root_str = "9", content = new { message = "其他楼" } }
            } }));
        using var http = new HttpClient(stub);
        var api = new PlaybackApi(http);
        var comments = await api.GetCommentsAsync(44, 1, default);
        Assert.Null(comments.Next); // A guest may see a short list.
        var thread = Assert.Single(comments.Items);
        Assert.Equal(32, thread.ReplyCount);
        Assert.Null(thread.Parent);
        var preview = Assert.Single(thread.Preview);
        Assert.Equal("987654321123456791", preview.Id);
        Assert.Equal(parent, preview.Parent);
        Assert.Equal("小白", preview.Name);
        var page = await api.GetRepliesAsync(44, root, 2, default);
        Assert.Equal("3", page.Next);
        Assert.Equal(root, page.Items[0].Parent);
        Assert.Equal(page.Items[0].Id, page.Items[1].Parent);
        Assert.Equal(preview.Text, page.Items[1].Text);
        Assert.Empty(page.Items[1].Preview);
        Assert.Equal("/x/v2/reply/reply?type=1&oid=44&root=" + root + "&pn=2&ps=20", stub.Requests[1].Path);
        Assert.Empty((await api.GetRepliesAsync(44, root, 3, default)).Items);
    }

    [Fact]
    public async Task MainAndNestedCommentLikesPreserveTheReplyIdAndUseExplicitActions()
    {
        const string root = "987654321123456789";
        const string child = "987654321123456790";
        var content = new { message = "test" };
        var stub = new Stub(Response(new { replies = new[] {
            new { rpid_str = root, content, action = 1, replies = new[] { new { rpid_str = child, content, action = 0 } } }
        } }), Ok, Ok);
        using var http = new HttpClient(stub);
        var api = new PlaybackApi(http);
        var comment = Assert.Single((await api.GetCommentsAsync(44, 1, default)).Items);
        Assert.True(comment.Liked);
        Assert.False(Assert.Single(comment.Preview).Liked);
        await api.SetCommentLikeAsync(44, root, false, "token", default);
        await api.SetCommentLikeAsync(44, child, true, "token", default);
        Assert.Throws<InvalidOperationException>(() => { _ = api.SetCommentLikeAsync(44, "5&action=1", true, "token", default); });
        Assert.Equal(3, stub.Requests.Count);
        Assert.All(stub.Requests.Skip(1), r => {
            Assert.Equal(HttpMethod.Post, r.Method);
            Assert.Equal("/x/v2/reply/action", r.Path);
            Assert.Contains("csrf=token", r.Form);
        });
        Assert.Contains($"type=1&oid=44&rpid={root}&action=0", stub.Requests[1].Form);
        Assert.Contains($"type=1&oid=44&rpid={child}&action=1", stub.Requests[2].Form);
    }

    [Fact]
    public async Task PicturesAndEmotesPreserveGifSourcesAndRejectForeignHosts()
    {
        var pictures = new[] { new { img_src = "//i1.hdslb.com/comment.gif" }, new { img_src = "https://example.com/a.png" } };
        var content = new { pictures, emote = new Dictionary<string, object> { ["[星]"] = new { url = "http://i1.hdslb.com/e.gif" } } };
        using var http = new HttpClient(new Stub(Response(new { replies = new[] { new { rpid = 1, content } } })));
        var comment = Assert.Single((await new PlaybackApi(http).GetCommentsAsync(44, 1, default)).Items);
        Assert.Equal("[图片]", comment.Text);
        Assert.Equal("https://i1.hdslb.com/comment.gif", Assert.Single(comment.Images!));
        Assert.Equal("https://i1.hdslb.com/e.gif", comment.Emotes!["[星]"]);
    }

    [Fact]
    public async Task ContentReportsUseSeparateTargetsAndNeverRepeatWrites()
    {
        var reasons = new[] { new { reason = 1, reason_text = "原因", scene_list = new[] { new { scene = 4 } } } };
        var stub = new Stub(Response(new { reason_list = reasons, tag_version = 2 }), Ok, Ok, Ok, Ok, "invalid");
        using var http = new HttpClient(stub);
        var api = new PlaybackApi(http);
        var option = Assert.Single(await api.ReportReasonsAsync("postAuthor", default));
        Assert.Equal(2, option.Version);
        const string target = "987654321123456789";
        Task<bool> Send(string kind, int reason = 1) =>
            api.SubmitReportAsync(kind, 12, 23, 34, target, reason, 2, null, "token", default);
        await Send("comment");
        await Send("danmaku");
        await Send("postAuthor");
        await Send("video");
        await Assert.ThrowsAsync<InvalidOperationException>(() => Send("user"));
        await Assert.ThrowsAsync<InvalidOperationException>(() => Send("danmaku", 25));
        await Assert.ThrowsAsync<InvalidOperationException>(() => Send("comment", 0));
        Assert.Equal(6, stub.Requests.Count);
        Assert.All(stub.Requests.Skip(1), r => {
            Assert.Equal(HttpMethod.Post, r.Method);
            Assert.Contains("csrf=token", r.Form);
        });
        Assert.Equal("/x/v2/reply/report", stub.Requests[1].Path);
        Assert.Contains($"oid=12&rpid={target}", stub.Requests[1].Form);
        Assert.Contains($"cid=23&dmid={target}", stub.Requests[2].Form);
        Assert.Contains("mid=34&reason=1&scene=4&tag_version=2", stub.Requests[3].Form);
        Assert.Contains("aid=12&tid=1", stub.Requests[4].Form);
        Assert.Contains("scene=1", stub.Requests[5].Form);
    }

    [Fact]
    public async Task QuoteLookupRejectsDeletedOrUnrelatedComments()
    {
        var found = Response(new { root = new { rpid = 10, oid = 44, root = 9, parent = 9, content = new { message = "原文" } } });
        var stub = new Stub(found, found, found, found, """{"code":12006,"message":"sensitive"}""");
        using var http = new HttpClient(stub);
        var api = new PlaybackApi(http);
        var original = await api.GetCommentDetailAsync(44, "9", "10", default);
        Assert.Equal("原文", original.Text);
        Assert.Equal("/x/v2/reply/detail?type=1&oid=44&root=10", Assert.Single(stub.Requests).Path);
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetCommentDetailAsync(44, "9", "11", default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetCommentDetailAsync(44, "8", "10", default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetCommentDetailAsync(88, "9", "10", default));
        var deleted = await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetCommentDetailAsync(44, "9", "10", default));
        Assert.Equal("原评论已删除或不可见", deleted.Message);
    }

    [Fact]
    public async Task DistinguishesNewCommentsDirectAndNestedRepliesAndNeverRetriesOnFailure()
    {
        const string root = "987654321123456789";
        const string parent = "987654321123456790";
        const string reply = "回复 @小明 :「内容」\n很好 & root=1";
        var stub = new Stub(Ok, Ok, Ok, "invalid");
        using var http = new HttpClient(stub);
        var api = new PlaybackApi(http);
        Assert.True(await api.AddCommentAsync(44, "新评论", null, null, "token", default));
        Assert.True(await api.AddCommentAsync(44, "新回复", root, root, "token", default));
        Assert.True(await api.AddCommentAsync(44, reply, root, parent, "token", default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.AddCommentAsync(44, reply, root, parent, "token", default));
        Assert.Equal(4, stub.Requests.Count);
        Assert.All(stub.Requests, req =>
        {
            Assert.Equal(HttpMethod.Post, req.Method);
            Assert.Equal("/x/v2/reply/add", req.Path);
            Assert.EndsWith("csrf=token", req.Form);
        });
        Assert.DoesNotContain("&root=", stub.Requests[0].Form);
        Assert.DoesNotContain("&parent=", stub.Requests[0].Form);
        Assert.Contains($"&root={root}&parent={root}&", stub.Requests[1].Form);
        Assert.Contains($"&root={root}&parent={parent}&", stub.Requests[2].Form);
        Assert.Contains("message=" + reply + "&plat=", WebUtility.UrlDecode(stub.Requests[2].Form));
    }

    [Fact]
    public async Task RejectsIncompleteOrInvalidThreadReferencesBeforeMakingRequests()
    {
        var stub = new Stub();
        using var http = new HttpClient(stub);
        var api = new PlaybackApi(http);
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetRepliesAsync(44, "2&oid=1", 1, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetRepliesAsync(44, "1", 0, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetCommentDetailAsync(44, "1", "3#foo", default));
        foreach (var (root, parent) in new[] { ("1", (string?)null), (null, "2"), ("", "2"), ("0", "2"), ("1", "foo") })
            await Assert.ThrowsAsync<InvalidOperationException>(() => api.AddCommentAsync(44, "消息", root, parent, "token", default));
        Assert.Empty(stub.Requests);
    }

    [Fact]
    public async Task FavoriteFoldersAreScopedToTheUserAndSelectedVideo()
    {
        var stub = new Stub(Response(new
        {
            list = new[]
            {
                new { id = 8, mid = 4, title = "默认", media_count = 12, fav_state = 1 },
                new { id = 9, mid = 4, title = "旅行", media_count = 21, fav_state = 0 },
                new { id = 10, mid = 5, title = "其他", media_count = 31, fav_state = 1 }
            }
        }));
        using var http = new HttpClient(stub);
        var folders = await new PlaybackApi(http).GetFavoriteFoldersAsync(4, 12345678901, default);
        Assert.Equal(new[] { new FavoriteFolder(8, "默认", 12, true), new FavoriteFolder(9, "旅行", 21, false) }, folders);
        Assert.EndsWith("?type=2&rid=12345678901&up_mid=4", Assert.Single(stub.Requests).Path);
    }

    [Fact]
    public async Task EachActionMakesOneFormPostAndNeverReplaysAnUnconfirmedAction()
    {
        var stub = new Stub(Response(new { like = true, favorite = false }), Ok, Ok, Ok, Ok, Ok, "<html>error</html>");
        using var http = new HttpClient(stub);
        var api = new PlaybackApi(http);
        Assert.Equal(new VideoActions(true, false), await api.GetActionsAsync(5, default));
        Assert.True(await api.SetLikeAsync(5, false, "test", default));
        Assert.True(await api.SetFavoriteAsync(5, 42, true, "test", default));
        Assert.True(await api.AddCoinAsync(5, 2, "test", default));
        Assert.True(await api.ReportAsync(5, 12, 321, "test", default));
        Assert.True(await api.AddCommentAsync(5, "ok&x=y", "test", default));
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => api.AddCoinAsync(5, 1, "test", default));
        Assert.Contains("未确认", error.Message);
        Assert.Equal(7, stub.Requests.Count);
        Assert.All(stub.Requests.Skip(1), request =>
        {
            Assert.Equal(HttpMethod.Post, request.Method);
            Assert.DoesNotContain("test", request.Path);
            Assert.EndsWith("csrf=test", request.Form);
        });
        Assert.Contains("like=2", stub.Requests[1].Form);
        Assert.Contains("add_media_ids=42", stub.Requests[2].Form);
        Assert.Contains("multiply=2&select_like=0", stub.Requests[3].Form);
        Assert.Contains("cid=12&progress=321", stub.Requests[4].Form);
        Assert.Contains("message=ok%26x%3Dy", stub.Requests[5].Form);
    }

    [Theory]
    [InlineData("https://node.mcdn.bilivideo.cn:8082/test", true)]
    [InlineData("https://cdn.bilivideo.com:8082/test", false)]
    [InlineData("https://node.mcdn.bilivideo.cn:8000/test", false)]
    [InlineData("https://node.mcdn.bilivideo.cn.invalid:8082/test", false)]
    [InlineData("https://user@node.mcdn.bilivideo.cn:8082/test", false)]
    [InlineData("http://node.mcdn.bilivideo.cn:8082/test", false)]
    public void AllowsOnlyTheSpecificAdditionalMediaOrigin(string url, bool allowed) =>
        Assert.Equal(allowed, PlaybackApi.IsMediaOrigin(new Uri(url)));

    [Fact]
    public async Task InvalidInputCannotSendAnyRequest()
    {
        var stub = new Stub();
        using var http = new HttpClient(stub);
        var api = new PlaybackApi(http);
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetDetailsAsync("BV12&cid=123", 0, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.GetStreamsAsync(Bv, 0, 0, 0, false, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.SetLikeAsync(1, true, "", default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.SetFavoriteAsync(1, 0, true, "test", default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.AddCoinAsync(1, 3, "test", default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => api.AddCommentAsync(1, " ", "test", default));
        Assert.Empty(stub.Requests);
    }
}
