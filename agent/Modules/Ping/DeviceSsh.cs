using System.Globalization;
using System.Text.RegularExpressions;
using Renci.SshNet;
using RboxAgent.Modules.Update;
using RboxAgent.Modules.Update.Services;

namespace RboxAgent.Modules.Ping
{
    /// <summary>Cihazdaki bir yedek dosyası: "/etc/dhcpcd.conf.bak.1732970000" → asıl dosya + tarih.</summary>
    public sealed record BackupEntry(string Path, string Original, string FileName, string Time, string TimeText, long Size, string SizeText);

    /// <summary>Toplu komutta bir cihazın sonucu.</summary>
    public sealed record CommandResult(int ExitCode, string Output, string Error);

    /// <summary>
    /// Ping Kontrol'ün cihaz üzerindeki işlemleri (yatak ID yazma, JsonSettings okuma, yedekten geri yükleme, komut).
    /// SSH bilgisi üst banttaki ortak SSH kullanıcısıdır; sudo gerekenler <see cref="SshUpdater"/> ile yapılır
    /// (Cihaz Güncelleme ile aynı yol ve yedek adı: dosya.bak.&lt;unix zamanı&gt;). WPF DeviceSsh ile aynı kurallar.
    /// </summary>
    public static class DeviceSsh
    {
        public const string JsonSettingsPath = NetworkTools.JsonSettingsPath;

        /// <summary>Güncelleme adımlarının yedeklediği dosyalar (Cihaz Güncelleme ve tek cihaz sekmesi).</summary>
        public static readonly string[] BackedUpFiles =
        {
            JsonSettingsPath,
            "/etc/dhcpcd.conf",
            "/etc/wpa_supplicant/wpa_supplicant.conf",
            "/etc/rc.local",
        };

        private static readonly Regex BedValueRx = new(@"(""YatakId""\s*:\s*)(""[^""]*""|null|-?\d+)", RegexOptions.IgnoreCase);
        private static readonly Regex BackupRx = new(@"^(.*)\.bak\.(\d+)$");

        /// <summary>Yol, okunmasına / geri yüklenmesine izin verilen bir dosya ya da onun .bak.&lt;sayı&gt; yedeği mi.</summary>
        public static bool IsAllowedPath(string path, bool backupOnly = false)
        {
            var m = BackupRx.Match(path ?? "");
            if (m.Success) return BackedUpFiles.Contains(m.Groups[1].Value);
            return !backupOnly && BackedUpFiles.Contains(path);
        }

        private static SshUpdater NewUpdater(string ip)
        {
            var ssh = DataStore.Settings.Ssh;
            string user = ssh.User.Trim(), pass = DataStore.Unprotect(ssh.PassProtected);
            if (user.Length == 0 || pass.Length == 0)
                throw new InvalidOperationException("SSH kullanıcı adı / şifre girilmemiş (üst banttaki SSH düğmesi).");
            return new SshUpdater(ip, user, pass, UpdateService.WorkFolder, (_, _) => Task.CompletedTask);
        }

        private static async Task<T> WithClientAsync<T>(string ip, Func<SshUpdater, SshClient, Task<T>> work, CancellationToken ct = default)
        {
            var up = NewUpdater(ip);
            try
            {
                using var client = await up.ConnectAsync(ct, 8).ConfigureAwait(false);
                if (!client.IsConnected) throw new InvalidOperationException("SSH bağlantısı kurulamadı.");
                try { return await work(up, client).ConfigureAwait(false); }
                finally { client.Disconnect(); }
            }
            catch (Renci.SshNet.Common.SshAuthenticationException)
            {
                throw new InvalidOperationException("SSH kullanıcı adı / şifre kabul edilmedi.");
            }
            finally
            {
                up.CleanupTempFolder();
            }
        }

        /// <summary>Cihazdaki dosyayı sudo ile okur (yalnızca izinli yollar; bkz. <see cref="IsAllowedPath"/>).</summary>
        public static Task<string> ReadFileAsync(string ip, string path, CancellationToken ct = default)
        {
            if (!IsAllowedPath(path)) throw new InvalidOperationException("Bu dosya okunamaz.");
            return WithClientAsync(ip, async (up, client) =>
            {
                var (ok, stdout, stderr) = await up.ExecuteSudoGetOutputAsync(client, $"cat '{path}'", ip, ct, 15).ConfigureAwait(false);
                if (!ok) throw new InvalidOperationException(string.IsNullOrWhiteSpace(stderr) ? "Dosya okunamadı." : stderr.Trim());
                return stdout;
            }, ct);
        }

