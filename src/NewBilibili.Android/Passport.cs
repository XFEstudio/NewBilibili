using Android.Views;
using Android.Webkit;
using Android.Widget;
using WebView = Android.Webkit.WebView;
using Color = Android.Graphics.Color;

namespace NewBilibili;

// Passport owns the entire challenge, including the SMS form. This WebView
// has no application JS interface, injected scripts or form interception.
internal sealed class Passport : WebViewClient
{
    private const string Login = "https://passport.bilibili.com/h5-app/passport/login?gourl=https%3A%2F%2Fwww.bilibili.com%2F";
    private readonly LinearLayout panel;
    private readonly WebView browser;
    private readonly TextView heading;
    private readonly Action onClose;
    private readonly Func<CancellationToken, Task<bool>> check;
    private readonly CancellationTokenSource lifetime = new();

    public Passport(MainActivity activity, FrameLayout host, Func<CancellationToken, Task<bool>> check, Action onClose)
    {
        this.check = check;
        this.onClose = onClose;
        int Dp(int size) => (int)(size * activity.Resources!.DisplayMetrics!.Density + .5);
        panel = new LinearLayout(activity) { Orientation = Orientation.Vertical, Clickable = true };
        panel.SetBackgroundColor(Color.White);
        var bar = new LinearLayout(activity);
        var close = new Button(activity) { Text = "取消", TextSize = 14 };
        var retry = new Button(activity) { Text = "刷新", TextSize = 14 };
        foreach(var button in new[] { close, retry })
        {
            button.SetBackgroundColor(Color.Transparent);
            button.SetTextColor(Color.Rgb(235,72,125));
        }
        heading = new TextView(activity) { Text = "正在连接哔哩哔哩…", Gravity = GravityFlags.Center, TextSize = 15 };
        heading.SetTextColor(Color.Rgb(32,33,36));
        bar.AddView(close, Dp(72), -1);
        bar.AddView(heading, new LinearLayout.LayoutParams(0, -1, 1));
        bar.AddView(retry, Dp(72), -1);
        panel.AddView(bar,-1,Dp(48));
        browser = new WebView(activity);
        browser.Settings.JavaScriptEnabled = true;
        browser.Settings.DomStorageEnabled = true;
        browser.Settings.AllowFileAccess = browser.Settings.AllowContentAccess = false;
        browser.Settings.MixedContentMode = MixedContentHandling.NeverAllow;
        browser.SetWebViewClient(this);
        panel.AddView(browser, new LinearLayout.LayoutParams(-1, 0, 1));
        host.AddView(panel, new FrameLayout.LayoutParams(-1,-1));
        close.Click += (_,_) => Close();
        retry.Click += (_,_) => browser.LoadUrl(Login);
        browser.LoadUrl(Login);
        _ = ObserveAsync(lifetime.Token);
    }

    public override bool ShouldOverrideUrlLoading(WebView? view, IWebResourceRequest? request)
    {
        if (request?.IsForMainFrame != true) return false;
        if (!Uri.TryCreate(request.Url?.ToString(), UriKind.Absolute, out var target)
            || target.Scheme != "https" || !target.IsDefaultPort || target.UserInfo.Length != 0) return true;
        if ((target.Host is "www.bilibili.com" or "m.bilibili.com") && target.AbsolutePath == "/")
        {
            heading.Text = "正在确认登录…";
            return true;
        }
        return target.Host is not ("passport.bilibili.com" or "www.bilibili.com" or "m.bilibili.com"
            or "account.bilibili.com");
    }

    public override void OnPageFinished(WebView? view, string? url)
    {
        if (!lifetime.IsCancellationRequested) heading.Text = "哔哩哔哩账号登录";
    }

    private async Task ObserveAsync(CancellationToken token)
    {
        try
        {
            while (!token.IsCancellationRequested)
            {
                await Task.Delay(1200,token);
                if (await check(token) && !token.IsCancellationRequested) { Close(); return; }
            }
        }
        catch (OperationCanceledException) { }
    }

    public void Close()
    {
        if (lifetime.IsCancellationRequested) return;
        lifetime.Cancel();
        browser.StopLoading();
        panel.RemoveView(browser);
        (panel.Parent as ViewGroup)?.RemoveView(panel);
        browser.Destroy();
        onClose();
        lifetime.Dispose();
    }
}
