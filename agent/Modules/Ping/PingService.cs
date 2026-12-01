using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;

namespace RboxAgent.Modules.Ping
{
    public sealed record RowIn(int Id, string? Ip, string? Mac, string? YatakId = null);

    public sealed class RunRequest
    {
        public List<RowIn> Rows { get; set; } = new();
        /// <summary>false: tabloyu sıfırlamadan sessiz tarama (izleme modu).</summary>
        public bool Quiet { get; set; }
    }

    /// <summary>Hücre: metin, renk (ok/warn/error/muted…) ve isteğe bağlı ipucu.</summary>
    public sealed record Cell(string Text, string Sev, string? Tip = null);
    public sealed record MacCell(string Text, string Source, string Sev);

    /// <summary>Tarayıcıya giden tek satırlık sonuç. Metin ve renkleri ajan üretir; arayüz sadece çizer.</summary>
    public sealed class ItemResult
    {
        public string Type { get; init; } = "item";
        public int Id { get; init; }
        public bool IpValid { get; init; }
        public bool? PingOk { get; init; }
        public long PingSort { get; init; }
        public Cell Ping { get; init; } = new("—", "muted");
        public Cell Ssh { get; init; } = new("—", "muted");
        public Cell SshBanner { get; init; } = new("—", "muted");
        public MacCell Mac { get; init; } = new("—", "", "muted");
        public Cell Vendor { get; init; } = new("—", "muted");
        /// <summary>Okunan yatak ID; Sev: bed-ok (aynı) / bed-bad (farklı) / bed-999 / none (Excel'de yok) / muted.</summary>
        public Cell BedId { get; init; } = new("—", "muted");
        public Cell Status { get; init; } = new("", "none");
        public bool? MacMatch { get; init; }
        public bool? SshOpen { get; init; }
        /// <summary>Yatak ID durumu: unread / 999 / match / mismatch / noexcel; kontrol edilmediyse boş.</summary>
        public string BedState { get; init; } = "";
        /// <summary>Cihazdan okunan yatak ID (okunamadıysa null).</summary>
        public string? DeviceBedId { get; init; }
        /// <summary>AÇIKLAMA sütunu: yatak ID okunamadıysa sebebi (WPF DeviceItem.BedIdReason).</summary>
        public string BedReason { get; init; } = "";
        public bool HasProblem { get; init; }
        public string Signature { get; init; } = "";
        public string? Error { get; init; }
    }

    public static class PingService
    {
        private static readonly ConcurrentDictionary<string, CancellationTokenSource> Runs = new();
        private static readonly Regex SafeSshUser = new(@"^[A-Za-z0-9._-]+$");
        private const string Dash = "—";

        public static bool Cancel(string runId)
        {
            if (!Runs.TryGetValue(runId, out var cts)) return false;
            try { cts.Cancel(); } catch (ObjectDisposedException) { }
            return true;
        }

        public static CheckOptions BuildOptions(PingSettings s, SshSettings ssh) => new(
            CheckSsh: s.CheckSsh,
            CheckSshBanner: s.CheckSshBanner,
            CheckMac: s.CheckMac,
            CheckVendor: s.CheckVendor,
            SshMacFallback: s.SshMacFallback,
            CheckBedId: s.CheckBedId,
            SshUser: ssh.User.Trim(),
            SshPass: DataStore.Unprotect(ssh.PassProtected),
            PingTimeoutMs: s.PingTimeoutMs,
            TcpTimeoutMs: s.TcpTimeoutMs,
            SshTimeoutMs: s.SshTimeoutMs);

