using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Diagnostics;
using Logbook;

// Only the maintainer tool handles private material. Never log a key or accept one via argv.
internal static class Program
{
    const string Secret = ".signing/updates.dpapi";
    const string Recovery = ".local/update-recovery/SC-Logbook-recovery.p8";
    const string Public = "host/UpdatePublicKey.der";

    static int Main(string[] args)
    {
        try
        {
            if (!File.Exists("host/Logbook.csproj") || !File.Exists("tools/signing/Signing.csproj"))
                throw new InvalidOperationException("请从项目根目录运行。");
            switch (args)
            {
                case ["init"]: Initialize(); break;
                case ["restore"]: Restore(); break;
                case ["check"]: Check(); break;
                case ["sign", var folder, var version]: Sign(folder, Version.Parse(version)); break;
                case ["verify", var file, var expected]: Verify(file, Version.Parse(expected)); break;
                default: throw new InvalidOperationException("未指定有效的维护操作。");
            }
            return 0;
        }
        catch (CryptographicException) { Console.Error.WriteLine("密钥验证失败，请核对 Windows 账户和原始备份。"); }
        catch (Exception e) { Console.Error.WriteLine(e.Message); }
        return 1;
    }

    static void NewFile(string relative, ReadOnlySpan<byte> bytes, bool ownerOnly = true)
    {
        var dir = new DirectoryInfo(Path.GetDirectoryName(Path.GetFullPath(relative))!);
        for (var p = dir; p != null; p = p.Parent)
            if (p.Exists && (p.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("密钥目录不得经过链接。");
        if (ownerOnly)
        {
            using var user = WindowsIdentity.GetCurrent();
            var sid = user.User ?? throw new UnauthorizedAccessException();
            var rule = new FileSystemAccessRule(sid, FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow);
            var acl = new DirectorySecurity();
            acl.SetAccessRuleProtection(true, false);
            acl.AddAccessRule(rule);
            if (!dir.Exists) dir.Create(acl);
            var fileAcl = new FileSecurity();
            fileAcl.SetAccessRuleProtection(true, false);
            fileAcl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl, AccessControlType.Allow));
            using var stream = new FileInfo(relative).Create(FileMode.CreateNew, FileSystemRights.FullControl,
                FileShare.None, 4096, FileOptions.WriteThrough, fileAcl);
            stream.Write(bytes);
            stream.Flush(true);
        }
        else
        {
            using var stream = new FileStream(relative, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            stream.Write(bytes);
            stream.Flush(true);
        }
    }

    static ECDsa OpenKey(bool recovery = false)
    {
        var bytes = recovery ? File.ReadAllBytes(Recovery) :
            ProtectedData.Unprotect(File.ReadAllBytes(Secret), null, DataProtectionScope.CurrentUser);
        var key = ECDsa.Create();
        try
        {
            key.ImportPkcs8PrivateKey(bytes, out int used);
            if (used != bytes.Length || key.KeySize != 256 || !key.ExportSubjectPublicKeyInfo().AsSpan().SequenceEqual(File.ReadAllBytes(Public)))
                throw new CryptographicException();
            return key;
        }
        catch { key.Dispose(); throw; }
        finally { CryptographicOperations.ZeroMemory(bytes); }
    }

    static void Initialize()
    {
        if (File.Exists(Secret) || File.Exists(Recovery) || File.Exists(Public))
            throw new InvalidOperationException("已有签名材料，不会替换或重新生成。请用 check 检查。");
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var bytes = key.ExportPkcs8PrivateKey();
        try
        {
            var wrapped = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);
            NewFile(Recovery, bytes);
            NewFile(Secret, wrapped);
            NewFile(Public, key.ExportSubjectPublicKeyInfo(), false);
        }
        finally { CryptographicOperations.ZeroMemory(bytes); }
        Check();
    }

    static void Restore()
    {
        if (File.Exists(Secret)) throw new IOException("现有签名密钥已保留，恢复不会覆盖它。");
        using var key = OpenKey(true);
        var bytes = key.ExportPkcs8PrivateKey();
        try { NewFile(Secret, ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser)); }
        finally { CryptographicOperations.ZeroMemory(bytes); }
        Check();
    }

    static void Check()
    {
        using var verifier = ECDsa.Create();
        verifier.ImportSubjectPublicKeyInfo(File.ReadAllBytes(Public), out _);
        var challenge = RandomNumberGenerator.GetBytes(32);
        foreach (bool backup in new[] {false, true})
        {
            using var key = OpenKey(backup);
            var signature = key.SignData(challenge, HashAlgorithmName.SHA256);
            if (!verifier.VerifyData(challenge, signature, HashAlgorithmName.SHA256)) throw new CryptographicException();
        }
        Console.WriteLine("当前账户签名、便携恢复和公钥验证均通过。");
    }

    static void Verify(string path, Version expected)
    {
        string publisher = Publisher.TrustedSigner(path) ?? throw new InvalidDataException("不是本项目的有效签名发布包。");
        ReleaseClient.Verify(path, expected, publisher);
        Console.WriteLine($"v{expected} 单文件签名、产品、架构与版本校验通过。");
    }

    static void Sign(string folder, Version version)
    {
        // Sign only a fresh staging build. Never append to a live installation.
        if (version.Revision != -1 || version.Build < 0 || !Guid.TryParseExact(folder, "N", out _))
            throw new InvalidDataException("发布目录或版本无效。");
        var directory = Path.Combine(".local", "publish", folder);
        var source = Path.Combine(directory, "SC日志分析器.exe");
        var signed = Path.Combine(directory, Publisher.AssetName);
        var info = FileVersionInfo.GetVersionInfo(source);
        if (info.ProductName != "SC 日志分析器" || info.OriginalFilename != "SC日志分析器.dll" ||
            info.ProductVersion != version.ToString(3) || Publisher.TrustedSigner(source) != null)
            throw new InvalidDataException("只能签署刚生成的对应版本程序。");
        using var key = OpenKey();
        using (var input = File.OpenRead(source))
        using (var output = new FileStream(signed, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
        {
            input.CopyTo(output);
            var signature = key.SignHash(Publisher.Digest(output, output.Length), Publisher.Format);
            output.Write(signature);
            output.Write(Publisher.Marker);
            output.Flush(true);
        }
        Verify(signed, version);
    }
}
