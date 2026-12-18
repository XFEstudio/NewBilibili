namespace NewBilibili;

internal sealed partial class AppWindow
{
    private NotifyIcon? _tray;
    private bool _exitRequested, _desktopReady;
    private long _closeNotified;

    public object DesktopState()
    {
        _desktopReady = true;
        var enabled = _main == null && _capture == null;
        return new
        {
            startup = enabled && DesktopIntegration.Startup,
            closeAction = enabled ? DesktopIntegration.CloseAction : "ask",
            offerShortcuts = enabled
        };
    }

    public async Task<object> DesktopCommandAsync(string method, string? action, bool? add)
    {
        if (_main != null || _capture != null) throw new ArgumentException();
        switch (method)
        {
            case "startup" when add.HasValue:
                DesktopIntegration.Startup = add.Value;
                return DesktopState();
            case "closeAction" when action != null:
                DesktopIntegration.CloseAction = action;
                return DesktopState();
            case "resolveClose" when _closeNotified != 0 && action is "tray" or "exit" or "cancel":
                if (action != "cancel" && add == true) DesktopIntegration.CloseAction = action;
                _closeNotified = 0;
                if (action == "tray") BeginInvoke(HideToTray);
                if (action == "exit") BeginInvoke(ExitClient);
                return true;
            case "shortcut":
                return DesktopIntegration.AddShortcut();
            case "pinTaskbar":
                // Leave the WebView event before invoking the Windows confirmation dialog.
                await Task.Yield();
                return await DesktopIntegration.PinAsync();
            default: throw new ArgumentException();
        }
    }

    public void HideToTray()
    {
        if (_capture != null || _main != null || IsDisposed) return;
        if (_tray == null)
        {
            var menu = new ContextMenuStrip();
            menu.Items.Add("打开 NewBilibili", null, (_, _) => RestoreClient());
            menu.Items.Add("偏好设置", null, (_, _) => ShowRoute(new WindowRoute("settings", "")));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出", null, (_, _) => ExitClient());
            _tray = new NotifyIcon { Icon = Icon ?? SystemIcons.Application, Text = "NewBilibili", ContextMenuStrip = menu };
            _tray.MouseClick += (_, args) => { if (args.Button == MouseButtons.Left) RestoreClient(); };
        }
        _tray.Visible = true;
        Hide();
    }

    public void RestoreClient() => ShowRoute(null);

    private void ExitClient()
    {
        if (IsDisposed || Disposing) return;
        _exitRequested = true;
        Close();
    }

    private void DisposeTray()
    {
        if (_tray == null) return;
        _tray.Visible = false;
        _tray.ContextMenuStrip?.Dispose();
        _tray.Dispose();
        _tray = null;
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (e.Cancel || _exitRequested || _main != null || _capture != null || ExitCode != 0 ||
            e.CloseReason != CloseReason.UserClosing) return;
        switch (DesktopIntegration.CloseAction)
        {
            case "exit": return;
            case "tray":
                e.Cancel = true;
                HideToTray();
                return;
        }
        // Keep Alt+F4, the title bar, mini mode and the taskbar's Close action consistent.
        e.Cancel = true;
        if (WindowState == FormWindowState.Minimized) RequestRestore();
        var now = Environment.TickCount64;
        if (_desktopReady && _bridge != null && (_closeNotified == 0 || now - _closeNotified < 5000))
        {
            if (_closeNotified == 0)
            {
                _closeNotified = now;
                _bridge.Notify("closeRequested");
            }
            return;
        }
        // Startup, renderer failures and a non-responsive UI still need an exit path.
        var tray = new TaskDialogCommandLinkButton("最小化到托盘");
        var exit = new TaskDialogCommandLinkButton("退出客户端");
        var remember = new TaskDialogVerificationCheckBox("不再询问");
        var page = new TaskDialogPage
        {
            Caption = "NewBilibili", Heading = "关闭主窗口", AllowCancel = true,
            Verification = remember, Buttons = { tray, exit, TaskDialogButton.Cancel }
        };
        if (_closeNotified != 0) _bridge?.Notify("closeDismissed");
        _closeNotified = 0;
        var choice = TaskDialog.ShowDialog(this, page);
        if (choice != tray && choice != exit) return;
        if (remember.Checked)
        {
            try { DesktopIntegration.CloseAction = choice == tray ? "tray" : "exit"; }
            catch { /* The selected action still applies to this close. */ }
        }
        _closeNotified = 0;
        if (choice == tray) HideToTray();
        else e.Cancel = false;
    }
}
