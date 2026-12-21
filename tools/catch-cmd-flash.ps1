param(
  [int]$DurationSec = 0,
  [string]$LogPath = "",
  [switch]$IncludeHiddenCreate,
  [switch]$Quiet
)

$ErrorActionPreference = "Continue"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
if (-not $LogPath) {
  $LogPath = Join-Path $rootDir "logs\cmd-flash.log"
}
$logDir = Split-Path -Parent $LogPath
if (-not (Test-Path $logDir)) {
  New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}

$csCode = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class CmdFlashSpy {
    private delegate void WinEventDelegate(
        IntPtr hWinEventHook, uint eventType, IntPtr hwnd,
        int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenDesktop(string lpszDesktop, uint dwFlags, bool fInherit, uint dwDesiredAccess);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetThreadDesktop(IntPtr hDesktop);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseDesktop(IntPtr hDesktop);
    [DllImport("user32.dll")]
    private static extern IntPtr SetWinEventHook(
        uint eventMin, uint eventMax, IntPtr hmodWinEventProc,
        WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags);
    [DllImport("user32.dll")]
    private static extern bool UnhookWinEvent(IntPtr hWinEventHook);
    [DllImport("user32.dll")]
    private static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);
    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);
    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageNameW(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref int lpdwSize);
    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(
        IntPtr processHandle, int processInformationClass,
        ref PROCESS_BASIC_INFORMATION processInformation, int processInformationLength, out int returnLength);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int ptX; public int ptY; }
    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_BASIC_INFORMATION {
        public IntPtr Reserved1;
        public IntPtr PebBaseAddress;
        public IntPtr Reserved2_0;
        public IntPtr Reserved2_1;
        public IntPtr UniqueProcessId;
        public IntPtr InheritedFromUniqueProcessId;
    }

    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    private static string GetExeName(uint pid) {
        if (pid == 0) return "";
        IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) {
            try { return Process.GetProcessById((int)pid).ProcessName; } catch { return "?"; }
        }
        try {
            var sb = new StringBuilder(512);
            int sz = sb.Capacity;
            if (QueryFullProcessImageNameW(h, 0, sb, ref sz)) {
                return Path.GetFileName(sb.ToString());
            }
            return "?";
        } finally {
            CloseHandle(h);
        }
    }

    private static uint GetParentPid(uint pid) {
        if (pid == 0) return 0;
        IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) return 0;
        try {
            var pbi = new PROCESS_BASIC_INFORMATION();
            int retLen = 0;
            int status = NtQueryInformationProcess(h, 0, ref pbi, Marshal.SizeOf(typeof(PROCESS_BASIC_INFORMATION)), out retLen);
            if (status == 0) {
                return (uint)pbi.InheritedFromUniqueProcessId.ToInt64();
            }
            return 0;
        } finally {
            CloseHandle(h);
        }
    }

    private static string TryGetCommandLine(uint pid) {
        if (pid == 0) return "";
        try {
            using (var searcher = new ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE ProcessId=" + pid))
            using (var results = searcher.Get()) {
                foreach (ManagementObject obj in results) {
                    var cl = obj["CommandLine"];
                    if (cl != null) return cl.ToString().Replace("\r", " ").Replace("\n", " ");
                }
            }
        } catch { }
        return "";
    }

    private static bool IsConsoleClass(string cls) {
        return cls == "ConsoleWindowClass"
            || cls == "PseudoConsoleWindow"
            || cls == "CASCADIA_HOSTING_WINDOW_CLASS";
    }

    public static int Run(int durationSec, string logPath, bool includeHiddenCreate, bool quiet, uint selfPid) {
        int count = 0;
        var seenRecent = new Dictionary<string, long>();
        uint selfParent = GetParentPid(selfPid);

        Action<string> emit = (line) => {
            try {
                File.AppendAllText(logPath, line + Environment.NewLine, new UTF8Encoding(false));
            } catch { }
            if (!quiet) {
                Console.WriteLine(line);
            }
        };

        var thread = new Thread(() => {
            IntPtr hDesk = OpenDesktop("Default", 0, false, 0x01FF);
            if (hDesk == IntPtr.Zero) {
                emit("[ERR] OpenDesktop(Default) failed Win32=" + Marshal.GetLastWin32Error());
                return;
            }
            if (!SetThreadDesktop(hDesk)) {
                emit("[ERR] SetThreadDesktop(Default) failed Win32=" + Marshal.GetLastWin32Error());
                CloseDesktop(hDesk);
                return;
            }

            WinEventDelegate cb = (hook, evt, hwnd, idObj, idChild, tid, time) => {
                if (idObj != 0 || hwnd == IntPtr.Zero) return;
                if (evt != 0x8000 && evt != 0x8002 && evt != 0x0003) return;

                var clsSb = new StringBuilder(256);
                GetClassName(hwnd, clsSb, clsSb.Capacity);
                string cls = clsSb.ToString();
                if (!IsConsoleClass(cls)) return;

                bool vis = IsWindowVisible(hwnd);
                if (!vis && !includeHiddenCreate) return;

                uint pid = 0;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid == selfPid || pid == selfParent) return;

                long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                string dedupeKey = hwnd.ToInt64() + ":" + evt + ":" + pid;
                long lastMs;
                if (seenRecent.TryGetValue(dedupeKey, out lastMs) && (nowMs - lastMs) < 300) return;
                seenRecent[dedupeKey] = nowMs;

                // 亚毫秒级抓捕：立刻在 C# 层读出进程名 + 父进程 + 祖父进程（防止闪窗进程几毫秒内退出）
                string procName = GetExeName(pid);
                uint ppid = GetParentPid(pid);
                string parentName = GetExeName(ppid);
                uint gppid = GetParentPid(ppid);
                string grandName = GetExeName(gppid);

                var titleSb = new StringBuilder(256);
                GetWindowText(hwnd, titleSb, titleSb.Capacity);
                RECT r;
                GetWindowRect(hwnd, out r);
                string cmdLine = TryGetCommandLine(pid);
                if (string.IsNullOrEmpty(cmdLine) && ppid != 0) {
                    cmdLine = "(parent) " + TryGetCommandLine(ppid);
                }
                if (cmdLine.Length > 360) cmdLine = cmdLine.Substring(0, 360) + "...";

                string evName = evt == 0x8002 ? "SHOW" : (evt == 0x8000 ? "CREATE" : "FG");
                string line = string.Format(
                    "[{0:yyyy-MM-dd HH:mm:ss.fff}] {1} vis={2} cls={3} size={4}x{5} pid={6}({7}) <- ppid={8}({9}) <- gppid={10}({11}) title=\"{12}\" cmd={13}",
                    DateTime.Now, evName, vis, cls, r.Right - r.Left, r.Bottom - r.Top,
                    pid, procName, ppid, parentName, gppid, grandName,
                    titleSb.ToString().Replace("\"", "'"), cmdLine
                );
                count++;
                emit(line);
            };

            IntPtr h1 = SetWinEventHook(0x8000, 0x8002, IntPtr.Zero, cb, 0, 0, 0);
            IntPtr h2 = SetWinEventHook(0x0003, 0x0003, IntPtr.Zero, cb, 0, 0, 0);
            if (h1 == IntPtr.Zero) {
                emit("[ERR] SetWinEventHook failed Win32=" + Marshal.GetLastWin32Error());
                CloseDesktop(hDesk);
                return;
            }
            try {
                emit(string.Format("[{0:yyyy-MM-dd HH:mm:ss.fff}] START watching WinSta0\\Default (duration={1}s, log={2})",
                    DateTime.Now, durationSec, logPath));
                var sw = Stopwatch.StartNew();
                MSG msg;
                while (durationSec <= 0 || sw.Elapsed.TotalSeconds < durationSec) {
                    while (PeekMessage(out msg, IntPtr.Zero, 0, 0, 1)) {
                        TranslateMessage(ref msg);
                        DispatchMessage(ref msg);
                    }
                    Thread.Sleep(5);
                }
            } finally {
                if (h1 != IntPtr.Zero) UnhookWinEvent(h1);
                if (h2 != IntPtr.Zero) UnhookWinEvent(h2);
                CloseDesktop(hDesk);
                emit(string.Format("[{0:yyyy-MM-dd HH:mm:ss.fff}] STOP captured={1}", DateTime.Now, count));
            }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        return count;
    }
}
'@

Add-Type -TypeDefinition $csCode -ReferencedAssemblies System.Management
if (-not $Quiet) {
  Write-Host "========================================================"
  Write-Host " WinSta0\Default CMD 闪窗抓捕器已启动（Ctrl+C 停止）"
  Write-Host " 日志路径: $LogPath"
  if ($DurationSec -gt 0) {
    Write-Host " 监听时长: ${DurationSec}s"
  }
  Write-Host "========================================================"
}
$captured = [CmdFlashSpy]::Run($DurationSec, $LogPath, [bool]$IncludeHiddenCreate, [bool]$Quiet, [uint32]$PID)
if (-not $Quiet) {
  Write-Host "抓捕结束，共记录 $captured 条主桌面控制台窗口事件。日志：$LogPath"
}
