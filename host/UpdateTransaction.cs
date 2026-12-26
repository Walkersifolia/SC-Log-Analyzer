using System.Diagnostics;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;
using static Logbook.UpdateFiles;

namespace Logbook;

// The three processes are: current EXE => byte-identical helper => new EXE at
// the original path. Only a one-use pipe name, never a path, goes on argv.
internal static class UpdateTransaction
{
    const string Apply = "--sc-apply-update", Resume = "--sc-resume-update";
    const int HandshakeMs = 20000, ExitMs = 30000, ReadyMs = 60000;
    static string Self => Environment.ProcessPath ?? throw new InvalidDataException("无法定位当前程序。");
    static readonly Version Current = Version.Parse(Assembly.GetExecutingAssembly().GetName().Version!.ToString(3));
    static string? initialId;
    static Restart? resume;
    static NamedPipeClientStream? readyChannel;

    sealed record Request(string OldId, string OldHash, Guid Package, string NewId, string NewHash,
        Version Expected, string? Log, bool Follow);
    sealed record Restart(Version Version, string Id, string? Log, bool Follow);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out int pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out int pid);

    static string Beside(string path, string role, Guid key) =>
        Path.Combine(Path.GetDirectoryName(path)!, $".sc-{role}-{key:N}.exe");
    static string Channel(Guid key) => "SCLogbook.Update." + key.ToString("N");
    static NamedPipeServerStream Server(Guid key) => new(Channel(key), PipeDirection.InOut, 1,
        PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);

    static Process Start(string exe, string mode, Guid key) => Process.Start(new ProcessStartInfo(exe)
    {
        UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe)!,
        ArgumentList = { mode, key.ToString("N") }
    }) ?? throw new IOException("无法启动更新进程。");

    static async Task Accept(NamedPipeServerStream pipe, Process child, CancellationToken token)
    {
        using var wait = CancellationTokenSource.CreateLinkedTokenSource(token);
        Task connected = pipe.WaitForConnectionAsync(wait.Token);
        Task exited = child.WaitForExitAsync(wait.Token);
        await Task.WhenAny(connected, exited);
        await wait.CancelAsync();
        if (child.HasExited) throw new InvalidDataException("更新进程在建立连接前退出。");
        await connected;
        if (!GetNamedPipeClientProcessId(pipe.SafePipeHandle, out int pid) || pid != child.Id || child.HasExited)
            throw new InvalidDataException("无法确认更新子进程身份。");
    }

    static Process Connect(NamedPipeClientStream pipe, CancellationToken token)
    {
        pipe.ConnectAsync(HandshakeMs, token).GetAwaiter().GetResult();
        if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out int pid) || pid == Environment.ProcessId)
            throw new InvalidDataException("更新通道身份无效。");
        var server = Process.GetProcessById(pid);
        try
        {
            _ = server.SafeHandle; // wait on this exact process, never a recycled PID
            using var current = Process.GetCurrentProcess();
            if (server.HasExited || server.StartTime > current.StartTime)
                throw new InvalidDataException("更新发起程序已退出。");
            return server;
        }
        catch { server.Dispose(); throw; }
    }

    // Length-prefixed messages are bounded even if an unexpected process connects.
    static async Task Send<T>(Stream pipe, T value, CancellationToken token)
    {
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(value);
        if (bytes.Length > 262144) throw new InvalidDataException("更新消息过长。");
        await pipe.WriteAsync(BitConverter.GetBytes(bytes.Length), token);
        await pipe.WriteAsync(bytes, token);
    }

    static async Task<T> Read<T>(Stream pipe, CancellationToken token)
    {
        byte[] size = new byte[4];
        await pipe.ReadExactlyAsync(size, token);
        int length = BitConverter.ToInt32(size);
        if (length is < 1 or > 262144) throw new InvalidDataException("更新消息无效。");
        byte[] bytes = new byte[length];
        await pipe.ReadExactlyAsync(bytes, token);
        return JsonSerializer.Deserialize<T>(bytes) ?? throw new InvalidDataException("更新消息为空。");
    }

    public static bool RunHelperIfRequested(string[] args)
    {
        bool helper = args.FirstOrDefault() == Apply;
        bool restart = args.FirstOrDefault() == Resume;
        if (!helper)
        {
            // Do not block ordinary reading in a read-only, temporary or linked folder.
            try { using var pin = Pin(Self); initialId = Identity(pin.SafeFileHandle); }
            catch { initialId = null; }
            if (!restart) return false;
        }
        if (args.Length != 2 || !Guid.TryParseExact(args[1], "N", out var key)) return true;
        try
        {
            if (helper) Install(key);
            else ReceiveRestart(key);
            return helper;
        }
        catch (Exception) { return true; } // malformed or unsolicited internal mode: no window or update
    }

    public static bool TryGetResume(out string? file, out bool follow)
    {
        file = resume?.Log;
        follow = resume?.Follow ?? false;
        return resume != null;
    }

    public static void SignalReady()
    {
        using var pipe = Interlocked.Exchange(ref readyChannel, null);
        if (pipe == null) return;
        try
        {
            using var timeout = new CancellationTokenSource(2000);
            Send(pipe, Current, timeout.Token).GetAwaiter().GetResult();
        }
        catch (Exception) { /* late readiness is not permission to retry or roll back */ }
    }

    public static string CheckTarget()
    {
        // Location is intentionally used only as a bundle test, not as a filename.
#pragma warning disable IL3000
        if (!string.IsNullOrEmpty(Assembly.GetExecutingAssembly().Location) || initialId == null)
#pragma warning restore IL3000
            throw new InvalidDataException("仅支持从原位置启动的单文件发布版，请手动更新。");
        try
        {
            Preflight(Self, initialId, ReleaseClient.MaxBytes);
            return Self;
        }
        catch (InvalidDataException) { throw; }
        catch (Exception ex) { throw new InvalidDataException("无法确认目标或目录权限，请手动更新。", ex); }
    }

    public static Task HandOffAsync(string target, string stagedFile, string sha256, Version expectedVersion,
        string? resumeFile, bool follow, CancellationToken token) => Task.Run(async () =>
    {
        token.ThrowIfCancellationRequested();
        string name = Path.GetFileNameWithoutExtension(stagedFile);
        if (initialId == null || target != Self || !name.StartsWith(".sc-update-", StringComparison.Ordinal) ||
            !Guid.TryParseExact(name.AsSpan(".sc-update-".Length), "N", out Guid package) ||
            stagedFile != Beside(Self, "update", package) || expectedVersion <= Current ||
            expectedVersion.Build < 0 || expectedVersion.Revision != -1)
            throw new InvalidDataException("目标、更新包位置或版本无效。");

        using var lease = new DirectoryLease(target, true);
        Preflight(target, initialId, 0);
        using var old = Pin(target, initialId);
        using var next = Pin(stagedFile, sha256: sha256);
        string? publisher = Publisher.TrustedSigner(target);
        if (publisher == null || ReleaseClient.Verify(stagedFile, expectedVersion, publisher) != sha256)
            throw new InvalidDataException("无法再次验证发布者或版本，已取消更新。");
        string oldHash = Hash(old);
        var request = new Request(initialId, oldHash, package, Identity(next.SafeFileHandle), sha256,
            expectedVersion, resumeFile, follow);
        token.ThrowIfCancellationRequested();

        Guid key = Guid.NewGuid();
        string helper = Beside(target, "helper", key);
        string? helperId = null;
        Process? child = null;
        bool committed = false;
        try
        {
            using (var copy = new FileStream(helper, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                helperId = Identity(copy.SafeFileHandle);
                await old.CopyToAsync(copy, token);
                copy.Flush(true);
            }
            using var pin = Pin(helper, helperId, oldHash);
            if (Publisher.TrustedSigner(helper) != publisher)
                throw new InvalidDataException("无法验证更新助手的发布者。");
            using var server = Server(key);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(HandshakeMs);
            child = Start(helper, Apply, key);
            await Accept(server, child, timeout.Token);
            await Send(server, request, timeout.Token);
            if (await Read<string>(server, timeout.Token) != "prepared")
                throw new InvalidDataException("未能完成更新包身份复核，原版未改动。");
            timeout.Token.ThrowIfCancellationRequested();
            // No cancellation after commit. The caller may close only after the peer is armed.
            await Send(server, "commit", CancellationToken.None);
            committed = true;
        }
        finally
        {
            if (!committed && helperId != null)
            {
                if (child == null || child.WaitForExit(5000)) UpdateAftercare.Retire(helper, helperId);
                else
                {
                    UpdateAftercare.AfterExit(child, helper, helperId);
                    child = null;
                }
            }
            child?.Dispose();
        }
    }, token);

    static void Install(Guid key)
    {
        using var timeout = new CancellationTokenSource(HandshakeMs);
        using var pipe = new NamedPipeClientStream(".", Channel(key), PipeDirection.InOut,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        using var parent = Connect(pipe, timeout.Token);
        var target = ProcessImage(parent);
        if (Self != Beside(target, "helper", key)) return;
        using var lease = new DirectoryLease(target, true);
        Request job = Read<Request>(pipe, timeout.Token).GetAwaiter().GetResult();
        if (job.Expected <= Current || job.Expected.Revision != -1 || job.Expected.Build < 0 ||
            job.NewHash?.Length != 64 || job.OldHash?.Length != 64 || job.OldId == null || job.NewId == null) return;
        string package = Beside(target, "update", job.Package);
        using var mutex = new Mutex(false, @"Local\SCLogbook.Install." +
            Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(target.ToUpperInvariant()))));
        try { if (!mutex.WaitOne(0)) return; }
        catch (AbandonedMutexException) { mutex.ReleaseMutex(); return; }
        try
        {
            using var helper = Pin(Self, sha256: job.OldHash);
            using (var old = Pin(target, job.OldId, job.OldHash))
            using (var next = Pin(package, job.NewId, job.NewHash))
            {
                string? signer = Publisher.TrustedSigner(Self);
                if (signer == null || ReleaseClient.Verify(package, job.Expected, signer) != job.NewHash) return;
                Send(pipe, "prepared", timeout.Token).GetAwaiter().GetResult();
                if (Read<string>(pipe, timeout.Token).GetAwaiter().GetResult() != "commit") return;
                pipe.Dispose();
                if (!parent.WaitForExit(ExitMs))
                {
                    UpdateAftercare.Warn("旧程序未及时退出，更新已停止，原版未改动。");
                    return;
                }
            }
            ReplaceAndRestart(target, package, job, key);
        }
        finally { mutex.ReleaseMutex(); }
    }

    static void ReplaceAndRestart(string target, string package, Request job, Guid key)
    {
        string backup = Beside(target, "backup", Guid.NewGuid());
        try
        {
            Replace(target, job.OldId, job.OldHash, package, job.NewId, job.NewHash, backup);
            using (var prior = Pin(backup, job.OldId, job.OldHash)) { }
            var result = Launch(target, key, new Restart(job.Expected, job.NewId, job.Log, job.Follow), job.NewHash);
            if (result == LaunchResult.Ready)
            {
                UpdateAftercare.Retire(backup, job.OldId);
                return;
            }
            if (result == LaunchResult.Uncertain)
            {
                UpdateAftercare.Warn("新版尚未确认就绪，没有强制退出或再次替换。旧版本保存在：\n" + backup);
                return;
            }

            // Only a known exit before readiness (or failure to start) permits one rollback.
            Replace(target, job.NewId, job.NewHash, backup, job.OldId, job.OldHash, package);
            var rollback = Launch(target, key, new Restart(Current, job.OldId, job.Log, job.Follow), job.OldHash);
            if (rollback == LaunchResult.Ready) UpdateAftercare.Retire(package, job.NewId);
            UpdateAftercare.Warn(rollback == LaunchResult.Ready ? "新版启动失败，已恢复并启动旧版本。" :
                "已恢复旧版本，但不能确认启动状态，请检查：\n" + target);
        }
        catch (Exception)
        {
            string? recovery = VerifiedOld(target, job) ? target : VerifiedOld(backup, job) ? backup : null;
            UpdateAftercare.Warn(recovery != null
                ? "无法安全完成更新。已核对旧版本，若未启动请手动打开：\n" + recovery
                : "更新中断，不能确认文件身份，请手动检查原位置和备份，不要执行未核对的程序：\n" +
                    target + "\n" + backup);
        }
    }

    static bool VerifiedOld(string path, Request job)
    {
        try { using var file = Pin(path, job.OldId, job.OldHash); return true; }
        catch (Exception) { return false; }
    }

    static void Replace(string target, string oldId, string oldHash, string staged, string newId,
        string newHash, string backup)
    {
        if (File.Exists(backup) || Directory.Exists(backup)) throw new IOException("备份文件名已被占用。");
        using (var old = Pin(target, oldId, oldHash))
        using (var next = Pin(staged, newId, newHash)) { }
        File.Replace(staged, target, backup);
    }

    enum LaunchResult { Ready, Failed, Uncertain }

    static LaunchResult Launch(string target, Guid key, Restart state, string hash)
    {
        using var image = Pin(target, state.Id, hash);
        using var server = Server(key);
        using var timeout = new CancellationTokenSource(ReadyMs);
        Process? child = null;
        try
        {
            child = Start(target, Resume, key);
            child.Exited += (_, _) =>
            {
                try { timeout.Cancel(); } catch (ObjectDisposedException) { /* monitoring already ended */ }
            };
            child.EnableRaisingEvents = true;
            Accept(server, child, timeout.Token).GetAwaiter().GetResult();
            Send(server, state, timeout.Token).GetAwaiter().GetResult();
            if (Read<Version>(server, timeout.Token).GetAwaiter().GetResult() == state.Version && !child.HasExited)
            {
                child.Dispose();
                return LaunchResult.Ready;
            }
        }
        catch (Exception) { /* absence of a response alone must never trigger a rollback */ }
        using (child)
            return child == null || child.WaitForExit(1000) ? LaunchResult.Failed : LaunchResult.Uncertain;
    }

    static void ReceiveRestart(Guid key)
    {
        var pipe = new NamedPipeClientStream(".", Channel(key), PipeDirection.InOut,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        try
        {
            using var timeout = new CancellationTokenSource(HandshakeMs);
            var helper = Connect(pipe, timeout.Token);
            var name = ProcessImage(helper);
            if (name != Beside(Self, "helper", key)) throw new InvalidDataException();
            using var lease = new DirectoryLease(Self);
            using var helperPin = Pin(name);
            string? signer = Publisher.TrustedSigner(Self);
            if (signer == null || Publisher.TrustedSigner(name) != signer) throw new InvalidDataException();
            var state = Read<Restart>(pipe, timeout.Token).GetAwaiter().GetResult();
            if (initialId == null || initialId != state.Id || state.Version != Current) throw new InvalidDataException();
            resume = state;
            readyChannel = pipe;
            UpdateAftercare.AfterExit(helper, name, Identity(helperPin.SafeFileHandle));
        }
        catch { pipe.Dispose(); throw; }
    }
}
