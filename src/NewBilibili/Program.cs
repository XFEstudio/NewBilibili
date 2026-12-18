namespace NewBilibili;

internal enum PlaybackProbe { Play, End, Dual, Quality }

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        string? capture = null;
        string? playback = null;
        var probe = PlaybackProbe.Play;
        if (args is [var command, var bv, var image] && command is "--smoke-end" or "--smoke-dual" or "--smoke-quality"
            && image.EndsWith(".png", StringComparison.OrdinalIgnoreCase)
            && System.Text.RegularExpressions.Regex.IsMatch(bv, @"\ABV[a-zA-Z0-9]{10}\z"))
        {
            playback = bv;
            capture = Path.GetFullPath(image);
            probe = command switch
            {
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
        else if (args is ["--smoke", var path] && path.EndsWith(".png", StringComparison.OrdinalIgnoreCase))
            capture = Path.GetFullPath(path);
        else if (args.Length != 0)
            return 2;

        ApplicationConfiguration.Initialize();
        using var window = new AppWindow(capture, playback, probe);
        Application.Run(window);
        return window.ExitCode;
    }
}
