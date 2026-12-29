using Microsoft.Win32.SafeHandles;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace Logbook;

// Windows update paths are local, canonical and on one volume. Never follow a junction,
// delete by pattern, or use a file just because it occupies an old file's path.
internal static class UpdateFiles
{
    [StructLayout(LayoutKind.Sequential)]
    struct Info
    {
        public FileAttributes Attributes;
        public uint CreatedLow, CreatedHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out Info info);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string name, uint access, FileShare share, IntPtr security,
        FileMode mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder name, uint size, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle file, int kind, ref int value, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool QueryFullProcessImageName(SafeProcessHandle process, uint flags, StringBuilder name, ref int size);

    const uint ReadAttributes = 0x80, Delete = 0x10000, OpenReparsePoint = 0x200000, BackupSemantics = 0x2000000;

    internal static string ProcessImage(Process process)
    {
        int size = 32768;
        var name = new StringBuilder(size);
        if (!QueryFullProcessImageName(process.SafeHandle, 0, name, ref size)) throw new Win32Exception();
        return name.ToString();
    }

    static Info Plain(SafeFileHandle handle, bool directory = false)
    {
        if (handle.IsInvalid || !GetFileInformationByHandle(handle, out var info)) throw new Win32Exception();
        if ((info.Attributes & FileAttributes.ReparsePoint) != 0 ||
            (info.Attributes & FileAttributes.Directory) != (directory ? FileAttributes.Directory : 0) ||
            (!directory && (info.Links != 1 || info.IndexHigh == 0 && info.IndexLow == 0)))
            throw new InvalidDataException("无法确认文件身份，链接或重定向路径请手动更新。");
        return info;
    }

    internal static string Identity(SafeFileHandle file)
    {
        var i = Plain(file);
        return $"{i.Volume:X8}-{i.IndexHigh:X8}{i.IndexLow:X8}";
    }

    static void RequirePath(SafeFileHandle file, string path)
    {
        var name = new StringBuilder(32768);
        var length = GetFinalPathNameByHandle(file, name, (uint)name.Capacity, 0);
        if (length == 0 || length >= name.Capacity ||
            !string.Equals(name.ToString(), @"\\?\" + path, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("无法确认程序的实际路径，请手动更新。");
    }

    // Keep the directory chain from being renamed while transferring or installing.
    internal sealed class DirectoryLease : IDisposable
    {
        readonly Stack<SafeFileHandle> locks = new();

        public DirectoryLease(string path, bool requireWrite = false)
        {
            if (!Path.IsPathFullyQualified(path) || path.StartsWith('\\') || path != Path.GetFullPath(path) ||
                path.AsSpan(2).Contains(':') || !path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("仅支持本地磁盘上的单文件 EXE。");
            var directory = Path.GetDirectoryName(path)!;
            var root = Path.GetPathRoot(path)!;
            var drive = new DriveInfo(root);
            if (drive.DriveType is not (DriveType.Fixed or DriveType.Removable) || drive.DriveFormat != "NTFS" ||
                path.StartsWith(Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.GetTempPath())) + '\\',
                    StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("请先将程序保存到可写的本地 NTFS 目录，再执行更新。");

            var parts = new Stack<string>();
            for (var part = new DirectoryInfo(directory); part != null; part = part.Parent) parts.Push(part.FullName);
            try
            {
                while (parts.TryPop(out var part))
                {
                    // FILE_ADD_FILE on the immediate parent, no directory probes left behind.
                    uint access = ReadAttributes | (requireWrite && parts.Count == 0 ? 2u : 0u);
                    var h = CreateFile(part, access, FileShare.ReadWrite, IntPtr.Zero, FileMode.Open,
                        BackupSemantics | OpenReparsePoint, IntPtr.Zero);
                    locks.Push(h);
                    Plain(h, true);
                    RequirePath(h, part);
                }
            }
            catch { Dispose(); throw; }
        }

        public void Dispose()
        {
            while (locks.TryPop(out var h)) h.Dispose();
        }
    }

    internal static FileStream Pin(string path, string? expectedId = null, string? sha256 = null)
    {
        var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            var id = Identity(file.SafeFileHandle);
            RequirePath(file.SafeFileHandle, path);
            if (expectedId != null && id != expectedId || sha256 != null && Hash(file) != sha256)
                throw new InvalidDataException("更新期间文件已变更，已停止操作。");
            return file;
        }
        catch { file.Dispose(); throw; }
    }

    internal static string Hash(FileStream file)
    {
        file.Position = 0;
        var hash = Convert.ToHexString(SHA256.HashData(file));
        file.Position = 0;
        return hash;
    }

    internal static void Preflight(string target, string identity, long extraSpace)
    {
        using var lease = new DirectoryLease(target, true);
        using var file = Pin(target, identity);
        if ((Plain(file.SafeFileHandle).Attributes & FileAttributes.ReadOnly) != 0)
            throw new InvalidDataException("当前程序只读，请手动更新。");
        if (new DriveInfo(Path.GetPathRoot(target)!).AvailableFreeSpace < file.Length + extraSpace)
            throw new InvalidDataException("当前磁盘空间不足，无法暂存更新与助手。");
        foreach (var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(target)))
        {
            using (process)
            {
                if (process.Id == Environment.ProcessId) continue;
                try
                {
                    if (string.Equals(ProcessImage(process), target, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("同一路径还有其他实例在运行，请自行关闭后再试。");
                }
                catch (InvalidOperationException) { /* process already exited */ }
            }
        }
    }

    // Delete only through the same verified handle. Neither a raced pathname nor a
    // candidate supplied by a caller can turn this into deletion of another file.
    internal static void RemoveOwned(string path, string identity)
    {
        var name = Path.GetFileName(path);
        if (!new[] { ".sc-update-", ".sc-helper-" }.Any(prefix =>
            name.StartsWith(prefix, StringComparison.Ordinal) && name.Length == prefix.Length + 36 &&
            Guid.TryParseExact(name.AsSpan(prefix.Length, 32), "N", out _)))
            throw new InvalidDataException("不是更新事务创建的文件。");
        using var lease = new DirectoryLease(path);
        using var file = CreateFile(path, ReadAttributes | Delete, FileShare.Read, IntPtr.Zero,
            FileMode.Open, OpenReparsePoint, IntPtr.Zero);
        if (file.IsInvalid && Marshal.GetLastWin32Error() == 2) return;
        if (Identity(file) != identity) throw new InvalidDataException("暂存文件身份已变化，未清理。");
        RequirePath(file, path);
        // 仅在重启失败、没有子进程接手时，助手才需在自身映像还被映射时移除临时文件名。
        bool runningHelper = path == Environment.ProcessPath;
        int remove = runningHelper ? 3 /* DELETE | POSIX_SEMANTICS */ : 1;
        if (!SetFileInformationByHandle(file, runningHelper ? 21 /* FileDispositionInfoEx */ : 4 /* FileDispositionInfo */,
            ref remove, sizeof(int)))
            throw new IOException("更新临时文件仍被占用。", new Win32Exception());
    }
}
