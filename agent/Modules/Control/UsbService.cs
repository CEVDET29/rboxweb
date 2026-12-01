using System.Text.RegularExpressions;
using RboxAgent.Modules.Update;
using RboxAgent.Modules.Update.Services;

namespace RboxAgent.Modules.Control
{
    public sealed class CtlUsbRequest
    {
        public string Ip { get; set; } = "";
        /// <summary>"unbind" | "bind" | "reset" (yalnızca /api/control/usb/action).</summary>
        public string Action { get; set; } = "";
        /// <summary>Aygıt adı: "1-1.2" ya da kök hub "usb1".</summary>
        public string Name { get; set; } = "";
    }

    /// <summary>
    /// Cihaz Kontrol "USB aygıtları" penceresinin ajan tarafı (WPF UsbWindow). Liste ham satırlarıyla döner, sayfa çözer
    /// (WPF Parse ile aynı kural, control.js usbClassify / usbTitle). İşlemler /sys/bus/usb/drivers/usb'ye yazar (sudo).
    /// Diğer işlemlerden bağımsızdır (TryBegin kilidine girmez); değişiklikler kalıcı değildir (yeniden başlatınca hepsi bağlı açılır).
    /// </summary>
    internal static class UsbService
    {
        /// <summary>WPF UsbWindow.ListCommand ile aynı (sudo gerektirmez). DEV= / HUB= satırları.</summary>
        private const string ListCommand =
            "PATH=$PATH:/sbin:/usr/sbin; " +
            "for d in /sys/bus/usb/devices/*; do n=${d##*/}; case $n in *:*) continue;; esac; " +
            "[ -f \"$d/idVendor\" ] || continue; " +
            "drv=; [ -e \"$d/driver\" ] && drv=$(basename \"$(readlink -f \"$d/driver\")\"); " +
            "if [ \"$(cat \"$d/bDeviceClass\" 2>/dev/null)\" = 09 ]; then " +
            "oc=; for p in \"$d\"/*:*/*-port*; do [ -f \"$p/over_current_count\" ] || continue; " +
            "c=$(cat \"$p/over_current_count\" 2>/dev/null); [ \"${c:-0}\" -gt 0 ] 2>/dev/null && oc=\"$oc${p##*-port}:$c \"; done; " +
            "echo \"HUB=$n|$(cat \"$d/idVendor\"):$(cat \"$d/idProduct\")|$(cat \"$d/manufacturer\" 2>/dev/null)|$(cat \"$d/product\" 2>/dev/null)|$drv|$(cat \"$d/maxchild\" 2>/dev/null)|$oc|$(cat \"$d/removable\" 2>/dev/null)\"; " +
            "continue; fi; " +
            "nets=; for nd in \"$d\"/*/net/*; do [ -e \"$nd\" ] || continue; i=${nd##*/}; " +
            "nets=\"$nets$i=$(ip -o -4 addr show dev \"$i\" 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1) \"; done; " +
            "echo \"DEV=$n|$(cat \"$d/idVendor\"):$(cat \"$d/idProduct\")|$(cat \"$d/manufacturer\" 2>/dev/null)|$(cat \"$d/product\" 2>/dev/null)|$drv|$nets|$(cat \"$d/removable\" 2>/dev/null)" +
            "|$(cat \"$d/$n:1.0/bInterfaceClass\" 2>/dev/null)|$([ -e \"$d/$n:1.0/driver\" ] && basename \"$(readlink -f \"$d/$n:1.0/driver\")\")\"; " +
            "done";

        /// <summary>Yalnızca "1-1.1.2" biçimindeki aygıt adları ve "usb1" biçimindeki kök hub adları komuta girer (WPF ValidName).</summary>
        private static readonly Regex ValidName = new(@"^(\d+-\d+(\.\d+)*|usb\d+)$", RegexOptions.CultureInvariant);

        public static bool IsValid(CtlUsbRequest r, bool action) =>
            ControlService.IsValidIp(r.Ip) && (!action || (ValidName.IsMatch(r.Name) && r.Action is "unbind" or "bind" or "reset"));

