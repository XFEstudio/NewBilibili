using System.Text.Json;
using Xunit;

namespace NewBilibili.Tests;

public class WindowRouteTests
{
    [Theory]
    [InlineData("watch", "https://www.bilibili.com/video/BV1234567890/")]
    [InlineData("watch", "https://www.bilibili.com/video/BV1234567890/?p=7&t=113")]
    [InlineData("watch", "https://www.bilibili.com/video/BV1234567890/?t=9")]
    [InlineData("watch", "ep74?t=356")]
    [InlineData("room", "9001")]
    public void MediaRoutesRoundTripAsLocalFragments(string page, string query)
    {
        var route = WindowRoute.Create(page, query, true);
        var hash = route.PlayerHash();
        Assert.StartsWith("#player=", hash);
        Assert.DoesNotContain("https://", hash);
        using var doc = JsonDocument.Parse(Uri.UnescapeDataString(hash[8..]));
        Assert.Equal(page, doc.RootElement.GetProperty("page").GetString());
        Assert.Equal(query, doc.RootElement.GetProperty("query").GetString());
        Assert.Throws<ArgumentException>(() => WindowRoute.Create(page, query, false));
    }

    [Theory]
    [InlineData("home", "")]
    [InlineData("space", "3747563154968468")]
    [InlineData("season", "7777")]
    [InlineData("settings", "")]
    [InlineData("search", "作者 & 视频")]
    public void BrowsingStaysInTheLibrary(string page, string query)
    {
        Assert.Equal(query, WindowRoute.Create(page, query, false).Query);
        Assert.Throws<ArgumentException>(() => WindowRoute.Create(page, query, true));
    }

    [Theory]
    [InlineData("home", "https://other.invalid")]
    [InlineData("watch", "https://other.invalid/video/BV1234567890/")]
    [InlineData("watch", "https://www.bilibili.com/video/BV1234567890/?t=3&junk=1")]
    [InlineData("watch", "https://www.bilibili.com/video/BV1234567890/\n")]
    [InlineData("watch", "ep0123")]
    [InlineData("room", "9999999999999999")]
    [InlineData("space", "-12")]
    [InlineData("search", "")]
    [InlineData("unknown", "")]
    public void UnknownOrMalformedRoutesAreNeverRouted(string page, string query)
    {
        Assert.Throws<ArgumentException>(() => WindowRoute.Create(page, query, true));
        Assert.Throws<ArgumentException>(() => WindowRoute.Create(page, query, false));
    }
}
