using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace NewBilibili;

internal sealed partial class AppWindow : Form
{
    private readonly WebView2 _app = new() { Dock = DockStyle.Fill, AllowExternalDrop = false };
    private readonly string? _capture;
    private readonly CancellationTokenSource _closing = new();
    private ClientBridge? _bridge;
    private SitePanel? _site;
    private bool _dark;
    private bool _leavingSite;
    private bool _openingSite;
    private int? _previousSession;

    private sealed record Placement(Rectangle Bounds, FormWindowState State, Size Minimum);
    private Placement? _fullScreen;
    private Placement? _compact;

    public int ExitCode { get; private set; }

    public AppWindow(string? capture)
    {
        _capture = capture;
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
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: data);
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
            BrowserPolicy.Configure(web, local: true);
            web.SetVirtualHostNameToFolderMapping(BrowserPolicy.Host, content,
                CoreWebView2HostResourceAccessKind.Deny);
            _bridge = new ClientBridge(this, web);
            web.Navigate(BrowserPolicy.Home);
            if (_capture != null)
            {
                ExitCode = await SmokeCapture.RunAsync(this, web, _capture, ct) ? 0 : 3;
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
        BackColor = dark ? Color.FromArgb(20, 22, 28) : Color.White;
        _app.DefaultBackgroundColor = BackColor;
        int value = dark ? 1 : 0;
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 17763))
            DwmSetWindowAttribute(Handle, 20, ref value, sizeof(int));
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int length);

    public async Task OpenSiteAsync(string address, bool login)
    {
        if (_site != null || _openingSite || !BrowserPolicy.IsOfficial(address))
            throw new ArgumentException();
        _openingSite = true;
        try
        {
            _previousSession = await ReadSessionAsync();
            if (IsDisposed) return;
            var site = new SitePanel(this, _dark);
            _site = site;
            Controls.Add(site);
            site.BringToFront();
            _app.Hide();
            await site.OpenAsync(_app.CoreWebView2.Environment, address, login);
        }
        catch
        {
            if (!IsDisposed) LeaveSite();
            throw;
        }
        finally { _openingSite = false; }
    }

    // Compare only an in-memory marker. Neither the local page nor logs receive cookies.
    private async Task<int?> ReadSessionAsync()
    {
        var cookies = await _app.CoreWebView2.CookieManager.GetCookiesAsync(BrowserPolicy.Api);
        return cookies.FirstOrDefault(c => c.Name == "SESSDATA" && c.Value.Length > 0)
            ?.Value.GetHashCode(StringComparison.Ordinal);
    }

    public async Task<bool> LoginSucceededAsync()
    {
        var current = await ReadSessionAsync();
        return current.HasValue && current != _previousSession;
    }

    public async void LeaveSite()
    {
        if (_site == null || _leavingSite || IsDisposed) return;
        _leavingSite = true;
        var changed = true;
        try { changed = _previousSession != await ReadSessionAsync(); }
        catch (Exception) { /* Re-check account status if WebView2 failed while closing. */ }
        if (IsDisposed) return;
        SetFullScreen(false);
        if (_compact != null) ToggleCompact();
        _site.Dispose(); // stop audio and discard the site's back stack
        _site = null;
        _app.Show();
        if (_capture == null) _app.Focus();
        _leavingSite = false;
        if (changed) _bridge?.Notify("authChanged");
        _bridge?.Notify("siteClosed");
    }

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
        if (_site == null || enabled == (_fullScreen != null)) return;
        if (enabled)
        {
            var screen = Screen.FromControl(this);
            _fullScreen = SavePlacement();
            _site.ShowToolbar(false);
            FormBorderStyle = FormBorderStyle.None;
            Bounds = screen.Bounds;
        }
        else
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            _site.ShowToolbar(true);
            RestorePlacement(_fullScreen!);
            _fullScreen = null;
            SetTheme(_dark);
        }
    }

    public void ToggleFullScreen() => SetFullScreen(_fullScreen == null);

    public void ToggleCompact()
    {
        if (_site == null || _fullScreen != null) return;
        if (_compact == null)
        {
            var area = Screen.FromControl(this).WorkingArea;
            _compact = SavePlacement();
            MinimumSize = LogicalToDeviceUnits(new Size(440, 300));
            ClientSize = LogicalToDeviceUnits(new Size(680, 460));
            Location = new Point(area.Right - Width - 16, area.Bottom - Height - 16);
        }
        else
        {
            RestorePlacement(_compact);
            _compact = null;
        }
        TopMost = _compact != null;
        _site.SetCompact(TopMost);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        _closing.Cancel();
        _bridge?.Dispose();
        _closing.Dispose();
        base.OnFormClosed(e);
    }
}
