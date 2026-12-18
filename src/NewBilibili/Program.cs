namespace NewBilibili;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        string? capture = null;
        if (args is ["--smoke", var path] && path.EndsWith(".png", StringComparison.OrdinalIgnoreCase))
            capture = Path.GetFullPath(path);
        else if (args.Length != 0)
            return 2;

        ApplicationConfiguration.Initialize();
        using var window = new AppWindow(capture);
        Application.Run(window);
        return window.ExitCode;
    }
}
