using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace NewBilibili;

internal static class QualityCapture
{
    // Only injected in an offscreen private guest WebView. Exercise the same quality action
    // as the menu, then check actual decoded dimensions, not just the selected label.
    private const string Sample = """
        (() => {
          const probe = window.__newbilibiliQualityProbe;
          const video = document.querySelector('.cinema video:not(.standby)');
          if (!video || !probe?.list || (!probe.run && video.currentTime < 1.5)) return null;
          // The stream reports coded width (e.g. 844), the DOM reports display width (845).
          const sizeMatches = track => Math.abs(track.width - video.videoWidth) <= 2 &&
            Math.abs(track.height - video.videoHeight) <= 2;
          const now = performance.now();
          if (!probe.run) {
            if (video.paused || video.readyState < 3) return null;
            const tracks = probe.list();
            const initial = tracks.find(sizeMatches);
            const other = tracks.find(t => t.width && t.height && !sizeMatches(t));
            if (!initial || !other || !video.src.startsWith('blob:'))
              return {failure:'Two distinct DASH video resolutions required',
                width:video.videoWidth, height:video.videoHeight, dash:video.src.startsWith('blob:'),
                tracks:tracks.map(({id,width,height})=>({id,width,height}))};
            const run = probe.run = {video, src:video.src, targets:[other, initial], step:0,
              start:now, time:video.currentTime, audio:video.webkitAudioDecodedByteCount,
              frames:video.getVideoPlaybackQuality().totalVideoFrames, events:[]};
            for (const type of ['loadstart','emptied','waiting','pause','seeking','error','ended'])
              video.addEventListener(type, () => run.events.push({type, time:video.currentTime}));
          }
          const run = probe.run;
          const target = run.targets[run.step];
          const q = video.getVideoPlaybackQuality();
          const same = run.video === video && run.src === video.src;
          const drift = Math.abs((now-run.start)/1000 - (video.currentTime-run.time));
          const state = {
            elapsedMs:Math.round(now-run.start), time:video.currentTime, drift, same,
            width:video.videoWidth, height:video.videoHeight, selected:probe.selected(), label:probe.current(),
            step:run.step, target:target.id, targetSize:[target.width,target.height],
            leveler:video.dataset.leveling, volume:video.volume, audioBytes:video.webkitAudioDecodedByteCount, videoBytes:video.webkitVideoDecodedByteCount,
            frames:q.totalVideoFrames, dropped:q.droppedVideoFrames, events:run.events,
            notice:document.querySelector('.toast')?.textContent,
            paused:video.paused, ready:video.readyState, loading:!!document.querySelector('.center-play.loading')
          };
          if (!same || video.error || run.events.length || state.loading || state.paused || drift > .5)
            return {...state, failure:'Playback interrupted'};
          if (run.requested && state.selected !== target.id && now - run.requested > 1500)
            return {...state, failure:'Quality selection rejected'};
          if (!run.requested) {
            probe.choose(target.id);
            run.requested = now;
          } else if (sizeMatches(target) && state.selected === target.id) {
            run.matched ??= video.currentTime;
            if (video.currentTime - run.matched >= 1 && state.audioBytes > run.audio && state.frames > run.frames) {
              if (++run.step === run.targets.length) return {...state, passed:true};
              run.audio = state.audioBytes;
              run.frames = state.frames;
              run.matched = undefined;
              run.requested = false;
            }
          } else run.matched = undefined;
          return state;
        })()
        """;

    public static async Task<bool> RunAsync(CoreWebView2 web, string path, CancellationToken ct)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var samples = new List<JsonElement>();
        bool passed = false;
        for (int i = 0; i < 240; ++i)
        {
            await Task.Delay(175, ct);
            if (!BrowserPolicy.IsAppPage(web.Source)) continue;
            var sample = JsonSerializer.Deserialize<JsonElement>(await web.ExecuteScriptAsync(Sample));
            if (sample.ValueKind != JsonValueKind.Object) continue;
            samples.Add(sample);
            passed = sample.TryGetProperty("passed", out var value) && value.GetBoolean();
            if (passed || sample.TryGetProperty("failure", out _)) break;
        }
        await File.WriteAllTextAsync(Path.ChangeExtension(path, ".json"), JsonSerializer.Serialize(samples), ct);
        if (passed)
        {
            await web.ExecuteScriptAsync("window.__newbilibiliQualityProbe?.showMenu?.()");
            const string menu = """
                (() => {
                  const panel = document.querySelector('.quality-menu');
                  if (!panel) return null;
                  const rect = panel.getBoundingClientRect();
                  return {
                    bounds: [rect.x,rect.y,rect.width,rect.height], scale: devicePixelRatio,
                    scrollable: panel.scrollHeight > panel.clientHeight,
                    rows: Array.from(panel.querySelectorAll('button'), button => {
                      const box = button.getBoundingClientRect();
                      const tag = button.querySelector('span')?.getBoundingClientRect();
                      const hit = document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
                      return {id:button.dataset.quality, text:button.innerText, badge:button.querySelector('span')?.innerText,
                        visible:button.contains(hit), fits:button.scrollWidth<=button.clientWidth &&
                          (!tag || (tag.top>=box.top && tag.bottom<=box.bottom && tag.right<=box.right))};
                    })
                  };
                })()
                """;
            for (int i = 0; i < 20; i++)
            {
                await Task.Delay(220, ct);
                var result = await web.ExecuteScriptAsync(menu);
                if (result == "null") continue;
                await File.WriteAllTextAsync(Path.ChangeExtension(path, ".menu.json"), result, ct);
                break;
            }
        }
        await using var image = File.Create(path);
        await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
        return passed;
    }
}
