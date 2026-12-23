using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.OS;
using Android.Views;
using Android.Webkit;
using Android.Widget;
using Java.Interop;
using WebView = Android.Webkit.WebView;

namespace NewBilibili;

[Activity(MainLauncher = true, Exported = true, LaunchMode = LaunchMode.SingleTop,
    ConfigurationChanges = ConfigChanges.Orientation | ConfigChanges.ScreenSize | ConfigChanges.SmallestScreenSize |
        ConfigChanges.ScreenLayout | ConfigChanges.KeyboardHidden | ConfigChanges.UiMode,
    WindowSoftInputMode = SoftInput.AdjustResize)]
public sealed class MainActivity : Activity
{
    private WebView? _web;
    private ClientBridge? _bridge;
    private ResourcesClient? _resources;
    private Passport? _passport;
    internal void ShowPassport(Func<CancellationToken, Task<bool>> check)
    {
        if (_passport != null || _web?.Parent is not FrameLayout frame) return;
        _web.EvaluateJavascript("document.querySelectorAll('video').forEach(v=>v.pause())",null);
        _passport = new Passport(this,frame,check,()=>_passport=null);
    }
    private bool _immersive;
    private bool _dark;

    protected override void OnCreate(Bundle? state)
    {
        base.OnCreate(state);
        var frame = new FrameLayout(this);
        var web = _web = new WebView(this);
        frame.AddView(web, new FrameLayout.LayoutParams(-1, -1));
        if (OperatingSystem.IsAndroidVersionAtLeast(30))
        {
            if (!OperatingSystem.IsAndroidVersionAtLeast(35)) Window!.SetDecorFitsSystemWindows(false);
            frame.SetOnApplyWindowInsetsListener(new Insets());
        }
        SetContentView(frame);
        var settings = web.Settings;
        settings.JavaScriptEnabled = true;
        settings.DomStorageEnabled = true;
        settings.AllowFileAccess = settings.AllowContentAccess = false;
        settings.SetSupportZoom(false);
        settings.MediaPlaybackRequiresUserGesture = false;
        settings.MixedContentMode = MixedContentHandling.NeverAllow;
        settings.TextZoom = 100;
        web.VerticalScrollBarEnabled = false;
        web.OverScrollMode = OverScrollMode.Never;
        CookieManager.Instance!.SetAcceptThirdPartyCookies(web, false);
        web.SetWebViewClient(_resources = new ResourcesClient(this, ClientBridge.Agent));
        _bridge = new ClientBridge(this, web);
        web.AddJavascriptInterface(new Port(this), "newBiliAndroid");
        SetBars(false);
        web.LoadUrl(ResourcesClient.Home);
    }

    private sealed class Insets : Java.Lang.Object, View.IOnApplyWindowInsetsListener
    {
        public WindowInsets OnApplyWindowInsets(View? view, WindowInsets? window)
        {
            if (OperatingSystem.IsAndroidVersionAtLeast(30))
            {
                var space = window!.GetInsets(WindowInsets.Type.SystemBars() | WindowInsets.Type.DisplayCutout() | WindowInsets.Type.Ime());
                view!.SetPadding(space.Left, space.Top, space.Right, space.Bottom);
                return WindowInsets.Consumed!;
            }
            return window!;
        }
    }

    private sealed class Port(MainActivity activity) : Java.Lang.Object
    {
        [JavascriptInterface, Export("postMessage")]
        public void PostMessage(string? payload)
        {
            if (payload is not { Length: > 0 and <= 16384 }) return;
            activity.RunOnUiThread(() =>
            {
                if (activity._web?.Url == ResourcesClient.Home) activity._bridge?.Receive(payload);
            });
        }
    }

    public void SetBars(bool dark)
    {
        _dark = dark;
        var black = _immersive || dark;
        Window!.SetBackgroundDrawable(new Android.Graphics.Drawables.ColorDrawable(black
            ? Android.Graphics.Color.Rgb(24,22,27) : Android.Graphics.Color.White));
        if (OperatingSystem.IsAndroidVersionAtLeast(30))
        {
            var control = Window.InsetsController!;
            var light = WindowInsetsControllerAppearance.LightStatusBars | WindowInsetsControllerAppearance.LightNavigationBars;
            control.SetSystemBarsAppearance(black ? 0 : (int)light, (int)light);
            control.SystemBarsBehavior = (int)WindowInsetsControllerBehavior.ShowTransientBarsBySwipe;
            if (_immersive) control.Hide(WindowInsets.Type.SystemBars());
            else control.Show(WindowInsets.Type.SystemBars());
        }
        else
        {
            Window.DecorView.SystemUiFlags = _immersive
                ? (SystemUiFlags.ImmersiveSticky | SystemUiFlags.Fullscreen | SystemUiFlags.HideNavigation)
                : 0;
        }
    }

    public void SetDisplay(string? mode)
    {
        _immersive = mode is "wide" or "story";
        SetBars(_dark);
        RequestedOrientation = mode switch
        {
            "wide" => ScreenOrientation.SensorLandscape,
            "story" => ScreenOrientation.SensorPortrait,
            _ => ScreenOrientation.Unspecified
        };
    }

    public override void OnBackPressed()
    {
        if (_passport != null) { _passport.Close(); return; }
        if (_web?.Url != ResourcesClient.Home) { MoveTaskToBack(true); return; }
        _web.EvaluateJavascript("if(window.newBiliBack){window.newBiliBack()}else{newBiliAndroid.postMessage(JSON.stringify({id:0,method:'background'}))}", null);
    }

    protected override void OnPause()
    {
        _web?.EvaluateJavascript("document.querySelectorAll('video').forEach(v=>v.pause())", null);
        _web?.OnPause();
        base.OnPause();
    }

    protected override void OnResume()
    {
        base.OnResume();
        _web?.OnResume();
    }

    protected override void OnDestroy()
    {
        _passport?.Close();
        _bridge?.Dispose();
        _bridge = null;
        _web?.RemoveJavascriptInterface("newBiliAndroid");
        if (_web?.Parent is ViewGroup group) group.RemoveView(_web);
        _web?.Destroy();
        _web = null;
        _resources?.Close();
        base.OnDestroy();
    }
}
