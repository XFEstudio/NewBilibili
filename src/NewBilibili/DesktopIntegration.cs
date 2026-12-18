using Microsoft.Win32;
using System.Runtime.InteropServices;
using Windows.UI.Shell;

namespace NewBilibili;

// All shell actions target this executable and the current Windows user. The
// page cannot supply a command line, file path, registry path or shortcut name.
internal static class DesktopIntegration
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunName = "XFEstudio.NewBilibili";
    private const string SettingsKey = @"Software\XFEstudio\NewBilibili";
    private static string Command => $"\"{Application.ExecutablePath}\" --startup";

    internal static string CloseAction
    {
        get
        {
            try
            {
                using var key = Registry.CurrentUser.OpenSubKey(SettingsKey);
                return (key?.GetValue("CloseAction") as string) switch
                {
                    "tray" => "tray",
                    "exit" => "exit",
                    _ => "ask"
                };
            }
            catch { return "ask"; }
        }
        set
        {
            if (value is not ("tray" or "exit" or "ask")) throw new ArgumentException();
            using var key = Registry.CurrentUser.CreateSubKey(SettingsKey);
            key.SetValue("CloseAction", value);
        }
    }

    internal static bool Startup
    {
        get
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey);
            return string.Equals(key?.GetValue(RunName) as string, Command, StringComparison.OrdinalIgnoreCase);
        }
        set
        {
            if (value && Command.Length > 260) throw new ArgumentException();
            using var key = Registry.CurrentUser.CreateSubKey(RunKey);
            if (value) key.SetValue(RunName, Command);
            else if (Startup) key.DeleteValue(RunName, false);
            if (Startup != value) throw new IOException();
        }
    }

    internal static string AddShortcut()
    {
        var desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        if (string.IsNullOrWhiteSpace(desktop) || !Directory.Exists(desktop)) return "unavailable";
        var path = Path.Combine(desktop, "NewBilibili.lnk");
        var type = Type.GetTypeFromProgID("WScript.Shell");
        if (type == null) return "unavailable";
        dynamic shell = Activator.CreateInstance(type)!;
        try
        {
            dynamic link = shell.CreateShortcut(path);
            try
            {
                if (File.Exists(path))
                {
                    string previous = link.TargetPath;
                    if (string.Equals(previous, Application.ExecutablePath, StringComparison.OrdinalIgnoreCase))
                        return "exists";
                    return "conflict";
                }
                link.TargetPath = Application.ExecutablePath;
                link.WorkingDirectory = AppContext.BaseDirectory;
                link.IconLocation = Application.ExecutablePath + ",0";
                link.Description = "NewBilibili";
                link.Save();
                return File.Exists(path) ? "created" : "unavailable";
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }
        finally { Marshal.FinalReleaseComObject(shell); }
    }

    internal static async Task<string> PinAsync()
    {
        // Windows owns the confirmation UI. Older releases and managed devices
        // may not provide the desktop API or may restrict the pinning capability.
        try
        {
            var taskbar = TaskbarManager.GetDefault();
            if (!taskbar.IsSupported) return "manual";
            if (await taskbar.IsCurrentAppPinnedAsync()) return "exists";
            if (!taskbar.IsPinningAllowed) return "manual";
            return await taskbar.RequestPinCurrentAppAsync() ? "pinned" : "declined";
        }
        catch (Exception) { return "manual"; }
    }
}
