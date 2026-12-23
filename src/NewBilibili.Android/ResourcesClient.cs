using System.Net;
using Android.Webkit;
using NewBilibili.Core.Api;
using WebView = Android.Webkit.WebView;

namespace NewBilibili;

// The WebView always stays on a packaged HTTPS origin. Media streams never use the
// authenticated API client. Preserve byte ranges for DASH, MP4 and seeking.
internal sealed class ResourcesClient(MainActivity activity, string agent) : WebViewClient
{
    internal const string Home = "https://app.newbilibili.local/index.html";
    private readonly HttpClient _media = new(new SocketsHttpHandler
    {
        UseCookies = false, AllowAutoRedirect = false, PooledConnectionLifetime = TimeSpan.FromMinutes(4)
    }) { Timeout = TimeSpan.FromSeconds(24) };
    public void Close() => _media.Dispose();
    public override bool ShouldOverrideUrlLoading(WebView? view, IWebResourceRequest? request) => true;

    private WebResourceResponse Saved(long id, string? range)
    {
        var resolver = activity.ContentResolver!;
        var collection = Android.Provider.MediaStore.Video.Media.ExternalContentUri!;
        using var cursor = resolver.Query(collection, ["_size"],
            "_id=? AND relative_path=? AND is_pending=0 AND owner_package_name=?",
            [id.ToString(), "Movies/NewBilibili/", activity.PackageName!], null);
        if (cursor?.MoveToFirst() != true) return Blocked();
        long size = cursor.GetLong(0), from = 0, to = size-1;
        var headers = new Dictionary<string,string> { ["Accept-Ranges"] = "bytes" };
        if (range != null)
        {
            if (!System.Net.Http.Headers.RangeHeaderValue.TryParse(range, out var parsed) ||
                parsed.Unit != "bytes" || parsed.Ranges.Count != 1) return Blocked();
            var bytes = parsed.Ranges.Single();
            from = bytes.From ?? Math.Max(0,size-(bytes.To ?? 0));
            if (bytes.From.HasValue) to = Math.Min(to,bytes.To ?? to);
            if (from > to) return Blocked();
            headers["Content-Range"] = $"bytes {from}-{to}/{size}";
        }
        headers["Content-Length"] = (to-from+1).ToString();
        var uri = Android.Content.ContentUris.WithAppendedId(collection,id);
        using var fd = resolver.OpenFileDescriptor(uri!, "r") ?? throw new IOException();
        using var duplicate = Android.OS.ParcelFileDescriptor.Dup(fd.FileDescriptor!);
        var file = new Microsoft.Win32.SafeHandles.SafeFileHandle((IntPtr)duplicate!.DetachFd(), true);
        var stream = new FileStream(file,FileAccess.Read);
        stream.Seek(from, SeekOrigin.Begin);
        return new("video/mp4", null, range == null ? 200 : 206, range == null ? "OK" : "Partial Content",
            headers, AtOffset(new SegmentStream(stream,to-from+1),from));
    }

    // WebView may issue InputStream.skip(start) even for a 206 response. Both
    // the file descriptor and the CDN stream already start at that byte.
    private static Stream AtOffset(Stream body, long from) =>
        from <= 0 ? body : new Android.Runtime.InputStreamInvoker(new RangeInput(body,from));

    private sealed class RangeInput(Stream body, long from)
        : Java.IO.FilterInputStream(body)
    {
        private long _prefix = from;
        public override long Skip(long count)
        {
            if (_prefix <= 0 || count <= 0) return base.Skip(count);
            long skipped = Math.Min(count, _prefix);
            _prefix -= skipped;
            return skipped;
        }
        public override int Read(byte[]? bytes, int offset, int length)
        {
            _prefix = 0;
            return base.Read(bytes,offset,length);
        }
    }

