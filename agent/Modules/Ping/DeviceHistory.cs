using System.Globalization;
using System.Text;

namespace RboxAgent.Modules.Ping
{
    /// <summary>Geçmişteki bir kontrol: zaman, ping, süre, okunan yatak ID, durum metni.</summary>
    public sealed record HistoryRecord(DateTime Time, bool? PingOk, long? PingMs, string BedId, bool Problem, string Status)
    {
        public string TimeText => Time.ToString("dd.MM.yyyy HH:mm:ss", CultureInfo.InvariantCulture);
    }

    /// <summary>Bir cihazın geçmiş özeti (çalışma oranı yüzde; veri yoksa null).</summary>
    public sealed record HistorySummary(int Checks, string? LastSeen, double? Uptime24h, double? Uptime7d, int Outages7d);

    /// <summary>
    /// Ping Kontrol taramalarının cihaz başına kaydı: %AppData%\RboxAgent\history\&lt;ip&gt;.csv (WPF DeviceHistory ile aynı biçim).
    /// Satır: zaman;ping(1/0/boş);ms;yatakId;sorun(1/0);durum. Dosya 512 KB'ı geçince son 30 gün tutulur.
    /// </summary>
    public static class DeviceHistory
    {
        private const long TrimBytes = 512 * 1024;
        private static readonly TimeSpan Keep = TimeSpan.FromDays(30);
        private static readonly object Gate = new();

        public static string Folder { get; } = Path.Combine(DataStore.Folder, "history");

        private static string FileFor(string ip) => Path.Combine(Folder, ip.Replace(':', '_') + ".csv");

        private static string Clean(string? s) => (s ?? "").Replace(';', ',').Replace('\r', ' ').Replace('\n', ' ');

        /// <summary>Yalnızca IPv4 / IPv6 karakterleri: dosya adına başka bir şey girmesin.</summary>
        private static bool SafeIp(string ip) => ip.Length is > 0 and < 64 && ip.All(c => char.IsAsciiHexDigit(c) || c is '.' or ':');

        public static void Append(string ip, DeviceCheckResult r, string status)
        {
            ip = (ip ?? "").Trim();
            if (!r.IpValid || !SafeIp(ip)) return;
            string line = string.Join(";",
                DateTime.Now.ToString("s", CultureInfo.InvariantCulture),
                r.PingOk == true ? "1" : r.PingOk == false ? "0" : "",
                r.PingMs?.ToString(CultureInfo.InvariantCulture) ?? "",
                Clean(r.DeviceBedId),
                r.HasProblem ? "1" : "0",
                Clean(status));
            try
            {
                lock (Gate)
                {
                    Directory.CreateDirectory(Folder);
                    string path = FileFor(ip);
                    File.AppendAllText(path, line + "\n", Encoding.UTF8);
                    if (new FileInfo(path).Length > TrimBytes) Trim(path);
                }
            }
            catch { /* geçmiş yazılamazsa tarama etkilenmesin */ }
        }

        private static void Trim(string path)
        {
            var cutoff = DateTime.Now - Keep;
            var keep = File.ReadAllLines(path).Where(l => Parse(l) is { } rec && rec.Time >= cutoff).ToList();
            File.WriteAllText(path, string.Join("\n", keep) + "\n", Encoding.UTF8);
        }

        private static HistoryRecord? Parse(string line)
        {
            var p = line.Split(';');
            if (p.Length < 6 || !DateTime.TryParse(p[0], CultureInfo.InvariantCulture, DateTimeStyles.None, out var t)) return null;
            bool? ok = p[1] == "1" ? true : p[1] == "0" ? false : null;
            long? ms = long.TryParse(p[2], out long m) ? m : null;
            return new HistoryRecord(t, ok, ms, p[3], p[4] == "1", string.Join(";", p.Skip(5)));
        }

        /// <summary>Kayıtlar, eskiden yeniye.</summary>
        public static List<HistoryRecord> Load(string ip)
        {
            ip = (ip ?? "").Trim();
            if (!SafeIp(ip)) return new();
            try
            {
                lock (Gate)
                {
                    string path = FileFor(ip);
                    if (!File.Exists(path)) return new();
                    return File.ReadAllLines(path).Select(Parse).OfType<HistoryRecord>().OrderBy(r => r.Time).ToList();
                }
            }
            catch { return new(); }
        }

        public static HistorySummary Summarize(IReadOnlyList<HistoryRecord> recs)
        {
            var now = DateTime.Now;
            double? Uptime(TimeSpan span)
            {
                var w = recs.Where(r => r.PingOk != null && r.Time >= now - span).ToList();
                return w.Count == 0 ? null : Math.Round(100.0 * w.Count(r => r.PingOk == true) / w.Count, 1);
            }
            // Kesinti: yanıt veren bir kontrolden sonra yanıt vermeyen ilk kontrol
            int outages = 0;
            bool? prev = null;
            foreach (var r in recs.Where(r => r.PingOk != null && r.Time >= now.AddDays(-7)))
            {
                if (prev == true && r.PingOk == false) outages++;
                prev = r.PingOk;
            }
            var last = recs.LastOrDefault(r => r.PingOk == true);
            return new HistorySummary(recs.Count, last?.TimeText, Uptime(TimeSpan.FromHours(24)), Uptime(TimeSpan.FromDays(7)), outages);
        }
    }
}
