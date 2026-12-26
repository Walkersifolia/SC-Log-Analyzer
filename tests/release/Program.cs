using Logbook;
using System.Net;

const string origin = "https://github.com/Walkersifolia/SC-Log-Analyzer/releases/";
static void Check(bool result) { if (!result) throw new Exception("Assertion failed"); }
static async Task Reject<T>(Func<Task> operation) where T : Exception
{
    try { await operation(); }
    catch (T) { return; }
    throw new Exception("Expected " + typeof(T).Name);
}
static HttpResponseMessage Redirect(string path) => new(HttpStatusCode.Redirect) { Headers = { Location = new Uri(path) } };
static ReleaseClient Stub(Func<HttpRequestMessage, HttpResponseMessage> f) => new(new HttpClient(new Mock(f)));
static Task<Version> VersionFrom(string url) => Stub(req =>
{
    Check(req.Method == HttpMethod.Head && req.RequestUri!.AbsoluteUri == origin + "latest");
    Check(req.Headers.Authorization == null && !req.Headers.Contains("Cookie") && req.Content == null);
    return Redirect(url);
}).LatestVersionAsync(default);

var current = new Version(1, 9, 9);
Check(await VersionFrom(origin + "tag/v1.10.0") > current);
Check(await VersionFrom(origin + "tag/v1.9.9") == current);
Check(await VersionFrom(origin + "tag/v1.2.1") < current);
foreach (var suffix in new[] { "1.2.3", "v1.2", "v01.2.3", "v1.2.3-beta", "v1.2.3?x", "v1.2.3/extra", "v1.2.3#x" })
    await Reject<InvalidDataException>(() => VersionFrom(origin + "tag/" + suffix));
foreach (var url in new[] { "https://github.com/other/repo/releases/tag/v1.2.4", "https://example.org/tag/v1.3.0",
    "https://user@github.com/Walkersifolia/SC-Log-Analyzer/releases/tag/v2.0.0", origin.Replace("https:", "http:") + "tag/v1.3.1" })
    await Reject<InvalidDataException>(() => VersionFrom(url));
foreach (var code in new[] { 200, 403, 404, 429, 503 })
    await Reject<InvalidDataException>(() => Stub(_ => new((HttpStatusCode)code)).LatestVersionAsync(default));
await Reject<OperationCanceledException>(() => Stub(_ => throw new TaskCanceledException()).LatestVersionAsync(default));
await Reject<HttpRequestException>(() => Stub(_ => throw new HttpRequestException()).LatestVersionAsync(default));
Console.WriteLine("PASS release source, HEAD only, stable versions, rejection cases, cancellation, network");

const string api = "https://api.github.com/repos/Walkersifolia/SC-Log-Analyzer/releases/latest";
const string release = """
{"tag_name":"v1.9.9","draft":false,"prerelease":false,"html_url":"https://github.com/Walkersifolia/SC-Log-Analyzer/releases/tag/v1.9.9","body":"## Release notes\n- Fixed <b>text</b>","assets":[{"state":"uploaded","name":"SC-Log-Analyzer.exe","browser_download_url":"https://github.com/Walkersifolia/SC-Log-Analyzer/releases/download/v1.9.9/SC-Log-Analyzer.exe"}]}
""";
static Task<ReleaseClient.Release> Metadata(string value, int status = 200) => Stub(req =>
{
    if (req.Method == HttpMethod.Head) return Redirect(origin + "tag/v1.10.0");
    if (req.RequestUri!.AbsoluteUri == origin.TrimEnd('/') + ".atom") return new(HttpStatusCode.ServiceUnavailable);
    Check(req.Method == HttpMethod.Get && req.RequestUri!.AbsoluteUri == api);
    Check(req.Headers.Authorization == null && !req.Headers.Contains("Cookie") && req.Content == null);
    return new((HttpStatusCode)status) { Content = new StringContent(value) };
}).LatestReleaseAsync(default);
var result = await Metadata(release);
Check(result.Version == current && result.HasAsset == true && result.Notes!.Contains("Fixed <b>text</b>"));
Check((await Metadata(release.Replace("SC-Log-Analyzer.exe", "something.exe"))).HasAsset == false);
foreach (var invalid in new[] { release.Replace("false", "true"), release.Replace("v1.9.9", "v1.9.9-beta"), release.Replace("github.com", "example.org") })
    await Reject<InvalidDataException>(() => Metadata(invalid));
foreach (var limited in new[] { await Metadata("", 403), await Metadata("not json"), await Metadata(new string('x', 300000)) })
    Check(limited.Version == new Version(1,10,0) && limited.Notes == null && limited.HasAsset == null);
