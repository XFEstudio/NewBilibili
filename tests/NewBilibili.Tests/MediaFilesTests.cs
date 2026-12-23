using System.Net;
using System.Text;
using NewBilibili.Core.Api;
using Xunit;

namespace NewBilibili.Tests;

public sealed class MediaFilesTests : IDisposable
{
    private readonly string _folder = Path.Combine(Path.GetTempPath(), "NewBilibili-" + Guid.NewGuid().ToString("N"));

    private sealed class Stub : HttpMessageHandler
    {
        public readonly List<Uri> Requests = [];
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.False(request.Headers.Contains("Cookie"));
            var uri = request.RequestUri!;
            Requests.Add(uri);
            var content = uri.AbsolutePath switch
            {
                "/picture" => "GIF89a-AnimImage",
                "/good" => "0000ftypisom-Video",
                _ => "<html>failure</html>"
            };
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new ByteArrayContent(Encoding.ASCII.GetBytes(content))
            });
        }
    }

    [Fact]
    public async Task SavesOriginalImagesWithoutOverwritingAndBlocksExternalUrls()
    {
        var stub = new Stub();
        using var client = new HttpClient(stub);
        var files = new MediaFiles(client);
        foreach (var invalid in new[] { "https://i0.hdslb.com.example.org/picture", "file:///picture", "https://x.biliimg.com:8080/picture" })
            await Assert.ThrowsAsync<InvalidOperationException>(() => files.SaveImageAsync(invalid, _folder, default));
        Assert.Empty(stub.Requests);
        const string url = "https://i2.hdslb.com/picture";
        var original = await files.SaveImageAsync(url, _folder, default);
        var second = await files.SaveImageAsync(url, _folder, default);
        Assert.EndsWith(".gif", original);
        Assert.Equal("GIF89a-AnimImage", File.ReadAllText(original));
        Assert.NotEqual(original, second);
        Assert.Equal(2, Directory.GetFiles(_folder).Length);
    }

    [Fact]
    public async Task RejectsErrorPagesUsesBackupAndKeepsPathsWithinFolder()
    {
        var stub = new Stub();
        using var client = new HttpClient(stub);
        var info = new PlaybackStreams(10, [], [],
            ["https://elsewhere.invalid/good", "https://a.bilivideo.com/bad", "https://b.bilivideo.com/good"],
            64, "720P", []);
        var path = await new MediaFiles(client).SaveVideoAsync(info, "../a/b", _folder, null, default);
        Assert.Equal(2, stub.Requests.Count);
        Assert.Equal(_folder, Path.GetDirectoryName(path));
        Assert.EndsWith(".mp4", path);
        Assert.Equal("0000ftypisom-Video", File.ReadAllText(path));
        Assert.Single(Directory.GetFiles(_folder));
    }

    public void Dispose()
    {
        if (!Directory.Exists(_folder)) return;
        foreach (var file in Directory.GetFiles(_folder)) File.Delete(file);
        Directory.Delete(_folder);
    }
}
