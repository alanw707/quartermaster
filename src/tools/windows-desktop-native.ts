import { isAbsolute, join } from "node:path";
import { DESKTOP_KEYS, MAX_IMAGE_BYTES, desktopSize, type DesktopBackend } from "./windows-desktop.ts";

// Fixed source shared by all calls. Only validated action codes and integers travel over stdin.
const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
try {
    $parts = [Console]::ReadLine().Split(' ')
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class QmDesktop {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Monitor { public int size; public Rect display, work; public uint flags; }
    [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x, y; public uint data, flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct Keyboard { public ushort key, scan; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct InputData {
        [FieldOffset(0)] public Mouse mouse;
        [FieldOffset(0)] public Keyboard keyboard;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public InputData data; }

    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point point, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr handle, ref Monitor info);
    [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr obj, int index, StringBuilder value, uint bytes, out uint needed);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode)] static extern bool WTSQuerySessionInformation(IntPtr server, int session, int info, out IntPtr buffer, out uint size);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr buffer);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetPhysicalCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out Point position);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] input, int size);

    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dest, int dx, int dy, int w, int h, IntPtr source, int sx, int sy, uint operation);
    static void Capture(Graphics graphics, int width, int height) {
        var screen = GetDC(IntPtr.Zero);
        if (screen == IntPtr.Zero) throw new InvalidOperationException();
        try {
            var target = graphics.GetHdc();
            try {
                // SRCCOPY | CAPTUREBLT includes layered windows that can intercept clicks.
                if (!BitBlt(target, 0, 0, width, height, screen, 0, 0, 0x40CC0020)) throw new InvalidOperationException();
            } finally { graphics.ReleaseHdc(target); }
        } finally { ReleaseDC(IntPtr.Zero, screen); }
    }
    static bool Named(IntPtr handle, string expected) {
        var value = new StringBuilder(128);
        uint needed;
        return handle != IntPtr.Zero && GetUserObjectInformation(handle, 2, value, 256, out needed)
            && String.Equals(value.ToString(), expected, StringComparison.OrdinalIgnoreCase);
    }
    static bool Ready() {
        if (!Environment.UserInteractive || !Named(GetProcessWindowStation(), "WinSta0") ||
            !Named(GetThreadDesktop(GetCurrentThreadId()), "Default")) return false;
        IntPtr buffer;
        uint size;
        // WTS_CURRENT_SESSION = -1, WTSConnectState = 8, WTSActive = 0.
        if (!WTSQuerySessionInformation(IntPtr.Zero, -1, 8, out buffer, out size) || buffer == IntPtr.Zero) return false;
        try { if (size < 4 || Marshal.ReadInt32(buffer) != 0) return false; }
        finally { WTSFreeMemory(buffer); }
        var desktop = OpenInputDesktop(0, false, 1); // DESKTOP_READOBJECTS
        if (desktop == IntPtr.Zero) return false;
        try { return Named(desktop, "Default"); }
        finally { CloseDesktop(desktop); }
    }
    static bool Down(int key) { return GetAsyncKeyState(key) < 0; }
    static Input MouseInput(uint flags, int x, int y) {
        return new Input { data = new InputData { mouse = new Mouse { x = x, y = y, flags = flags } } };
    }
    static Input KeyInput(ushort key, uint flags) {
        return new Input { type = 1, data = new InputData { keyboard = new Keyboard { key = key, flags = flags } } };
    }
    static int Send(Input[] inputs, Input release) {
        var size = Marshal.SizeOf(typeof(Input));
        uint sent = SendInput((uint)inputs.Length, inputs, size);
        if (sent == inputs.Length) return 0;
        // If the down event alone made it through, try to release it, never retry the operation.
        if (sent == inputs.Length - 1) SendInput(1, new Input[] { release }, size);
        return 6;
    }
    public static int Run(int action, int x, int y, int expectedWidth, int expectedHeight, ushort key) {
        if (!Ready()) return 2;
        var priorDpi = SetThreadDpiAwarenessContext(new IntPtr(-4)); // per-monitor aware v2
        if (priorDpi == IntPtr.Zero) return 3;
        try {
            var monitor = new Monitor { size = Marshal.SizeOf(typeof(Monitor)) };
            if (!GetMonitorInfo(MonitorFromPoint(new Point(), 1), ref monitor) || (monitor.flags & 1) == 0 ||
                monitor.display.left != 0 || monitor.display.top != 0) return 3;
            int w = monitor.display.right, h = monitor.display.bottom;
            if (w < 1 || h < 1 || w > 8192 || h > 8192 || (long)w * h > 16777216) return 3;
            if (action == 0) {
                using (var image = new Bitmap(w, h, PixelFormat.Format24bppRgb))
                using (var graphics = Graphics.FromImage(image))
                using (var jpeg = new MemoryStream()) {
                    if (!Ready()) return 2;
                    Capture(graphics, w, h);
                    if (!Ready()) return 2;
                    image.Save(jpeg, ImageFormat.Jpeg);
                    if (jpeg.Length < 1 || jpeg.Length > 4194304) return 5;
                    var stdout = Console.OpenStandardOutput();
                    var writer = new BinaryWriter(stdout);
                    writer.Write(w);
                    writer.Write(h);
                    jpeg.WriteTo(stdout);
                    stdout.Flush();
                    return 0;
                }
            }
            if (action == 1 && (w != expectedWidth || h != expectedHeight || x < 0 || y < 0 || x >= w || y >= h)) return 4;
            if (!Ready()) return 2;
            if (Down(0x10) || Down(0x11) || Down(0x12) || Down(0x5b) || Down(0x5c) ||
                Down(1) || Down(2) || Down(4) || Down(5) || Down(6)) return 7;
            if (action == 1) {
                // Normalized SendInput moves can land several pixels away on a scaled desktop.
                Point before, actual;
                if (!GetPhysicalCursorPos(out before)) return 8;
                System.Threading.Thread.Sleep(150);
                if (!GetPhysicalCursorPos(out actual) || before.x != actual.x || before.y != actual.y ||
                    !Ready() || Down(0x10) || Down(0x11) || Down(0x12) || Down(0x5b) || Down(0x5c) ||
                    Down(1) || Down(2) || Down(4) || Down(5) || Down(6) ||
                    !SetPhysicalCursorPos(x, y) || !GetPhysicalCursorPos(out actual) ||
                    actual.x != x || actual.y != y) return 8;
                var up = MouseInput(4, 0, 0);
                return Send(new Input[] { MouseInput(2, 0, 0), up }, up);
            }
            if (action != 2 || GetForegroundWindow() == IntPtr.Zero) return 2;
            if (Down(key)) return 7;
            uint extended = (key >= 0x21 && key <= 0x28) ? 1u : 0u;
            var keyUp = KeyInput(key, extended | 2);
            return Send(new Input[] { KeyInput(key, extended), keyUp }, keyUp);
        } finally { SetThreadDpiAwarenessContext(priorDpi); }
    }
}
'@
    exit [QmDesktop]::Run([int]$parts[0], [int]$parts[1], [int]$parts[2], [int]$parts[3], [int]$parts[4], [ushort]$parts[5])
} catch { exit 1 }
`;

const failures: Readonly<Record<number, string>> = {
  2: "Windows desktop control requires an active, unlocked interactive Windows desktop.",
  3: "Cannot establish physical primary-display coordinates or that display exceeds the size limit.",
  4: "Primary-display dimensions changed. Request a new screenshot before clicking.",
  5: "The desktop screenshot exceeded the image byte limit.",
  6: "Windows did not accept all input (for example, the target may be elevated). Input may have partially occurred.",
  8: "Cannot verify a stable pointer. Release buttons and modifiers and keep the mouse still. No click was sent.",
  7: "Release held modifiers, mouse buttons and the requested key before trying again.",
};

export const runWindowsDesktop: DesktopBackend = async (action, signal) => {
  if (process.platform !== "win32") throw new Error("Windows desktop control is available only on Windows.");
  const root = process.env.SystemRoot;
  if (!root || !isAbsolute(root)) throw new Error("Cannot locate Windows PowerShell: SystemRoot is missing.");
  signal?.throwIfAborted();
  const cwd = join(root, "System32", "WindowsPowerShell", "v1.0");
  const data = action.action === "click" ? [1, action.x, action.y, action.width, action.height, 0]
    : action.action === "keypress" ? [2, 0, 0, 0, 0, DESKTOP_KEYS[action.key]] : [0, 0, 0, 0, 0, 0];
  let child;
  try {
    child = Bun.spawn([join(cwd, "powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64")], {
      cwd, stdin: Buffer.from(data.join(" ") + "\n"), stdout: "pipe", stderr: "ignore", windowsHide: true,
    });
  } catch {
    throw new Error("Could not start the Windows PowerShell desktop helper.");
  }
  const reader = child.stdout.getReader();
  const deadline = AbortSignal.timeout(8000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const kill = () => {
    child.kill();
    void reader.cancel().catch(() => {});
  };
  stop.addEventListener("abort", kill, { once: true });
  if (stop.aborted) kill();
  try {
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > (action.action === "screenshot" ? MAX_IMAGE_BYTES + 8 : 0)) {
        throw new Error("Windows desktop helper returned unexpected or oversized output.");
      }
      chunks.push(value);
    }
    const exit = await child.exited;
    signal?.throwIfAborted();
    if (deadline.aborted) throw new Error("Windows desktop helper timed out. Input already sent cannot be undone.");
    if (exit) throw new Error(failures[exit] ?? "Windows desktop helper failed to initialize or perform the action.");
    if (action.action !== "screenshot") return;
    const bytes = Buffer.concat(chunks, length);
    if (bytes.length < 12 || bytes[8] !== 0xff || bytes[9] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) {
      throw new Error("Windows desktop helper did not return a JPEG screenshot.");
    }
    const width = bytes.readInt32LE(0), height = bytes.readInt32LE(4);
    if (!desktopSize(width, height)) throw new Error("Invalid desktop screenshot dimensions.");
    return { jpeg: bytes.subarray(8), width, height };
  } finally {
    stop.removeEventListener("abort", kill);
    if (child.exitCode === null && !stop.aborted) kill();
  }
};
