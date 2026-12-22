// Throwaway: start one command under a Windows restriction that needs no admin rights, and return what it printed.
using System; using System.Collections.Generic; using System.ComponentModel; using System.IO; using System.Runtime.InteropServices; using System.Security.Principal; using System.Text; using System.Threading.Tasks; using Microsoft.Win32.SafeHandles;
public static class Sandbox {
  [StructLayout(LayoutKind.Sequential)] struct SA { public int len; public IntPtr sd; public int inherit; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct SI { public int cb; public string a, desktop, title; public int x, y, w, h, cx, cy, fill, flags; public short show, r2; public IntPtr r3, hin, hout, herr; }
  [StructLayout(LayoutKind.Sequential)] struct SIEX { public SI si; public IntPtr attrs; }
  [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr proc, thread; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct SIDATTR { public IntPtr sid; public uint attr; }
  [StructLayout(LayoutKind.Sequential)] struct SECCAP { public IntPtr sid; public IntPtr caps; public uint count; public uint reserved; }
  [DllImport("kernel32", SetLastError = true)] static extern bool CreatePipe(out IntPtr r, out IntPtr w, ref SA sa, int size);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, int mask, int flags);
  [DllImport("kernel32", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32", SetLastError = true)] static extern bool TerminateJobObject(IntPtr h, uint code);
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr a, string n);
  [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32", SetLastError = true)] static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr l, int n, int f, ref IntPtr size);
  [DllImport("kernel32", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr l, uint f, IntPtr attr, IntPtr val, IntPtr size, IntPtr p, IntPtr r);
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inh, uint flags, IntPtr env, string cwd, ref SIEX si, out PI pi);
  [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessAsUserW(IntPtr tok, string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inh, uint flags, IntPtr env, string cwd, ref SI si, out PI pi);
  [DllImport("advapi32", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr tok);
  [DllImport("advapi32", SetLastError = true)] static extern bool CreateRestrictedToken(IntPtr tok, uint flags, uint nd, IntPtr d, uint np, IntPtr p, uint nr, SIDATTR[] r, out IntPtr res);
  [DllImport("advapi32", SetLastError = true)] static extern bool GetTokenInformation(IntPtr tok, int cls, IntPtr buf, int len, out int need);
  [DllImport("advapi32", SetLastError = true)] static extern bool SetTokenInformation(IntPtr tok, int cls, ref IntPtr buf, int len);
  [DllImport("userenv", CharSet = CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string n, out IntPtr sid);
  [DllImport("advapi32", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr tok, uint access, IntPtr sa, int level, int type, out IntPtr res);
  [DllImport("advapi32", SetLastError = true, EntryPoint = "SetTokenInformation")] static extern bool SetTokenLabel(IntPtr tok, int cls, ref SIDATTR label, int len);
  static IntPtr SidPtr(string s) { var sid = new SecurityIdentifier(s); var b = new byte[sid.BinaryLength]; sid.GetBinaryForm(b, 0); var p = Marshal.AllocHGlobal(b.Length); Marshal.Copy(b, 0, p, b.Length); return p; }
  static string LogonSid() { foreach (var g in WindowsIdentity.GetCurrent().Groups) if (g.Value.StartsWith("S-1-5-5-")) return g.Value; IntPtr t; OpenProcessToken(GetCurrentProcess(), 8, out t); int need; GetTokenInformation(t, 28, IntPtr.Zero, 0, out need); var b = Marshal.AllocHGlobal(need); if (!GetTokenInformation(t, 28, b, need, out need)) throw new Win32Exception(); return new SecurityIdentifier(Marshal.ReadIntPtr(b, 8)).Value; }
  [DllImport("userenv", CharSet = CharSet.Unicode)] static extern int CreateAppContainerProfile(string n, string d, string c, IntPtr caps, uint count, out IntPtr sid);
  [DllImport("userenv", CharSet = CharSet.Unicode)] static extern int DeleteAppContainerProfile(string n);
  /// Registers the container for this user (a folder under LOCALAPPDATA\Packages and a registry key). Undone by Forget.
  public static string Register(string name) { IntPtr s; var hr = CreateAppContainerProfile(name, name, name, IntPtr.Zero, 0, out s); return hr == 0 ? "registered" : "0x" + hr.ToString("x"); }
  public static string Forget(string name) { return "0x" + DeleteAppContainerProfile(name).ToString("x"); }
  public static string ContainerSid(string name) { IntPtr s; var hr = DeriveAppContainerSidFromAppContainerName(name, out s); if (hr != 0) throw new Win32Exception(hr); return new SecurityIdentifier(s).Value; }
  static IntPtr EnvBlock(IDictionary<string, string> env) { var l = new List<string>(env.Keys); l.Sort(StringComparer.OrdinalIgnoreCase); var sb = new StringBuilder(); foreach (var k in l) sb.Append(k).Append('=').Append(env[k]).Append('\0'); sb.Append('\0'); return Marshal.StringToHGlobalUni(sb.ToString()); }
  /// mode: "none", "restricted" (writes need `sid`), "container" (everything needs `sid`; caps are capability SIDs)
  public static string Run(string mode, string sid, string[] caps, string cmd, string cwd, IDictionary<string, string> env, int ms) {
    var sa = new SA { len = Marshal.SizeOf<SA>(), inherit = 1 }; IntPtr or, ow, ir, iw; CreatePipe(out or, out ow, ref sa, 0); CreatePipe(out ir, out iw, ref sa, 0); SetHandleInformation(or, 1, 0); SetHandleInformation(iw, 1, 0);
    var si = new SI { flags = 0x100, hin = ir, hout = ow, herr = ow }; PI pi; bool ok; const uint F = 0x08000000 | 0x400 | 4; var line = new StringBuilder(cmd); var e = EnvBlock(env); string why = "";
    if (mode == "container") {
      var size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size); var list = Marshal.AllocHGlobal(size); InitializeProcThreadAttributeList(list, 1, 0, ref size);
      var arr = Marshal.AllocHGlobal(16 * Math.Max(1, caps.Length)); for (int i = 0; i < caps.Length; i++) Marshal.StructureToPtr(new SIDATTR { sid = SidPtr(caps[i]), attr = 4 }, arr + 16 * i, false);
      var sc = new SECCAP { sid = SidPtr(sid), caps = caps.Length == 0 ? IntPtr.Zero : arr, count = (uint)caps.Length }; var p = Marshal.AllocHGlobal(Marshal.SizeOf<SECCAP>()); Marshal.StructureToPtr(sc, p, false);
      if (!UpdateProcThreadAttribute(list, 0, (IntPtr)0x20009, p, (IntPtr)Marshal.SizeOf<SECCAP>(), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception();
      var ex = new SIEX { si = si, attrs = list }; ex.si.cb = Marshal.SizeOf<SIEX>(); ok = CreateProcessW(null, line, IntPtr.Zero, IntPtr.Zero, true, F | 0x80000, e, cwd, ref ex, out pi);
    } else if (mode == "restricted") {
      IntPtr tok, res; if (!OpenProcessToken(GetCurrentProcess(), 0xF01FF, out tok)) throw new Win32Exception(); var logon = LogonSid();
      var r = new[] { new SIDATTR { sid = SidPtr(sid) }, new SIDATTR { sid = SidPtr(logon) }, new SIDATTR { sid = SidPtr("S-1-1-0") } };
      if (!CreateRestrictedToken(tok, 1 | 4 | 8, 0, IntPtr.Zero, 0, IntPtr.Zero, (uint)r.Length, r, out res)) throw new Win32Exception();
      var acl = new System.Security.AccessControl.DiscretionaryAcl(false, false, 4); foreach (var s in new[] { WindowsIdentity.GetCurrent().User.Value, logon, sid, "S-1-5-18" }) acl.AddAccess(System.Security.AccessControl.AccessControlType.Allow, new SecurityIdentifier(s), 0x10000000, 0, 0);
      var ab = new byte[acl.BinaryLength]; acl.GetBinaryForm(ab, 0); var ap = Marshal.AllocHGlobal(ab.Length); Marshal.Copy(ab, 0, ap, ab.Length); if (!SetTokenInformation(res, 6, ref ap, IntPtr.Size)) throw new Win32Exception();
      si.cb = Marshal.SizeOf<SI>(); ok = CreateProcessAsUserW(res, null, line, IntPtr.Zero, IntPtr.Zero, true, F, e, cwd, ref si, out pi);
    } else if (mode == "low") {
      IntPtr tok, res; if (!OpenProcessToken(GetCurrentProcess(), 0xF01FF, out tok) || !DuplicateTokenEx(tok, 0xF01FF, IntPtr.Zero, 2, 1, out res)) throw new Win32Exception();
      var label = new SIDATTR { sid = SidPtr("S-1-16-4096"), attr = 0x20 }; if (!SetTokenLabel(res, 25, ref label, Marshal.SizeOf<SIDATTR>() + 12)) throw new Win32Exception();
      si.cb = Marshal.SizeOf<SI>(); ok = CreateProcessAsUserW(res, null, line, IntPtr.Zero, IntPtr.Zero, true, F, e, cwd, ref si, out pi);
    } else { var ex = new SIEX { si = si }; ex.si.cb = Marshal.SizeOf<SI>(); ok = CreateProcessW(null, line, IntPtr.Zero, IntPtr.Zero, true, F, e, cwd, ref ex, out pi); }
    if (!ok) why = new Win32Exception().Message; CloseHandle(ow); CloseHandle(ir); CloseHandle(iw); if (!ok) return "NOSTART " + why;
    var job = CreateJobObjectW(IntPtr.Zero, null); AssignProcessToJobObject(job, pi.proc); ResumeThread(pi.thread);
    var read = Task.Run(() => { using (var s = new FileStream(new SafeFileHandle(or, true), FileAccess.Read)) using (var t = new StreamReader(s, new UTF8Encoding(false))) return t.ReadToEnd(); });
    var late = WaitForSingleObject(pi.proc, (uint)ms) != 0; uint code; GetExitCodeProcess(pi.proc, out code); TerminateJobObject(job, 1); read.Wait(3000); CloseHandle(pi.proc); CloseHandle(pi.thread);
    return (late ? "TIMEOUT" : "exit " + unchecked((int)code)) + "\n" + (read.IsCompleted ? read.Result : "");
  }
}
