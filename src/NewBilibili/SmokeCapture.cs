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

    public static async Task<bool> PlayAsync(CoreWebView2 web, string path, CancellationToken ct)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        const string read = """
            (() => {
              const v = document.querySelector('video');
              const q = v?.getVideoPlaybackQuality();
              const box = selector => {
                const b = document.querySelector(selector)?.getBoundingClientRect();
                return b && [b.x,b.y,b.width,b.height];
              };
              return {
                live: !!document.querySelector('.ex-room'),
                local: location.origin === 'https://app.newbilibili.local',
                viewport: [innerWidth,innerHeight,devicePixelRatio],
                cache: document.querySelector('.cinema')?.dataset.cache,
                divider: box('.watch-boundary'), info: box('.watch-info'), buttons: box('.reactions'),
                screen: box('video'), controls: box('.deck'), composer: box('.dm-bar'),
                send: box('.dm-send'), volumeBox: box('.volume-number'), author: box('.creator-panel'),
                related: box('.watch-side'), intro: box('.intro'), comments: box('.watch-comments'),
                overflow: document.documentElement.scrollWidth > innerWidth,
                ready: v?.readyState, playing: !!v && !v.paused, time: v?.currentTime ?? 0,
                leveler: v?.dataset.leveling, volume: v?.volume, display: document.querySelector('.volume-number input')?.value,
                rate: v?.playbackRate, duration: v?.duration,
                frames: q?.totalVideoFrames ?? 0, dropped: q?.droppedVideoFrames,
                audioBytes: v?.webkitAudioDecodedByteCount, videoBytes: v?.webkitVideoDecodedByteCount,
                dimensions: [v?.videoWidth, v?.videoHeight],
                buffered: v?.buffered.length && v.buffered.end(v.buffered.length-1),
                quality: document.querySelector('.resolution')?.innerText,
                mediaSource: v?.src.startsWith('blob:'), danmaku: document.querySelectorAll('.dm-layer span').length,
                failure: document.querySelector('.video-failure, .ex-room [role=alert], .blank p')?.textContent,
                error: v?.error?.code, text: document.body?.innerText.slice(0,420)
              }
            })()
            """;
        var timer = Stopwatch.StartNew();
        var samples = new List<JsonElement>();
        var captured = false;
        double? firstPlay = null;
        double? playingSince = null;
        double? soughtAt = null;

        async Task Capture()
        {
            await using var image = File.Create(path);
            await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
        }
        while (timer.Elapsed < TimeSpan.FromSeconds(40))
        {
            await Task.Delay(500, ct);
            if (!BrowserPolicy.IsAppPage(web.Source)) continue;
            var sample = JsonSerializer.Deserialize<JsonElement>(await web.ExecuteScriptAsync(read));
            if (sample.ValueKind != JsonValueKind.Object) continue;
            var values = sample.EnumerateObject().ToDictionary(p => p.Name, p => p.Value);
            values["elapsedMs"] = JsonSerializer.SerializeToElement(timer.ElapsedMilliseconds);
            samples.Add(JsonSerializer.SerializeToElement(values));
            var seconds = sample.GetProperty("time").GetDouble();
            if (sample.TryGetProperty("playing", out var playing) && playing.GetBoolean() && seconds > 0)
                firstPlay ??= seconds;
            if (firstPlay != null) playingSince ??= timer.Elapsed.TotalSeconds;
            if (!captured && seconds - firstPlay > 1.15 && sample.GetProperty("frames").GetInt32() > 0)
            {
                await Capture();
                captured = true;
            }
            if (captured && timer.Elapsed.TotalSeconds - playingSince > 10 && seconds - firstPlay >= 8)
            {
                if (sample.GetProperty("live").GetBoolean() || sample.GetProperty("duration").ValueKind != JsonValueKind.Number ||
                    sample.GetProperty("duration").GetDouble() < 90) break;
                if (soughtAt == null)
                {
                    // Only this private off-screen renderer. Exercise rate and a cold seek beyond the buffer.
                    await web.ExecuteScriptAsync("const probeVideo = document.querySelector('video'); " +
                        "probeVideo.playbackRate = 1.5; probeVideo.currentTime = 73;");
                    soughtAt = timer.Elapsed.TotalSeconds;
                }
                else if (seconds > 86 && timer.Elapsed.TotalSeconds - soughtAt > 9) break;
            }
            if (sample.TryGetProperty("failure", out _) && timer.Elapsed.TotalSeconds > 6) break;
        }
        if (!captured) await Capture();
        await File.WriteAllTextAsync(Path.ChangeExtension(path, ".json"), JsonSerializer.Serialize(samples), ct);
        return captured && samples.Count > 1 && samples[^1].GetProperty("playing").GetBoolean() &&
            timer.Elapsed.TotalSeconds - playingSince >= 9 &&
            samples[^1].GetProperty("local").GetBoolean() && !samples[^1].GetProperty("overflow").GetBoolean() &&
            samples[^1].GetProperty("frames").GetInt32() > 20 &&
            samples[^1].GetProperty("time").GetDouble() - samples[0].GetProperty("time").GetDouble() > 3 &&
            (soughtAt == null || samples[^1].GetProperty("time").GetDouble() > 86);
    }

    // Exercise the same preview lifecycle in a private, muted guest window, with no pointer injection.
    public static async Task<bool> PreviewAsync(CoreWebView2 web, string path, CancellationToken ct)
    {
        await web.ExecuteScriptAsync("""
            window.__newbilibiliPreviewProbe.hover(document.querySelector('.video-card').dataset.bvid)
            """);
        const string sample = """
            (() => {
              const v = document.querySelector('.hover-preview video')
              const b = document.querySelector('.video-card .watch').getBoundingClientRect()
              return {time:v?.currentTime || 0, muted:v?.muted, error:v?.error?.code,
                frames:v?.getVideoPlaybackQuality().totalVideoFrames || 0, playing:!!v && !v.paused,
                count:document.querySelectorAll('.hover-preview').length,
                messages:document.querySelectorAll('.hover-preview .dm-layer span').length,
                bounds:[b.x,b.y,b.width,b.height,devicePixelRatio]}
            })()
            """;
        var rows = new List<JsonElement>();
        var saved = false;
        for (int i = 0; i < 55; i++)
        {
            await Task.Delay(400, ct);
            var row = JsonSerializer.Deserialize<JsonElement>(await web.ExecuteScriptAsync(sample));
            rows.Add(row);
            if (row.GetProperty("time").GetDouble() < 2 || !row.GetProperty("playing").GetBoolean()) continue;
            if (!saved || row.GetProperty("messages").GetInt32() > 0)
            {
                await using var image = File.Create(path);
                await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
                saved = true;
                if (row.GetProperty("messages").GetInt32() > 0) break;
            }
            if (row.GetProperty("time").GetDouble() > 9) break;
        }
        await web.ExecuteScriptAsync("window.__newbilibiliPreviewProbe.hover()");
        await Task.Delay(250, ct);
        rows.Add(JsonSerializer.Deserialize<JsonElement>(await web.ExecuteScriptAsync(sample)));
        await File.WriteAllTextAsync(Path.ChangeExtension(path, ".preview.json"), JsonSerializer.Serialize(rows), ct);
        return saved && rows[^1].GetProperty("count").GetInt32() == 0 &&
            rows[^2].GetProperty("muted").GetBoolean() && rows[^2].GetProperty("frames").GetInt32() > 0;
    }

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
