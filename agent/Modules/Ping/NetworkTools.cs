using Renci.SshNet;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

namespace RboxAgent.Modules.Ping
{
    public static class NetworkTools
    {
        /// <summary>
        /// Ping atar; başarılıysa gidiş-dönüş süresini (ms), değilse null döner.
        /// Sadece kullanıcı iptali OperationCanceledException fırlatır.
        /// </summary>
        public static async Task<long?> PingAsync(IPAddress ip, int timeoutMs, CancellationToken ct)
        {
            using var p = new System.Net.NetworkInformation.Ping();
            try
            {
                var reply = await p.SendPingAsync(ip, TimeSpan.FromMilliseconds(timeoutMs), null, null, ct)
                                   .ConfigureAwait(false);
                return reply.Status == IPStatus.Success ? reply.RoundtripTime : null;
            }
            catch (PingException)
            {
                return null;
            }
        }

        /// <summary>
        /// TCP portu açık mı? Zaman aşımı/red "false"; kullanıcı iptali OperationCanceledException.
        /// </summary>
        public static async Task<bool> CheckTcpPortOpenAsync(IPAddress ip, int port, int timeoutMs, CancellationToken ct)
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(timeoutMs);
            using var client = new TcpClient(ip.AddressFamily);
            try
            {
                await client.ConnectAsync(ip, port, timeoutCts.Token).ConfigureAwait(false);
                return client.Connected;
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                return false; // zaman aşımı
            }
            catch (SocketException)
            {
                return false;
            }
        }

        /// <summary>
        /// SSH yanıtı: port 22'ye bağlanır ve sshd'nin karşılama satırını ("SSH-2.0-OpenSSH_9.2p1 …") bekler.
        /// Port açık olduğu hâlde karşılama gelmiyorsa sshd takılmıştır; güncelleme bu cihazda "SSH banner alınamadı"
        /// der (eski sürümler "Bağlanılıyor…"da kalırdı). Bekleme süresi güncellemedeki kontrolle aynı tutulur.
        /// Kullanıcı iptali OperationCanceledException fırlatır.
        /// </summary>
        public static async Task<(SshBannerState State, string Banner)> CheckSshBannerAsync(
            IPAddress ip, int connectTimeoutMs, int bannerTimeoutMs, CancellationToken ct, int port = 22)
        {
            using var client = new TcpClient(ip.AddressFamily);
            using (var connectCts = CancellationTokenSource.CreateLinkedTokenSource(ct))
            {
                connectCts.CancelAfter(connectTimeoutMs);
                try { await client.ConnectAsync(ip, port, connectCts.Token).ConfigureAwait(false); }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return (SshBannerState.Closed, ""); }
                catch (SocketException) { return (SshBannerState.Closed, ""); }
            }

            using var bannerCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            bannerCts.CancelAfter(bannerTimeoutMs);
            var buf = new byte[512];
            int len = 0;
            try
            {
                var stream = client.GetStream();
                // RFC 4253: sunucu "SSH-" satırından önce başka satırlar da gönderebilir; tam satır gelene kadar oku
                while (len < buf.Length)
                {
                    int n = await stream.ReadAsync(buf.AsMemory(len), bannerCts.Token).ConfigureAwait(false);
                    if (n == 0) break;                                   // sunucu bağlantıyı kapattı
                    len += n;
                    string text = System.Text.Encoding.ASCII.GetString(buf, 0, len);
                    int end = 0;
                    for (int nl = text.IndexOf('\n'); nl >= 0; end = nl + 1, nl = text.IndexOf('\n', end))
                    {
                        string line = text[end..nl].TrimEnd('\r');
                        if (line.StartsWith("SSH-", StringComparison.Ordinal)) return (SshBannerState.Responding, line);
                    }
                }
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { /* süre doldu */ }
            catch (IOException) { }
            catch (SocketException) { }
            return (SshBannerState.NoResponse, "");
        }

        // Windows-only SendARP for MAC address
        [DllImport("iphlpapi.dll", ExactSpelling = true)]
        private static extern int SendARP(int DestIP, int SrcIP, byte[] pMacAddr, ref int PhyAddrLen);

