using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace NewBilibili;

internal sealed partial class AppWindow : Form
{
    private readonly WebView2 _app = new() { Dock = DockStyle.Fill, AllowExternalDrop = false };
    private readonly string? _capture, _playback;
    private readonly PlaybackProbe _probe;
    private readonly CancellationTokenSource _closing = new();
    private ClientBridge? _bridge;
    private bool _dark;

    private sealed record Placement(Rectangle Bounds, FormWindowState State, Size Minimum);
    private Placement? _fullScreen;
    private Placement? _compact;

    public int ExitCode { get; private set; }

    public AppWindow(string? capture, string? playback, PlaybackProbe probe = PlaybackProbe.Play)
    {
        _capture = capture;
        _playback = playback;
        _probe = probe;
        Text = "NewBilibili";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.White;
        AutoScaleMode = AutoScaleMode.Dpi;
        var area = Screen.PrimaryScreen!.WorkingArea.Size;
        MinimumSize = Fit(LogicalToDeviceUnits(new Size(940, 620)), area);
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = LogicalToDeviceUnits(new Size(1440, 920));
        Size = Fit(Size, area);
        Controls.Add(_app);

        if (_capture != null)
        {
            // Keep the test renderer off the desktop even on multi-monitor systems.
            ShowInTaskbar = false;
            Opacity = 0;
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-30_000, -30_000);
        }
    }

    private static Size Fit(Size preferred, Size area) =>
        new(Math.Min(preferred.Width, area.Width), Math.Min(preferred.Height, area.Height));

    protected override bool ShowWithoutActivation => _capture != null;

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        if (Disposing || IsDisposed) return;
        var ct = _closing.Token;
        try
        {
            var content = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            if (!File.Exists(Path.Combine(content, "index.html")))
                throw new FileNotFoundException();
            var data = _capture == null
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "NewBilibili", "WebView2")
                : Path.Combine(Path.GetTempPath(), "NewBilibili.Smoke", "WebView2");
            // The play gesture belongs to the list WebView; it cannot transfer to a new
            // WebView. Enable playback in this app-only environment, which blocks external pages.
            var environment = _main?._app.CoreWebView2.Environment ??
                await CoreWebView2Environment.CreateAsync(userDataFolder: data,
                    options: new CoreWebView2EnvironmentOptions(
                        additionalBrowserArguments: "--autoplay-policy=no-user-gesture-required"));
            ct.ThrowIfCancellationRequested();
            if (_capture == null)
                await _app.EnsureCoreWebView2Async(environment);
            else
            {
                var options = environment.CreateCoreWebView2ControllerOptions();
                options.ProfileName = "GuestProbe";
                options.IsInPrivateModeEnabled = true;
                await _app.EnsureCoreWebView2Async(environment, options);
            }
            ct.ThrowIfCancellationRequested();
            var web = _app.CoreWebView2;
            BrowserPolicy.Configure(web);
            web.ContainsFullScreenElementChanged += (_, _) => SetFullScreen(web.ContainsFullScreenElement);
            web.SetVirtualHostNameToFolderMapping(BrowserPolicy.Host, content,
                CoreWebView2HostResourceAccessKind.Deny);
            _bridge = new ClientBridge(this, web);
            if (_capture != null) web.IsMuted = true;
            if (_main != null)
            {
                var first = _waitingRoute ?? throw new InvalidOperationException();
                _waitingRoute = null;
                web.Navigate(BrowserPolicy.Home + first.PlayerHash());
                return;
            }
            if (_playback != null && _capture != null)
            {
                if (_probe == PlaybackProbe.Dual)
                {
                    web.Navigate(BrowserPolicy.Home);
                    ExitCode = await ProbePairAsync(_playback, _capture, ct) ? 0 : 3;
                    Close();
                    return;
                }
                var route = _playback.StartsWith("ep") ? "https://www.bilibili.com/bangumi/play/" + _playback :
                    _playback.StartsWith("live") ? "https://live.bilibili.com/" + _playback[4..] : _playback;
                if (_probe == PlaybackProbe.Cache)
                    await web.AddScriptToExecuteOnDocumentCreatedAsync("localStorage.setItem('cacheUntilEnd','true')");
                if (_probe == PlaybackProbe.Quality)
                    await web.AddScriptToExecuteOnDocumentCreatedAsync("window.__newbilibiliQualityProbe = {}");
                web.Navigate(BrowserPolicy.Home + "#" + route);
                var passed = _probe switch
                {
                    PlaybackProbe.End => await EndCapture.RunAsync(web, _capture, ct),
                    PlaybackProbe.Quality => await QualityCapture.RunAsync(web, _capture, ct),
                    _ => await SmokeCapture.PlayAsync(web, _capture, ct)
                };
                if (_probe == PlaybackProbe.Cache)
                    await web.ExecuteScriptAsync("localStorage.removeItem('cacheUntilEnd')");
                ExitCode = passed ? 0 : 3;
                Close();
                return;
            }
            if (_probe == PlaybackProbe.Preview && _capture != null)
                await web.AddScriptToExecuteOnDocumentCreatedAsync("window.__newbilibiliPreviewProbe = {}");
            web.Navigate(BrowserPolicy.Home);
            if (_capture != null)
            {
                var ready = await SmokeCapture.RunAsync(this, web, _capture, ct);
                if (_probe == PlaybackProbe.Preview && ready) ready = await SmokeCapture.PreviewAsync(web, _capture, ct);
                ExitCode = ready ? 0 : 3;
                Close();
            }
        }
        catch (Exception error) when (!ct.IsCancellationRequested)
        {
            ExitCode = 1;
            if (_capture == null)
            {
                var message = error switch
                {
                    FileNotFoundException => "找不到客户端界面文件，请检查安装目录中的 wwwroot 文件夹。",
                    WebView2RuntimeNotFoundException => "请先安装 Microsoft Edge WebView2 运行时。",
                    _ => "客户端初始化失败，请检查 WebView2 运行时和本地应用数据目录。"
                };
                MessageBox.Show(this, message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            Close();
        }
        catch (Exception) when (ct.IsCancellationRequested) { }
    }

    public void SetTheme(bool dark)
    {
        _dark = dark;
        BackColor = dark ? Color.FromArgb(24, 22, 27) : Color.White;
        _app.DefaultBackgroundColor = BackColor;
        int value = dark ? 1 : 0;
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 17763))
            DwmSetWindowAttribute(Handle, 20, ref value, sizeof(int));
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int length);

    private Placement SavePlacement()
    {
        var state = WindowState;
        var bounds = state == FormWindowState.Normal ? Bounds : RestoreBounds;
        WindowState = FormWindowState.Normal;
        var saved = new Placement(bounds, state, MinimumSize);
        MinimumSize = Size.Empty;
        return saved;
    }

    private void RestorePlacement(Placement saved)
    {
        WindowState = FormWindowState.Normal;
        MinimumSize = saved.Minimum;
        Bounds = saved.Bounds;
        WindowState = saved.State;
    }

    public void SetFullScreen(bool enabled)
    {
        if (_capture != null || enabled == (_fullScreen != null)) return;
        if (enabled)
        {
            var screen = Screen.FromControl(this);
            _fullScreen = SavePlacement();
            FormBorderStyle = FormBorderStyle.None;
            Bounds = screen.Bounds;
        }
        else
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            RestorePlacement(_fullScreen!);
            _fullScreen = null;
            SetTheme(_dark);
        }
    }

    public bool SetCompact(bool enabled)
    {
        if (_capture != null) return false;
        if (enabled == (_compact != null)) return enabled;
        if (_fullScreen != null) return _compact != null;
        if (enabled)
        {
            var area = Screen.FromControl(this).WorkingArea;
            _compact = SavePlacement();
            MinimumSize = LogicalToDeviceUnits(new Size(440, 300));
            ClientSize = LogicalToDeviceUnits(new Size(680, 460));
            Location = new Point(area.Right - Width - 16, area.Bottom - Height - 16);
        }
        else
        {
            RestorePlacement(_compact!);
            _compact = null;
        }
        TopMost = _compact != null;
        return TopMost;
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        _closing.Cancel();
        if (_main != null)
        {
            if (_main._player == this) _main._player = null;
        }
        else _player?.Close();
        DisposeTray();
        _bridge?.Dispose();
        _closing.Dispose();
        base.OnFormClosed(e);
    }
}
