using Microsoft.Web.WebView2.Core;

namespace NewBilibili;

internal static class BrowserPolicy
{
    public const string Host = "app.newbilibili.local";
    public const string Home = "https://" + Host + "/index.html";
    public const string Api = "https://api.bilibili.com/";

    public static bool IsAppPage(string source) =>
        source == Home || source.StartsWith(Home + "#", StringComparison.Ordinal);

    public static void Configure(CoreWebView2 web)
    {
        web.Settings.AreHostObjectsAllowed = false;
        web.Settings.IsWebMessageEnabled = true;
        web.Settings.IsPasswordAutosaveEnabled = false;
        web.Settings.IsGeneralAutofillEnabled = false;
        web.Settings.AreDefaultContextMenusEnabled = false;
        web.Settings.AreDevToolsEnabled = false;
        web.Settings.AreBrowserAcceleratorKeysEnabled = false;
        web.Settings.IsStatusBarEnabled = false;
        web.Settings.IsPinchZoomEnabled = false;
        web.Settings.IsZoomControlEnabled = false;
        web.Settings.IsNonClientRegionSupportEnabled = true;
        web.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
        web.DownloadStarting += (_, e) => e.Cancel = true;
        web.NavigationStarting += (_, e) => e.Cancel = !IsAppPage(e.Uri);
        web.NewWindowRequested += (_, e) => e.Handled = true;
        web.FrameNavigationStarting += (_, e) => e.Cancel = true;

        // Keep range requests and video data in the browser's media pipeline.
        // No API cookies or response bodies travel through the UI message bridge.
        foreach (var suffix in new[] { "bilivideo.com", "bilivideo.cn" })
            web.AddWebResourceRequestedFilter("https://*." + suffix + "/*",
                CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
        web.WebResourceRequested += (_, e) =>
        {
            if (!Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var uri) ||
                uri.Scheme != Uri.UriSchemeHttps || !uri.IsDefaultPort || uri.UserInfo.Length > 0 ||
                !(uri.IdnHost.EndsWith(".bilivideo.com", StringComparison.Ordinal) ||
                  uri.IdnHost.EndsWith(".bilivideo.cn", StringComparison.Ordinal))) return;
            e.Request.Headers.SetHeader("Referer", uri.AbsolutePath.StartsWith("/live-bvc/", StringComparison.Ordinal)
                ? "https://live.bilibili.com/" : "https://www.bilibili.com/");
        };
    }
}
