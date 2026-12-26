using System.Buffers.Binary;
using System.Security.Cryptography;

namespace Logbook;

// An update signature is part of the single EXE, not the notes on GitHub.
// Only this assembly's pinned public key can authorize an update. Never read a
// key from the candidate, the installation directory, or a network response.
internal static class Publisher
{
    internal static ReadOnlySpan<byte> Marker => "SCLOG-UPDATE-V1"u8;
    internal const int SignatureBytes = 64; // ECDSA P-256, fixed P1363 format
    internal const DSASignatureFormat Format = DSASignatureFormat.IeeeP1363FixedFieldConcatenation;
    internal const string AssetName = "SC-Log-Analyzer.exe";

    // The signed bytes include the PE version resource and the entire .NET bundle.
    // Bind the logical asset, product, platform and exact length, not a user's local filename.
    internal static byte[] Digest(Stream file, long length)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData("Walkersifolia/SC-Log-Analyzer\0win-x64\0"u8);
        hash.AppendData(System.Text.Encoding.ASCII.GetBytes(AssetName));
        hash.AppendData(Marker);
        Span<byte> size = stackalloc byte[8];
        BinaryPrimitives.WriteInt64LittleEndian(size, length);
        hash.AppendData(size);
        file.Position = 0;
        var buffer = new byte[81920];
        while (length > 0)
        {
            int count = (int)Math.Min(length, buffer.Length);
            file.ReadExactly(buffer.AsSpan(0, count));
            hash.AppendData(buffer, 0, count);
            length -= count;
        }
        return hash.GetHashAndReset();
    }

    internal static string? TrustedSigner(string path)
    {
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        long length = file.Length - Marker.Length - SignatureBytes;
        if (length <= 0) return null;
        file.Position = length;
        Span<byte> signature = stackalloc byte[SignatureBytes];
        Span<byte> marker = stackalloc byte[Marker.Length];
        file.ReadExactly(signature);
        file.ReadExactly(marker);
        if (!marker.SequenceEqual(Marker)) return null;
        using var resource = typeof(Publisher).Assembly.GetManifestResourceStream("Logbook.UpdatePublicKey");
        if (resource is null || resource.Length is < 1 or > 512) return null;
        var publicKey = new byte[resource.Length];
        resource.ReadExactly(publicKey);
        using var key = ECDsa.Create();
        key.ImportSubjectPublicKeyInfo(publicKey, out var used);
        if (used != publicKey.Length || key.KeySize != 256 ||
            !key.VerifyHash(Digest(file, length), signature, Format)) return null;
        return Convert.ToHexString(SHA256.HashData(publicKey));
    }
}
