using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace NewBilibili;

internal sealed partial class AppWindow
{
    // Exercise both native bridges and the deployed React listeners. No input or
    // account activity: both renderers are muted, off-screen, and use the guest profile.
    private async Task<bool> ProbePairAsync(string bvid, string path, CancellationToken ct)
    {
        var main = _app.CoreWebView2;
        var mainPath = Path.ChangeExtension(path, "main.png");
        var listReady = await SmokeCapture.RunAsync(this, main, mainPath, ct);
        var query = $"https://www.bilibili.com/video/{bvid}/";
        static Task<string> Call(CoreWebView2 web, string method, object args) =>
            web.ExecuteScriptAsync("window.chrome.webview.postMessage(" +
                JsonSerializer.Serialize(new { id = -1, method, @params = args }) + ")");
        async Task<bool> WaitAsync(Func<Task<bool>> check)
        {
            for (int i = 0; i < 150; i++)
            {
                await Task.Delay(100, ct);
                if (await check()) return true;
            }
            return false;
        }
        await Call(main, "openPlayer", new { page = "watch", query });
        if (!await WaitAsync(() => Task.FromResult(_player?._routesReady == true))) return false;
        var child = _player!;
        var media = child._app.CoreWebView2;
        bool independent = child.Owner == null && child.Handle != Handle && child._main == this;
        bool playing = await SmokeCapture.PlayAsync(media, path, ct);
        bool listPreserved = await main.ExecuteScriptAsync(
            "!!document.querySelector('.video-card') && !document.querySelector('video')") == "true";
        bool playerOnly = await media.ExecuteScriptAsync(
            "!!document.querySelector('.show-main') && !document.querySelector('aside')") == "true";
        await media.ExecuteScriptAsync("window.probeVideoBefore = document.querySelector('video'); void 0");
        await Call(main, "openPlayer", new { page = "watch", query = query + "?t=2" });
        bool rerouted = await WaitAsync(async () => await media.ExecuteScriptAsync("""
            (() => {
              const video = document.querySelector('video');
              return video && video !== window.probeVideoBefore && !video.paused && video.currentTime > 2
            })()
            """) == "true");
        bool reused = _player == child && !child.IsDisposed;
        await Call(media, "openMain", new { page = "settings", query = "" });
        bool mainRouted = await WaitAsync(async () => await main.ExecuteScriptAsync(
            "!!document.querySelector('.settings') && !document.querySelector('video')") == "true");
        bool continuous = await media.ExecuteScriptAsync(
            "document.querySelector('video')?.paused === false") == "true";
        await Call(main, "closePlayer", new { });
        bool closed = await WaitAsync(() => Task.FromResult(_player == null && child.IsDisposed));
        bool survived = await main.ExecuteScriptAsync("!!document.querySelector('.settings')") == "true";
        await File.WriteAllTextAsync(Path.ChangeExtension(path, "dual.json"),
            JsonSerializer.Serialize(new { listReady, independent, playing, listPreserved, playerOnly,
                rerouted, reused, mainRouted, continuous, closed, survived }), ct);
        return listReady && independent && playing && listPreserved && playerOnly &&
            rerouted && reused && mainRouted && continuous && closed && survived;
    }
}