    private sealed class SegmentStream(FileStream file, long remaining) : Stream
    {
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override int Read(byte[] buffer, int offset, int count)
        {
            if (remaining == 0) return 0;
            var read = file.Read(buffer, offset, (int)Math.Min(remaining,count));
            remaining -= read;
            return read;
        }
        protected override void Dispose(bool disposing) { if(disposing) file.Dispose(); base.Dispose(disposing); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    private static WebResourceResponse Blocked() => new("text/plain","utf-8",404,"Not Found",null,Stream.Null);
    public override WebResourceResponse? ShouldInterceptRequest(WebView? view, IWebResourceRequest? request)
    {
        try
        {
            if (request?.Method != "GET" || !Uri.TryCreate(request.Url?.ToString(), UriKind.Absolute, out var url) ||
                url.Scheme != "https" || url.UserInfo != "") return Blocked();
            var bytes = request.RequestHeaders?.FirstOrDefault(p => p.Key.Equals("Range",StringComparison.OrdinalIgnoreCase)).Value;
            if (url.Host == "app.newbilibili.local" && url.IsDefaultPort)
            {
                var path = url.AbsolutePath.TrimStart('/');
                if (path.StartsWith("saved/",StringComparison.Ordinal) && long.TryParse(path[6..],out var id) && id>0)
                    return Saved(id,bytes);
                if (path != "index.html" && !path.StartsWith("assets/", StringComparison.Ordinal)) return Blocked();
                var mime = Path.GetExtension(path) switch
                {
                    ".js" => "text/javascript", ".css" => "text/css", ".html" => "text/html",
                    ".svg" => "image/svg+xml", _ => "application/octet-stream"
                };
                return new(mime, "utf-8", activity.Assets!.Open("wwwroot/" + path));
            }
            if (request.IsForMainFrame) return Blocked();
            if (url.IsDefaultPort && (url.Host.EndsWith(".hdslb.com") || url.Host.EndsWith(".biliimg.com")))
                return null;
            if (!PlaybackApi.IsMediaOrigin(url)) return Blocked();
            using var message = new HttpRequestMessage(HttpMethod.Get, url);
            message.Headers.Referrer = new Uri(url.AbsolutePath.StartsWith("/live-bvc/", StringComparison.Ordinal)
                ? "https://live.bilibili.com/" : "https://www.bilibili.com/");
            message.Headers.UserAgent.ParseAdd(agent);
            if (bytes != null) message.Headers.Add("Range",bytes);
            var response = _media.SendAsync(message, HttpCompletionOption.ResponseHeadersRead).GetAwaiter().GetResult();
            if (!response.IsSuccessStatusCode) { response.Dispose(); return Blocked(); }
            var content = response.Content.Headers;
            var headers = new Dictionary<string,string>
            {
                ["Access-Control-Allow-Origin"] = "https://app.newbilibili.local",
                ["Access-Control-Expose-Headers"] = "Content-Length, Content-Range, Accept-Ranges",
                ["Accept-Ranges"] = "bytes"
            };
            if (content.ContentLength is long length) headers["Content-Length"] = length.ToString();
            if (content.ContentRange != null) headers["Content-Range"] = content.ContentRange.ToString();
            Stream body;
            if (response.StatusCode == HttpStatusCode.PartialContent && content.ContentLength is > 0 and <= 8_388_608 &&
                bytes != null && !bytes.EndsWith('-'))
            {
                using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                using (response)
                {
                    var data = response.Content.ReadAsByteArrayAsync(deadline.Token).GetAwaiter().GetResult();
                    body = new MemoryStream(data,false);
                }
            }
            else body = response.Content.ReadAsStream();
            return new(content.ContentType?.MediaType ?? "application/octet-stream", null, (int)response.StatusCode,
                response.StatusCode == HttpStatusCode.PartialContent ? "Partial Content" : "OK",
                headers, AtOffset(body,content.ContentRange?.From ?? 0));
        }
        catch (Exception) { return Blocked(); }
    }
}
