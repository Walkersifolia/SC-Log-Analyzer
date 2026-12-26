using System.Diagnostics;

namespace Logbook;

internal static class UpdateAftercare
{
    // The helper has no desktop UI. Its verified child reports the result inside
    // the logbook dialog. If neither version can start, preserve recovery details.
    const int WarningExitCode = 75;
    static Action<string>? report;
    static readonly Queue<string> pending = new();

    internal static void Attach(Action<string> send)
    {
        lock (pending)
        {
            report = send;
            while (pending.TryDequeue(out var message)) send(message);
        }
    }

    internal static void Warn(string message)
    {
        if (Environment.GetCommandLineArgs().ElementAtOrDefault(1) == "--sc-apply-update")
        {
            Environment.ExitCode = WarningExitCode;
            try
            {
                using var log = new StreamWriter(new FileStream(ReportPath(Environment.ProcessPath!), FileMode.CreateNew));
                log.Write(message);
            }
            catch (IOException) { Debug.WriteLine(message); }
            catch (UnauthorizedAccessException) { Debug.WriteLine(message); }
            return;
        }
        lock (pending)
        {
            if (report == null) pending.Enqueue(message);
            else report(message);
        }
    }

    static string ReportPath(string helper) => Path.ChangeExtension(helper, ".recovery.txt");

    internal static void Retire(string path, string id)
    {
        try { UpdateFiles.RemoveOwned(path, id); }
        catch (Exception) { Warn("更新临时文件未能安全清理，已原样保留：\n" + path); }
    }

    // Windows cannot remove the running helper. Its authenticated child owns cleanup.
    internal static void AfterExit(Process helper, string path, string id) => _ = Task.Run(() =>
    {
        using (helper)
        {
            if (!helper.WaitForExit(120000)) { Warn("更新尚未结束，请勿移动程序。"); return; }
            if (helper.ExitCode == WarningExitCode)
                Warn("更新未正常完成，请检查当前版本。若已生成恢复说明，位置为：\n" + ReportPath(path));
            Retire(path, id);
        }
    });
}
