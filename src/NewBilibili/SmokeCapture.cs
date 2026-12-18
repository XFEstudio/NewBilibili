using System.Diagnostics;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace NewBilibili;

internal static class SmokeCapture
{
    // Capture only the isolated guest renderer, never an existing desktop or browser surface.
    private const string ReadView = """
        (() => {
          const covers = [...document.querySelectorAll('.video-card img.cover')];
          const loaded = img => img.dataset.loaded === 'true' && img.complete && img.naturalWidth > 0;
          const visible = covers.filter(img => {
            const rect = img.getBoundingClientRect();
            return rect.top < innerHeight && rect.bottom > 0 && rect.width > 0;
          });
          return {
            url: location.href,
            viewport: [innerWidth, innerHeight], dpr: devicePixelRatio,
            overflow: document.documentElement.scrollWidth > innerWidth,
            cards: document.querySelectorAll('.video-card').length,
            loaded: covers.filter(loaded).length,
            visibleCovers: visible.length, visibleLoaded: visible.filter(loaded).length,
            ratio: document.querySelector('.ratio output')?.textContent,
            text: (document.body?.innerText ?? '').slice(0, 500)
          };
        })()
        """;

    public static async Task<bool> RunAsync(CoreWebView2 web, string path, CancellationToken ct)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var elapsed = Stopwatch.StartNew();
        int settle = 0;
        string snapshot;
        bool ready;
        do
        {
            await Task.Delay(500, ct);
            snapshot = await web.ExecuteScriptAsync(ReadView);
            using var doc = JsonDocument.Parse(snapshot);
            ready = doc.RootElement.ValueKind == JsonValueKind.Object &&
                    doc.RootElement.GetProperty("loaded").GetInt32() >= 6;
            if (ready && ++settle >= 2 &&
                (settle >= 6 || doc.RootElement.GetProperty("visibleLoaded").GetInt32() ==
                    doc.RootElement.GetProperty("visibleCovers").GetInt32()))
                break;
        } while (elapsed.Elapsed < TimeSpan.FromSeconds(40));

        await File.WriteAllTextAsync(Path.ChangeExtension(path, ".json"), snapshot, ct);
        await using var stream = File.Create(path);
        await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
        return ready;
    }
}
