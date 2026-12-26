using System.Diagnostics;
using System.Net;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace Logbook;

// Only the host chooses the origin and filenames. No API token or user log data is sent.
internal sealed class ReleaseClient(HttpClient client)
{
    const string Repository = "https://github.com/Walkersifolia/SC-Log-Analyzer/releases/";
    const string AssetName = "SC-Log-Analyzer.exe";
    internal const long MaxBytes = 256 * 1024 * 1024;
    public const string Latest = Repository + "latest";
    const string Api = "https://api.github.com/repos/Walkersifolia/SC-Log-Analyzer/releases/latest";
    const string Feed = "https://github.com/Walkersifolia/SC-Log-Analyzer/releases.atom";
    const int MaxMetadata = 256 * 1024;
    internal sealed record Release(Version Version, string? Notes, bool? HasAsset);

    public static HttpClient CreateClient() => new(new HttpClientHandler
    {
        AllowAutoRedirect = false, UseCookies = false, UseDefaultCredentials = false
    }) { Timeout = Timeout.InfiniteTimeSpan };

    public static string Page(Version v) => Repository + "tag/v" + v.ToString(3);
    static bool Redirect(HttpStatusCode code) => code is HttpStatusCode.MovedPermanently
        or HttpStatusCode.Found or HttpStatusCode.SeeOther or HttpStatusCode.TemporaryRedirect
        or HttpStatusCode.PermanentRedirect;

    static Uri Destination(HttpResponseMessage response, Uri current)
    {
        if (!Redirect(response.StatusCode) || response.Headers.Location is not { } location ||
            !Uri.TryCreate(current, location, out var next) || next.Scheme != Uri.UriSchemeHttps ||
            !next.IsDefaultPort || next.UserInfo.Length != 0 || next.Fragment.Length != 0)
            throw new InvalidDataException("无法确认 GitHub 发布地址。");
        return next;
    }

    async Task<HttpResponseMessage> SendAsync(HttpMethod method, Uri uri, CancellationToken token)
    {
        using var request = new HttpRequestMessage(method, uri);
        request.Headers.UserAgent.ParseAdd("SC-Log-Analyzer-ReleaseCheck");
        if (uri.Host == "api.github.com") request.Headers.Accept.ParseAdd("application/vnd.github+json");
        request.Headers.CacheControl = new() { NoCache = true };
        return await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
    }

    static Version ParseTag(string? tag)
    {
        if (tag == null || !Regex.IsMatch(tag, @"\Av[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}\z") ||
            !Version.TryParse(tag.AsSpan(1), out var version) || tag != "v" + version.ToString(3))
            throw new InvalidDataException("无法确认最新正式版本，请查看发布页。");
        return version;
    }

