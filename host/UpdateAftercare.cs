using System.Diagnostics;

namespace Logbook;

internal static class UpdateAftercare
{
    // Report failures in the running window, never as files beside the EXE.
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
        lock (pending)
        {
            if (report == null) pending.Enqueue(message);
            else report(message);
        }
    }

    internal static void Retire(string path, string id)
    {
        try { UpdateFiles.RemoveOwned(path, id); }
        catch (Exception) { Warn("更新临时文件未能安全清理，已原样保留：\n" + path); }
    }

    // 旧协议或助手仍在退出时，由接手的进程在它退出后清理。
    internal static void AfterExit(Process helper, string path, string id) => _ = Task.Run(() =>
    {
        using (helper)
        {
            if (!helper.WaitForExit(120000)) { Warn("更新尚未结束，请勿移动程序。"); return; }
            if (helper.ExitCode == 75) Warn("旧版更新助手未能确认更新完成，请在「关于」中查看当前版本。");
            Retire(path, id);
        }
    });
}
