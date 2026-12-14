using System.Text;
using Renci.SshNet;
using RboxAgent.Modules.Update.Services;

namespace RboxAgent
{
    // NOT: Bu dosya WPF (RboxTools/Common/TtyConsole.cs) ile aynıdır; farklar: namespace ve Touch().

    /// <summary>Bir sanal konsolun (tty1, tty2…) anlık görüntüsü.</summary>
    public sealed class TtyFrame
    {
        public int Tty { get; init; }
        public int Rows { get; init; }
        public int Cols { get; init; }
        public int CursorX { get; init; }
        public int CursorY { get; init; }
        /// <summary>Cihazın monitöründe o an görünen konsol (tty0/active), ör. 1. Bilinmiyorsa 0.</summary>
        public int ActiveTty { get; init; }
        /// <summary>Satır başına <see cref="Cols"/> karakter.</summary>
        public string[] Lines { get; init; } = Array.Empty<string>();
        /// <summary>Hücre başına VGA öznitelik baytı (Rows*Cols): bit 0-3 yazı rengi (3 = parlak), 4-6 zemin, 7 yanıp sönme.</summary>
        public byte[] Attrs { get; init; } = Array.Empty<byte>();
    }

    /// <summary>
    /// RasyoBOX cihazındaki sanal konsolu SSH üzerinden okur ve ona tuş gönderir.
    /// Okuma: /dev/vcsa&lt;n&gt; (boyut, imleç, renkler) + /dev/vcsu&lt;n&gt; (Unicode karakterler; yoksa vcsa'daki bayt).
    /// Yazma: TIOCSTI ile konsolun giriş kuyruğuna tuş koyar; klavyeden basılmış gibi işlenir (bash bind kısayolları dahil).
    /// Root (CAP_SYS_ADMIN) olarak çalıştığı için yeni kernel'lerdeki dev.tty.legacy_tiocsti=0 ayarı engel olmaz;
    /// monitörde görünen konsol değişmez. İkisi de sudo ister; cihazda python3 gerekir (Raspberry Pi OS'ta hazır).
    /// Tek SSH bağlantısı açık tutulur; çağrılar sıraya girer.
    /// </summary>
    public sealed class TtyConsole : IDisposable
    {
        private const string ReadPy = """
            import sys,base64,struct
            n=int(sys.argv[1])
            a=open('/dev/vcsa%d'%n,'rb').read()
            r,c,x,y=a[0],a[1],a[2],a[3]
            k=r*c
            ok=lambda v:(32<=v<127) or (160<=v<0xD800) or (0xE000<=v<0x10000)
            try:
                u=open('/dev/vcsu%d'%n,'rb').read()
                t=''.join(chr(v) if ok(v) else ' ' for v in struct.unpack('=%dI'%(len(u)//4),u)[:k])
            except Exception:
                t=''.join(chr(b) if 32<=b<127 else ' ' for b in a[4::2][:k])
            try: act=open('/sys/class/tty/tty0/active').read().strip()
            except Exception: act=''
            print(r,c,x,y,act)
            print(base64.b64encode(t.encode('utf-8')).decode())
            print(base64.b64encode(a[5::2][:k]).decode())
            """;

        private const string SendPy = """
            import sys,os,fcntl,termios,base64
            n=int(sys.argv[1]); d=base64.b64decode(sys.argv[2])
            fd=os.open('/dev/tty%d'%n,os.O_RDWR|os.O_NOCTTY)
            try:
                for i in range(len(d)): fcntl.ioctl(fd,termios.TIOCSTI,d[i:i+1])
            finally: os.close(fd)
            """;

