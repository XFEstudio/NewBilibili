using System.Diagnostics;
using Microsoft.Web.WebView2.Core;

namespace NewBilibili;

internal static class BrowserPolicy
{
    public const string Host = "app.newbilibili.local";
    public const string Home = "https://" + Host + "/index.html";
    public const string Login = "https://passport.bilibili.com/login?gourl=https%3A%2F%2Fwww.bilibili.com%2F";
    public const string Api = "https://api.bilibili.com/";

    public static bool IsAppPage(string source) =>
        source == Home || source.StartsWith(Home + "#", StringComparison.Ordinal);

    public static bool IsOfficial(string? address) =>
        Uri.TryCreate(address, UriKind.Absolute, out var uri)
        && uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort
        && uri.UserInfo.Length == 0 && uri.HostNameType == UriHostNameType.Dns
        && (uri.IdnHost == "bilibili.com" || uri.IdnHost.EndsWith(".bilibili.com", StringComparison.Ordinal));

    public static void OpenExternal(string address)
    {
        if (!IsOfficial(address))
            throw new ArgumentException("仅支持哔哩哔哩站内链接。");
        Process.Start(new ProcessStartInfo(new Uri(address).AbsoluteUri) { UseShellExecute = true });
    }

    public static void Configure(CoreWebView2 web, bool local)
    {
        // Remote pages share the app's WebView2 profile only. They have no message bridge,
        // virtual host mapping, native objects or access to the user's normal Edge profile.
        web.Settings.AreHostObjectsAllowed = false;
        web.Settings.IsWebMessageEnabled = local;
        web.Settings.IsPasswordAutosaveEnabled = false;
        web.Settings.IsGeneralAutofillEnabled = false;
        web.Settings.AreDefaultContextMenusEnabled = !local;
        web.Settings.AreDevToolsEnabled = false;
        web.Settings.IsStatusBarEnabled = false;
        web.Settings.IsPinchZoomEnabled = !local;
        web.Settings.IsZoomControlEnabled = !local;
        web.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
        web.DownloadStarting += (_, e) => e.Cancel = true;
        web.NavigationStarting += (_, e) => e.Cancel = !(local ? IsAppPage(e.Uri) : IsOfficial(e.Uri));
        if (local)
        {
            web.Settings.IsNonClientRegionSupportEnabled = true;
            web.NewWindowRequested += (_, e) => e.Handled = true;
            web.FrameNavigationStarting += (_, e) => e.Cancel = true;
        }
    }
}
