// Flickr Manager.exe: starts the local Flickr Manager server with no console window, keeps an icon
// in the notification area (Open, Show log, Quit), restarts the server after an in-app update
// (exit code 75) and opens the existing window when it's started a second time.
// With --background (how it starts at sign-in) it starts without opening the browser.
//
// Built with the C# compiler that ships with .NET Framework 4.x (every Windows 10 and 11 PC has it),
// so it needs nothing extra installed. Keep to C# 5 syntax for that compiler.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace FlickrManager
{
    static class Program
    {
        internal const string MutexName = "FlickrManager.TrayApp";
        internal const string OpenSignalName = "FlickrManager.TrayApp.Open";

        [STAThread]
        static int Main()
        {
            bool first;
            using (var mutex = new Mutex(true, MutexName, out first))
            {
                if (!first)
                {
                    // Already running: ask that copy to open the browser, then leave.
                    try { using (var signal = EventWaitHandle.OpenExisting(OpenSignalName)) signal.Set(); }
                    catch (Exception) { }
                    return 0;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var app = new TrayApp();
                Application.Run(app);
                GC.KeepAlive(mutex);
                return app.ExitCode;
            }
        }
    }

    sealed class TrayApp : ApplicationContext
    {
        const int RestartCode = 75;
        static readonly Regex UrlPattern = new Regex(@"http://127\.0\.0\.1:\d+/", RegexOptions.Compiled);

        readonly string appDir;
        readonly string node;
        readonly string server;
        readonly bool noBrowser = Environment.GetEnvironmentVariable("FLICKR_MANAGER_NO_OPEN") == "1";
        readonly NotifyIcon tray;
        readonly Control ui;
        readonly EventWaitHandle openSignal;
        readonly RegisteredWaitHandle openWait;
        readonly LinkedList<string> log = new LinkedList<string>();
        readonly object logLock = new object();
        readonly JobObject job = new JobObject();
        Process process;
        string url;
        bool openWhenReady = Array.IndexOf(Environment.GetCommandLineArgs(), "--background") < 0;
        bool quitting;
        DateTime startedAt;
        internal int ExitCode;

        public TrayApp()
        {
            appDir = AppDomain.CurrentDomain.BaseDirectory;
            server = Path.Combine(appDir, "flickr-server.mjs");
            node = FindNode();

            ui = new Control();
            ui.CreateControl();

            var menu = new ContextMenuStrip();
            var open = new ToolStripMenuItem("Open Flickr Manager", null, delegate { OpenBrowser(); });
            open.Font = new Font(open.Font, FontStyle.Bold);
            menu.Items.Add(open);
            menu.Items.Add(new ToolStripMenuItem("Show log", null, delegate { ShowLog(); }));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(new ToolStripMenuItem("Quit Flickr Manager", null, delegate { Quit(); }));

            tray = new NotifyIcon();
            tray.Icon = LoadIcon();
            tray.Text = "Flickr Manager";
            tray.ContextMenuStrip = menu;
            tray.MouseClick += delegate (object sender, MouseEventArgs e) { if (e.Button == MouseButtons.Left) OpenBrowser(); };
            tray.Visible = true;

            openSignal = new EventWaitHandle(false, EventResetMode.AutoReset, Program.OpenSignalName);
            openWait = ThreadPool.RegisterWaitForSingleObject(openSignal, delegate { OnUi(OpenBrowser); }, null, Timeout.Infinite, false);
            // Signing out or shutting down: stop the server cleanly so it can save its state.
            Microsoft.Win32.SystemEvents.SessionEnding += delegate { Quit(); };

            if (!File.Exists(server))
            {
                Fail("The app files are missing from " + appDir + ". Reinstall Flickr Manager.");
                return;
            }
            if (node == null)
            {
                Fail("Node.js wasn't found. Reinstall Flickr Manager, or install Node.js 22 or newer from nodejs.org.");
                return;
            }
            StartServer();
            ShowFirstRunTip();
        }

        static Icon LoadIcon()
        {
            try
            {
                using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("FlickrManager.ico"))
                {
                    if (stream != null) return new Icon(stream, SystemInformation.SmallIconSize);
                }
            }
            catch (Exception) { }
            return Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
        }

        string FindNode()
        {
            var bundled = Path.Combine(Path.Combine(appDir, "runtime"), "node.exe");
            if (File.Exists(bundled)) return bundled;
            var path = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (var dir in path.Split(Path.PathSeparator))
            {
                try
                {
                    var candidate = Path.Combine(dir.Trim().Trim('"'), "node.exe");
                    if (dir.Length > 0 && File.Exists(candidate)) return candidate;
                }
                catch (ArgumentException) { }
            }
            return null;
        }

        void OnUi(Action action)
        {
            if (ui.IsDisposed) return;
            try { ui.BeginInvoke(action); } catch (InvalidOperationException) { }
        }

        void StartServer()
        {
            url = null;
            startedAt = DateTime.UtcNow;
            var info = new ProcessStartInfo(node, Quote(server));
            info.WorkingDirectory = appDir;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;
            info.EnvironmentVariables["FLICKR_MANAGER_LAUNCHER"] = "windows-app";
            info.EnvironmentVariables["FLICKR_MANAGER_EXE"] = Application.ExecutablePath;
            process = new Process();
            process.StartInfo = info;
            process.EnableRaisingEvents = true;
            process.OutputDataReceived += OnOutput;
            process.ErrorDataReceived += OnOutput;
            var started = process;
            process.Exited += delegate { OnUi(delegate { OnServerExit(started); }); };
            try
            {
                process.Start();
            }
            catch (Exception error)
            {
                Fail("Node.js couldn't be started: " + error.Message);
                return;
            }
            job.Add(process);
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
        }

        void OnOutput(object sender, DataReceivedEventArgs e)
        {
            if (e.Data == null) return;
            lock (logLock)
            {
                log.AddLast("[" + DateTime.Now.ToString("HH:mm:ss") + "] " + e.Data);
                while (log.Count > 500) log.RemoveFirst();
            }
            var match = UrlPattern.Match(e.Data);
            if (match.Success)
            {
                var found = match.Value;
                OnUi(delegate
                {
                    url = found;
                    if (openWhenReady)
                    {
                        openWhenReady = false;
                        OpenBrowser();
                    }
                });
            }
        }

        void OnServerExit(Process exited)
        {
            if (exited != process) return;
            int code;
            try { code = exited.ExitCode; } catch (InvalidOperationException) { code = 1; }
            // Let the last output lines arrive before deciding what to show.
            try { exited.WaitForExit(); } catch (Exception) { }
            if (quitting) { ExitThread(); return; }
            if (code == RestartCode)
            {
                StartServer();
                return;
            }
            if (code == 0)
            {
                // Quit from inside the app, or another copy (started some other way) was already running.
                var other = AlreadyRunningUrl();
                if (other != null && !noBrowser)
                {
                    try { Process.Start(other); } catch (Exception) { }
                }
                ExitThread();
                return;
            }
            var quick = (DateTime.UtcNow - startedAt).TotalSeconds < 15;
            var message = (quick ? "Flickr Manager couldn't start." : "Flickr Manager stopped unexpectedly.") +
                "\n\n" + LastLines(8) + "\n\nStart it again?";
            if (MessageBox.Show(message, "Flickr Manager", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
            {
                openWhenReady = true;
                StartServer();
            }
            else
            {
                ExitCode = code;
                ExitThread();
            }
        }

        void OpenBrowser()
        {
            if (url == null) { openWhenReady = true; return; }
            if (noBrowser) return;
            try { Process.Start(url); }
            catch (Exception error) { MessageBox.Show("Open " + url + " in your browser.\n\n" + error.Message, "Flickr Manager"); }
        }

        string AlreadyRunningUrl()
        {
            lock (logLock)
            {
                foreach (var line in log)
                {
                    if (line.Contains("already running at")) return UrlPattern.Match(line).Success ? UrlPattern.Match(line).Value : null;
                }
            }
            return null;
        }

        string LastLines(int count)
        {
            lock (logLock)
            {
                var lines = new List<string>(log);
                var start = Math.Max(0, lines.Count - count);
                return lines.Count == 0 ? "(No output.)" : string.Join("\n", lines.GetRange(start, lines.Count - start).ToArray());
            }
        }

        void ShowLog()
        {
            try
            {
                var file = Path.Combine(Path.GetTempPath(), "Flickr Manager log.txt");
                string[] lines;
                lock (logLock) lines = new List<string>(log).ToArray();
                File.WriteAllLines(file, lines, Encoding.UTF8);
                Process.Start("notepad.exe", Quote(file));
            }
            catch (Exception error)
            {
                MessageBox.Show("The log couldn't be shown. " + error.Message, "Flickr Manager");
            }
        }

        void ShowFirstRunTip()
        {
            try
            {
                var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Flickr Manager");
                var marker = Path.Combine(folder, "tray-tip-shown");
                if (File.Exists(marker)) return;
                Directory.CreateDirectory(folder);
                File.WriteAllText(marker, DateTime.UtcNow.ToString("o"));
                tray.ShowBalloonTip(8000, "Flickr Manager is running",
                    "It opens in your browser. Click this icon to open it again, or right-click it to quit.", ToolTipIcon.None);
            }
            catch (Exception) { }
        }

        void Quit()
        {
            if (quitting) return;
            quitting = true;
            tray.Visible = false;
            var running = process;
            if (running == null || HasExited(running)) { ExitThread(); return; }
            // Ask the server to stop cleanly (it saves its state), then make sure it's gone.
            if (url != null)
            {
                try
                {
                    var request = (HttpWebRequest)WebRequest.Create(url + "api/quit");
                    request.Method = "POST";
                    request.Proxy = null;
                    request.Timeout = 3000;
                    request.ContentType = "application/json";
                    request.Headers["Origin"] = url.TrimEnd('/');
                    var body = Encoding.UTF8.GetBytes("{}");
                    request.ContentLength = body.Length;
                    using (var stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
                    using (request.GetResponse()) { }
                }
                catch (Exception) { }
            }
            if (!running.WaitForExit(5000))
            {
                try { running.Kill(); } catch (Exception) { }
            }
            ExitThread();
        }

        static bool HasExited(Process running)
        {
            try { return running.HasExited; } catch (InvalidOperationException) { return true; }
        }

        void Fail(string message)
        {
            MessageBox.Show(message, "Flickr Manager", MessageBoxButtons.OK, MessageBoxIcon.Error);
            ExitCode = 1;
            quitting = true;
            OnUi(ExitThread);
        }

        protected override void ExitThreadCore()
        {
            quitting = true;
            tray.Visible = false;
            tray.Dispose();
            var running = process;
            if (running != null && !HasExited(running))
            {
                try { running.Kill(); } catch (Exception) { }
            }
            job.Dispose();
            openWait.Unregister(null);
            openSignal.Dispose();
            ui.Dispose();
            base.ExitThreadCore();
        }

        static string Quote(string value)
        {
            return "\"" + value.Replace("\"", "\\\"") + "\"";
        }
    }

    // Ties the server to this app: if the app is closed in any way (even ended from Task Manager),
    // Windows stops the server too, so nothing is left running in the background. Programs the
    // server starts (the browser, PowerShell for saved sign-ins) are not tied to it.
    sealed class JobObject : IDisposable
    {
        const int ExtendedLimitInformation = 9;
        const uint KillOnJobClose = 0x2000;
        const uint SilentBreakawayOk = 0x1000;
        IntPtr handle;

        public JobObject()
        {
            handle = CreateJobObject(IntPtr.Zero, null);
            if (handle == IntPtr.Zero) return;
            var info = new ExtendedLimit();
            info.Basic.LimitFlags = KillOnJobClose | SilentBreakawayOk;
            var size = Marshal.SizeOf(typeof(ExtendedLimit));
            var memory = Marshal.AllocHGlobal(size);
            try
            {
                Marshal.StructureToPtr(info, memory, false);
                if (!SetInformationJobObject(handle, ExtendedLimitInformation, memory, (uint)size))
                {
                    CloseHandle(handle);
                    handle = IntPtr.Zero;
                }
            }
            finally { Marshal.FreeHGlobal(memory); }
        }

        public void Add(Process process)
        {
            if (handle == IntPtr.Zero) return;
            try { AssignProcessToJobObject(handle, process.Handle); } catch (Exception) { }
        }

        public void Dispose()
        {
            if (handle != IntPtr.Zero) CloseHandle(handle);
            handle = IntPtr.Zero;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct BasicLimit
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct IoCounters
        {
            public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
            public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct ExtendedLimit
        {
            public BasicLimit Basic;
            public IoCounters Io;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool CloseHandle(IntPtr handle);
    }
}
