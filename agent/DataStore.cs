using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace RboxAgent
{
    /// <summary>
    /// Ajanın kalıcı veri klasörü (%AppData%\RboxAgent) ve ayar dosyası.
    /// Parolalar Windows DPAPI ile bu kullanıcıya özel şifrelenir; tarayıcıya asla geri gönderilmez.
    /// </summary>
    public static class DataStore
    {
        public static readonly string Folder = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "RboxAgent");

        private static readonly string SettingsFile = Path.Combine(Folder, "settings.json");
        private static readonly object Gate = new();
        private static AgentSettings? _settings;

        public static AgentSettings Settings
        {
            get
            {
                lock (Gate) return _settings ??= Load();
            }
        }

        private static AgentSettings Load()
        {
            AgentSettings s = new();
            try
            {
                if (File.Exists(SettingsFile))
                    s = JsonSerializer.Deserialize<AgentSettings>(File.ReadAllText(SettingsFile)) ?? new AgentSettings();
            }
            catch { /* bozuk dosya → varsayılanlar */ }

            // İlk sürümde SSH bilgisi Ping bölümündeydi; ortak bölüme taşı
            if (string.IsNullOrEmpty(s.Ssh.PassProtected) && !string.IsNullOrEmpty(s.Ping.SshPassProtected))
            {
                s.Ssh.User = string.IsNullOrWhiteSpace(s.Ping.SshUser) ? "pi" : s.Ping.SshUser;
                s.Ssh.PassProtected = s.Ping.SshPassProtected;
            }
            return s;
        }

        public static void Save()
        {
            lock (Gate)
            {
                try
                {
                    Directory.CreateDirectory(Folder);
                    // Önce geçici dosya: yazarken ajan kapanırsa eski ayarlar bozulmaz
                    string tmp = SettingsFile + ".tmp";
                    File.WriteAllText(tmp,
                        JsonSerializer.Serialize(_settings ?? new AgentSettings(), new JsonSerializerOptions { WriteIndented = true }));
                    File.Move(tmp, SettingsFile, overwrite: true);
                }
                catch { /* ayar kaydedilemezse ajan çalışmaya devam etsin */ }
            }
        }

        public static string? Protect(string? plain)
        {
            if (string.IsNullOrEmpty(plain)) return null;
            byte[] enc = ProtectedData.Protect(Encoding.UTF8.GetBytes(plain), null, DataProtectionScope.CurrentUser);
            return Convert.ToBase64String(enc);
        }

        public static string Unprotect(string? protectedText)
        {
            if (string.IsNullOrEmpty(protectedText)) return "";
            try
            {
                byte[] dec = ProtectedData.Unprotect(Convert.FromBase64String(protectedText), null, DataProtectionScope.CurrentUser);
                return Encoding.UTF8.GetString(dec);
            }
            catch { return ""; }
        }
    }

    public sealed class AgentSettings
    {
        /// <summary>Tüm modüllerin ortak SSH kullanıcı / parolası.</summary>
        public SshSettings Ssh { get; set; } = new();
        public PingSettings Ping { get; set; } = new();
        public YbdbSettings Ybdb { get; set; } = new();
        public UpdateSettings Update { get; set; } = new();
    }

    /// <summary>Cihaz Güncelleme ayarları (WPF'teki UpdateSettings ile aynı alanlar; SSH bilgisi ortak bölümde).</summary>
    public sealed class UpdateSettings
    {
        /// <summary>Arayüzden seçilen updateFiles klasörü (boş: otomatik). Bkz. UpdateService.WorkFolder.</summary>
        public string? WorkFolder { get; set; }
        public int Parallel { get; set; } = 10;
        public string TtyText { get; set; } = "Rasyobox SSH Update Service";

        public string Wlan0Mask { get; set; } = "255.255.255.0";
        public string Wlan0Gateway { get; set; } = "192.168.1.1";
        public string Eth0Mask { get; set; } = "255.255.255.0";
        public string Eth0Gateway { get; set; } = "192.168.1.1";
        /// <summary>Tabloda wlan0 / eth0 girilince alttaki satırları sıradaki IP'lerle doldur.</summary>
        public bool SequentialIpFill { get; set; } = true;

        // Dosya gönder
        public string SendRemoteDir { get; set; } = "/home/pi";
        public bool SendChmodSh { get; set; } = true;
        public bool SendFixLineEndings { get; set; } = true;

        // Tek cihaz sekmesi
        public string SingleTargetIp { get; set; } = "172.16.154.254";
        public string SingleServerIp { get; set; } = "172.16.154.1";
        public string SingleEth0Ip { get; set; } = "172.16.154.254";
        public string SingleEth0Mask { get; set; } = "255.255.255.0";
        public string SingleWlan0Ip { get; set; } = "192.168.1.100";
        public string SingleWlan0Mask { get; set; } = "255.255.255.0";
    }

    public sealed class YbdbSettings
    {
        public string? Server { get; set; }
        public string User { get; set; } = "RasyoUser";
        public bool RememberPassword { get; set; }
        /// <summary>Yalnızca "Şifreyi hatırla" açıkken DPAPI ile şifreli saklanır.</summary>
        public string? PassProtected { get; set; }
    }

    public sealed class SshSettings
    {
        public string User { get; set; } = "pi";
        public string? PassProtected { get; set; }
    }

    public sealed class PingSettings
    {
        // Yalnızca eski ayar dosyalarını okumak için (bkz. DataStore.Load); artık yazılmaz.
        public string SshUser { get; set; } = "pi";
        public string? SshPassProtected { get; set; }

        public bool CheckSsh { get; set; }
        /// <summary>SSH yanıtı: port 22 açıkken sshd karşılama satırı gönderiyor mu (WPF ile aynı).</summary>
        public bool CheckSshBanner { get; set; }
        public bool CheckMac { get; set; }
        public bool CheckVendor { get; set; }
        public bool SshMacFallback { get; set; }
        /// <summary>Yatak ID: cihazdaki JsonSettings.json'dan YatakId okunup Excel'dekiyle karşılaştırılır.</summary>
        public bool CheckBedId { get; set; }

        public int Concurrency { get; set; } = 16;
        public int PingTimeoutMs { get; set; } = 1000;
        public int TcpTimeoutMs { get; set; } = 1000;
        public int SshTimeoutMs { get; set; } = 2500;
        public int MonitorIntervalMin { get; set; } = 5;
        /// <summary>İzleme modunda değişiklik olunca tarayıcı bildirimi (WPF "Değişince bildir").</summary>
        public bool NotifyOnChange { get; set; } = true;
    }
}