Console.WriteLine("PASS release notes, exact attachment, metadata limits and HEAD-only fallback");

if (args is ["--live"])
{
    using var client = ReleaseClient.CreateClient();
    using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(12));
    var live = await new ReleaseClient(client).LatestReleaseAsync(deadline.Token);
    Console.WriteLine($"Live release: {live.Version}, notes: {live.Notes?.Length}, attachment: {live.HasAsset}");
}

// No real binary download, process launch or signed material needed.
var output = Path.Combine(AppContext.BaseDirectory, "sample-" + Guid.NewGuid().ToString("N"));
var expected = origin + "download/v1.9.9/SC-Log-Analyzer.exe";
var progress = new Progress<int>();
await using (var stream = new FileStream(output, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 4096, FileOptions.DeleteOnClose))
{
    await Reject<InvalidDataException>(() => Stub(_ => Redirect("https://attacker.invalid/file")).DownloadAsync(current, stream, progress, default));
    await Reject<InvalidDataException>(() => Stub(_ => Redirect("https://release-assets.githubusercontent.com/repeat")).DownloadAsync(current, stream, progress, default));
    foreach (long n in new long[] { 0, ReleaseClient.MaxBytes + 1, 1, 5 })
    {
        await Reject<InvalidDataException>(() => Stub(_ => new(HttpStatusCode.OK)
            { Content = new ByteArrayContent([1,2,3]) { Headers = { ContentLength = n } } }).DownloadAsync(current, stream, progress, default));
        stream.Position = 0;
    }
    int attempts = 0;
    await Stub(req =>
    {
        Check(req.Method == HttpMethod.Get);
        if (attempts++ == 0) { Check(req.RequestUri!.AbsoluteUri == expected); return Redirect("https://release-assets.githubusercontent.com/sample"); }
        return new(HttpStatusCode.OK) { Content = new ByteArrayContent([7, 8, 9]) };
    }).DownloadAsync(current, stream, progress, default);
    stream.Position = 0;
    Check(attempts == 2 && stream.ReadByte() == 7 && stream.ReadByte() == 8 && stream.ReadByte() == 9);
}
var self = Environment.ProcessPath!;
Check(Publisher.TrustedSigner(typeof(Mock).Assembly.Location) == null);
await Reject<InvalidDataException>(() => Task.FromResult(ReleaseClient.Verify(self, current, "NOT-A-TRUSTED-PUBLISHER")));
Console.WriteLine("PASS version-pinned asset, bounded redirect and payload, unknown/unsigned publisher rejected");

// Optional: verify an actual local release with the same public key and verifier
// as the client. Never execute, modify or re-sign the supplied file.
if (args is ["--signed", var package, var version])
{
    var tag = Version.Parse(version);
    var publisher = Publisher.TrustedSigner(package) ?? throw new InvalidDataException("签名无效");
    var hash = ReleaseClient.Verify(package, tag, publisher);
    var scratch = Path.Combine(AppContext.BaseDirectory, "fixture-" + Guid.NewGuid().ToString("N") + ".bin");
    File.Copy(package, scratch);
    Check(ReleaseClient.Verify(scratch, tag, publisher) == hash);
    await Reject<InvalidDataException>(() => Task.FromResult(ReleaseClient.Verify(scratch,
        new Version(tag.Major, tag.Minor, tag.Build + 1), publisher)));
    var length = new FileInfo(scratch).Length;
    void Change(long offset)
    {
        using var stream = File.Open(scratch, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        stream.Position = offset;
        var b = stream.ReadByte();
        Check(b != -1);
        stream.Position = offset;
        stream.WriteByte((byte)(b ^ 1));
    }
    foreach (var position in new[] { length / 2, length - Publisher.Marker.Length - 1, length - 1 })
    {
        Change(position);
        Check(Publisher.TrustedSigner(scratch) == null);
        Change(position);
    }
    Check(Publisher.TrustedSigner(scratch) == publisher);
    using (var extra = File.Open(scratch, FileMode.Append, FileAccess.Write)) extra.WriteByte(0);
    Check(Publisher.TrustedSigner(scratch) == null);
    Check(ReleaseClient.Verify(package, tag, publisher) == hash);
    Console.WriteLine("PASS signed release, renamed copy, wrong version and edits to payload/signature/trailer, appended data");
}

sealed class Mock(Func<HttpRequestMessage,HttpResponseMessage> reply) : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token) => Task.FromResult(reply(request));
}
