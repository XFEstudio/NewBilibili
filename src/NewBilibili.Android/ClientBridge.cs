using System.Net;
using System.Text.Json;
using Android.Content;
using Android.Provider;
using Android.Webkit;
using NewBilibili.Core.Api;
using CookieManager = Android.Webkit.CookieManager;
using WebView = Android.Webkit.WebView;

namespace NewBilibili;

internal sealed partial class ClientBridge(MainActivity activity, WebView web) : IDisposable
{
    // API, downloads, and media use our native client identity consistently.
    private const bool MobileStreams = true;
    internal const string Agent = "NewBilibili/0.1.0";
    private static string UserAgent => Agent;
    private readonly ContentResolver _resolver = activity.ContentResolver!;
    private readonly string _staging = Path.Combine(activity.CacheDir!.AbsolutePath, "transfers");

    private void AuthChanged()
    {
        CancelLogin();
        using var old = _session;
        _session = new();
        old.Cancel();
        Post(new { @event = "authChanged" });
    }

    private static Task<List<Cookie>> ReadCookiesAsync(string origin)
    {
        var values = CookieManager.Instance!.GetCookie(origin) ?? "";
        return Task.FromResult(values.Split(';',StringSplitOptions.RemoveEmptyEntries)
            .Select(pair => pair.Trim().Split('=',2)).Where(p => p.Length == 2)
            .Select(p => new Cookie(p[0],p[1])).ToList());
    }

    private void Post(object message)
    {
        if (_disposed || web.Url != ResourcesClient.Home) return;
        web.EvaluateJavascript("window.newBiliReceive?.(" + JsonSerializer.Serialize(message, Json) + ")",null);
    }