        // Canlı oturum: cihazda tek bir root python süreci açık kalır. stdin'den "RBX T n" (izlenecek tty, 0 = dur) ve
        // "RBX S n b64" (tuş) alır; izlenen konsolu ~80 ms arayla okur, yalnız ekran değişince "F …" satırı yazar.
        // Böylece her yenilemede / tuşta sudo + bash + python yeniden başlamaz. Diğer satırlar (ör. sudo'nun
        // okumadığı şifre satırı) yok sayılır.
        private const string LivePy = """
            import sys,os,base64,struct,fcntl,termios,select
            ok=lambda v:(32<=v<127) or (160<=v<0xD800) or (0xE000<=v<0x10000)
            def out(s):
                sys.stdout.write(s+'\n'); sys.stdout.flush()
            def snap(n):
                a=open('/dev/vcsa%d'%n,'rb').read()
                try: u=open('/dev/vcsu%d'%n,'rb').read()
                except Exception: u=None
                try: act=open('/sys/class/tty/tty0/active').read().strip()
                except Exception: act=''
                return a,u,act
            def emit(n,a,u,act):
                r,c,x,y=a[0],a[1],a[2],a[3]; k=r*c
                if u is not None: t=''.join(chr(v) if ok(v) else ' ' for v in struct.unpack('=%dI'%(len(u)//4),u)[:k])
                else: t=''.join(chr(b) if 32<=b<127 else ' ' for b in a[4::2][:k])
                out('F %d %d %d %d %d %s %s %s'%(n,r,c,x,y,act or '-',base64.b64encode(t.encode('utf-8')).decode(),base64.b64encode(a[5::2][:k]).decode()))
            def err(e): out('E '+str(e).replace('\n',' '))
            w=0; last=None; buf=b''
            out('READY')
            while True:
                try: rd=select.select([0],[],[],0.08)[0]
                except InterruptedError: rd=[]
                if rd:
                    d=os.read(0,65536)
                    if not d: break
                    buf+=d
                    while b'\n' in buf:
                        l,buf=buf.split(b'\n',1)
                        p=l.strip().split(b' ')
                        if len(p)<3 or p[0]!=b'RBX': continue
                        try:
                            if p[1]==b'T': w=int(p[2]); last=None
                            elif p[1]==b'S' and len(p)>3:
                                s=base64.b64decode(p[3]); fd=os.open('/dev/tty%d'%int(p[2]),os.O_RDWR|os.O_NOCTTY)
                                try:
                                    for i in range(len(s)): fcntl.ioctl(fd,termios.TIOCSTI,s[i:i+1])
                                finally: os.close(fd)
                        except Exception as e: err(e)
                if w:
                    try:
                        s=snap(w)
                        if s!=last: last=s; emit(w,*s)
                    except Exception as e:
                        if last!='err': last='err'; err(e)
            """;

