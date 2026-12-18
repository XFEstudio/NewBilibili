namespace NewBilibili;

internal sealed partial class AppWindow
{
    private readonly AppWindow? _main;
    private AppWindow? _player;
    private WindowRoute? _waitingRoute;
    private bool _routesReady;

    private AppWindow(AppWindow main, WindowRoute first) : this(main._capture, null)
    {
        _main = main;
        _waitingRoute = first;
        Text = "NewBilibili · 播放器";
        var area = Screen.FromControl(main).WorkingArea;
        ClientSize = LogicalToDeviceUnits(new Size(1220, 820));
        Size = Fit(Size, area.Size);
        if (_capture != null) return;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2);
    }

    public void OpenWindow(bool player, WindowRoute? route)
    {
        if (player != (_main == null) || (player && route == null)) throw new ArgumentException();
        // WebView2 callbacks must finish before showing or restoring a top-level form.
        BeginInvoke(() =>
        {
            if (IsDisposed || Disposing) return;
            if (player) ShowPlayer(route!);
            else _main!.ShowRoute(route);
        });
    }

    private void ShowPlayer(WindowRoute route)
    {
        if (_player == null)
        {
            _player = new AppWindow(this, route);
            // Deliberately unowned so minimizing the library does not hide the player.
            // The library explicitly closes the player in OnFormClosed.
            _player.Show();
        }
        else _player.ShowRoute(route);
    }

    private void ShowRoute(WindowRoute? route)
    {
        if (Disposing || IsDisposed) return;
        if (route != null)
        {
            // Keep only the latest selection while WebView2 and the React session start up.
            _waitingRoute = route;
            if (_routesReady) RoutesReady();
        }
        if (_capture != null) return;
        if (!Visible) Show();
        if (_tray != null) _tray.Visible = false;
        if (WindowState == FormWindowState.Minimized) RequestRestore();
        Activate();
    }

    public void RoutesReady()
    {
        _routesReady = true;
        if (_waitingRoute == null) return;
        _bridge!.SendRoute(_waitingRoute);
        _waitingRoute = null;
    }

    public void ClosePlayer() => (_main == null ? _player : this)?.RequestWindowCommand("close");

    public void AuthenticationChanged()
    {
        var main = _main ?? this;
        main._routesReady = false;
        main._bridge?.Notify("authChanged");
        if (main._player is { } player)
        {
            player._routesReady = false;
            player._bridge?.Notify("authChanged");
        }
    }
}
