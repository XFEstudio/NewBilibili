namespace NewBilibili;

internal enum PlaybackProbe { Play, End, Dual, Quality, Preview, Cache }

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        string? capture = null;
        string? playback = null;
        var probe = PlaybackProbe.Play;
        var startHidden = args is ["--startup"];
        if (args is [var command, var bv, var image] && command is "--smoke-end" or "--smoke-dual" or "--smoke-quality" or "--smoke-cache"
            && image.EndsWith(".png", StringComparison.OrdinalIgnoreCase)
            && System.Text.RegularExpressions.Regex.IsMatch(bv, @"\ABV[a-zA-Z0-9]{10}\z"))
        {
            playback = bv;
            capture = Path.GetFullPath(image);
            probe = command switch
            {
                "--smoke-cache" => PlaybackProbe.Cache,
                "--smoke-end" => PlaybackProbe.End,
                "--smoke-dual" => PlaybackProbe.Dual,
                _ => PlaybackProbe.Quality
            };
        }
        else if (args is ["--smoke-play", var id, var output] && output.EndsWith(".png", StringComparison.OrdinalIgnoreCase)
            && System.Text.RegularExpressions.Regex.IsMatch(id, @"^(BV[a-zA-Z0-9]{10}|ep[0-9]{1,13}|live[0-9]{1,13})$"))
        {
            playback = id;
            capture = Path.GetFullPath(output);
        }
        else if (args is ["--smoke" or "--smoke-preview", var path] && path.EndsWith(".png", StringComparison.OrdinalIgnoreCase))
        {
            capture = Path.GetFullPath(path);
            if (args[0] == "--smoke-preview") probe = PlaybackProbe.Preview;
        }
        else if (args.Length != 0 && !startHidden)
            return 2;

        ApplicationConfiguration.Initialize();
        if (capture != null)
        {
            using var probeWindow = new AppWindow(capture, playback, probe);
            Application.Run(probeWindow);
            return probeWindow.ExitCode;
        }

        // A second launch (including a shortcut) restores the running tray instance.
        using var restore = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\XFEstudio.NewBilibili.Show");
        using var instance = new Mutex(false, @"Local\XFEstudio.NewBilibili.Main", out var first);
        if (!first)
        {
            if (!startHidden) restore.Set();
            return 0;
        }
        using var window = new AppWindow(null, null);
        _ = window.Handle;
        var watcher = ThreadPool.RegisterWaitForSingleObject(restore, (_, _) =>
        {
            try { window.BeginInvoke(window.RestoreClient); }
            catch (InvalidOperationException) { /* Already exiting. */ }
        }, null, Timeout.Infinite, false);
        try
        {
            if (startHidden)
            {
                // Leave the WebView uninitialized until the first interactive open.
                using var context = new ApplicationContext();
                window.FormClosed += (_, _) => context.ExitThread();
                window.HideToTray();
                Application.Run(context);
            }
            else Application.Run(window);
        }
        finally { watcher.Unregister(null); }
        return window.ExitCode;
    }
}
