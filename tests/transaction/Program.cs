using System.Diagnostics;
using System.IO.Pipes;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;

namespace Logbook;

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

    // Exercise the v1.3.0/1.3.1 wire format independently of the current sender.
    // A tiny pipe buffer forces both writes to complete off the UI context.
    static async Task<int> LegacyHelper(Guid key)
    {
        string target = Path.Combine(Folder, "测试 日志.exe");
        Expect(Environment.ProcessPath == Path.Combine(Folder, $".sc-helper-{key:N}.exe"), "旧版助手路径错误");
        using var image = UpdateFiles.Pin(target, sha256: Digest(Fixture(2)));
        using var pipe = new NamedPipeServerStream($"SCLogbook.Update.{key:N}", PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly, 1, 1);
        using var limit = new CancellationTokenSource(10000);
        using var child = Process.Start(new ProcessStartInfo(target)
        {
            WorkingDirectory = Folder, UseShellExecute = false, ArgumentList = { "--sc-resume-update", key.ToString("N") }
        })!;
        await pipe.WaitForConnectionAsync(limit.Token);
        var state = JsonSerializer.SerializeToUtf8Bytes(new
        {
            Version = new Version(2, 0, 0), Id = UpdateFiles.Identity(image.SafeFileHandle), Log = TestFile, Follow = true
        });
        await pipe.WriteAsync(BitConverter.GetBytes(state.Length), limit.Token);
        await pipe.WriteAsync(state, limit.Token);
        var size = new byte[4];
        await pipe.ReadExactlyAsync(size, limit.Token);
        int length = BitConverter.ToInt32(size);
        Expect(length is > 0 and <= 128 && File.Exists(Path.Combine(Folder, "started.result")), "就绪回执无效或提前发送");
        var body = new byte[length];
        await pipe.ReadExactlyAsync(body, limit.Token);
        Expect(JsonSerializer.Deserialize<Version>(body) == new Version(2, 0, 0) && !child.HasExited, "旧版助手未收到完整回执");
        Record("received", "2");
        return 0;
    }

    static int Main(string[] args)
    {
        if (!Folder.Contains(@"\.local\v130\transaction\runs\", StringComparison.OrdinalIgnoreCase)) return 91;
        try
        {
            var major = Assembly.GetExecutingAssembly().GetName().Version!.Major;
            if (Digest(Environment.ProcessPath!) != Digest(Fixture(major))) return 92;
            Expect(Publisher.TrustedSigner(Environment.ProcessPath!) != null, "测试程序未通过内置公钥验证");
            if (Scenario == "legacy" && major == 1 && args is ["legacy", var key])
                return LegacyHelper(Guid.ParseExact(key, "N")).GetAwaiter().GetResult();
            if (UpdateTransaction.RunHelperIfRequested(args)) return 0;
            if (UpdateTransaction.TryGetResume(out string? log, out bool follow))
            {
                Expect(log == TestFile && follow, "状态未恢复");
                Expect(args.Length == 2 && !args.Any(a => a.Contains(TestFile)), "命令行暴露日志");
                Expect(Path.GetFileName(Environment.ProcessPath) == "测试 日志.exe", "重启未使用原路径");
                UpdateAftercare.Attach(message => Record("warning", message));
                if (Scenario == "early-exit" && major == 2) { Record("early-exit", "2"); return 32; }
                Expect(major == (Scenario == "locked" ? 1 : 2), "重启版本不正确");
                Record("started", major + ":" + Path.GetFileName(Environment.ProcessPath));
                // The real window sends its version from a UI callback. A synchronous
                // wait for a continuation posted to that same context cannot finish.
                SynchronizationContext.SetSynchronizationContext(new UiContext());
                var pending = UpdateTransaction.SignalReady();
                SynchronizationContext.SetSynchronizationContext(null);
                pending.GetAwaiter().GetResult();
                Record("confirmed", major.ToString());
                Expect(SpinWait.SpinUntil(() => !Directory.EnumerateFiles(Folder, ".sc-*").Any(), 6000), "更新后有残留文件");
                Expect(UpdateTransaction.CheckTarget() == Environment.ProcessPath, "不能继续从原路径更新");
                Record("clean", major.ToString());
                return 0;
            }
            if (args is ["hold"])
            {
                Record("holding", "1");
                return SpinWait.SpinUntil(() => File.Exists(Path.Combine(Folder, "rejected.result")), 10000) ? 0 : 93;
            }
            if (args.Length != 0 || major != 1 || Path.GetFileName(Environment.ProcessPath) != "测试 日志.exe") return 94;
            var rejection = Scenario is not ("success" or "early-exit" or "locked");
            var staged = Path.Combine(Folder, $".sc-update-{Guid.NewGuid():N}.exe");
            string? stagedId = null;
            try
            {
                var target = UpdateTransaction.CheckTarget();
                Expect(target == Environment.ProcessPath, "路径未匹配");
                Expect(Scenario != "concurrent" && Scenario != "readonly", "预检不应通过");
                File.Copy(Scenario == "untrusted" ? Path.Combine(Folder, "..", "foreign-key.bin") : Fixture(2), staged);
                using (var pin = UpdateFiles.Pin(staged)) stagedId = UpdateFiles.Identity(pin.SafeFileHandle);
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
                // Match the production caller's cancellation/rejection cleanup.
                if (stagedId != null) UpdateFiles.RemoveOwned(staged, stagedId);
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

    sealed class UiContext : SynchronizationContext
    {
        public override void Post(SendOrPostCallback callback, object? state) => Record("ui-blocked", "callback queued");
    }
}