    // A rate limit or offline API must not suppress the independent public tag check.
    // Never combine release text with a tag from a different response.
    public async Task<Release> LatestReleaseAsync(CancellationToken token)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(TimeSpan.FromSeconds(5));
        try
        {
            using var response = await SendAsync(HttpMethod.Get, new Uri(Api), limit.Token);
            if (response.StatusCode == HttpStatusCode.OK)
            {
                await response.Content.LoadIntoBufferAsync(MaxMetadata, limit.Token);
                using var json = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(limit.Token));
                var obj = json.RootElement;
                if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty("draft", out var draft) ||
                    draft.ValueKind != JsonValueKind.False || !obj.TryGetProperty("prerelease", out var pre) ||
                    pre.ValueKind != JsonValueKind.False || !obj.TryGetProperty("tag_name", out var tag) ||
                    tag.ValueKind != JsonValueKind.String)
                    throw new InvalidDataException("未找到有效的正式发布信息。");
                var version = ParseTag(tag.GetString());
                if (!obj.TryGetProperty("html_url", out var page) || page.ValueKind != JsonValueKind.String ||
                    page.GetString() != Page(version)) throw new InvalidDataException("发布仓库或版本地址不匹配。");
                var notes = obj.TryGetProperty("body", out var body) && body.ValueKind == JsonValueKind.String
                    ? body.GetString()!.Trim() : "";
                bool found = obj.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array &&
                    assets.EnumerateArray().Any(a => a.ValueKind == JsonValueKind.Object &&
                        a.TryGetProperty("name", out var name) && name.ValueEquals(AssetName) &&
                        a.TryGetProperty("state", out var state) && state.ValueEquals("uploaded") &&
                        a.TryGetProperty("browser_download_url", out var url) && url.ValueEquals(Asset(version)));
                return new(version, notes, found);
            }
        }
        catch (Exception ex) when (!token.IsCancellationRequested &&
            ex is HttpRequestException or OperationCanceledException or JsonException or IOException && ex is not InvalidDataException)
        { /* Read only the stable tag below, never substitute another release's notes. */ }
        token.ThrowIfCancellationRequested();
        var latest = await LatestVersionAsync(token);
        return new(latest, await FeedNotesAsync(latest, token), null);
    }

    // The feed can contain prereleases. It is never authoritative for version or
    // asset selection. Only a unique entry matching the verified tag supplies text.
    async Task<string?> FeedNotesAsync(Version version, CancellationToken token)
    {
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(token);
        budget.CancelAfter(TimeSpan.FromSeconds(3));
        try
        {
            using var response = await SendAsync(HttpMethod.Get, new Uri(Feed), budget.Token);
            if (response.StatusCode != HttpStatusCode.OK) return null;
            await response.Content.LoadIntoBufferAsync(MaxMetadata, budget.Token);
            using var content = await response.Content.ReadAsStreamAsync(budget.Token);
            using var reader = XmlReader.Create(content, new XmlReaderSettings
            {
                XmlResolver = null, DtdProcessing = DtdProcessing.Prohibit, MaxCharactersInDocument = MaxMetadata
            });
            XNamespace atom = "http://www.w3.org/2005/Atom";
            var root = XDocument.Load(reader).Root;
            if (root?.Name != atom + "feed") return null;
            var entries = root.Elements(atom + "entry").Where(e => e.Elements(atom + "link")
                .Any(link => (string?)link.Attribute("href") == Page(version))).Take(2).ToArray();
            if (entries.Length != 1 || entries[0].Element(atom + "content") is not { } body) return null;
            var text = body.Value;
            if ((string?)body.Attribute("type") == "html")
            {
                const RegexOptions opts = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.NonBacktracking;
                text = Regex.Replace(text, @"<(?:p|br|li|h[1-6])\b[^>]*>", m => m.Value[1] switch
                {
                    'l' or 'L' => "\n- ", 'h' or 'H' => "\n## ", _ => "\n"
                }, opts);
                text = WebUtility.HtmlDecode(Regex.Replace(text, "<[^>]*>", "", opts));
            }
            return text.Trim();
        }
        catch (Exception ex) when (!token.IsCancellationRequested &&
            ex is HttpRequestException or OperationCanceledException or XmlException or IOException)
        { return null; }
    }

    public async Task<bool> HasAssetAsync(Version version, CancellationToken token)
    {
        var uri = new Uri(Asset(version));
        using var response = await SendAsync(HttpMethod.Head, uri, token);
        return Redirect(response.StatusCode) && Destination(response, uri).IdnHost == "release-assets.githubusercontent.com";
    }

    public async Task<Version> LatestVersionAsync(CancellationToken token)
    {
        var uri = new Uri(Latest);
        using var response = await SendAsync(HttpMethod.Head, uri, token);
        if ((int)response.StatusCode is 403 or 429) throw new InvalidDataException("GitHub 暂时限制了请求，请稍后重试。");
        var next = Destination(response, uri);
        var version = ParseTag(next.Segments.Last());
        if (next.AbsoluteUri != Page(version))
            throw new InvalidDataException("无法确认最新正式版本，请查看发布页。");
        return version;
    }

    static string Asset(Version version) => Repository + "download/v" + version.ToString(3) + "/" + AssetName;

    async Task<HttpResponseMessage> OpenAsset(Version version, CancellationToken token)
    {
        var uri = new Uri(Asset(version));
        for (var hop = 0; hop <= 3; hop++)
        {
            var response = await SendAsync(HttpMethod.Get, uri, token);
            if (response.StatusCode == HttpStatusCode.OK) return response;
            using (response)
            {
                uri = Destination(response, uri);
                if (uri.IdnHost != "release-assets.githubusercontent.com")
                    throw new InvalidDataException("下载地址不是 GitHub 发布附件服务。");
            }
        }
        throw new InvalidDataException("下载跳转过多。");
    }

    // The caller owns an exclusive CreateNew stream. Installation rechecks its identity.
    public async Task DownloadAsync(Version version, FileStream file, IProgress<int> progress, CancellationToken token)
    {
        using var response = await OpenAsset(version, token);
        if (response.Content.Headers.ContentLength is not long length || length is <= 0 or > MaxBytes)
            throw new InvalidDataException("发布附件大小异常。");
        var drive = new DriveInfo(Path.GetPathRoot(file.Name)!);
        if (drive.AvailableFreeSpace < length + new FileInfo(Environment.ProcessPath!).Length + 16 * 1024 * 1024)
            throw new IOException("空间不足。");
        await using var input = await response.Content.ReadAsStreamAsync(token);
        var buffer = new byte[81920];
        int count, last = -1;
        while ((count = await input.ReadAsync(buffer, token)) > 0)
        {
            if (file.Position + count > length) throw new InvalidDataException("附件超过声明长度。");
            await file.WriteAsync(buffer.AsMemory(0, count), token);
            int percent = (int)(file.Position * 100 / length);
            if (percent != last) progress.Report(last = percent);
        }
        if (file.Position != length) throw new InvalidDataException("下载不完整。");
        await file.FlushAsync(token);
    }

    internal static string Verify(string fileName, Version expected, string signer)
    {
        using var file = new FileStream(fileName, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (signer.Length == 0 || Publisher.TrustedSigner(fileName) != signer)
            throw new InvalidDataException("无法验证发布者签名，已拒绝安装。");
        var info = FileVersionInfo.GetVersionInfo(fileName);
        using (var pe = new PEReader(file, PEStreamOptions.LeaveOpen))
        {
            if (pe.PEHeaders.CoffHeader.Machine != Machine.Amd64 || pe.PEHeaders.IsDll ||
                pe.PEHeaders.PEHeader?.Subsystem != Subsystem.WindowsGui ||
                info.ProductName != "SC 日志分析器" || info.OriginalFilename != "SC日志分析器.dll" ||
                info.ProductVersion != expected.ToString(3))
                throw new InvalidDataException("附件的程序、架构或版本不符，已拒绝安装。");
        }
        file.Position = 0;
        return Convert.ToHexString(SHA256.HashData(file));
    }
}