        private static readonly string ReadB64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(ReadPy.Replace("\r", "")));
        private static readonly string SendB64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(SendPy.Replace("\r", "")));
        private static readonly string LiveB64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(LivePy.Replace("\r", "")));

        /// <summary>Canlı oturum cihazda başlatılamadı (python3 yok, sudo reddetti…); çağıran tek tek okumaya döner.</summary>
        public sealed class LiveUnsupportedException(string message) : Exception(message);

        private readonly SshUpdater _ssh;
        private readonly string _pass;
        private readonly object _liveLock = new();
        private Stream? _liveIn;
        private readonly SemaphoreSlim _gate = new(1, 1);
        private SshClient? _client;
        private bool _disposed;

        public string Ip { get; }
        public DateTime LastUsed { get; private set; } = DateTime.UtcNow;

        /// <summary>Canlı akış açıkken boşta sayılmasın.</summary>
        public void Touch() => LastUsed = DateTime.UtcNow;

        public TtyConsole(string ip, string user, string pass, string workFolder)
        {
            Ip = ip;
            _pass = pass;
            _ssh = new SshUpdater(ip, user, pass, workFolder, (_, _) => Task.CompletedTask);
        }

        /// <summary>Canlı oturum açık mı (tuşlar ve tty seçimi doğrudan açık sürece gider).</summary>
        public bool IsLive { get { lock (_liveLock) return _liveIn != null; } }

        /// <summary>
        /// Canlı oturumu açar ve kapanana kadar sürer. Ekran her değiştiğinde <paramref name="onFrame"/> (arka plan iş
        /// parçacığında) çağrılır. Cihazdaki yardımcı başlatılamazsa <see cref="LiveUnsupportedException"/>; bağlantı
        /// sorunlarında <see cref="InvalidOperationException"/> atar; oturum koparsa da InvalidOperationException ile biter.
        /// </summary>
        public async Task RunLiveAsync(Func<int> watchTty, Action<TtyFrame> onFrame, Action<string> onError, CancellationToken ct)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            SshClient client;
            try { client = await _ssh.ConnectAsync(ct, 5); }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                throw new InvalidOperationException(ConnectError(ex), ex);
            }
            using var clientScope = client;
            using var cmd = client.CreateCommand($"sudo -S -p '' python3 -u -c \"import base64;exec(base64.b64decode('{LiveB64}'))\"");
            var exec = cmd.ExecuteAsync(ct);
            _ = exec.ContinueWith(t => _ = t.Exception, TaskContinuationOptions.OnlyOnFaulted);
            var input = cmd.CreateInputStream();

            var stderr = new StringBuilder();
            var errLoop = Task.Run(() =>
            {
                try
                {
                    using var r = new StreamReader(cmd.ExtendedOutputStream, Encoding.UTF8);
                    string? l;
                    while ((l = r.ReadLine()) != null) lock (stderr) stderr.AppendLine(l);
                }
                catch { /* oturum kapandı */ }
            });
            var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var readLoop = Task.Run(() =>
            {
                try
                {
                    using var r = new StreamReader(cmd.OutputStream, Encoding.ASCII);
                    string? l;
                    while ((l = r.ReadLine()) != null)
                    {
                        if (l == "READY") ready.TrySetResult();
                        else if (l.StartsWith("F ")) { if (ParseLive(l) is { } f) onFrame(f); }
                        else if (l.StartsWith("E ")) onError(Explain(l[2..]));
                    }
                }
                catch { /* oturum kapandı */ }
            });

            lock (_liveLock) _liveIn = input;
            using var reg = ct.Register(() => { try { input.Dispose(); } catch { /* ignore */ } });
            try
            {
                WriteLive(_pass + "\n");   // sudo şifre isterse okur; istemezse python yok sayar
                var first = await Task.WhenAny(ready.Task, readLoop, Task.Delay(10000, ct));
                ct.ThrowIfCancellationRequested();
                if (first != ready.Task)
                {
                    try { await Task.Run(() => cmd.CancelAsync(true, 1000)); } catch { /* ignore */ }
                    await Task.WhenAny(errLoop, Task.Delay(500));
                    string err;
                    lock (stderr) err = _ssh.Redact(stderr.ToString()).Trim();
                    throw new LiveUnsupportedException(err.Length > 0 ? Explain(err) : "Canlı konsol başlatılamadı.");
                }
                LastUsed = DateTime.UtcNow;
                WriteLive($"RBX T {watchTty()}\n");   // bağlanırken sekme değişmiş olabilir
                await readLoop.WaitAsync(ct);
                string tail;
                lock (stderr) tail = _ssh.Redact(stderr.ToString()).Trim();
                throw new InvalidOperationException(tail.Length > 0 ? Explain(tail) : "Canlı konsol bağlantısı kapandı.");
            }
            finally
            {
                lock (_liveLock) if (_liveIn == input) _liveIn = null;
                try { input.Dispose(); } catch { /* ignore */ }
                if (!exec.IsCompleted) try { await Task.Run(() => cmd.CancelAsync(true, 1000)); } catch { /* ignore */ }
                await Task.WhenAny(Task.WhenAll(readLoop, errLoop), Task.Delay(1000));
            }
        }

        /// <summary>Canlı oturumda izlenen konsolu değiştirir (0 = dur). Oturum yoksa false.</summary>
        public bool Watch(int tty) => WriteLive($"RBX T {tty}\n");

        private bool WriteLive(string line)
        {
            lock (_liveLock)
            {
                if (_liveIn == null) return false;
                try
                {
                    _liveIn.Write(Encoding.UTF8.GetBytes(line));
                    _liveIn.Flush();
                    return true;
                }
                catch { return false; }
            }
        }

        private static TtyFrame? ParseLive(string line)
        {
            // F tty rows cols x y active textB64 attrB64
            var p = line.Split(' ');
            if (p.Length < 9) return null;
            try
            {
                int act = p[6].StartsWith("tty") && int.TryParse(p[6][3..], out var a) ? a : 0;
                return BuildFrame(int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3]), int.Parse(p[4]), int.Parse(p[5]), act,
                    Encoding.UTF8.GetString(Convert.FromBase64String(p[7])), Convert.FromBase64String(p[8]));
            }
            catch { return null; }
        }

        private static TtyFrame BuildFrame(int tty, int r, int c, int x, int y, int active, string text, byte[] attrs)
        {
            var lines = new string[r];
            for (int i = 0; i < r; i++)
            {
                int start = i * c;
                lines[i] = start >= text.Length ? new string(' ', c)
                    : text.Substring(start, Math.Min(c, text.Length - start)).PadRight(c);
            }
            return new TtyFrame { Tty = tty, Rows = r, Cols = c, CursorX = x, CursorY = y, ActiveTty = active, Lines = lines, Attrs = attrs };
        }

        private string ConnectError(Exception ex) => ex switch
        {
            Renci.SshNet.Common.SshAuthenticationException => "SSH kullanıcı adı / şifresi kabul edilmedi.",
            Renci.SshNet.Common.SshOperationTimeoutException or System.Net.Sockets.SocketException or TimeoutException
                => "Cihaza ulaşılamıyor (SSH bağlantısı zaman aşımına uğradı).",
            _ => "SSH bağlanamadı: " + _ssh.Redact(ex.Message),
        };

        public async Task<TtyFrame> ReadAsync(int tty, CancellationToken ct = default)
        {
            CheckTty(tty);
            var output = await RunAsync($"echo {ReadB64} | base64 -d | python3 - {tty}", ct);
            var rows = output.Replace("\r", "").Split('\n', StringSplitOptions.RemoveEmptyEntries);
            if (rows.Length < 3) throw new InvalidOperationException("Konsol okunamadı (beklenmeyen çıktı).");
            var head = rows[^3].Split(' ', StringSplitOptions.RemoveEmptyEntries);
            int r = int.Parse(head[0]), c = int.Parse(head[1]);
            int active = head.Length > 4 && head[4].StartsWith("tty") && int.TryParse(head[4][3..], out var a) ? a : 0;
            var text = Encoding.UTF8.GetString(Convert.FromBase64String(rows[^2]));
            var attrs = Convert.FromBase64String(rows[^1]);
            return BuildFrame(tty, r, c, int.Parse(head[2]), int.Parse(head[3]), active, text, attrs);
        }

        /// <summary>Baytları konsolun girişine koyar (ör. "ls\r", Alt+R = ESC 'r'). Canlı oturum açıksa ondan gider.</summary>
        public async Task SendAsync(int tty, byte[] data, CancellationToken ct = default)
        {
            CheckTty(tty);
            if (data.Length == 0) return;
            if (data.Length > 4096) throw new ArgumentException("En fazla 4096 bayt gönderilebilir.");
            string line = $"RBX S {tty} {Convert.ToBase64String(data)}\n";
            if (IsLive && await Task.Run(() => WriteLive(line), ct)) { LastUsed = DateTime.UtcNow; return; }
            await RunAsync($"echo {SendB64} | base64 -d | python3 - {tty} {Convert.ToBase64String(data)}", ct);
        }

        private static void CheckTty(int tty)
        {
            if (tty < 1 || tty > 12) throw new ArgumentOutOfRangeException(nameof(tty), "tty 1-12 olmalı.");
        }

        private async Task<string> RunAsync(string command, CancellationToken ct)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            await _gate.WaitAsync(ct);
            try
            {
                LastUsed = DateTime.UtcNow;
                if (_client is not { IsConnected: true })
                {
                    _client?.Dispose();
                    _client = null;
                    try { _client = await _ssh.ConnectAsync(ct, 5); }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    {
                        throw new InvalidOperationException(ConnectError(ex), ex);
                    }
                    if (!_client.IsConnected) throw new InvalidOperationException("SSH bağlanamadı.");
                }
                var (ok, stdout, stderr) = await _ssh.ExecuteSudoGetOutputAsync(_client, command, Ip, ct, 15);
                if (!ok) throw new InvalidOperationException(Explain(_ssh.Redact(stderr).Trim()));
                return stdout;
            }
            catch (Exception) when (_client is { IsConnected: false })
            {
                _client.Dispose();
                _client = null;
                throw;
            }
            finally
            {
                _gate.Release();
            }
        }

        private static string Explain(string err)
        {
            if (err.Contains("python3: command not found") || err.Contains("python3: not found")) return "Cihazda python3 yok.";
            if (err.Contains("Input/output error") || err.Contains("Errno 5")) return "Kernel konsola tuş göndermeye izin vermedi (TIOCSTI).";
            if (err.Contains("No such file") && err.Contains("/dev/")) return "Bu konsol cihazda yok.";
            if (err.Contains("incorrect password") || err.Contains("Sorry, try again")) return "sudo şifresi hatalı.";
            if (err.Length > 300) err = "…" + err[^300..];
            return err.Length > 0 ? err : "Komut başarısız.";
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            lock (_liveLock) { try { _liveIn?.Dispose(); } catch { /* ignore */ } _liveIn = null; }
            try { _client?.Dispose(); } catch { /* ignore */ }
            _ssh.CleanupTempFolder();
        }
    }
}