    public async void Receive(string payload)
    {
        if (_disposed) return;
        Request? request;
        try { request = JsonSerializer.Deserialize<Request>(payload, Json); }
        catch (JsonException) { return; }
        if (request == null) return;
        var id = request.Id;
        try
        {
            var result = await ExecuteAsync(request, _session.Token);
            Post(new { id, result });
        }
        catch (OperationCanceledException) { Post(new { id, error = "请求已取消，请刷新后重试。" }); }
        catch (InvalidDataException) { Post(new { id, error = "未获取到有效的媒体文件。" }); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        { Post(new { id, error = "保存失败，请检查磁盘空间和目录权限。" }); }
        catch (ArgumentException) { Post(new { id, error = "请求参数无效。" }); }
        catch (HttpRequestException) { Post(new { id, error = "暂时无法连接哔哩哔哩，请检查网络后重试。" }); }
        catch (ApiError error) { Post(new { id, error = error.Message }); }
        catch (Exception) { Post(new { id, error = "请求失败，请稍后重试。" }); }
    }

    private async Task<object> ExecuteAsync(Request request, CancellationToken ct)
    {
        var p = request.Params;
        switch (request.Method)
        {
            case "theme": activity.SetBars(p?.Dark == true); return true;
            case "background": activity.MoveTaskToBack(true); return true;
            case "display": activity.SetDisplay(p?.Source); return true;
            case "share" when p?.Query != null && Uri.TryCreate(p.Query,UriKind.Absolute,out var url)
                && url.Scheme == "https" && url.Host == "www.bilibili.com":
                var send = new Intent(Intent.ActionSend);
                send.SetType("text/plain");
                send.PutExtra(Intent.ExtraText,p.Query);
                activity.StartActivity(Intent.CreateChooser(send,"分享视频"));
                return true;
            case "startLogin" or "pollLogin" or "cancelLogin" when p?.Attempt is Guid attempt:
                return await SignInAsync(request.Method,attempt,ct);
            case "logout":
                CancelLogin();
                var cleared = new Completion();
                CookieManager.Instance!.RemoveAllCookies(cleared);
                await cleared.Done.Task.WaitAsync(ct);
                CookieManager.Instance!.Flush();
                AuthChanged();
                return true;
            case "cancelDownload" when p?.Cid > 0:
                if (_downloads.TryGetValue(p.Cid,out var job)) job.Cancel();
                return true;
            case "saveImage" when p?.Query != null:
                using (var client = MediaClient())
                {
                    var path = await new MediaFiles(client).SaveImageAsync(p.Query,MediaFolder(false),ct);
                    return await PublishAsync(path,false,ct);
                }
            case "downloads": return await Task.Run(ListVideos,ct);
            default: return await QueryAsync(request.Method,p,ct);
        }
    }

    private sealed class Completion : Java.Lang.Object, IValueCallback
    {
        internal readonly TaskCompletionSource Done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void OnReceiveValue(Java.Lang.Object? value) => Done.TrySetResult();
    }

    private string MediaFolder(bool video) => _staging;
    private static Android.Net.Uri Videos => MediaStore.Video.Media.ExternalContentUri!;
    private object ListVideos()
    {
        var rows = new List<object>();
        using var c = _resolver.Query(Videos, ["_id","_display_name","_size"], "relative_path=? AND is_pending=0 AND owner_package_name=?",
            ["Movies/NewBilibili/", activity.PackageName!], "date_added DESC");
        while (c?.MoveToNext() == true)
            rows.Add(new { id=c.GetLong(0), name=c.GetString(1), size=c.GetLong(2) });
        return rows;
    }

    private Task<string> PublishAsync(string path, bool video, CancellationToken ct) => Task.Run(async () =>
    {
        Android.Net.Uri? item = null;
        try
        {
            var mime = video ? "video/mp4" : MimeTypeMap.Singleton!.GetMimeTypeFromExtension(Path.GetExtension(path)[1..]);
            using var values = new ContentValues();
            values.Put("_display_name",Path.GetFileName(path));
            values.Put("mime_type",mime ?? "image/jpeg");
            values.Put("relative_path",(video ? "Movies" : "Pictures") + "/NewBilibili/");
            values.Put("is_pending",1);
            item = _resolver.Insert(video ? Videos : MediaStore.Images.Media.ExternalContentUri!, values) ?? throw new IOException();
            await using (var source = File.OpenRead(path))
            await using (var dest = _resolver.OpenOutputStream(item) ?? throw new IOException())
                await source.CopyToAsync(dest,ct);
            ct.ThrowIfCancellationRequested();
            values.Clear();
            values.Put("is_pending",0);
            if (_resolver.Update(item,values,null,null) != 1) throw new IOException();
            return Path.GetFileName(path);
        }
        catch
        {
            if (item != null) _resolver.Delete(item,null,null);
            throw;
        }
        finally { File.Delete(path); }
    });

    private async Task<object> SignInAsync(string method, Guid id, CancellationToken ct)
    {
        if (method == "cancelLogin")
        {
            if (_login?.Id == id) CancelLogin();
            return true;
        }
        if (method == "startLogin")
        {
            CancelLogin();
            _login = new LoginAttempt(id, UserAgent, ct);
        }
        var attempt = _login;
        if (attempt == null || attempt.Id != id) throw new OperationCanceledException();
        try
        {
            if (method == "startLogin") return await attempt.GenerateImageAsync();
            var state = await attempt.PollAsync(c =>
            {
                var expires = c.Expires == DateTime.MinValue ? "" : "; Expires=" + c.Expires.ToUniversalTime().ToString("R");
                CookieManager.Instance!.SetCookie("https://www.bilibili.com/", c.Name + "=" + c.Value +
                    "; Domain=.bilibili.com; Path=/; Secure; HttpOnly" + expires);
            });
            if (attempt != _login) throw new OperationCanceledException();
            if (state == "confirmed") { CookieManager.Instance!.Flush(); AuthChanged(); }
            else if (state == "expired") CancelLogin();
            return state;
        }
        catch (InvalidOperationException)
        {
            if (attempt == _login) CancelLogin();
            throw new ApiError("暂时无法完成扫码登录，请刷新二维码后重试。");
        }
    }

    public void Dispose()
    {
        _disposed = true;
        CancelLogin();
        _session.Cancel();
        _session.Dispose();
        _transport.Dispose();
    }
}
