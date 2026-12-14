using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using RboxAgent.Modules.Ping;
using RboxAgent.Modules.Control;
using RboxAgent.Modules.Files;
using RboxAgent.Modules.Hl7;
using RboxAgent.Modules.Port;
using RboxAgent.Modules.Tcp;
using RboxAgent.Modules.Update;
using RboxAgent.Modules.Ybdb;

namespace RboxAgent
{
    /// <summary>
    /// Yalnızca 127.0.0.1'i dinleyen küçük HTTP sunucusu. Güvenlik katmanları:
    ///  1) Yalnızca loopback adresine bağlanır.
    ///  2) Host başlığı doğrulanır (DNS rebinding).
    ///  3) Origin izin listesinde değilse tarayıcı isteği reddedilir (CORS).
    ///  4) /api/hello dışındaki her uç nokta, konsolda gösterilen açılışa özel kodu (X-Rbox-Token) ister.
    ///  5) Yanlış kod denemeleri sınırlanır.
    /// </summary>
    internal sealed class AgentServer
    {
        // Enum'lar metin olarak ("Enable", "None"...) gider / gelir
        private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
        {
            Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() },
        };

        private readonly AgentOptions _o;
        private HttpListener? _listener;
        private int _failures;
        private DateTime _lockedUntil = DateTime.MinValue;

        public AgentServer(AgentOptions o) => _o = o;

        public int Port { get; private set; }

        public void Start()
        {
            for (int p = _o.Port; p < _o.Port + 10; p++)
            {
                var l = new HttpListener();
                l.Prefixes.Add($"http://127.0.0.1:{p}/");
                l.Prefixes.Add($"http://localhost:{p}/");
                try
                {
                    l.Start();
                    _listener = l;
                    Port = p;
                    return;
                }
                catch (HttpListenerException)
                {
                    l.Close(); // port dolu: sıradakini dene
                }
            }
            throw new InvalidOperationException($"{_o.Port}-{_o.Port + 9} arası portların hepsi dolu.");
        }

        public async Task RunAsync()
        {
            while (_listener is { IsListening: true })
            {
                HttpListenerContext ctx;
                try { ctx = await _listener.GetContextAsync(); }
                catch { break; }
                _ = Task.Run(() => HandleAsync(ctx));
            }
        }

        // ── İstek işleme ─────────────────────────────────────────────────────

        private async Task HandleAsync(HttpListenerContext ctx)
        {
            var req = ctx.Request;
            var res = ctx.Response;
            try
            {
                if (!HostOk(req)) { await Text(res, 400, "Bad host"); return; }

                string? origin = req.Headers["Origin"];
                if (origin != null)
                {
                    if (!OriginOk(origin)) { await Text(res, 403, "Origin izinli değil"); return; }
                    res.Headers["Access-Control-Allow-Origin"] = origin;
                    res.Headers["Vary"] = "Origin";
                    res.Headers["Access-Control-Allow-Headers"] = "Content-Type, X-Rbox-Token, X-File-Name";
                    res.Headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS";
                    res.Headers["Access-Control-Expose-Headers"] = "X-File-Name";
                    res.Headers["Access-Control-Allow-Private-Network"] = "true";
                    res.Headers["Access-Control-Max-Age"] = "600";
                }
                if (req.HttpMethod == "OPTIONS") { res.StatusCode = 204; res.Close(); return; }

                string path = req.Url!.AbsolutePath;
                if (!path.StartsWith("/api/", StringComparison.Ordinal))
                {
                    await StaticAsync(res, path);
                    return;
                }

                res.Headers["Cache-Control"] = "no-store";

                if (path == "/api/hello")
                {
                    await Reply(res, new
                    {
                        app = "RboxAgent",
                        version = Assembly.GetExecutingAssembly().GetName().Version?.ToString(3),
                        machine = Environment.MachineName,
                        port = Port,
                        dotnet = Environment.Version.ToString(),
                        authorized = TokenOk(req, countFailure: false),
                    });
                    return;
                }

                if (!TokenOk(req, countFailure: true))
                {
                    await Reply(res, new { error = _lockedUntil > DateTime.UtcNow ? "Çok fazla hatalı deneme. Biraz bekleyin." : "Kod hatalı." }, 401);
                    return;
                }

                await RouteAsync(req, res, path);
            }
            catch (Exception ex)
            {
                try { await Reply(res, new { error = ex.Message }, 500); } catch { }
            }
        }

