using System.Diagnostics;
using System.Reflection;

namespace Logbook;

// The WebView may request an operation, never supply a download URL, path or version.
internal sealed class Updates(Form owner, Action<object> post) : IDisposable
{
    static readonly Version Current = Version.Parse(Assembly.GetExecutingAssembly().GetName().Version!.ToString(3));
    readonly HttpClient http = ReleaseClient.CreateClient();
    readonly CancellationTokenSource closing = new();
    CancellationTokenSource? download;
    Version? available;
    ReleaseClient.Release? release;
    string? signer;
    string? confirmation;
    string? manualReason;
    DateTimeOffset confirmBy;
    bool busy, handedOff, closed;

    void Status(string phase, string message, bool automatic = false, int? progress = null, string? target = null)
    {
        if (!closed) post(new { type = "update", phase, message, automatic, progress, target,
            confirmation = target == null ? null : confirmation,
            version = release?.Version.ToString(3), current = Current.ToString(3),
            notes = phase is "new" or "current" ? release?.Notes : null,
            hasAsset = release?.HasAsset, manualReason, installable = target != null && confirmation != null });
    }

    public async Task CheckAsync(bool automatic)
    {
        if (busy || closed) return;
        busy = true;
        available = null;
        release = null;
        confirmation = null;
        manualReason = null;
        signer = null;
        Status("checking", "正在检查 GitHub 正式版本…", automatic);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(closing.Token);
        timeout.CancelAfter(TimeSpan.FromSeconds(12));
        try
        {
            release = await new ReleaseClient(http).LatestReleaseAsync(timeout.Token);
            var latest = release.Version;
            if (latest <= Current)
            {
                Status("current", latest == Current ? "已是最新正式版。" : $"本机版本高于最新正式版 v{latest}。", automatic);
                return;
            }
            // Unsigned or unverifiable publisher => offer only the fixed release page.
            string? target = null;
            if (release.HasAsset != false)
            {
                try
                {
                    signer = await Task.Run(() => Publisher.TrustedSigner(Environment.ProcessPath!), timeout.Token);
                    if (signer != null)
                    {
                        if (release.HasAsset == null)
                            release = release with { HasAsset = await new ReleaseClient(http).HasAssetAsync(latest, timeout.Token) };
                        if (release.HasAsset == true) target = await Task.Run(UpdateTransaction.CheckTarget, timeout.Token);
                    }
                }
                catch (InvalidDataException ex) { manualReason = ex.Message; }
                catch (Exception ex) when (ex is not OperationCanceledException)
                { manualReason = "无法确认本机签名或安装位置，请到发布页手动下载。"; }
            }
            timeout.Token.ThrowIfCancellationRequested();
            available = latest;
            // The offer itself is the confirmation dialog: it shows both versions,
            // the target path and the restart warning before the single explicit click.
            if (target != null)
            {
                confirmation = Guid.NewGuid().ToString("N");
                confirmBy = DateTimeOffset.UtcNow.AddMinutes(30);
            }
            Status("new", $"发现新版本 v{latest}", automatic, target: target);
        }
        catch (InvalidDataException ex) { Status("failed", ex.Message, automatic); }
        catch (OperationCanceledException) { Status("failed", "版本检查超时，请稍后重试。", automatic); }
        catch (Exception) { Status("failed", "无法确认版本，请检查网络或查看发布页。", automatic); }
        finally { busy = false; }
    }

    public void OpenPage()
    {
        var url = release == null ? ReleaseClient.Latest : ReleaseClient.Page(release.Version);
        Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }

    public void Cancel() => download?.Cancel();

    public async Task InstallAsync(string response, string? file, bool follow)
    {
        if (busy || closed || available is not { } version || signer is not { } publisher ||
            confirmation == null || response != confirmation) return;
        confirmation = null;
        if (DateTimeOffset.UtcNow > confirmBy) { Status("failed", "确认已过期，请重新检查版本。"); return; }
        busy = true;
        string? staged = null, stagedId = null;
        try
        {
            string target = UpdateTransaction.CheckTarget();
            using var destination = new UpdateFiles.DirectoryLease(target, true);
            using var cancel = CancellationTokenSource.CreateLinkedTokenSource(closing.Token);
            download = cancel;
            cancel.CancelAfter(TimeSpan.FromMinutes(5));
            Status("downloading", "正在下载更新…");
            var progress = new Progress<int>(value =>
            {
                if (download == cancel) Status("downloading", $"正在下载更新 · {value}%", progress: value);
            });
            var temp = Path.Combine(Path.GetDirectoryName(target)!, $".sc-update-{Guid.NewGuid():N}.exe");
            await using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true))
            {
                stagedId = UpdateFiles.Identity(output.SafeFileHandle);
                staged = temp;
                await new ReleaseClient(http).DownloadAsync(version, output, progress, cancel.Token);
            }
            download = null;
            Status("installing", "正在验证发布签名和版本…");
            var hash = await Task.Run(() =>
            {
                using var pin = UpdateFiles.Pin(temp, stagedId);
                return ReleaseClient.Verify(temp, version, publisher);
            }, cancel.Token);
            cancel.Token.ThrowIfCancellationRequested();
            Status("installing", "正在准备重启…");
            await UpdateTransaction.HandOffAsync(target, temp, hash, version, file, follow, cancel.Token);
            handedOff = true;
            owner.Close();
        }
        catch (OperationCanceledException) { Status("failed", "下载已取消或超时，未替换当前程序。"); }
        catch (InvalidDataException ex) { Status("failed", ex.Message); }
        catch (HttpRequestException) { Status("failed", "下载失败，请检查网络或从发布页手动下载。"); }
        catch (Exception) { Status("failed", "无法安全更新，请确认目录可写、空间充足且其他副本已关闭，或从发布页手动下载。"); }
        finally
        {
            download = null;
            busy = handedOff;
            if (!handedOff && staged != null && stagedId != null)
            {
                try { UpdateFiles.RemoveOwned(staged, stagedId); }
                catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException or System.ComponentModel.Win32Exception)
                { Status("failed", "更新未完成，无法安全移除暂存文件：" + staged); }
            }
        }
    }

    public void Dispose()
    {
        closed = true;
        closing.Cancel();
        http.Dispose();
        closing.Dispose();
    }
}