        /// <summary>
        /// ARP ile MAC okur. SendARP bloklayan bir çağrı olduğu için thread pool'da çalışır,
        /// böylece arayüz donmaz. SendARP kendisi iptal edilemez; iptalde sadece beklemeyi bırakırız.
        /// </summary>
        public static Task<string?> GetMacFromArpAsync(IPAddress ip, CancellationToken ct)
        {
            if (ip.AddressFamily != AddressFamily.InterNetwork)
                return Task.FromResult<string?>(null); // IPv4 only

            return Task.Run(() =>
            {
                try
                {
                    byte[] macAddr = new byte[6];
                    int len = macAddr.Length;
                    int dest = BitConverter.ToInt32(ip.GetAddressBytes(), 0);
                    int res = SendARP(dest, 0, macAddr, ref len);
                    if (res != 0 || len <= 0) return null;
                    return BitConverter.ToString(macAddr, 0, len).Replace('-', ':');
                }
                catch
                {
                    return null;
                }
            }, ct).WaitAsync(ct);
        }

        /// <summary>
        /// SSH ile bağlanıp cihazın MAC adresini okur.
        /// Öncelik: UP olan arabirim → değilse ilk non-lo arabirim.
        /// </summary>
        public static async Task<string?> GetMacViaSshAsync(
            IPAddress ip, string user, string pass, int timeoutMs, CancellationToken ct)
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(timeoutMs);
            try
            {
                var ci = new ConnectionInfo(ip.ToString(), user, new PasswordAuthenticationMethod(user, pass))
                {
                    Timeout = TimeSpan.FromMilliseconds(timeoutMs)
                };

                using var cli = new SshClient(ci);
                // İç ağdaki cihazlar için bilinçli tercih: host key doğrulanmıyor, tüm anahtarlar kabul ediliyor.
                cli.HostKeyReceived += (_, e) => e.CanTrust = true;

                await cli.ConnectAsync(timeoutCts.Token).ConfigureAwait(false);
                if (!cli.IsConnected) return null;

                // POSIX sh (BusyBox/OpenWrt'de de var), lo hariç arabirimleri listeler: "<ifname> <mac> <state>"
                using var cmd = cli.CreateCommand(
                    "sh -c 'for i in /sys/class/net/*; do n=${i##*/}; " +
                    " [ \"$n\" = lo ] && continue; " +
                    " addr=$(cat $i/address 2>/dev/null); " +
                    " st=$(cat $i/operstate 2>/dev/null); " +
                    " if [ -n \"$addr\" ]; then echo \"$n $addr $st\"; fi; " +
                    "done'");
                cmd.CommandTimeout = TimeSpan.FromMilliseconds(timeoutMs);

                await cmd.ExecuteAsync(timeoutCts.Token).ConfigureAwait(false);
                string output = cmd.Result;
                cli.Disconnect();

                return ParseMacFromInterfaceList(output);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw; // kullanıcı iptali yukarı gitsin
            }
            catch
            {
                return null; // zaman aşımı, kimlik doğrulama hatası vb.
            }
        }

        public const string JsonSettingsPath = "/var/www/consoleApps/publish/JsonSettings.json";
        private static readonly Regex BedIdRx = new(@"""YatakId""\s*:\s*""?(\d+)", RegexOptions.IgnoreCase);

        /// <summary>
        /// Tek SSH bağlantısında istenenleri okur: MAC (wantMac) ve JsonSettings.json'daki YatakId (wantBed).
        /// Bağlantı kurulamazsa BedError "Bağlanılamadı" olur; dosya / alan yoksa sebebi yazar.
        /// </summary>
        public static async Task<(string? Mac, string? BedId, string? BedError)> ReadViaSshAsync(
            IPAddress ip, string user, string pass, int timeoutMs, bool wantMac, bool wantBed, CancellationToken ct)
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(timeoutMs * (wantMac && wantBed ? 2 : 1));
            string? mac = null;
            try
            {
                var ci = new ConnectionInfo(ip.ToString(), user, new PasswordAuthenticationMethod(user, pass))
                {
                    Timeout = TimeSpan.FromMilliseconds(timeoutMs)
                };

                using var cli = new SshClient(ci);
                // İç ağdaki cihazlar için bilinçli tercih: host key doğrulanmıyor, tüm anahtarlar kabul ediliyor.
                cli.HostKeyReceived += (_, e) => e.CanTrust = true;

                await cli.ConnectAsync(timeoutCts.Token).ConfigureAwait(false);
                if (!cli.IsConnected) return (null, null, "SSH bağlantısı kurulamadı");

                if (wantMac)
                {
                    using var cmd = cli.CreateCommand(
                        "sh -c 'for i in /sys/class/net/*; do n=${i##*/}; " +
                        " [ \"$n\" = lo ] && continue; " +
                        " addr=$(cat $i/address 2>/dev/null); " +
                        " st=$(cat $i/operstate 2>/dev/null); " +
                        " if [ -n \"$addr\" ]; then echo \"$n $addr $st\"; fi; " +
                        "done'");
                    cmd.CommandTimeout = TimeSpan.FromMilliseconds(timeoutMs);
                    await cmd.ExecuteAsync(timeoutCts.Token).ConfigureAwait(false);
                    mac = ParseMacFromInterfaceList(cmd.Result);
                }

                string? bedId = null, bedError = null;
                if (wantBed)
                {
                    using var cmd = cli.CreateCommand(
                        $"f={JsonSettingsPath}; if [ ! -e \"$f\" ]; then echo __RBOX_NOFILE__; " +
                        "elif [ ! -r \"$f\" ]; then echo __RBOX_NOREAD__; else cat \"$f\"; fi");
                    cmd.CommandTimeout = TimeSpan.FromMilliseconds(timeoutMs);
                    await cmd.ExecuteAsync(timeoutCts.Token).ConfigureAwait(false);
                    string text = cmd.Result ?? "";
                    var m = BedIdRx.Match(text);
                    if (m.Success) bedId = long.TryParse(m.Groups[1].Value, out long n) ? n.ToString() : m.Groups[1].Value;
                    else bedError = DescribeBedReadFailure(text, user);
                }

                cli.Disconnect();
                return (mac, bedId, bedError);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw; // kullanıcı iptali yukarı gitsin
            }
            catch (Renci.SshNet.Common.SshAuthenticationException)
            {
                return (mac, null, "SSH kullanıcı adı / şifre kabul edilmedi");
            }
            catch (Exception ex) when (ex is OperationCanceledException or Renci.SshNet.Common.SshOperationTimeoutException)
            {
                return (mac, null, $"SSH zaman aşımı ({timeoutMs} ms içinde yanıt yok)");
            }
            catch (Renci.SshNet.Common.SshConnectionException ex)
            {
                return (mac, null, "SSH bağlantısı koptu: " + FirstLine(ex.Message));
            }
            catch (SocketException ex)
            {
                return (mac, null, "SSH bağlantı hatası: " + FirstLine(ex.Message));
            }
            catch (Exception ex)
            {
                return (mac, null, "SSH hatası: " + FirstLine(ex.Message));
            }
        }

        private static readonly Regex BedIdAnyRx = new(@"""YatakId""\s*:\s*([^,}\r\n]*)", RegexOptions.IgnoreCase);

        /// <summary>JsonSettings.json'dan sayısal YatakId çıkmadıysa nedenini söyler.</summary>
        private static string DescribeBedReadFailure(string text, string user)
        {
            if (text.Contains("__RBOX_NOFILE__")) return "JsonSettings.json bulunamadı";
            if (text.Contains("__RBOX_NOREAD__")) return $"JsonSettings.json okunamıyor ('{user}' kullanıcısının okuma izni yok)";
            if (string.IsNullOrWhiteSpace(text)) return "JsonSettings.json boş";
            var any = BedIdAnyRx.Match(text);
            if (!any.Success) return "JsonSettings.json içinde YatakId anahtarı yok";
            string value = any.Groups[1].Value.Trim();
            return value.Length == 0 || value == "\"\"" ? "YatakId boş"
                 : value.Equals("null", StringComparison.OrdinalIgnoreCase) ? "YatakId null"
                 : $"YatakId sayı değil: {(value.Length > 40 ? value[..40] + "…" : value)}";
        }

        private static string FirstLine(string s)
        {
            int i = s.IndexOfAny(new[] { '\r', '\n' });
            return (i < 0 ? s : s[..i]).Trim();
        }

        private static string? ParseMacFromInterfaceList(string? output)
        {
            if (string.IsNullOrWhiteSpace(output)) return null;

            var lines = output.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
            string? chosen = lines.FirstOrDefault(l => l.TrimEnd().EndsWith(" up", StringComparison.OrdinalIgnoreCase))
                             ?? lines.FirstOrDefault();
            if (chosen == null) return null;

            var parts = chosen.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length < 2) return null;

            string mac = MacAddress.ToDisplay(parts[1]);
            return MacAddress.IsValid(mac) ? mac : null;
        }
    }
}