        private async Task RouteAsync(HttpListenerRequest req, HttpListenerResponse res, string path)
        {
            string m = req.HttpMethod;
            var ping = DataStore.Settings.Ping;

            switch (m, path)
            {
                case ("GET", "/api/auth"):
                    await Reply(res, new { ok = true });
                    return;

                // ── Excel ────────────────────────────────────────────────────
                case ("POST", "/api/excel"):
                {
                    string name = Uri.UnescapeDataString(req.Headers["X-File-Name"] ?? "liste.xlsx");
                    string ext = Path.GetExtension(name).ToLowerInvariant();
                    if (ext is not (".xlsx" or ".xls")) ext = ".xlsx";
                    string tmp = Path.Combine(Path.GetTempPath(), $"rboxagent_{Guid.NewGuid():N}{ext}");
                    try
                    {
                        await using (var f = File.Create(tmp)) await req.InputStream.CopyToAsync(f);
                        var rows = ExcelReader.LoadDevices(tmp);
                        await Reply(res, new { fileName = Path.GetFileName(name), rows = rows.Select(PingService.ToRowDto) });
                    }
                    catch (Exception ex)
                    {
                        await Reply(res, new { error = ex.Message }, 422);
                    }
                    finally { try { File.Delete(tmp); } catch { } }
                    return;
                }

                // ── Ping ayarları ────────────────────────────────────────────
                case ("GET", "/api/settings/ping"):
                    OuiLookup.Preload();
                    await Reply(res, new
                    {
                        ping.CheckSsh, ping.CheckSshBanner, ping.CheckMac, ping.CheckVendor, ping.SshMacFallback, ping.CheckBedId,
                        ping.Concurrency, ping.PingTimeoutMs, ping.TcpTimeoutMs, ping.SshTimeoutMs, ping.MonitorIntervalMin,
                        ping.NotifyOnChange,
                        oui = OuiLookup.SourceDescription,
                    });
                    return;

                case ("PUT", "/api/settings/ping"):
                {
                    var b = await Body<PingSettingsIn>(req);
                    if (b.CheckSsh is bool a1) ping.CheckSsh = a1;
                    if (b.CheckSshBanner is bool a5) ping.CheckSshBanner = a5;
                    if (b.CheckMac is bool a2) ping.CheckMac = a2;
                    if (b.CheckVendor is bool a3) ping.CheckVendor = a3;
                    if (b.SshMacFallback is bool a4) ping.SshMacFallback = a4;
                    if (b.CheckBedId is bool a6) ping.CheckBedId = a6;
                    if (b.MonitorIntervalMin is int mi) ping.MonitorIntervalMin = Math.Clamp(mi, 1, 120);
                    if (b.NotifyOnChange is bool nc) ping.NotifyOnChange = nc;
                    DataStore.Save();
                    await Reply(res, new { ok = true });
                    return;
                }

                // ── Ortak SSH kullanıcı / parola (tüm modüller) ───────────────
                case ("GET", "/api/settings/ssh"):
                    await Reply(res, new { user = DataStore.Settings.Ssh.User, hasPass = !string.IsNullOrEmpty(DataStore.Settings.Ssh.PassProtected) });
                    return;

                case ("PUT", "/api/settings/ssh"):
                {
                    var b = await Body<SshSettingsIn>(req);
                    var ssh = DataStore.Settings.Ssh;
                    if (b.User != null) ssh.User = string.IsNullOrWhiteSpace(b.User) ? "pi" : b.User.Trim();
                    if (b.Pass != null) ssh.PassProtected = DataStore.Protect(b.Pass);   // "" → parola silinir
                    DataStore.Save();
                    await Reply(res, new { ok = true });
                    return;
                }

                // ── Port Kontrol (salt okunur) ────────────────────────────────
                case ("POST", "/api/port/inspect"):
                {
                    var b = await Body<PortQueryIn>(req);
                    using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(45));
                    await Reply(res, await PortInspector.InspectAsync(b.Query, b.Host, cts.Token));
                    return;
                }

                // ── Güvenlik duvarı port izni ─────────────────────────────────
                case ("POST", "/api/firewall/status"):
                {
                    var b = await Body<FwPortsIn>(req);
                    await Reply(res, await Task.Run(() => FirewallManager.ReadStatus(b.Ports ?? new List<int>())));
                    return;
                }
                case ("POST", "/api/firewall/allow"):
                case ("POST", "/api/firewall/remove"):
                {
                    var b = await Body<FwPortsIn>(req);
                    var ports = b.Ports ?? new List<int>();
                    await Reply(res, path.EndsWith("/allow") ? await FirewallManager.AllowAsync(ports, b.Description) : await FirewallManager.RemoveAsync(ports));
                    return;
                }

                // ── YBDB (SQL Server, salt okunur) ────────────────────────────
                case ("GET", "/api/ybdb/settings"):
                {
                    var y = DataStore.Settings.Ybdb;
                    await Reply(res, new
                    {
                        server = y.Server ?? YbdbService.PreferredIPv4() ?? "",
                        user = y.User,
                        remember = y.RememberPassword,
                        hasPass = !string.IsNullOrEmpty(y.PassProtected),
                        connected = YbdbService.Connected,
                        connectedServer = YbdbService.ConnectedServer,
                    });
                    return;
                }

                case ("POST", "/api/ybdb/connect"):
                {
                    var b = await Body<ConnectRequest>(req);
                    var (ok, message) = await YbdbService.ConnectAsync(b);
                    await Reply(res, ok ? new { ok = true, server = message } : new { ok = false, error = message }, ok ? 200 : 422);
                    return;
                }

                case ("GET", "/api/ybdb/data"):
                {
                    if (!YbdbService.Connected) { await Reply(res, new { error = "Bağlı değil." }, 409); return; }
                    try { await Reply(res, await YbdbService.LoadAsync()); }
                    catch (Exception ex) { await Reply(res, new { error = YbdbRepository.FriendlyError(ex) }, 422); }
                    return;
                }

                // ── YBDB Cihaz tablosu (ekle / güncelle / sil) ────────────────
                case ("GET", "/api/ybdb/cihaz"):
                {
                    if (YbdbService.Cihazlar is not { } repo) { await Reply(res, new { error = "Bağlı değil." }, 409); return; }
                    try { await Reply(res, new { cihazlar = await repo.ListAsync(), zaman = DateTime.Now.ToString("dd.MM.yyyy HH:mm:ss") }); }
                    catch (Exception ex) { await Reply(res, new { error = YbdbRepository.FriendlyError(ex) }, 422); }
                    return;
                }

                case ("POST", "/api/ybdb/cihaz"):
                {
                    if (YbdbService.Cihazlar is not { } repo) { await Reply(res, new { error = "Bağlı değil." }, 409); return; }
                    var b = await Body<CihazSaveIn>(req);
                    if (b.Changed == null) { await Reply(res, new { error = "Eksik veri." }, 400); return; }
                    try
                    {
                        // original yoksa yeni kayıt; varsa okunduğu haliyle karşılaştırılarak güncellenir
                        int id = b.Original == null ? await repo.InsertAsync(b.Changed) : b.Original.Id;
                        if (b.Original != null) await repo.UpdateAsync(b.Original, b.Changed);
                        await Reply(res, new { ok = true, id });
                    }
                    catch (Exception ex) { await Reply(res, new { error = CihazRepository.FriendlyWriteError(ex) }, 422); }
                    return;
                }

                case ("POST", "/api/ybdb/cihaz/delete"):
                {
                    if (YbdbService.Cihazlar is not { } repo) { await Reply(res, new { error = "Bağlı değil." }, 409); return; }
                    var b = await Body<CihazSaveIn>(req);
                    if (b.Original == null) { await Reply(res, new { error = "Eksik veri." }, 400); return; }
                    try { await repo.DeleteAsync(b.Original); await Reply(res, new { ok = true }); }
                    catch (Exception ex) { await Reply(res, new { error = CihazRepository.FriendlyWriteError(ex) }, 422); }
                    return;
                }

                case ("POST", "/api/ybdb/cihaz/bulk"):
                {
                    if (YbdbService.Cihazlar is not { } repo) { await Reply(res, new { error = "Bağlı değil." }, 409); return; }
                    var b = await Body<CihazBulkIn>(req);
                    if (b.Rows == null || b.Rows.Count == 0) { await Reply(res, new { error = "Eklenecek kayıt yok." }, 400); return; }
                    try { var ids = await repo.InsertManyAsync(b.Rows); await Reply(res, new { ok = true, ids }); }
                    catch (Exception ex) { await Reply(res, new { error = CihazRepository.FriendlyWriteError(ex) }, 422); }
                    return;
                }

                // ── Cihaz Güncelleme ──────────────────────────────────────────
                case ("GET", "/api/update/info"):
                    await Reply(res, UpdateService.Info());
                    return;

                case ("GET", "/api/update/settings"):
                {
                    var u = DataStore.Settings.Update;
                    await Reply(res, u);
                    return;
                }

                case ("PUT", "/api/update/settings"):
                {
                    var b = await Body<UpdateSettings>(req);
                    var u = DataStore.Settings.Update;
                    u.Parallel = Math.Clamp(b.Parallel, 1, 100);
                    u.TtyText = b.TtyText ?? u.TtyText;
                    u.Wlan0Mask = b.Wlan0Mask ?? u.Wlan0Mask; u.Wlan0Gateway = b.Wlan0Gateway ?? u.Wlan0Gateway;
                    u.Eth0Mask = b.Eth0Mask ?? u.Eth0Mask; u.Eth0Gateway = b.Eth0Gateway ?? u.Eth0Gateway;
                    u.SequentialIpFill = b.SequentialIpFill;
                    u.SendRemoteDir = string.IsNullOrWhiteSpace(b.SendRemoteDir) ? u.SendRemoteDir : b.SendRemoteDir.Trim();
                    u.SendChmodSh = b.SendChmodSh; u.SendFixLineEndings = b.SendFixLineEndings;
                    u.SingleTargetIp = b.SingleTargetIp ?? u.SingleTargetIp; u.SingleServerIp = b.SingleServerIp ?? u.SingleServerIp;
                    u.SingleEth0Ip = b.SingleEth0Ip ?? u.SingleEth0Ip; u.SingleEth0Mask = b.SingleEth0Mask ?? u.SingleEth0Mask;
                    u.SingleWlan0Ip = b.SingleWlan0Ip ?? u.SingleWlan0Ip; u.SingleWlan0Mask = b.SingleWlan0Mask ?? u.SingleWlan0Mask;
                    DataStore.Save();
                    await Reply(res, new { ok = true });
                    return;
                }

                case ("POST", "/api/update/run"):
                case ("POST", "/api/update/version"):
                {
                    bool isRun = path.EndsWith("/run");
                    if (UpdateService.Credentials() == null) { await Reply(res, new { error = "SSH kullanıcı adı ve şifre girin (üst banttaki SSH düğmesi)." }, 422); return; }
                    if (!UpdateService.TryBegin()) { await Reply(res, new { error = "Başka bir güncelleme / versiyon kontrolü sürüyor." }, 409); return; }

                    UpdateRunRequest? runReq = null; VersionRequest? verReq = null;
                    try
                    {
                        if (isRun) runReq = await Body<UpdateRunRequest>(req); else verReq = await Body<VersionRequest>(req);
                    }
                    catch { UpdateService.End(); await Reply(res, new { error = "Geçersiz istek." }, 400); return; }

                    res.StatusCode = 200;
                    res.ContentType = "application/x-ndjson; charset=utf-8";
                    res.SendChunked = true;
                    var sink = new NdjsonSink(res.OutputStream, Json);
                    string runId = Guid.NewGuid().ToString("N");
                    try
                    {
                        if (isRun) await UpdateService.RunUpdateAsync(runId, runReq!, sink);
                        else await UpdateService.RunVersionAsync(runId, verReq!, sink);
                    }
                    finally
                    {
                        UpdateService.End();
                        await sink.CompleteAsync();
                        try { res.Close(); } catch { }
                    }
                    return;
                }

                // ── Dosya gönder: önce dosyalar tek tek ajana yüklenir, sonra işaretli cihazlara kopyalanır ──
                case ("POST", "/api/update/send/stage"):
                {
                    var (ok, error) = await SendService.StageFileAsync(req.QueryString["id"],
                        Uri.UnescapeDataString(req.Headers["X-File-Name"] ?? ""), req.InputStream);
                    await Reply(res, ok ? new { ok = true, error = "" } : new { ok = false, error = error ?? "" }, ok ? 200 : 422);
                    return;
                }

                case ("POST", "/api/update/send/discard"):
                    SendService.Discard(req.QueryString["id"]);
                    await Reply(res, new { ok = true });
                    return;

                case ("POST", "/api/update/send/run"):
                {
                    SendRunRequest b;
                    try { b = await Body<SendRunRequest>(req); }
                    catch { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (SendService.Validate(b) is { } err) { await Reply(res, new { error = err }, 422); return; }
                    if (!UpdateService.TryBegin()) { await Reply(res, new { error = "Başka bir güncelleme / versiyon kontrolü sürüyor." }, 409); return; }

                    res.StatusCode = 200;
                    res.ContentType = "application/x-ndjson; charset=utf-8";
                    res.SendChunked = true;
                    var sink = new NdjsonSink(res.OutputStream, Json);
                    try { await SendService.RunAsync(Guid.NewGuid().ToString("N"), b, sink); }
                    finally
                    {
                        UpdateService.End();
                        await sink.CompleteAsync();
                        try { res.Close(); } catch { }
                    }
                    return;
                }

                case ("POST", "/api/update/cancel"):
                    await Reply(res, new { ok = UpdateService.Cancel(req.QueryString["id"] ?? "") });
                    return;

                case ("POST", "/api/update/tty"):
                {
                    var b = await Body<TtyRequest>(req);
                    if (UpdateService.Credentials() == null) { await Reply(res, new { ok = false, message = "SSH kullanıcı adı ve şifre girin (üst banttaki SSH düğmesi)." }); return; }
                    if (string.IsNullOrWhiteSpace(b.Ip)) { await Reply(res, new { ok = false, message = "Listeden bir cihaz seçin." }); return; }
                    if (string.IsNullOrWhiteSpace(b.Text)) { await Reply(res, new { ok = false, message = "Gönderilecek metin boş." }); return; }
                    var (ok, message) = await UpdateService.SendTtyAsync(b.Ip.Trim(), b.Text);
                    await Reply(res, new { ok, message });
                    return;
                }

                case ("POST", "/api/update/single"):
                {
                    var b = await Body<SingleRequest>(req);
                    string? err = UpdateService.ValidateSingle(b);
                    if (err == null && UpdateService.Credentials() == null) err = "Kullanıcı adı ve şifre girin (üst banttaki SSH düğmesi).";
                    if (err != null) { await Reply(res, new { error = err }, 422); return; }

                    res.StatusCode = 200;
                    res.ContentType = "application/x-ndjson; charset=utf-8";
                    res.SendChunked = true;
                    var sink = new NdjsonSink(res.OutputStream, Json);
                    try { await UpdateService.RunSingleAsync(b, sink); }
                    finally { await sink.CompleteAsync(); try { res.Close(); } catch { } }
                    return;
                }

                case ("POST", "/api/update/open"):
                {
                    var b = await Body<OpenRequest>(req);
                    var (ok, message) = UpdateService.OpenOnServer(b.Kind ?? "", b.Name);
                    // Hata metni "error" anahtarında gider: arayüz bunu kullanıcıya olduğu gibi gösterir
                    await Reply(res, ok ? new { ok = true, error = "" } : new { ok = false, error = message }, ok ? 200 : 422);
                    return;
                }

                case ("PUT", "/api/update/workfolder"):
                {
                    var b = await Body<WorkFolderRequest>(req);
                    var (ok, message) = UpdateService.SetWorkFolder(b.Path);
                    await Reply(res, ok ? new { ok = true, error = "" } : new { ok = false, error = message }, ok ? 200 : 422);
                    return;
                }

                // ── Cihaz Kontrol ─────────────────────────────────────────────
                // Hasta sekmesi: YBDB modülünün bağlantısıyla salt okunur (WPF PatientRepository ile aynı dosya)
                case ("GET", "/api/control/patients"):
                {
                    if (YbdbService.ConnectionString is not { } cs) { await Reply(res, new { error = "YBDB'ye bağlı değil." }, 409); return; }
                    try { await Reply(res, await new PatientRepository(cs).ReadAsync()); }
                    catch (Exception ex) { await Reply(res, new { error = YbdbRepository.FriendlyError(ex) }, 422); }
                    return;
                }

                // TCP "Hasta listesi": yataklar, yatan hasta ve bölüm / oda (WPF HbListViewModel ile aynı sorgu, salt okunur)
                case ("GET", "/api/tcp/hblist/beds"):
                {
                    if (YbdbService.ConnectionString is not { } cs) { await Reply(res, new { error = "YBDB'ye bağlı değil." }, 409); return; }
                    try { await Reply(res, await HbListRepository.ReadAsync(cs)); }
                    catch (Exception ex) { await Reply(res, new { error = YbdbRepository.FriendlyError(ex) }, 422); }
                    return;
                }

                case ("POST", "/api/control/patients/older"):
                {
                    if (YbdbService.ConnectionString is not { } cs) { await Reply(res, new { error = "YBDB'ye bağlı değil." }, 409); return; }
                    CtlOlderRequest? o;
                    try { o = await Body<CtlOlderRequest>(req); }
                    catch { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (o == null || o.Table is not ("HBSinyal" or "SolunumSinyal") || o.HastaId <= 0)
                    { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    try { await Reply(res, new { rows = await new PatientRepository(cs).ReadOlderAsync(o.Table, o.HastaId) }); }
                    catch (Exception ex) { await Reply(res, new { error = YbdbRepository.FriendlyError(ex) }, 422); }
                    return;
                }

                // TTY ekranı: okuma / tuş gönderme / kapatma (cihaz başına açık tutulan SSH; 30 sn boşta kalınca kapanır)
                // USB aygıtları penceresi (WPF UsbWindow): liste sudo'suz, unbind / bind / sıfırla sudo ile. Kilit dışı.
                case ("POST", "/api/control/usb/list"):
                case ("POST", "/api/control/usb/action"):
                {
                    bool isAction = path.EndsWith("/action");
                    CtlUsbRequest? u;
                    try { u = await Body<CtlUsbRequest>(req); }
                    catch { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (u == null || !UsbService.IsValid(u, isAction)) { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (UpdateService.Credentials() == null) { await Reply(res, new { error = "SSH kullanıcı adı ve şifre girin (üst banttaki SSH düğmesi)." }, 422); return; }
                    await Reply(res, isAction ? await UsbService.ActionAsync(u) : await UsbService.ListAsync(u));
                    return;
                }

                case ("POST", "/api/control/tty/read"):
                case ("POST", "/api/control/tty/send"):
                case ("POST", "/api/control/tty/close"):
                case ("POST", "/api/control/tty/live"):
                case ("POST", "/api/control/tty/watch"):
                {
                    CtlTtyRequest? t;
                    try { t = await Body<CtlTtyRequest>(req); }
                    catch { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (t == null || !ControlService.IsValidIp(t.Ip) || t.Tty > 12 || t.Tty < (path.EndsWith("/watch") ? 0 : 1))
                    { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (path.EndsWith("/close")) { ControlService.TtyClose(t.Ip); await Reply(res, new { ok = true }); return; }
                    if (UpdateService.Credentials() == null) { await Reply(res, new { error = "SSH kullanıcı adı ve şifre girin (üst banttaki SSH düğmesi)." }, 422); return; }
                    if (path.EndsWith("/watch")) { ControlService.TtyWatch(t.Ip, t.Tty); await Reply(res, new { ok = true }); return; }
                    if (path.EndsWith("/live"))
                    {
                        res.StatusCode = 200;
                        res.ContentType = "application/x-ndjson; charset=utf-8";
                        res.SendChunked = true;
                        var sink = new NdjsonSink(res.OutputStream, Json);
                        try { await ControlService.TtyLiveAsync(t, sink); }
                        finally { await sink.CompleteAsync(); try { res.Close(); } catch { } }
                        return;
                    }
                    using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(25));
                    try
                    {
                        if (path.EndsWith("/read")) await Reply(res, await ControlService.TtyReadAsync(t, cts.Token));
                        else { await ControlService.TtySendAsync(t, cts.Token); await Reply(res, new { ok = true }); }
                    }
                    catch (Exception ex) when (ex is InvalidOperationException or ArgumentException or FormatException)
                    { await Reply(res, new { error = ex.Message }, 422); }
                    catch (OperationCanceledException) { await Reply(res, new { error = "Zaman aşımı." }, 504); }
                    return;
                }

                // TTY dosya paneli (SFTP; yetki yetmezse sudo). Cihaz başına tek bağlantı, 2 dk boşta kalınca kapanır.
                case ("POST", "/api/control/files/list"):
                case ("POST", "/api/control/files/stat"):
                case ("POST", "/api/control/files/mkdir"):
                case ("POST", "/api/control/files/rename"):
                case ("POST", "/api/control/files/delete"):
                case ("POST", "/api/control/files/exists"):
                case ("POST", "/api/control/files/upload-work"):
                case ("POST", "/api/control/files/close"):
                {
                    RfRequest? f;
                    try { f = await Body<RfRequest>(req); }
                    catch { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (f == null || !ControlService.IsValidIp(f.Ip)) { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (path.EndsWith("/close")) { RemoteFilesService.Close(f.Ip); await Reply(res, new { ok = true }); return; }
                    if (UpdateService.Credentials() == null) { await Reply(res, new { error = "SSH kullanıcı adı ve şifre girin (üst banttaki SSH düğmesi)." }, 422); return; }
                    using var cts = new CancellationTokenSource(TimeSpan.FromMinutes(path.EndsWith("/upload-work") ? 10 : 1));
                    try
                    {
                        object result = path[(path.LastIndexOf('/') + 1)..] switch
                        {
                            "list" => await RemoteFilesService.ListAsync(f, cts.Token),
                            "stat" => await RemoteFilesService.StatAsync(f, cts.Token),
                            "exists" => await RemoteFilesService.ExistingAsync(f, cts.Token),
                            "mkdir" => await Done(RemoteFilesService.MkdirAsync(f, cts.Token)),
                            "rename" => await Done(RemoteFilesService.RenameAsync(f, cts.Token)),
                            "delete" => await Done(RemoteFilesService.DeleteAsync(f, cts.Token)),
                            _ => await Done(RemoteFilesService.UploadFromWorkAsync(f, cts.Token)),
                        };
                        await Reply(res, result);
                    }
                    catch (Exception ex) when (ex is InvalidOperationException or ArgumentException)
                    { await Reply(res, new { error = ex.Message }, 422); }
                    catch (OperationCanceledException) { await Reply(res, new { error = "Zaman aşımı." }, 504); }
                    return;
                }

                case ("POST", "/api/control/files/upload"):
                {
                    string ip = req.QueryString["ip"] ?? "";
                    if (!ControlService.IsValidIp(ip)) { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (UpdateService.Credentials() == null) { await Reply(res, new { error = "SSH kullanıcı adı ve şifre girin (üst banttaki SSH düğmesi)." }, 422); return; }
                    using var cts = new CancellationTokenSource(TimeSpan.FromMinutes(10));
                    try
                    {
                        await RemoteFilesService.UploadAsync(ip, req.QueryString["dir"], req.QueryString["name"], req.InputStream, cts.Token);
                        await Reply(res, new { ok = true });
                    }
                    catch (Exception ex) when (ex is InvalidOperationException or ArgumentException or IOException)
                    { await Reply(res, new { error = ex.Message }, 422); }
                    catch (OperationCanceledException) { await Reply(res, new { error = "Zaman aşımı." }, 504); }
                    return;
                }

                // İndirme: items = [{path, dir}] (JSON, adres satırında). Tek dosya olduğu gibi, diğerleri zip.
                case ("GET", "/api/control/files/download"):
                {
                    string ip = req.QueryString["ip"] ?? "";
                    List<RfItem>? items;
                    try { items = JsonSerializer.Deserialize<List<RfItem>>(req.QueryString["items"] ?? "[]", new JsonSerializerOptions { PropertyNameCaseInsensitive = true }); }
                    catch { items = null; }
                    if (!ControlService.IsValidIp(ip) || items == null) { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (UpdateService.Credentials() == null) { await Reply(res, new { error = "SSH kullanıcı adı ve şifre girin (üst banttaki SSH düğmesi)." }, 422); return; }
                    using var cts = new CancellationTokenSource(TimeSpan.FromMinutes(10));
                    (string file, string name, string temp) dl;
                    try { dl = await RemoteFilesService.DownloadAsync(ip, items, cts.Token); }
                    catch (Exception ex) when (ex is InvalidOperationException or ArgumentException or IOException)
                    { await Reply(res, new { error = ex.Message }, 422); return; }
                    catch (OperationCanceledException) { await Reply(res, new { error = "Zaman aşımı." }, 504); return; }
                    try
                    {
                        await using var fs = new FileStream(dl.file, FileMode.Open, FileAccess.Read, FileShare.Read);
                        res.StatusCode = 200;
                        res.ContentType = "application/octet-stream";
                        res.AddHeader("X-File-Name", Uri.EscapeDataString(dl.name));
                        res.ContentLength64 = fs.Length;
                        await fs.CopyToAsync(res.OutputStream);
                        res.Close();
                    }
                    finally { RemoteFilesService.TryDelete(dl.temp); }
                    return;
                }

                case ("POST", "/api/control/refresh"):
                case ("POST", "/api/control/exec"):
                {
                    bool isRefresh = path.EndsWith("/refresh");
                    if (UpdateService.Credentials() == null) { await Reply(res, new { error = "SSH kullanıcı adı ve şifre girin (üst banttaki SSH düğmesi)." }, 422); return; }

                    CtlRefreshRequest? rr = null; CtlExecRequest? er = null;
                    try { if (isRefresh) rr = await Body<CtlRefreshRequest>(req); else er = await Body<CtlExecRequest>(req); }
                    catch { await Reply(res, new { error = "Geçersiz istek." }, 400); return; }
                    if (er != null && !ControlService.IsKnownAction(er.Action)) { await Reply(res, new { error = "Bilinmeyen işlem." }, 400); return; }
                    if (!ControlService.TryBegin()) { await Reply(res, new { error = "Başka bir işlem sürüyor." }, 409); return; }

                    res.StatusCode = 200;
                    res.ContentType = "application/x-ndjson; charset=utf-8";
                    res.SendChunked = true;
                    var sink = new NdjsonSink(res.OutputStream, Json);
                    try
                    {
                        if (isRefresh) await ControlService.RefreshAsync(rr!, sink);
                        else await ControlService.ExecAsync(er!, sink);
                    }
                    finally { ControlService.End(); await sink.CompleteAsync(); try { res.Close(); } catch { } }
                    return;
                }

                // ── Dosyalar (updateFiles klasörü) ────────────────────────────
                case ("GET", "/api/files/list"):
                    await Reply(res, FilesService.List());
                    return;

                case ("GET", "/api/files/read"):
                {
                    var (ok, error, data) = FilesService.Read(req.QueryString["path"]);
                    await Reply(res, ok ? data! : new { error }, ok ? 200 : 422);
                    return;
                }

                case ("PUT", "/api/files/write"):
                {
                    var (ok, error) = FilesService.Write(await Body<WriteRequest>(req));
                    await Reply(res, ok ? new { ok = true, error = "" } : new { ok = false, error = error ?? "" }, ok ? 200 : 422);
                    return;
                }

                case ("POST", "/api/files/upload"):
                {
                    var (ok, status, error) = await FilesService.UploadAsync(req.QueryString["path"], req.InputStream, req.QueryString["overwrite"] == "1");
                    await Reply(res, ok ? new { ok = true, error = "" } : new { ok = false, error = error ?? "" }, status);
                    return;
                }

                case ("DELETE", "/api/files"):
                {
                    var (ok, error) = FilesService.Delete(req.QueryString["path"]);
                    await Reply(res, ok ? new { ok = true, error = "" } : new { ok = false, error = error ?? "" }, ok ? 200 : 422);
                    return;
                }

                case ("POST", "/api/files/rename"):
                {
                    var (ok, error) = FilesService.Rename(await Body<RenameRequest>(req));
                    await Reply(res, ok ? new { ok = true, error = "" } : new { ok = false, error = error ?? "" }, ok ? 200 : 422);
                    return;
                }

                case ("GET", "/api/files/download"):
                {
                    string? file = FilesService.ResolveExisting(req.QueryString["path"]);
                    if (file == null) { await Reply(res, new { error = "Dosya bulunamadı." }, 404); return; }
                    await using var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                    res.StatusCode = 200;
                    res.ContentType = "application/octet-stream";
                    res.ContentLength64 = fs.Length;
                    await fs.CopyToAsync(res.OutputStream);
                    res.Close();
                    return;
                }

                case ("GET", "/api/files/zip"):
                {
                    res.StatusCode = 200;
                    res.ContentType = "application/zip";
                    res.SendChunked = true;
                    await FilesService.WriteZipAsync(res.OutputStream);
                    res.Close();
                    return;
                }

                case ("POST", "/api/files/import"):
                {
                    var (ok, error, count) = await FilesService.ImportZipAsync(req.InputStream);
                    await Reply(res, ok ? new { ok = true, error = "", count } : new { ok = false, error = error ?? "", count }, ok ? 200 : 422);
                    return;
                }

                case ("POST", "/api/files/fetch"):
                {
                    var b = await Body<FetchRequest>(req);
                    var (ok, error, added, skipped) = await FilesService.FetchFromGitHubAsync(b?.Repo, b?.Overwrite == true);
                    await Reply(res, new { ok, error = error ?? "", added, skipped }, ok ? 200 : 422);
                    return;
                }

                // ── Ping çalıştırma (satır satır akan JSON) ──────────────────
                case ("POST", "/api/ping/run"):
                {
                    var body = await Body<RunRequest>(req);
                    string runId = Guid.NewGuid().ToString("N");
                    res.StatusCode = 200;
                    res.ContentType = "application/x-ndjson; charset=utf-8";
                    res.SendChunked = true;
                    var stream = res.OutputStream;

                    async Task Emit(object o)
                    {
                        byte[] line = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(o, Json) + "\n");
                        await stream.WriteAsync(line);
                        await stream.FlushAsync();
                    }

                    try
                    {
                        await Emit(new { type = "start", runId, total = body.Rows.Count });
                        await PingService.RunAsync(runId, body, Emit, CancellationToken.None);
                    }
                    finally { try { res.Close(); } catch { } }
                    return;
                }

                case ("POST", "/api/ping/cancel"):
                    await Reply(res, new { ok = PingService.Cancel(req.QueryString["id"] ?? "") });
                    return;

                case ("POST", "/api/ping/ssh"):
                {
                    var b = await Body<IpIn>(req);
                    bool ok = false;
                    try { ok = PingService.OpenSsh(b.Ip ?? "", DataStore.Settings.Ssh.User.Trim()); } catch { }
                    await Reply(res, new { ok }, ok ? 200 : 400);
                    return;
                }

                // ── Ping araçları: yatak ID yazma, JsonSettings, yedekler, geçmiş, toplu komut, YBDB karşılaştırma ──
                case ("POST", "/api/ping/bed/fix"):
                {
                    var b = await Body<BedFixIn>(req);
                    if (DeviceIp(b.Ip) is not { } ip || b.BedId <= 0) { await Reply(res, new { ok = false, error = "Geçersiz IP ya da yatak ID." }, 400); return; }
                    try
                    {
                        var (old, now) = await DeviceSsh.SetBedIdAsync(ip, b.BedId);
                        await Reply(res, new { ok = true, old, now });
                    }
                    catch (Exception ex) { await Reply(res, new { ok = false, error = ex.Message }, 422); }
                    return;
                }

                case ("POST", "/api/ping/file"):
                {
                    var b = await Body<IpPathIn>(req);
                    string file = string.IsNullOrWhiteSpace(b.Path) ? DeviceSsh.JsonSettingsPath : b.Path.Trim();
                    if (DeviceIp(b.Ip) is not { } ip || !DeviceSsh.IsAllowedPath(file)) { await Reply(res, new { ok = false, error = "Bu dosya okunamaz." }, 400); return; }
                    try { await Reply(res, new { ok = true, path = file, text = await DeviceSsh.ReadFileAsync(ip, file) }); }
                    catch (Exception ex) { await Reply(res, new { ok = false, error = ex.Message }, 422); }
                    return;
                }

                case ("POST", "/api/ping/backups"):
                {
                    var b = await Body<IpIn>(req);
                    if (DeviceIp(b.Ip) is not { } ip) { await Reply(res, new { ok = false, error = "Geçersiz IP." }, 400); return; }
                    try { await Reply(res, new { ok = true, items = await DeviceSsh.ListBackupsAsync(ip) }); }
                    catch (Exception ex) { await Reply(res, new { ok = false, error = ex.Message }, 422); }
                    return;
                }

                case ("POST", "/api/ping/backups/restore"):
                {
                    var b = await Body<IpPathIn>(req);
                    if (DeviceIp(b.Ip) is not { } ip || !DeviceSsh.IsAllowedPath(b.Path ?? "", backupOnly: true)) { await Reply(res, new { ok = false, error = "Geçersiz yedek yolu." }, 400); return; }
                    try { await DeviceSsh.RestoreBackupAsync(ip, b.Path!); await Reply(res, new { ok = true }); }
                    catch (Exception ex) { await Reply(res, new { ok = false, error = ex.Message }, 422); }
                    return;
                }

                case ("POST", "/api/ping/history"):
                {
                    var b = await Body<IpIn>(req);
                    var recs = DeviceHistory.Load(b.Ip ?? "");
                    await Reply(res, new
                    {
                        folder = DeviceHistory.Folder,
                        summary = DeviceHistory.Summarize(recs),
                        records = recs.Select(r => new { time = r.TimeText, r.PingOk, r.PingMs, r.BedId, r.Problem, r.Status }),
                    });
                    return;
                }

                case ("POST", "/api/ping/history/summary"):
                {
                    var b = await Body<IpsIn>(req);
                    var map = new Dictionary<string, HistorySummary>();
                    foreach (var ip in b.Ips.Distinct().Take(2000)) map[ip] = DeviceHistory.Summarize(DeviceHistory.Load(ip));
                    await Reply(res, map);
                    return;
                }

                case ("GET", "/api/ping/ybdb"):
                {
                    // Tutarlılık raporu: YBDB yatakları ve cihaz kayıtları (bağlı değilse connected=false)
                    if (YbdbService.ConnectionString is not { } cs) { await Reply(res, new { connected = false }); return; }
                    try
                    {
                        var repo = new YbdbRepository(cs);
                        var beds = await repo.GetYataklarAsync();
                        var devs = await repo.GetCihazlarAsync();
                        static string S(System.Data.DataRow r, string c) => Convert.ToString(r[c])?.Trim() ?? "";
                        await Reply(res, new
                        {
                            connected = true,
                            beds = beds.Rows.Cast<System.Data.DataRow>().Select(r => new { yatakId = S(r, "YatakId"), oda = S(r, "OdaAdi"), yatak = S(r, "YatakAdi") }),
                            devices = devs.Rows.Cast<System.Data.DataRow>().Select(r => new { yatakId = S(r, "YatakId"), adi = S(r, "Adi") }),
                        });
                    }
                    catch (Exception ex) { await Reply(res, new { connected = true, error = YbdbRepository.FriendlyError(ex) }); }
                    return;
                }

                case ("POST", "/api/ping/bulk"):
                {
                    // Toplu SSH komutu: cihaz başına bir sonuç satırı akar (en fazla 4 cihaz aynı anda)
                    var b = await Body<BulkIn>(req);
                    string command = (b.Command ?? "").Trim();
                    if (command.Length == 0 || b.Targets.Count == 0) { await Reply(res, new { error = "Komut ya da cihaz yok." }, 400); return; }
                    int timeout = Math.Clamp(b.TimeoutSeconds, 3, 600);
                    res.StatusCode = 200;
                    res.ContentType = "application/x-ndjson; charset=utf-8";
                    res.SendChunked = true;
                    var stream = res.OutputStream;
                    using var cts = new CancellationTokenSource();
                    var emitLock = new SemaphoreSlim(1, 1);

                    async Task Emit(object o)
                    {
                        await emitLock.WaitAsync();
                        try
                        {
                            byte[] line = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(o, Json) + "\n");
                            await stream.WriteAsync(line);
                            await stream.FlushAsync();
                        }
                        catch { cts.Cancel(); }          // sayfa kapandı / iptal edildi
                        finally { emitLock.Release(); }
                    }

                    try
                    {
                        using var gate = new SemaphoreSlim(4);
                        await Task.WhenAll(b.Targets.Select(async t =>
                        {
                            try
                            {
                                await gate.WaitAsync(cts.Token);
                                try
                                {
                                    await Emit(new { type = "running", id = t.Id });
                                    var r = DeviceIp(t.Ip) is { } ip
                                        ? await DeviceSsh.RunAsync(ip, command, b.Sudo, timeout, cts.Token)
                                        : new CommandResult(-1, "", "Geçersiz IP");
                                    await Emit(new { type = "item", id = t.Id, exitCode = r.ExitCode, output = r.Output, error = r.Error });
                                }
                                finally { gate.Release(); }
                            }
                            catch (OperationCanceledException) { }
                        }));
                        await Emit(new { type = "done" });
                    }
                    finally { try { res.Close(); } catch { } }
                    return;
                }

                // ── Sürekli ping ("ping ip -t" sekmeleri) ─────────────────────
                case ("POST", "/api/ping/live/start"):
                {
                    var b = await Body<IpIn>(req);
                    var (ok, error, id) = LivePingService.Start(b.Ip);
                    await Reply(res, ok ? new { ok, id } : new { ok, error }, ok ? 200 : 422);
                    return;
                }

                case ("POST", "/api/ping/live/stop"):
                case ("POST", "/api/ping/live/resume"):
                case ("POST", "/api/ping/live/remove"):
                {
                    var b = await Body<LiveIdIn>(req);
                    bool ok = path switch
                    {
                        "/api/ping/live/stop" => LivePingService.Stop(b.Id),
                        "/api/ping/live/resume" => LivePingService.Resume(b.Id),
                        _ => LivePingService.Remove(b.Id),
                    };
                    await Reply(res, new { ok });
                    return;
                }

                case ("POST", "/api/ping/live/poll"):
                {
                    var b = await Body<LivePollIn>(req);
                    await Reply(res, LivePingService.Poll(b.Cursors));
                    return;
                }

                // ── TCP (dinleyici / istemci; gelen veriyi gösterir, karşıya bir şey göndermez) ──
                case ("GET", "/api/tcp/addresses"):
                    await Reply(res, TcpService.Addresses());
                    return;

                case ("POST", "/api/tcp/start"):
                {
                    var b = await Body<TcpStartIn>(req);
                    var (ok, error, id) = TcpService.Start(b.Mode, b.Port, b.Bind, b.Hosts, b.Ack);
                    await Reply(res, ok ? new { ok, id } : new { ok, error }, ok ? 200 : 422);
                    return;
                }

                case ("POST", "/api/tcp/stop"):
                case ("POST", "/api/tcp/remove"):
                {
                    var b = await Body<LiveIdIn>(req);
                    bool ok = path == "/api/tcp/stop" ? TcpService.Stop(b.Id) : TcpService.Remove(b.Id);
                    await Reply(res, new { ok });
                    return;
                }

                case ("POST", "/api/tcp/hosts/add"):
                case ("POST", "/api/tcp/hosts/remove"):
                {
                    var b = await Body<TcpHostIn>(req);
                    await Reply(res, new { ok = TcpService.Host(b.Id, b.Host, path.EndsWith("/add")) });
                    return;
                }

                case ("POST", "/api/tcp/poll"):
                {
                    var b = await Body<TcpPollIn>(req);
                    await Reply(res, TcpService.Poll(b.Id, b.After, b.Hex ?? true, b.AckAfter));
                    return;
                }

                // HL7 onayı (ACK): açıkken ajan gelen her HL7 mesajına anında MLLP onayı yazar
                case ("POST", "/api/tcp/ack"):
                {
                    var b = await Body<TcpAckIn>(req);
                    await Reply(res, new { ok = TcpService.SetAck(b.Id, b.On) });
                    return;
                }

                // HL7 cihaz profilleri: bu bilgisayardaki kullanıcı profilleri (WPF ile ortak dosya); yerleşikler sayfada
                case ("GET", "/api/hl7/profiles"):
                    await Reply(res, Hl7ProfileFile.ReadUser());
                    return;
            }

            await Reply(res, new { error = "Bulunamadı" }, 404);
        }

        private sealed class IpIn { public string? Ip { get; set; } }
        private sealed class PortQueryIn { public string? Query { get; set; } public string? Host { get; set; } }
        private sealed class FwPortsIn { public List<int>? Ports { get; set; } public string? Description { get; set; } }
        private sealed class LiveIdIn { public int Id { get; set; } }
        private sealed class TcpStartIn { public string? Mode { get; set; } public int Port { get; set; } public string? Bind { get; set; } public List<string>? Hosts { get; set; } public bool Ack { get; set; } }
        private sealed class TcpHostIn { public int Id { get; set; } public string? Host { get; set; } }
        private sealed class TcpPollIn { public int Id { get; set; } public long After { get; set; } public bool? Hex { get; set; } public long AckAfter { get; set; } }
        private sealed class TcpAckIn { public int Id { get; set; } public bool On { get; set; } }
        private sealed class CihazSaveIn { public CihazKaydi? Original { get; set; } public CihazKaydi? Changed { get; set; } }
        private sealed class CihazBulkIn { public List<CihazKaydi>? Rows { get; set; } }
        private sealed class LivePollIn { public Dictionary<string, long>? Cursors { get; set; } }
        private sealed class OpenRequest { public string? Kind { get; set; } public string? Name { get; set; } }
        private sealed class WorkFolderRequest { public string? Path { get; set; } }
        private sealed class SshSettingsIn
        {
            public string? User { get; set; }
            public string? Pass { get; set; }
        }

        private sealed class PingSettingsIn
        {
            public bool? CheckSsh { get; set; }
            public bool? CheckSshBanner { get; set; }
            public bool? CheckMac { get; set; }
            public bool? CheckVendor { get; set; }
            public bool? SshMacFallback { get; set; }
            public bool? CheckBedId { get; set; }
            public int? MonitorIntervalMin { get; set; }
            public bool? NotifyOnChange { get; set; }
        }

        private sealed class BedFixIn { public string? Ip { get; set; } public int BedId { get; set; } }
        private sealed class IpPathIn { public string? Ip { get; set; } public string? Path { get; set; } }
        private sealed class IpsIn { public List<string> Ips { get; set; } = new(); }
        private sealed class BulkIn
        {
            public List<BulkTarget> Targets { get; set; } = new();
            public string? Command { get; set; }
            public bool Sudo { get; set; }
            public int TimeoutSeconds { get; set; } = 30;
        }
        private sealed class BulkTarget { public int Id { get; set; } public string? Ip { get; set; } }

        /// <summary>Cihaz işlemlerinde IP: yalnızca geçerli IPv4 (komut / dosya adına başka bir şey girmesin).</summary>
        private static string? DeviceIp(string? ip) =>
            System.Net.IPAddress.TryParse((ip ?? "").Trim(), out var a) && a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork
                ? a.ToString() : null;

        // ── Güvenlik ─────────────────────────────────────────────────────────

        private bool HostOk(HttpListenerRequest req)
        {
            string host = req.Headers["Host"] ?? "";
            int i = host.LastIndexOf(':');
            string name = i > 0 ? host[..i] : host;
            return name is "127.0.0.1" or "localhost";
        }

        private bool OriginOk(string origin)
        {
            if (origin.Equals($"http://127.0.0.1:{Port}", StringComparison.OrdinalIgnoreCase)) return true;
            if (origin.Equals($"http://localhost:{Port}", StringComparison.OrdinalIgnoreCase)) return true;
            return _o.AllowedOrigins.Any(o => o.Equals(origin.TrimEnd('/'), StringComparison.OrdinalIgnoreCase));
        }

        private bool TokenOk(HttpListenerRequest req, bool countFailure)
        {
            if (DateTime.UtcNow < _lockedUntil) return false;

            string given = req.Headers["X-Rbox-Token"] ?? "";
            bool ok = given.Length > 0 && CryptographicOperations.FixedTimeEquals(
                Encoding.UTF8.GetBytes(Normalize(given)), Encoding.UTF8.GetBytes(Normalize(_o.Token)));

            if (ok) { _failures = 0; return true; }
            if (countFailure && given.Length > 0 && Interlocked.Increment(ref _failures) >= 8)
            {
                _failures = 0;
                _lockedUntil = DateTime.UtcNow.AddMinutes(1);
            }
            return false;
        }

        private static string Normalize(string s) => s.Replace("-", "").Replace(" ", "").ToUpperInvariant();

        // ── Yanıt yardımcıları ───────────────────────────────────────────────

        private static async Task<T> Body<T>(HttpListenerRequest req) where T : new()
        {
            var v = await JsonSerializer.DeserializeAsync<T>(req.InputStream, Json);
            return v ?? new T();
        }

        /// <summary>Sonuç döndürmeyen işlem bitince {ok:true}.</summary>
        private static async Task<object> Done(Task t) { await t; return new { ok = true }; }

        private static async Task Reply(HttpListenerResponse res, object body, int status = 200)
        {
            byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(body, Json);
            res.StatusCode = status;
            res.ContentType = "application/json; charset=utf-8";
            res.ContentLength64 = bytes.Length;
            await res.OutputStream.WriteAsync(bytes);
            res.Close();
        }

        private static async Task Text(HttpListenerResponse res, int status, string text)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(text);
            res.StatusCode = status;
            res.ContentType = "text/plain; charset=utf-8";
            res.ContentLength64 = bytes.Length;
            await res.OutputStream.WriteAsync(bytes);
            res.Close();
        }

        // ── Statik site (isteğe bağlı: exe'nin yanındaki "site" klasörü) ─────

        private static readonly Dictionary<string, string> Mime = new(StringComparer.OrdinalIgnoreCase)
        {
            [".html"] = "text/html; charset=utf-8", [".css"] = "text/css; charset=utf-8",
            [".js"] = "text/javascript; charset=utf-8", [".json"] = "application/json",
            [".svg"] = "image/svg+xml", [".png"] = "image/png", [".ico"] = "image/x-icon",
        };

        private async Task StaticAsync(HttpListenerResponse res, string path)
        {
            string? root = _o.SiteFolder;
            if (root == null || !Directory.Exists(root)) { await Text(res, 404, "Site klasörü yok. Arayüz GitHub Pages'ten açılır."); return; }

            string rel = Uri.UnescapeDataString(path.TrimStart('/'));
            if (rel.Length == 0) rel = "index.html";
            string full = Path.GetFullPath(Path.Combine(root, rel));
            if (!full.StartsWith(Path.GetFullPath(root), StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
            { await Text(res, 404, "Bulunamadı"); return; }

            byte[] data = await File.ReadAllBytesAsync(full);
            res.StatusCode = 200;
            res.ContentType = Mime.GetValueOrDefault(Path.GetExtension(full), "application/octet-stream");
            res.Headers["Cache-Control"] = "no-cache";
            res.ContentLength64 = data.Length;
            await res.OutputStream.WriteAsync(data);
            res.Close();
        }
    }
}
