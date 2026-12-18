using System.Runtime.InteropServices;

namespace NewBilibili;

internal sealed partial class AppWindow
{
    private const int WmNcCalcSize = 0x0083, WmNcHitTest = 0x0084, WmSysCommand = 0x0112;
    private const int HtTop = 12, HtTopLeft = 13, HtTopRight = 14;
    private const int ScMinimize = 0xF020, ScMaximize = 0xF030, ScRestore = 0xF120, ScClose = 0xF060;
    private bool _maximized;

    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr hwnd);

    [DllImport("user32.dll", EntryPoint = "PostMessageW")]
    private static extern bool PostMessage(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam);

    private void RequestRestore() => PostMessage(Handle, WmSysCommand, ScRestore, IntPtr.Zero);

    public void RequestWindowCommand(string action)
    {
        var command = action switch
        {
            "minimize" => ScMinimize,
            "toggleMaximize" => IsZoomed(Handle) ? ScRestore : ScMaximize,
            "close" => ScClose,
            _ => throw new ArgumentException(nameof(action))
        };
        // Leave the WebView2 callback before Windows resizes or destroys its host.
        PostMessage(Handle, WmSysCommand, command, IntPtr.Zero);
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        if (!IsHandleCreated || WindowState == FormWindowState.Minimized) return;
        var maximized = IsZoomed(Handle);
        if (_maximized == maximized) return;
        _maximized = maximized;
        _bridge?.Notify("windowState");
    }

    protected override void WndProc(ref Message m)
    {
        // Keep WS_THICKFRAME, the system menu and OS sizing. Give only the caption
        // area back to the client. In fullscreen the entire frame is already gone.
        if (FormBorderStyle == FormBorderStyle.Sizable)
        {
            if (m.Msg == WmNcCalcSize && m.LParam != IntPtr.Zero)
            {
                // Both RECT and NCCALCSIZE_PARAMS begin with the proposed window RECT.
                var proposed = Marshal.PtrToStructure<NativeRect>(m.LParam);
                base.WndProc(ref m);
                var client = Marshal.PtrToStructure<NativeRect>(m.LParam);
                var border = Math.Max(0, proposed.Bottom - client.Bottom);
                var top = IsZoomed(m.HWnd) ? border : Math.Min(border, LogicalToDeviceUnits(4));
                client.Top = proposed.Top + top;
                Marshal.StructureToPtr(client, m.LParam, false);
                m.Result = IntPtr.Zero;
                return;
            }
            if (m.Msg == WmNcHitTest && !IsZoomed(m.HWnd))
            {
                var point = PointToClient(new Point(unchecked((int)m.LParam)));
                if (point.Y < 0)
                {
                    var corner = LogicalToDeviceUnits(10);
                    m.Result = point.X < corner ? HtTopLeft :
                        point.X >= ClientSize.Width - corner ? HtTopRight : HtTop;
                    return;
                }
            }
        }
        base.WndProc(ref m);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        public int Left, Top, Right, Bottom;
    }
}
