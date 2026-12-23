using System.Net;

namespace NewBilibili.Core.Api;

// The caller supplies a cookie-free, non-redirecting client. The renderer never
// chooses a local path or supplies video URLs.
public sealed class MediaFiles(HttpClient client)
{
    public Task<string> SaveImageAsync(string url, string folder, CancellationToken ct)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme != "https" ||
            !uri.IsDefaultPort || uri.UserInfo.Length != 0 ||
            !(uri.IdnHost.EndsWith(".hdslb.com", StringComparison.OrdinalIgnoreCase) ||
              uri.IdnHost.EndsWith(".biliimg.com", StringComparison.OrdinalIgnoreCase)))
            throw new InvalidOperationException("图片地址无效");
        return SaveAsync(uri, folder, "哔哩哔哩-" + DateTime.Now.ToString("yyyyMMdd-HHmmss"), false, null, ct);
    }

    public async Task<string> SaveVideoAsync(PlaybackStreams info, string title, string folder,
        IProgress<int>? progress, CancellationToken ct)
    {
        foreach (var url in info.Mp4)
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || !PlaybackApi.IsMediaOrigin(uri) || !uri.IsDefaultPort)
                continue;
            try
            {
                return await SaveAsync(uri, folder, "视频-" + title + "-" + info.Label, true, progress, ct)
                    .ConfigureAwait(false);
            }
            catch (Exception e) when (!ct.IsCancellationRequested && e is HttpRequestException or OperationCanceledException or InvalidDataException) { }
        }
        throw new InvalidOperationException("没有可下载的完整 MP4，请稍后重试");
    }

    private static string Extension(byte[] head, bool video)
    {
        if (video && head.AsSpan(4, 4).SequenceEqual("ftyp"u8)) return ".mp4";
        if (!video)
        {
            if (head[0] == 0xff && head[1] == 0xd8 && head[2] == 0xff) return ".jpg";
            if (head[0] == 137 && head.AsSpan(1, 7).SequenceEqual("PNG\r\n\x1a\n"u8)) return ".png";
            if (head.AsSpan(0, 3).SequenceEqual("GIF"u8)) return ".gif";
            if (head.AsSpan(0, 4).SequenceEqual("RIFF"u8) && head.AsSpan(8, 4).SequenceEqual("WEBP"u8)) return ".webp";
            if (head.AsSpan(4, 8).SequenceEqual("ftypavif"u8)) return ".avif";
        }
        throw new InvalidDataException();
    }

    private async Task<string> SaveAsync(Uri uri, string folder, string name, bool video,
        IProgress<int>? progress, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(35));
        using var response = await client.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, timeout.Token).ConfigureAwait(false);
        if (response.StatusCode != HttpStatusCode.OK) throw new HttpRequestException();
        var length = response.Content.Headers.ContentLength;
        var limit = video ? 32L << 30 : 100L << 20;
        if (length > limit || length is < 12) throw new InvalidDataException();
        await using var input = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
        byte[] buffer = new byte[81920];
        await input.ReadExactlyAsync(buffer.AsMemory(0, 12), timeout.Token).ConfigureAwait(false);
        var ext = Extension(buffer, video);
        var invalid = Path.GetInvalidFileNameChars();
        var stem = string.Concat(name.Where(c => !invalid.Contains(c) && !char.IsControl(c)).Take(100)).TrimEnd(' ', '.');
        Directory.CreateDirectory(folder);
        var temp = Path.Combine(folder, Guid.NewGuid().ToString("N") + ".part");
        try
        {
            await using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true))
            {
                long total = 0;
                int count = 12, last = 0;
                while (count != 0)
                {
                    total += count;
                    if (total > limit) throw new InvalidDataException();
                    timeout.CancelAfter(TimeSpan.FromSeconds(35));
                    await output.WriteAsync(buffer.AsMemory(0, count), timeout.Token).ConfigureAwait(false);
                    if (length is > 0 && total * 100 / length.Value > last)
                        progress?.Report(last = (int)(total * 100 / length.Value));
                    count = await input.ReadAsync(buffer, timeout.Token).ConfigureAwait(false);
                }
                if (length != null && total != length) throw new InvalidDataException();
            }
            ct.ThrowIfCancellationRequested();
            for (var index = 0; ; index++)
            {
                var path = Path.Combine(folder, stem + (index == 0 ? "" : $" ({index})") + ext);
                try { File.Move(temp, path); return path; }
                catch (IOException) when (File.Exists(path) && index < 999) { }
            }
        }
        finally { File.Delete(temp); }
    }
}
