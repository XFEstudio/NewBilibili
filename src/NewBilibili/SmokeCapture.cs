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
          const header = document.querySelector('.titlebar');
          const controls = [...document.querySelectorAll('.window-buttons button')];
          const search = document.querySelector('form.search');
          const region = element => element && getComputedStyle(element).getPropertyValue('-webkit-app-region');
          return {
            url: location.href,
            viewport: [innerWidth, innerHeight], dpr: devicePixelRatio,
            overflow: document.documentElement.scrollWidth > innerWidth,
            cards: document.querySelectorAll('.video-card').length,
            loaded: covers.filter(loaded).length,
            visibleCovers: visible.length, visibleLoaded: visible.filter(loaded).length,
            headerTop: header?.getBoundingClientRect().top,
            regions: [region(header), region(search), region(controls[0])],
            buttons: controls.map(button => button.title),
            automaticPaging: !!document.querySelector('.more-row') &&
              !document.querySelector('.more-row button.secondary'),
            primary: getComputedStyle(document.documentElement).getPropertyValue('--primary').trim(),
            ratioHidden: !document.querySelector('.ratio, .feed-summary') &&
              !document.body.innerText.includes('关注占比'),
            text: (document.body?.innerText ?? '').slice(0, 500)
          };
        })()
        """;

    public static async Task<bool> RunAsync(Form window, CoreWebView2 web, string path, CancellationToken ct)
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

        var view = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(snapshot) ?? [];
        var inset = window.PointToScreen(Point.Empty).Y - window.Top;
        view["nativeTopInsetPx"] = JsonSerializer.SerializeToElement(inset);
        view["dpi"] = JsonSerializer.SerializeToElement(window.DeviceDpi);
        ready &= inset >= 0 && inset <= window.LogicalToDeviceUnits(5) &&
                 view.TryGetValue("headerTop", out var top) && top.GetDouble() == 0 &&
                 view["buttons"].GetArrayLength() == 3 && view["ratioHidden"].GetBoolean() &&
                 view["automaticPaging"].GetBoolean() &&
                 !view["overflow"].GetBoolean();
        await File.WriteAllTextAsync(Path.ChangeExtension(path, ".json"), JsonSerializer.Serialize(view), ct);
        await using var stream = File.Create(path);
        await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
        return ready;
    }
}
