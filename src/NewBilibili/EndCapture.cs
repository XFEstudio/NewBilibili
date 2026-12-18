using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace NewBilibili;

internal static class EndCapture
{
    private const string ReadState = """
        (() => {
          const v = document.querySelector('video');
          const all = selector => Array.from(document.querySelectorAll(selector));
          const names = selector => all(selector).map(b => b.innerText);
          const cards = names('.end-videos span');
          const related = names('.related strong');
          const lines = all('.dm-layer span').map(b => ({text:b.innerText, x:b.getBoundingClientRect().x,
            paused:b.getAnimations().every(a => a.playState === 'paused')}));
          const box = document.querySelector('.end-screen');
          const hit = all('.end-screen button').every(b => {
            const r = b.getBoundingClientRect();
            return b.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
          });
          return {ready: v?.readyState, duration:v?.duration, time:v?.currentTime, ended:v?.ended,
            lines, cards, related, hit, matching:cards.length>0 && cards.every((c,i)=>c===related[i]),
            covers: all('.end-videos img').filter(img => img.naturalWidth > 0).length,
            overlay:box && getComputedStyle(box).backgroundColor, error:v?.error?.code};
        })()
        """;

    // Exercise the natural ended event in the same muted, private WebView as the playback probe.
    public static async Task<bool> RunAsync(CoreWebView2 web, string path, CancellationToken ct)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        bool sought = false;
        var samples = new List<JsonElement>();
        int frozen = 0;
        for (int i = 0; i < 100; i++)
        {
            await Task.Delay(300, ct);
            if (!BrowserPolicy.IsAppPage(web.Source)) continue;
            var sample = JsonSerializer.Deserialize<JsonElement>(await web.ExecuteScriptAsync(ReadState));
            if (sample.ValueKind != JsonValueKind.Object || !sample.TryGetProperty("ready", out var ready)) continue;
            samples.Add(sample);
            if (!sought && ready.GetInt32() >= 2 && sample.GetProperty("duration").ValueKind == JsonValueKind.Number)
            {
                await web.ExecuteScriptAsync("""
                    (() => {
                      const v = document.querySelector('video');
                      v.currentTime = Math.max(0, v.duration - 3);
                      void v.play()
                    })()
                    """);
                sought = true;
            }
            if (sample.GetProperty("ended").GetBoolean() && sample.GetProperty("matching").GetBoolean()
                && sample.GetProperty("hit").GetBoolean() && ++frozen >= 6) break;
        }
        await using var image = File.Create(path);
        await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
        await File.WriteAllTextAsync(Path.ChangeExtension(path, ".json"), JsonSerializer.Serialize(samples), ct);
        if (frozen < 6) return false;
        var lines = samples[^1].GetProperty("lines");
        return lines.EnumerateArray().All(line => line.GetProperty("paused").GetBoolean())
            && samples.TakeLast(4).All(item => item.GetProperty("lines").GetRawText() == lines.GetRawText());
    }
}
