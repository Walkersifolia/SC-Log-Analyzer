using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;

namespace Logbook;

// Do not delete test artifacts. Record cleanup requests and warnings without UI.
internal static class UpdateAftercare
{
    internal static void Warn(string message) => Program.Record("warning", message);
    internal static void Retire(string path, string id)
    {
        using var file = UpdateFiles.Pin(path, id);
        Program.Record(Path.GetFileName(path)[4..10] + "-retired", id);
    }
    internal static void AfterExit(Process helper, string path, string id) => helper.Dispose();
}

internal static class Program
{
    public static readonly string Folder = Path.GetDirectoryName(Environment.ProcessPath!)!;
    public static string Scenario => Path.GetFileName(Folder);
    public static string Fixture(int v) => Path.GetFullPath(Path.Combine(Folder, "..", $"v{v}", "SC日志分析器.exe"));
    static string TestFile => Path.Combine(Folder, "样本 空格.md");
    public static string Digest(string path)
    {
        using var file = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(file));
    }

    public static void Record(string name, string value)
    {
        using var output = new StreamWriter(new FileStream(Path.Combine(Folder, name + ".result"), FileMode.CreateNew));
        output.Write(value);
    }

    static void Expect(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    static int Main(string[] args)
    {
        if (!Folder.Contains(@"\.local\v130\transaction\runs\", StringComparison.OrdinalIgnoreCase)) return 91;
        try
        {
            var major = Assembly.GetExecutingAssembly().GetName().Version!.Major;
            if (Digest(Environment.ProcessPath!) != Digest(Fixture(major))) return 92;
            Expect(Publisher.TrustedSigner(Environment.ProcessPath!) != null, "测试程序未通过内置公钥验证");
            if (UpdateTransaction.RunHelperIfRequested(args)) return 0;
            if (UpdateTransaction.TryGetResume(out string? log, out bool follow))
            {
                Expect(log == TestFile && follow, "状态未恢复");
                Expect(args.Length == 2 && !args.Any(a => a.Contains(TestFile)), "命令行暴露日志");
                if (Scenario == "rollback" && major == 2) { Record("early-exit", "2"); return 32; }
                Record("started", major + ":" + Path.GetFileName(Environment.ProcessPath));
                UpdateTransaction.SignalReady();
                UpdateTransaction.SignalReady();
                // Keep this surrogate UI alive until the helper observes readiness.
                SpinWait.SpinUntil(() => File.Exists(Path.Combine(Folder, major == 2 ? "backup-retired.result" : "update-retired.result")), 6000);
                return 0;
            }
            if (args is ["hold"])
            {
                Record("holding", "1");
                return SpinWait.SpinUntil(() => File.Exists(Path.Combine(Folder, "rejected.result")), 10000) ? 0 : 93;
            }
            if (args.Length != 0 || major != 1 || Path.GetFileName(Environment.ProcessPath) != "测试 日志.exe") return 94;
            var rejection = Scenario is not ("success" or "rollback" or "locked");
            var staged = Path.Combine(Folder, $".sc-update-{Guid.NewGuid():N}.exe");
            try
            {
                var target = UpdateTransaction.CheckTarget();
                Expect(target == Environment.ProcessPath, "路径未匹配");
                Expect(Scenario != "concurrent" && Scenario != "readonly", "预检不应通过");
                File.Copy(Scenario == "untrusted" ? Path.Combine(Folder, "..", "foreign-key.bin") : Fixture(2), staged);
                if (Scenario == "untrusted") Expect(Publisher.TrustedSigner(staged) == null, "错误公钥被接受");
                var hash = Digest(staged);
                if (Scenario == "stale") hash = new string('A', 64);
                if (Scenario == "foreign") target = Fixture(1);
                var expected = Scenario == "wrong-version" ? new Version(3, 0, 0) : new Version(2, 0, 0);
                var token = new CancellationToken(Scenario == "cancelled");
                UpdateTransaction.HandOffAsync(target, staged, hash, expected, TestFile, true, token).GetAwaiter().GetResult();
            }
            catch (Exception ex) when (rejection && ex is InvalidDataException or OperationCanceledException or EndOfStreamException)
            {
                Record("rejected", ex.GetType().Name + ":" + ex.Message);
                return 0;
            }
            Expect(!rejection, "错误样本意外通过");
            Record("committed", "1");
            return 0;
        }
        catch (Exception ex)
        {
            Record("error-" + Environment.ProcessId, ex.ToString());
            return 95;
        }
    }
}
