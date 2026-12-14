# RasyoBOX Araçları — Web

WPF uygulamasıyla (`../RboxTools`) aynı işleri yapan web sürümü. Arayüz GitHub Pages'te durur; ping, ARP, SSH ve SQL
gibi ağ işlemlerini hastane sunucusunda çalışan küçük **ajan** yapar (tarayıcı bunları yapamaz).

```
Tarayıcı (github.io'dan gelen arayüz) ─► http://127.0.0.1:47800 ─► RboxAgent.exe ─► cihazlar / SQL
```

| Klasör | İçerik |
|---|---|
| `site/` | Arayüz: HTML/CSS/JS (derleme yok). GitHub Pages'e olduğu gibi yüklenir. |
| `agent/` | Ajan (.NET 8, yalnızca `HttpListener`; ASP.NET Core gerekmez). WPF'ten kopyalanan iş mantığı `Modules/` altında. |
| `tools/` | `publish-agent.ps1` (zip üretir), `start-agent.ps1` (hastanede indir+çalıştır), `set-password.ps1` |

## Durum

| Modül | Web'de |
|---|---|
| Ping Kontrol | ✅ tamam (Excel ya da elle eklenen IP, ping, SSH portu, **SSH yanıtı** (port açık ama sshd cevap vermiyor mu), ARP/SSH ile MAC, üretici, izleme modu, filtre/arama/sıralama, CSV; satıra çift tıklayınca sağda **sürekli ping** ("ping ip -t", her IP bir sekme)) |
| YBDB Odalar | ✅ tamam (SQL Server bağlantısı, doluluk özeti, oda / yatak tabloları, oda seçince süzme, arama, sıralama; **Cihazlar** sekmesi: dbo.Cihaz satırlarını ekle / güncelle / sil — yalnızca Id, Adi, CTS, IP, Port, YatakId; başkası değiştirdiyse yazmaz; silme gerçek DELETE) |
| Cihaz Güncelleme | ✅ tamam (toplu güncelleme, versiyon kontrol, TTY mesajı, tek cihaz JsonSettings / dhcpcd). Adımlar WPF'teki `UpdateCoordinator` ile aynı kod |
| Cihaz Kontrol | ✅ tamam (oda gruplu cihaz kartları, elle IP ekleme: sıcaklık, **işlemci kullanımı**, bellek, depolama + genişletme, **HDMI** (kablo takılı mı, monitör adı), SerialWorker + sürüm, **USB seri aygıtlar** (USB0/USB1: üretici ve ürün), ağ / Wi-Fi, MAC kontrolü; toplu ve tek cihaz yeniden başlatma, otomatik yenileme, karttan "Güncelle"; **Kart | Liste** görünümü, SW/WEB/TUI/CRON/LOGIN/HDMI/USB durum kareleri (tıklanarak servis aç / kapat), **TTY ekranı** (TTY1/TTY2 canlı görüntü, TTY1'e tuş gönderme ve fare tekerleği, **dosya paneli**: gez, yükle / indir, yeniden adlandır, sil, nano ile aç, .deb kur)) |
| Dosyalar | ✅ tamam (updateFiles klasörünü listele / tarayıcıda düzenle / yükle / indir / adı değiştir / sil, "beklenen dosyalar" listesi, zip ile dışa-içe aktarma) |
| Port Kontrol | ✅ tamam (portu dinleyen uygulama / uygulamanın portları: yol, sürüm, Windows hizmeti, kullanıcı, komut satırı, bağlantılar ve uzak bilgisayar adları, http.sys üzerinden dinleyen asıl süreç, güvenlik duvarı gelen kuralları, SQL Server örnekleri; uzak bilgisayarda port durumu, NetBIOS / DNS adı, işletim sistemi tahmini, MAC, SSH / HTTP / TLS tanıtımı). WPF ile aynı `PortInspector.cs`; salt okunur |
| TCP Dinleyici | ✅ tamam (dinleyici / istemci, Metin · Hex · JSON · **HL7** görünümü; HL7: mesaj listesi + ayrıntı (ölçümler, alanlar, ham, ACK), tablo, yatak başına satır, cihaz türü süzgeci, **canlı dalgalar** (EKG, Pleth, solunum, CO₂, ventilatör Paw / akış / hacim; tüm yataklar kart kart ya da tek yatak büyük), dosyadan yükleme, **ACK gönder** (onayı ajan anında yazar), **Demo** (ajana gömülü, anonimleştirilmiş kayıtlar)). HL7 ayrıştırması tarayıcıda (`site/js/hl7core.js`, WPF `Modules/Hl7` ile aynı kurallar); yerleşik cihaz profilleri `site/js/hl7profiles.js` (WPF `hl7-profiles.default.json`'dan üretilir), kullanıcı profilleri ajanın bilgisayarındaki `hl7-profiles.json` |

**Tüm web modülleri tamamlandı.**

**Temalar:** Sistem, Açık, Koyu, Okyanus, Zümrüt, Grafit (üst banttaki palet düğmesi). WPF'teki Themes/*.xaml ile aynı renkler.

**Ortak cihaz listesi:** Excel, üst banttaki "Cihaz listesi" düğmesinden (ya da sayfaya sürükleyerek) tek yerden yüklenir; yanındaki ✕ listeyi kaldırır;
Ping Kontrol ve Cihaz Güncelleme aynı listeyi kullanır. Bir işlem sürerken liste değiştirilemez.

**updateFiles klasörü:** Cihaz Güncelleme'nin cihaza gönderdiği dosyalar hastaneye özeldir, repoya konmaz. Klasör şu sırayla seçilir:
1. `--work "..."` (ya da `agent.json` içinde `"workFolder"`)
2. **Dosyalar** sekmesinden kaydedilen klasör ("Klasörü değiştir")
3. **WPF klasörü** varsa o: `C:\Rasyomed\RboxTools\updateFiles` (WPF uygulamasıyla aynı dosyalar, ek kurulum gerekmez)
4. `%AppData%\RboxAgent\updateFiles`

Dosyalar sekmesi klasörü listeler; metin dosyalarını (JsonSettings.txt, dhcpcd.txt, .sh, .service…) tarayıcıda düzenler
(satır sonu ve BOM korunur, JSON doğrulanır, 4 sık düzenlenen dosya boş kaydedilemez), yükler, indirir, siler ve
klasörü zip olarak dışa/içe aktarır (başka hastaneye taşımak için; zip-slip korumalı). Her yol klasörün içinde kalmak zorundadır.
JsonSettings / serialdevices.json / dhcpcd / wpa_supplicant seçeneklerine (Cihaz Güncelleme) çift tıklamak ya da kalem düğmesi
dosyayı **sunucuda** Notepad++ / Not Defteri ile açar; dosya yoksa "yok" rozeti çıkar.

YBDB'de yalnızca dbo.Cihaz tablosuna yazılır (Cihazlar sekmesi); oda / yatak / hasta tabloları salt okunur. Bağlanan SQL kullanıcısının bu tabloda yazma yetkisi olmalıdır. YBDB parolası ajanda yalnızca bellekte tutulur; "Şifreyi hatırla" açıksa DPAPI ile şifreli saklanır. Tarayıcıya geri gönderilmez.

## Güvenlik

- Ajan yalnızca `127.0.0.1` dinler; Host ve Origin (CORS) doğrulanır.
- Her açılışta konsolda **tek seferlik bağlantı kodu** gösterilir. Kod olmadan hiçbir API (ping, excel, ayar) çalışmaz;
  8 hatalı denemeden sonra 1 dk kilitlenir.
- Web giriş şifresi (`site/js/config.js`) yalnızca bir kolaylıktır. Statik sitede gerçek koruma olamaz.
  Asıl koruma ajan kodudur. Varsayılan şifreyi `tools\set-password.ps1` ile değiştirin.
- SSH parolası ajanda DPAPI ile şifrelenip `%AppData%\RboxAgent\settings.json` içinde durur; tarayıcıya geri gönderilmez.
- **Repoya hastaneye ait hiçbir şey koymayın:** IP listeleri, Excel dosyaları, güncelleme dosyaları, parolalar, hasta verisi.
  GitHub Pages siteleri (repo private olsa bile) herkese açıktır.

## Geliştirme (bu bilgisayarda)

```powershell
cd agent
dotnet run -- --token TEST-01 --site ..\site      # http://127.0.0.1:47800 (giriş şifresi: config.js)
```

`--site` verilirse ajan arayüzü kendisi de sunar; GitHub'a gerek kalmadan deneme yapılır.

## Yayınlama

1. GitHub'da yeni repo aç (ör. `KULLANICI/rboxweb`), bu klasörü repo kökü olarak yükle.
2. Settings → Pages → Source: **GitHub Actions**. `site/` değişince otomatik yayınlanır:
   `https://KULLANICI.github.io/rboxweb/`
3. Ajan için: `git tag v0.1.0 && git push --tags` → Actions `RboxAgent.zip` ve `RboxAgent-selfcontained.zip` üretir.
4. Hastane sunucusunda (AnyDesk ile):
   ```powershell
   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/KULLANICI/rboxweb/main/tools/start-agent.ps1))) -Repo KULLANICI/rboxweb
   ```
   Ajan tarayıcıyı `.../#code=KOD` adresiyle açar; sayfa kodu adresten alıp kendiliğinden bağlanır (kopyala-yapıştır yok).
   Kurulum yok; `.NET 8` yoksa betik uyarır. Ajan elle başlatılırsa kod, ajan penceresinden sayfaya yazılır.

Elle çalıştırmak için: `RboxAgent.exe --origin https://KULLANICI.github.io`

## Masaüstü (WPF) sürümünü hastaneye indirmek

"Ajan bulunamadı" ekranındaki **Komutu kopyala** düğmesine **hızlıca 3 kez** tıklayınca ajan komutu yerine
masaüstü sürümü komutu kopyalanır. PowerShell'e yapıştırılınca `tools/install-desktop.ps1` çalışır:

- Sürüm `C:\Rasyomed\RboxTools` içine kopyalanır (yol yoksa oluşturulur; `updateFiles`, ayarlar gibi hastaneye özel
  dosyalara dokunulmaz, uygulama açıksa önce kapatmak gerekir).
- Herhangi bir hata olursa aynı içerik **İndirilenler\RboxTools** klasörüne konur.

Zip'i hazırlamak ve yayınlamak (yalnızca sürüm değişince):

1. `tools\publish-desktop.ps1` → `dist\RboxTools-desktop-<sürüm>.zip`, ör. `RboxTools-desktop-1.21.0.zip`
   (Release, framework-dependent, ~7 MB; updateFiles'sız kopyası `dist\public\` altında, aynı adla).
   Önceki sürümlerin zip'leri silinmez; `dist\eski-surumler\` (ve `dist\public\eski-surumler\`) klasörüne taşınır.
   `dist\updateFiles` klasörü varsa zip'e **kopyalanır** (klasöre dokunulmaz; `Güncelleme Raporu.txt` alınmaz).
   Kurulumda hedefte `updateFiles` yoksa oraya konur; varsa hastanenin klasörüne dokunulmaz, indirilen kopya
   `updateFiles_downloaded` adıyla yanına konur.
   > ⚠ `wpa_supplicant.txt` Wi-Fi şifresini, `JsonSettings.txt` sunucu IP'sini içerir. Repo herkese açıksa release
   > dosyaları da herkese açıktır; bu zip'i yüklemeden önce bunu göz önünde bulundurun.
2. GitHub → Releases → **Draft a new release** → tag: `desktop` → zip'i ekle → **Set as a pre-release** işaretle → Publish.
   (Pre-release işaretlenmezse bu release "latest" olur ve `start-agent.ps1`'in indirdiği `RboxAgent.zip` bulunamaz.)
   Güncellemek için aynı release'e yeni sürümlü zip'i yükleyin: `install-desktop.ps1` en yüksek sürümlü
   `RboxTools-desktop-*.zip`'i indirir (eski sürümsüz `RboxTools-desktop.zip` 0 sayılır). Eskileri silmek isteğe bağlıdır.

> Not: Tarayıcılar `https` sayfadan `http://127.0.0.1` adresine bağlanmaya izin verir (Chrome/Edge/Firefox). Chrome ilk
> bağlantıda "yerel ağdaki cihazlara erişim" izni sorabilir; izin verin. Safari bunu engelleyebilir; Chrome/Edge kullanın.