        /// <summary>
        /// Satırları en fazla Concurrency eşzamanlı kontrol eder; her sonuç biter bitmez emit edilir.
        /// Paket yok: bir cihaz biter bitmez sıradaki başlar (WPF sürümüyle aynı).
        /// </summary>
        public static async Task RunAsync(string runId, RunRequest req, Func<object, Task> emit, CancellationToken clientGone)
        {
            var settings = DataStore.Settings.Ping;
            var opt = BuildOptions(settings, DataStore.Settings.Ssh);
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(clientGone);
            Runs[runId] = cts;
            var ct = cts.Token;

            try
            {
                await OuiPreloadAsync();
                using var gate = new SemaphoreSlim(Math.Max(1, settings.Concurrency));
                var emitLock = new SemaphoreSlim(1, 1);

                async Task Safe(object o)
                {
                    await emitLock.WaitAsync();
                    try { await emit(o); }
                    catch { cts.Cancel(); }      // istemci koptu
                    finally { emitLock.Release(); }
                }

                await Task.WhenAll(req.Rows.Select(async row =>
                {
                    try
                    {
                        await gate.WaitAsync(ct);
                        try
                        {
                            await Safe(new { type = "running", id = row.Id });
                            var r = await DeviceChecker.CheckAsync(row.Ip ?? "", row.Mac, row.YatakId, opt, ct);
                            var item = Present(row.Id, r, row.YatakId);
                            DeviceHistory.Append(row.Ip ?? "", r, item.Status.Text);   // cihaz geçmişi (elle ve izleme taramaları)
                            await Safe(item);
                        }
                        finally { gate.Release(); }
                    }
                    catch (OperationCanceledException)
                    {
                        await Safe(new { type = "cancelled", id = row.Id });
                    }
                    catch (Exception ex)
                    {
                        await Safe(new ItemResult
                        {
                            Id = row.Id,
                            Error = ex.GetType().Name,
                            Status = new Cell("Hata: " + ex.GetType().Name, "error"),
                            PingSort = long.MaxValue,
                        });
                    }
                }));

                await Safe(new { type = "done", cancelled = ct.IsCancellationRequested });
            }
            finally
            {
                Runs.TryRemove(runId, out _);
            }
        }

        private static Task OuiPreloadAsync() => Task.Run(OuiLookup.Preload);

        // ── Sunum (WPF'teki DeviceItem.ApplyResult / DescribeStatus ile aynı kurallar) ───────

        private static ItemResult Present(int id, DeviceCheckResult r, string? excelBedId)
        {
            Cell ping; long sort;
            if (!r.IpValid) { ping = new(Dash, "muted"); sort = long.MaxValue; }
            else if (r.PingMs is long ms) { ping = new(ms < 1 ? "<1 ms" : $"{ms} ms", "ok"); sort = ms; }
            else { ping = new("Yanıt yok", "warn"); sort = long.MaxValue - 1; }

            Cell ssh = r.SshOpen switch
            {
                true => new("Açık", "ok"),
                false => new("Kapalı", "warn"),
                null => new(Dash, "muted"),
            };

            Cell sshBanner = r.SshBanner switch
            {
                SshBannerState.Responding => new("Veriyor", "ok", r.SshBannerText),
                SshBannerState.NoResponse => new("Yanıt yok", "error",
                    "Port 22 açık ama sshd karşılama göndermedi (1,5 sn).\nBu cihaza SSH ile bağlanılamaz; güncelleme \"SSH banner alınamadı\" der.\nCihazı yeniden başlatmak genellikle düzeltir."),
                SshBannerState.Closed => new("Port kapalı", "warn", "Port 22'ye bağlanılamadı."),
                _ => new(Dash, "muted"),
            };

            MacCell mac;
            if (r.DetectedMac != null)
                mac = new(r.DetectedMac, r.MacViaSsh ? "SSH" : "ARP", r.MacMatch == false ? "error" : "none");
            else
                mac = new(r.MacChecked && r.IpValid ? "Okunamadı" : Dash, "", "muted");

            Cell vendor = string.IsNullOrEmpty(r.Vendor)
                ? new(Dash, "muted")
                : new(r.Vendor, r.Vendor.Contains("Raspberry", StringComparison.OrdinalIgnoreCase) ? "none" : "warn");

            string excel = (excelBedId ?? "").Trim() is { Length: > 0 } e ? e : "yok";
            string path = "\n" + NetworkTools.JsonSettingsPath;
            Cell bedId = r.BedId switch
            {
                BedIdState.Unread => new(r.IpValid ? "Okunamadı" : Dash, "muted", r.BedIdError + path),
                BedIdState.Is999 => new("999", "bed-999", $"Cihazdaki yatak ID 999 (Excel: {excel})" + path),
                BedIdState.Match => new(r.DeviceBedId!, "bed-ok", "Excel'deki yatak ID ile aynı" + path),
                BedIdState.Mismatch => new(r.DeviceBedId!, "bed-bad", $"Excel'deki yatak ID farklı: {excel}" + path),
                BedIdState.NoExcel => new(r.DeviceBedId!, "none", "Excel'de yatak ID yok, karşılaştırılmadı" + path),
                _ => new(Dash, "muted"),
            };

            return new ItemResult
            {
                Id = id,
                IpValid = r.IpValid,
                PingOk = r.PingOk,
                PingSort = sort,
                Ping = ping,
                Ssh = ssh,
                SshBanner = sshBanner,
                Mac = mac,
                Vendor = vendor,
                BedId = bedId,
                Status = DescribeStatus(r),
                MacMatch = r.MacMatch,
                SshOpen = r.SshOpen,
                BedState = r.BedId switch
                {
                    BedIdState.Unread => "unread",
                    BedIdState.Is999 => "999",
                    BedIdState.Match => "match",
                    BedIdState.Mismatch => "mismatch",
                    BedIdState.NoExcel => "noexcel",
                    _ => "",
                },
                DeviceBedId = r.DeviceBedId,
                BedReason = r.BedId == BedIdState.Unread && r.IpValid ? r.BedIdError ?? "" : "",
                HasProblem = r.HasProblem,
                Signature = r.Signature,
            };
        }

