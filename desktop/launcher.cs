// 阡理桌面外壳（C# 5 / .NET Framework，Windows 自带 csc 即可编译，无第三方依赖）
// 职责：
//   1) 单实例
//   2) 用自带的 runtime\node.exe 在后台拉起 server.mjs（无控制台窗口）
//   3) 轮询 /api/health，就绪后用 Edge 的 --app 模式开一个没有地址栏的独立窗口
//   4) 托盘常驻：打开窗口 / 浏览器打开 / 数据目录 / 停止服务并退出
// 编译：csc /target:winexe /codepage:65001 /win32icon:qianli.ico /out:阡理.exe launcher.cs

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

static class Launcher
{
    const int PORT = 7788;
    const string MUTEX_NAME = "QianliDesktopSingleInstance_v1";

    static string AppDir;
    static Process NodeProc;
    static NotifyIcon Tray;
    static bool ShuttingDown;

    static string BaseUrl { get { return "http://127.0.0.1:" + PORT; } }
    static string DataDir { get { return Path.Combine(AppDir, "data"); } }
    static string LogFile { get { return Path.Combine(DataDir, "server.log"); } }

    [STAThread]
    static void Main(string[] args)
    {
        AppDir = Path.GetDirectoryName(Application.ExecutablePath);
        try { Directory.CreateDirectory(DataDir); } catch { }

        bool created;
        Mutex mutex = new Mutex(true, MUTEX_NAME, out created);
        if (!created)
        {
            // 已经有一个阡理在跑：直接把窗口叫出来
            OpenWindow();
            return;
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        BuildTray();

        // 服务已在运行（例如上次没退干净）就复用，否则自己拉一个
        if (!Healthy(600))
        {
            if (!StartNode())
            {
                Tray.Visible = false;
                MessageBox.Show(
                    "找不到运行环境。\r\n\r\n请确认程序目录下存在 runtime\\node.exe（绿色版自带）。",
                    "阡理 · 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                GC.KeepAlive(mutex);
                return;
            }
        }

        if (!WaitHealthy(30000))
        {
            Tray.Visible = false;
            MessageBox.Show(
                "服务没有在 30 秒内就绪。\r\n\r\n日志：" + LogFile + "\r\n端口：" + PORT + "（若被占用，请先关掉占用程序或改用 QIANLI_PORT）",
                "阡理 · 启动超时", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            StopNode();
            GC.KeepAlive(mutex);
            return;
        }

        OpenWindow();
        Application.Run(new ApplicationContext());
    }

    // ---------- 托盘 ----------

    static void BuildTray()
    {
        Tray = new NotifyIcon();
        try { Tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
        catch { Tray.Icon = SystemIcons.Application; }
        Tray.Text = "阡理 · 论文降重与降 AIGC";
        Tray.Visible = true;

        ContextMenu menu = new ContextMenu();
        menu.MenuItems.Add("打开窗口", delegate { OpenWindow(); });
        menu.MenuItems.Add("在浏览器中打开", delegate { Process.Start(BaseUrl); });
        menu.MenuItems.Add("-");
        menu.MenuItems.Add("打开数据目录", delegate { Process.Start("explorer.exe", DataDir); });
        menu.MenuItems.Add("查看服务日志", delegate
        {
            if (File.Exists(LogFile)) Process.Start("notepad.exe", LogFile);
            else MessageBox.Show("还没有日志：" + LogFile, "阡理", MessageBoxButtons.OK, MessageBoxIcon.Information);
        });
        menu.MenuItems.Add("-");
        menu.MenuItems.Add("停止服务并退出", delegate { Shutdown(); });

        Tray.ContextMenu = menu;
        Tray.DoubleClick += delegate { OpenWindow(); };
    }

    // ---------- 服务进程 ----------

    static string NodePath()
    {
        string local = Path.Combine(AppDir, Path.Combine("runtime", "node.exe"));
        if (File.Exists(local)) return local;
        return null; // 不退回系统 node：绿色版必须自带运行时，避免版本漂移
    }

    static bool StartNode()
    {
        string node = NodePath();
        if (node == null) return false;

        ProcessStartInfo psi = new ProcessStartInfo(node, "\"" + Path.Combine(AppDir, "server.mjs") + "\"");
        psi.WorkingDirectory = AppDir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.WindowStyle = ProcessWindowStyle.Hidden;
        psi.EnvironmentVariables["QIANLI_PORT"] = PORT.ToString();
        psi.EnvironmentVariables["QIANLI_NO_BROWSER"] = "1";
        // 让服务知道父进程是谁：外壳被强杀后服务会自己退出，不留僵尸端口
        psi.EnvironmentVariables["QIANLI_PARENT_PID"] = Process.GetCurrentProcess().Id.ToString();

        try
        {
            NodeProc = Process.Start(psi);
            return NodeProc != null;
        }
        catch (Exception ex)
        {
            MessageBox.Show("拉起服务失败：" + ex.Message, "阡理", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
    }

    static void StopNode()
    {
        try
        {
            if (NodeProc != null && !NodeProc.HasExited)
            {
                NodeProc.Kill();
                NodeProc.WaitForExit(3000);
            }
        }
        catch { }
        // 兜底：按端口找残留进程（上次异常退出时会留下）。优先用自带的 node，避免依赖系统 PATH。
        try
        {
            string node = NodePath();
            if (node != null)
            {
                ProcessStartInfo psi = new ProcessStartInfo(node, "\"" + Path.Combine(AppDir, "start.cjs") + "\" --stop");
                psi.WorkingDirectory = AppDir;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.EnvironmentVariables["QIANLI_PORT"] = PORT.ToString();
                using (Process p = Process.Start(psi)) { p.WaitForExit(4000); }
            }
        }
        catch { }
    }

    static bool Healthy(int timeoutMs)
    {
        try
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(BaseUrl + "/api/health");
            req.Timeout = timeoutMs;
            req.Proxy = null;
            req.KeepAlive = false;
            using (HttpWebResponse r = (HttpWebResponse)req.GetResponse())
            {
                return r.StatusCode == HttpStatusCode.OK;
            }
        }
        catch { return false; }
    }

    static bool WaitHealthy(int totalMs)
    {
        int spent = 0;
        while (spent < totalMs)
        {
            if (Healthy(800)) return true;
            Thread.Sleep(250);
            spent += 250;
        }
        return false;
    }

    // ---------- 窗口 ----------

    static string FindEdge()
    {
        string[] candidates = new string[]
        {
            @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            @"C:\Program Files\Google\Chrome\Application\chrome.exe",
            @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
        };
        for (int i = 0; i < candidates.Length; i++)
            if (File.Exists(candidates[i])) return candidates[i];
        return null;
    }


    // ---------- 把窗口叫到前台（避免上次留在最小化/屏幕外）----------
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hWnd);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool MoveWindow(IntPtr hWnd, int x, int y, int w, int h, bool repaint);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }

    static IntPtr FindAppWindow()
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            System.Text.StringBuilder sb = new System.Text.StringBuilder(512);
            GetWindowText(h, sb, sb.Capacity);
            string title = sb.ToString();
            if (title != null && title.Contains("阡理 Qianli"))
            {
                found = h;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    static void BringToFront(int waitMs)
    {
        int step = 250;
        for (int waited = 0; waited < waitMs; waited += step)
        {
            IntPtr h = FindAppWindow();
            if (h != IntPtr.Zero)
            {
                ShowWindow(h, 9);   // SW_RESTORE
                RECT r;
                if (GetWindowRect(h, out r))
                {
                    int w = r.Right - r.Left;
                    int ht = r.Bottom - r.Top;
                    if (r.Left < -2000 || r.Top < -2000 || w < 400 || ht < 300)
                        MoveWindow(h, 120, 80, 1460, 960, true);
                }
                SetForegroundWindow(h);
                return;
            }
            Thread.Sleep(step);
        }
    }

    static void OpenWindow()
    {
        string browser = FindEdge();
        if (browser == null)
        {
            Process.Start(BaseUrl);
            return;
        }

        // 独立 profile：不碰用户日常浏览器的登录态与窗口；
        // --app 模式没有地址栏 / 标签栏 / 书签栏，看起来就是本软件的窗口。
        string profile = Path.Combine(DataDir, "app-profile");
        string args = "--app=" + BaseUrl + "/"
                    + " --window-size=1460,960"
                    + " --user-data-dir=\"" + profile + "\""
                    + " --no-first-run --no-default-browser-check --disable-features=TranslateUI";

        try
        {
            ProcessStartInfo psi = new ProcessStartInfo(browser, args);
            psi.UseShellExecute = false;
            Process.Start(psi);
            BringToFront(6000);
        }
        catch
        {
            Process.Start(BaseUrl);
        }
    }

    // ---------- 退出 ----------

    static void Shutdown()
    {
        if (ShuttingDown) return;
        ShuttingDown = true;
        try { if (Tray != null) Tray.Visible = false; } catch { }
        StopNode();
        Application.Exit();
    }
}
