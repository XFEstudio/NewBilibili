namespace NewBilibili;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        string? capture = null;
        string? playback = null;
        bool dual = false, ending = false;
        if (args is ["--smoke-end", var target, var last] && last.EndsWith(".png", StringComparison.OrdinalIgnoreCase)
            && System.Text.RegularExpressions.Regex.IsMatch(target, @"\ABV[a-zA-Z0-9]{10}\z"))
        {
            playback = target;
            capture = Path.GetFullPath(last);
            ending = true;
        }
        else if (args is ["--smoke-dual", var bv, var dualPath] && dualPath.EndsWith(".png", StringComparison.OrdinalIgnoreCase)
            && System.Text.RegularExpressions.Regex.IsMatch(bv, @"\ABV[a-zA-Z0-9]{10}\z"))
        {
            playback = bv;
            capture = Path.GetFullPath(dualPath);
            dual = true;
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
        using var window = new AppWindow(capture, playback, dual, ending);
        Application.Run(window);
        return window.ExitCode;
    }
}