        public static async Task<object> ListAsync(CtlUsbRequest r)
        {
            var (ok, stdout, error) = await RunAsync(r.Ip, ListCommand, false, 15);
            return !ok && stdout.Length == 0 ? new { ok = false, stdout = "", error = FirstLine(error) } : new { ok = true, stdout, error = "" };
        }

        /// <summary>
        /// WPF UsbWindow.Action_Click komutları. Unbind ayrıca cihazda da korunur: hub'lar ve SSH bağlantısının geçtiği aygıt
        /// (ağ arayüzünde bu IP var) unbind edilmez — sayfa düğmeyi zaten kapatır, bu ikinci kilit.
        /// </summary>
        public static async Task<object> ActionAsync(CtlUsbRequest r)
        {
            string n = r.Name, ip = r.Ip;
            const string drv = "/sys/bus/usb/drivers/usb";
            string resetScript = $"echo {n} > {drv}/unbind; sleep 5; echo {n} > {drv}/bind";
            string guard =
                $"[ \"$(cat /sys/bus/usb/devices/{n}/bDeviceClass 2>/dev/null)\" = 09 ] && {{ echo 'Hub unbind edilmez (Sıfırla kullanın)' >&2; exit 3; }}; " +
                $"for nd in /sys/bus/usb/devices/{n}/*/net/*; do [ -e \"$nd\" ] || continue; " +
                $"ip -o -4 addr show dev \"${{nd##*/}}\" 2>/dev/null | grep -q ' {ip}/' && {{ echo 'SSH bağlantısı bu aygıttan geçiyor (Sıfırla kullanın)' >&2; exit 3; }}; done; ";
            (string cmd, int timeout) = r.Action switch
            {
                "unbind" => ("PATH=$PATH:/sbin:/usr/sbin; " + guard + $"echo {n} > {drv}/unbind; sleep 1; [ ! -e /sys/bus/usb/devices/{n}/driver ]", 20),
                "bind" => ($"echo {n} > {drv}/bind; sleep 2; [ -e /sys/bus/usb/devices/{n}/driver ]", 20),
                _ => ("command -v systemd-run >/dev/null 2>&1 " +
                      $"&& systemd-run --quiet sh -c '{resetScript}' " +
                      $"|| nohup sh -c '{resetScript}' >/dev/null 2>&1 &", 20),
            };
            var (ok, _, error) = await RunAsync(ip, cmd, true, timeout);
            return new { ok, error = ok ? "" : FirstLine(error) };
        }

        /// <summary>Tek komut için SSH oturumu (WPF ControlViewModel.RunSshAsync).</summary>
        private static async Task<(bool ok, string stdout, string error)> RunAsync(string ip, string command, bool sudo, int timeoutSeconds)
        {
            var (user, pass) = UpdateService.Credentials()!.Value;
            var updater = new SshUpdater(ip, user, pass, UpdateService.WorkFolder, (_, _) => Task.CompletedTask);
            try
            {
                if (!await ControlService.IsPortOpenAsync(ip, 22, 2000)) return (false, "", "Ulaşılamıyor (SSH portu kapalı)");
                using var client = await Task.Run(() => updater.Connect(5));
                if (!client.IsConnected) return (false, "", "SSH bağlanamadı");
                if (sudo)
                {
                    var (ok, stdout, err) = await updater.ExecuteSudoGetOutputAsync(client, command, ip, CancellationToken.None, timeoutSeconds);
                    return (ok, stdout ?? "", updater.Redact(err));
                }
                return await Task.Run(() =>
                {
                    using var cmd = client.CreateCommand(command);
                    cmd.CommandTimeout = TimeSpan.FromSeconds(timeoutSeconds);
                    string output = cmd.Execute();
                    return (cmd.ExitStatus == 0, output, cmd.Error ?? "");
                });
            }
            catch (Exception ex) { return (false, "", updater.Redact(ex.Message)); }
            finally { updater.CleanupTempFolder(); }
        }

        private static string FirstLine(string? s) =>
            (s ?? "").Replace("\r", "").Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.Length > 0) ?? "";
    }
}