        private static Cell DescribeStatus(DeviceCheckResult r)
        {
            if (!r.IpValid) return new("Geçersiz IP", "error");

            if (r.MacMatch == false)
            {
                bool bothPi = IsRaspberry(r.ExcelMacDisplay) && IsRaspberry(r.DetectedMac);
                return new(bothPi ? "Başka bir Pi" : "Farklı cihaz", "error");
            }

            bool port22 = r.SshOpen == true || r.SshBanner is SshBannerState.Responding or SshBannerState.NoResponse;
            if (r.PingOk != true && !port22) return new("Ulaşılamıyor", "warn");
            if (r.SshOpen == false || r.SshBanner == SshBannerState.Closed) return new("SSH kapalı", "warn");
            if (r.SshBanner == SshBannerState.NoResponse) return new("SSH yanıt vermiyor", "error");
            if (r.BedId == BedIdState.Mismatch) return new("Yatak ID farklı", "error");
            if (r.MacChecked && r.DetectedMac == null) return new("MAC okunamadı", "warn");
            if (r.ExcelMacDisplay.Length > 0 && !r.ExcelMacValid) return new("Excel MAC geçersiz", "warn");
            if (r.MacMatch == true) return new("Eşleşiyor", "ok");
            return new("Erişilebilir", "ok");
        }

        private static bool IsRaspberry(string? mac) =>
            !string.IsNullOrEmpty(mac) && OuiLookup.GetVendor(mac).Contains("Raspberry", StringComparison.OrdinalIgnoreCase);

        // ── Yardımcılar ──────────────────────────────────────────────────────

        /// <summary>Excel satırı → API çıktısı.</summary>
        public static object ToRowDto(DeviceRow r)
        {
            string ip = r.Ip?.Trim() ?? "";
            string mac = MacAddress.ToDisplay(r.Mac);
            long key = long.MaxValue;
            if (IPAddress.TryParse(ip, out var a) && a.AddressFamily == AddressFamily.InterNetwork)
            {
                var b = a.GetAddressBytes();
                key = ((long)b[0] << 24) | ((long)b[1] << 16) | ((long)b[2] << 8) | b[3];
            }
            return new
            {
                oda = r.OdaAdi?.Trim() ?? "",
                yatak = r.YatakAdi ?? "",
                yatakId = r.YatakId ?? "",
                hbMarka = r.HbMarka?.Trim() ?? "",
                hbModel = r.HbModel?.Trim() ?? "",
                ip,
                ipSort = key,
                mac,
                macInvalid = mac.Length > 0 && !MacAddress.IsValid(mac),
            };
        }

        /// <summary>SSH terminalini sunucuda açar (WPF'teki "SSH ile bağlan").</summary>
        public static bool OpenSsh(string ipText, string user)
        {
            if (!IPAddress.TryParse(ipText, out var ip)) return false;
            string target = SafeSshUser.IsMatch(user) ? $"{user}@{ip}" : ip.ToString();
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("ssh", target) { UseShellExecute = true });
            return true;
        }
    }
}
