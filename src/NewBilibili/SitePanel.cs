using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Runtime.InteropServices;

namespace NewBilibili;

/// <summary>An ephemeral official page, with its own WebView and native navigation controls.</summary>
internal sealed class SitePanel : UserControl
{
    private readonly AppWindow _window;
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill, AllowExternalDrop = false };
    private readonly TableLayoutPanel _bar;
    private readonly Button _back;
    private readonly Button _forward;
    private readonly Button _external;
    private readonly Button _compact;
    private readonly Button _maximize;
    private readonly Label _title = new()
    {
        Dock = DockStyle.Fill, AutoEllipsis = true, UseMnemonic = false,
        TextAlign = ContentAlignment.MiddleLeft, Text = "正在打开哔哩哔哩…"
    };
    private readonly ToolTip _tips = new();

    public SitePanel(AppWindow window, bool dark)
    {
        _window = window;
        Dock = DockStyle.Fill;
        BackColor = dark ? Color.FromArgb(24, 22, 27) : Color.White;
        ForeColor = dark ? Color.WhiteSmoke : Color.FromArgb(54, 48, 58);
        _bar = new TableLayoutPanel
        {
            Dock = DockStyle.Top,
            Height = window.LogicalToDeviceUnits(44),
            Padding = new Padding(window.LogicalToDeviceUnits(6), 0, window.LogicalToDeviceUnits(6), 0),
            ColumnCount = 11, RowCount = 1,
            BackColor = dark ? BackColor : Color.FromArgb(252, 248, 250)
        };
        for (var i = 0; i < _bar.ColumnCount; i++)
            _bar.ColumnStyles.Add(i == 4 ? new ColumnStyle(SizeType.Percent, 100) : new ColumnStyle(SizeType.AutoSize));

        var leave = Button("返回客户端", "关闭当前页面并返回客户端", () => _window.LeaveSite());
        leave.ForeColor = dark ? Color.FromArgb(255, 138, 180) : Color.FromArgb(204, 41, 104);
        _back = Button("后退", "后退", () => { if (_web.CanGoBack) _web.GoBack(); });
        _forward = Button("前进", "前进", () => { if (_web.CanGoForward) _web.GoForward(); });
        _back.Enabled = _forward.Enabled = false;
        Button("刷新", "刷新网页", () => _web.CoreWebView2?.Reload());
        _bar.Controls.Add(_title);
        _title.MouseDown += TitleMouseDown;
        _bar.MouseDown += TitleMouseDown;
        _external = Button("浏览器打开", "使用默认浏览器打开当前网页", OpenExternal);
        _compact = Button("小窗置顶", "切换置顶小窗", _window.ToggleCompact);
        Button("全屏", "全屏 (F11) · 按 Esc 退出", _window.ToggleFullScreen);
        CaptionButton("\uE921", "最小化", "minimize");
        _maximize = CaptionButton("\uE922", "最大化", "toggleMaximize");
        UpdateCaption(window.WindowState == FormWindowState.Maximized);
        var close = CaptionButton("\uE8BB", "关闭", "close");
        close.FlatAppearance.MouseOverBackColor = Color.FromArgb(224, 44, 55);
        Controls.Add(_web);
        Controls.Add(_bar);
        _web.KeyDown += OnWebKeyDown;
    }

    private Button CaptionButton(string glyph, string name, string command)
    {
        var button = Button(glyph, name, () => _window.RequestWindowCommand(command));
        button.Font = new Font("Segoe MDL2 Assets", 9);
        button.AccessibleName = name;
        button.AutoSize = false;
        button.Width = _window.LogicalToDeviceUnits(40);
        button.Anchor = AnchorStyles.Top | AnchorStyles.Bottom;
        button.Margin = Padding.Empty;
        return button;
    }

    public void UpdateCaption(bool maximized)
    {
        _maximize.Text = maximized ? "\uE923" : "\uE922";
        _maximize.AccessibleName = maximized ? "还原" : "最大化";
        _tips.SetToolTip(_maximize, _maximize.AccessibleName);
    }

    [DllImport("user32.dll", EntryPoint = "SendMessageW")]
    private static extern IntPtr SendMessage(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam);

    private void TitleMouseDown(object? sender, MouseEventArgs e)
    {
        if (sender is not Control control || e.Button != MouseButtons.Left) return;
        control.Capture = false;
        if (e.Clicks > 1) _window.RequestWindowCommand("toggleMaximize");
        else
        {
            var p = control.PointToScreen(e.Location);
            // WM_NCLBUTTONDOWN, HTCAPTION. Only the native toolbar can start a move.
            SendMessage(_window.Handle, 0x00A1, 2, (p.Y << 16) | (p.X & 0xffff));
        }
    }

    private Button Button(string label, string hint, Action action)
    {
        var button = new Button
        {
            Text = label, AccessibleName = label, FlatStyle = FlatStyle.Flat, AutoSize = true,
            AutoSizeMode = AutoSizeMode.GrowAndShrink, Anchor = AnchorStyles.None,
            Margin = new Padding(_window.LogicalToDeviceUnits(2)), UseVisualStyleBackColor = false
        };
        button.FlatAppearance.BorderSize = 0;
        button.Click += (_, _) => action();
        _bar.Controls.Add(button);
        _tips.SetToolTip(button, hint);
        return button;
    }

    public async Task OpenAsync(CoreWebView2Environment environment, string address)
    {
        await _web.EnsureCoreWebView2Async(environment);
        if (IsDisposed) return;
        var core = _web.CoreWebView2;
        BrowserPolicy.Configure(core, local: false);
        core.HistoryChanged += (_, _) =>
        {
            _back.Enabled = core.CanGoBack;
            _forward.Enabled = core.CanGoForward;
        };
        core.NavigationStarting += (_, e) =>
        {
            if (!e.Cancel) _title.Text = new Uri(e.Uri).Host;
            else if (e.IsUserInitiated) _title.Text = "仅允许打开哔哩哔哩站内网页";
        };
        core.DocumentTitleChanged += (_, _) =>
        {
            if (BrowserPolicy.IsOfficial(core.Source))
                _title.Text = new Uri(core.Source).Host + "  ·  " + core.DocumentTitle;
        };
        core.ContainsFullScreenElementChanged += (_, _) =>
            _window.SetFullScreen(core.ContainsFullScreenElement);
        core.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            var url = e.Uri;
            if (e.IsUserInitiated && BrowserPolicy.IsOfficial(url))
                BeginInvoke(() => { if (!IsDisposed) core.Navigate(url); });
        };
        core.WindowCloseRequested += (_, _) => BeginInvoke(_window.LeaveSite);
        core.Navigate(address);
    }

    private void OnWebKeyDown(object? sender, KeyEventArgs e)
    {
        if (_web.CoreWebView2 is not { } core || core.ContainsFullScreenElement) return;
        if (e.KeyCode == Keys.F11)
        {
            e.Handled = true;
            BeginInvoke(_window.ToggleFullScreen);
        }
        else if (e.KeyCode == Keys.Escape && !_bar.Visible)
        {
            e.Handled = true;
            BeginInvoke(() => _window.SetFullScreen(false));
        }
    }

    public void ShowToolbar(bool visible)
    {
        _bar.Visible = visible;
        if (!_web.IsDisposed) _web.Focus();
    }

    public void SetCompact(bool enabled)
    {
        _external.Visible = !enabled;
        _back.Visible = _forward.Visible = !enabled;
        _compact.Text = enabled ? "还原窗口" : "小窗置顶";
        if (_web.CoreWebView2 != null)
            _web.ZoomFactor = enabled ? 0.55 : 1;
    }

    private void OpenExternal()
    {
        if (_web.CoreWebView2 is not { } core || !BrowserPolicy.IsOfficial(core.Source)) return;
        try { BrowserPolicy.OpenExternal(core.Source); }
        catch (System.ComponentModel.Win32Exception) { _title.Text = "未能打开默认浏览器"; }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _tips.Dispose();
        }
        base.Dispose(disposing);
    }
}