        /// <summary>
        /// JsonSettings.json içindeki YatakId'yi yazar. Değer sayı, tırnaklı metin ya da null olabilir; sayı olarak yazılır.
        /// Eski dosya JsonSettings.json.bak.&lt;zaman&gt; olarak saklanır. Dönen: (eski değer, yeni değer).
        /// </summary>
        public static Task<(string Old, string New)> SetBedIdAsync(string ip, int bedId, CancellationToken ct = default) =>
            WithClientAsync(ip, async (up, client) =>
            {
                var (ok, json, stderr) = await up.ExecuteSudoGetOutputAsync(client, $"cat {JsonSettingsPath}", ip, ct, 15).ConfigureAwait(false);
                if (!ok) throw new InvalidOperationException("JsonSettings.json okunamadı: " + (string.IsNullOrWhiteSpace(stderr) ? "bilinmeyen hata" : stderr.Trim()));
                if (string.IsNullOrWhiteSpace(json)) throw new InvalidOperationException("JsonSettings.json boş.");

                var m = BedValueRx.Match(json);
                if (!m.Success) throw new InvalidOperationException("JsonSettings.json içinde YatakId alanı yok; dosya elle düzeltilmeli.");
                string old = m.Groups[2].Value.Trim('"');
                string updated = BedValueRx.Replace(json, x => x.Groups[1].Value + bedId.ToString(CultureInfo.InvariantCulture), 1);

                string dest = $"[ -f {JsonSettingsPath} ] && cp -a {JsonSettingsPath} {JsonSettingsPath}.bak.$(date +%s) || true && " +
                              $"install -m 0644 -o root -g root /tmp/JsonSettings.json {JsonSettingsPath}";
                bool written = await up.CopyTextContentWithSudoAsync(client, updated, $"JsonSettings_{ip}.json", "/tmp/JsonSettings.json", dest, ip, ct).ConfigureAwait(false);
                if (!written) throw new InvalidOperationException("JsonSettings.json yazılamadı.");
                return (old, bedId.ToString(CultureInfo.InvariantCulture));
            }, ct);

        /// <summary>Güncellemelerin bıraktığı *.bak.&lt;unix zamanı&gt; yedeklerini listeler (yeniden eskiye).</summary>
        public static Task<List<BackupEntry>> ListBackupsAsync(string ip, CancellationToken ct = default) =>
            WithClientAsync(ip, async (up, client) =>
            {
                string pattern = string.Join(" ", BackedUpFiles.Select(f => $"'{f}'.bak.*"));
                string cmd = $"for f in {pattern}; do [ -f \"$f\" ] && stat -c '%n|%s' \"$f\"; done; true";
                var (_, stdout, _) = await up.ExecuteSudoGetOutputAsync(client, cmd, ip, ct, 20).ConfigureAwait(false);

                var list = new List<(DateTime Time, BackupEntry Entry)>();
                foreach (var line in stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                {
                    var parts = line.Split('|');
                    if (parts.Length < 2) continue;
                    var mm = BackupRx.Match(parts[0]);
                    if (!mm.Success) continue;
                    var time = long.TryParse(mm.Groups[2].Value, out long unix)
                        ? DateTimeOffset.FromUnixTimeSeconds(unix).LocalDateTime : default;
                    long size = long.TryParse(parts[1], out long s) ? s : 0;
                    string original = mm.Groups[1].Value;
                    list.Add((time, new BackupEntry(parts[0], original, System.IO.Path.GetFileName(original),
                        time == default ? "" : time.ToString("s", CultureInfo.InvariantCulture),
                        time == default ? "?" : time.ToString("dd.MM.yyyy HH:mm:ss", CultureInfo.InvariantCulture),
                        size, FormatSize(size))));
                }
                return list.OrderByDescending(x => x.Time).Select(x => x.Entry).ToList();
            }, ct);

        /// <summary>Yedeği asıl yerine kopyalar; o anki dosya da önce yedeklenir (geri alma geri alınabilsin).</summary>
        public static Task RestoreBackupAsync(string ip, string backupPath, CancellationToken ct = default)
        {
            var m = BackupRx.Match(backupPath ?? "");
            if (!m.Success || !BackedUpFiles.Contains(m.Groups[1].Value)) throw new InvalidOperationException("Geçersiz yedek yolu.");
            string original = m.Groups[1].Value;
            return WithClientAsync(ip, async (up, client) =>
            {
                string cmd = $"[ -f '{original}' ] && cp -a '{original}' '{original}'.bak.$(date +%s) || true; cp -a '{backupPath}' '{original}'";
                var (ok, _, stderr) = await up.ExecuteSudoGetOutputAsync(client, cmd, ip, ct, 20).ConfigureAwait(false);
                if (!ok) throw new InvalidOperationException(string.IsNullOrWhiteSpace(stderr) ? "Geri yükleme başarısız." : stderr.Trim());
                return true;
            }, ct);
        }

        /// <summary>Komutu cihazda çalıştırır (sudo: root olarak). Bağlanamazsa ExitCode -1 ve hata mesajı döner.</summary>
        public static async Task<CommandResult> RunAsync(string ip, string command, bool sudo, int timeoutSeconds, CancellationToken ct)
        {
            try
            {
                return await WithClientAsync(ip, async (up, client) =>
                {
                    if (sudo)
                    {
                        var (ok, so, se) = await up.ExecuteSudoGetOutputAsync(client, command, ip, ct, timeoutSeconds).ConfigureAwait(false);
                        return new CommandResult(ok ? 0 : 1, so, se);
                    }
                    return await Task.Run(() =>
                    {
                        using var c = client.CreateCommand(command);
                        c.CommandTimeout = TimeSpan.FromSeconds(timeoutSeconds);
                        c.Execute();
                        return new CommandResult(c.ExitStatus ?? -1, c.Result ?? "", c.Error ?? "");
                    }, ct).ConfigureAwait(false);
                }, ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Renci.SshNet.Common.SshOperationTimeoutException) { return new CommandResult(-1, "", "Zaman aşımı"); }
            catch (Exception ex) { return new CommandResult(-1, "", ex.Message); }
        }

        private static string FormatSize(long b) =>
            b < 1024 ? $"{b} B" : b < 1024 * 1024 ? $"{b / 1024.0:0.#} KB" : $"{b / 1024.0 / 1024.0:0.#} MB";
    }
}
