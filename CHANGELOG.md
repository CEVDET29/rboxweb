# Değişiklik günlüğü — RboxWeb (site + ajan)

Sürüm numarası ajanın csproj `<Version>` değeridir; arayüzde ajan rozetinde görünür.
Bu dosya 0.22.2 ile başlatıldı; önceki sürümlerin notları kayıtlı değildir.

## 0.35.0 — 2026-12-15
WPF 1.74.0 düzeltmeleri (ajan + site).
- **Log klasörü:** "serialworker.service" adımı artık hatalı `Logs` yerine `Log` klasörünü hazırlar.
- **DLL:** yeni dosya önce cihaza yüklenir; SerialWorker yalnızca dosya değişirken durur. Dosya yoksa ya da yükleme sırasında bağlantı koparsa eski DLL ile çalışmaya devam eder.
- **Servis dosyası:** serialworker.service yeniden başlatılır (yeni dosya hemen geçerli olur); başlatma hatası artık gizlenmez.
- **Yatak ID:** gönderimden önce boş satırlara yazılacak şablon ID'si ve aynı ID'yi kullanan satırlar gösterilir.
- **Yedek:** toplu güncelleme `JsonSettings.json` ve `dhcpcd.conf` dosyalarını önce cihazda yedekler.
- **Ağ ayarları** en sonda uygulanır; cihaz zaten yeniden başlatılacaksa satırdaki yeni IP için ağ servisleri ayrıca başlatılmaz.
- **Sonuç satırı** başarılı / hatalı cihaz sayısını yazar; hata varsa yeşil görünmez.
- Güncelleme, dosya gönderimi ya da tek cihaz ayarı sürerken sayfa kapatılırsa tarayıcı uyarır.
- Cihaz Kontrol: komutun çalışmadığı cihaz sayısı durum satırında yazılır.
- Ayar dosyası yazılırken ajan kapanırsa ayarlar bozulmaz.

## 0.34.3 — 2026-12-15
Cihaz Kontrol, Hasta sekmesi: YBDB'deki Yatak tablosunda `IpAddress` kolonu yoksa "Invalid column name 'IpAddress'" hatası verilmez; kartlar Excel'deki yatak ID'siyle eşleşir.

## 0.34.2 — 2026-12-14
Cihaz Kontrol: AĞ bölümü kapatıldığında kartlar küçülür; Cihaz sekmesinde gizli duran Hasta bilgileri artık yer tutmuyor.

## 0.34.1 — 2026-12-14
Cihaz Kontrol: SerialWorker DLL'i karttan bağımsız güncellendiğinde SW karesi eski sürümü (ör. v2.10) göstermeye devam ediyordu; DLL'in değiştirilme zamanı değişince sürüm artık yeniden okunur.

## 0.34.0 — 2026-12-14
WPF 1.70.0 ve 1.73.0 ile eşitleme (ajan + site).
- **Hızlı SSH konsolu (TTY paneli):** cihazda tek bir yardımcı süreç açık kalır; ekran değişince anında gelir, tuşlar beklemeden gider.
  Cihaz ya da ajan desteklemiyorsa ~1 sn arayla okumaya dönülür. Aynı anda en çok 3 panel canlıdır, fazlası tek tek okur.
- **Fare tekerleği:** TTY1'de ↑ / ↓ tuşu gönderir (çentik başına 3 satır).
- **Sütun boyutlandırma Excel gibi:** yalnız sürüklenen sütun değişir, sağdakiler kayar. Eski kayıtlı genişlikler bir kez sıfırlanır.
- Ajan: `/api/control/tty/live` (ndjson) ve `/api/control/tty/watch` eklendi.

## 0.33.1 — 2026-12-01
- **Sayfalar ekranı tam doldurur:** Cihaz Güncelleme (Toplu güncelleme ve Tek cihaz), YBDB (Odalar/Yataklar
  ve Cihazlar) ve TCP Dinleyici (Metin, JSON, HL7 Mesajlar/Tablo/Yataklar/Dalgalar, Hasta listesi) artık
  pencerenin altına kadar uzanır; yan yana paneller aynı hizada biter. Yükseklik sabit ofset yerine ölçülerek
  hesaplanır; pencere boyutu, tam ekran, yakınlaştırma ya da satır kaydırması değişince kendiliğinden ayarlanır.
  Sayfanın altındaki boşluk 40px'ten 16px'e indi.

## 0.33.0 — 2026-11-30
Ping Kontrol araçları (karşılığı olan WPF sürümleri: 1.71.0–1.72.1).
- **AÇIKLAMA sütunu:** yatak ID okunamadıysa nedeni yazar.
- Yatak ID okuma hataları ayrıntılı:
  - dosya yok / okuma izni yok / boş;
  - YatakId anahtarı yok, boş, null ya da sayı değil;
  - SSH şifresi, zaman aşımı, kopan bağlantı.
- Satır menüsü (⋯ düğmesi ya da sağ tık):
  - **Yatak ID'yi düzelt:** Excel'deki ID cihaza yazılır; eski JsonSettings.json yedeklenir.
  - **JsonSettings.json'u göster.**
  - **Yedekler:** `.bak` yedeklerini göster ve geri yükle; o anki dosya önce yedeklenir.
  - **Geçmiş:** son görülme, 24 saat / 7 gün çalışma oranı, kesintiler, kontrol listesi.
- Araç çubuğu:
  - **Yatak ID'leri düzelt:** işaretli satırlarda toplu, en fazla 4 cihaz aynı anda.
  - **Sorunluları Cihaz Güncelleme'ye gönder:** yalnızca onlar işaretlenir.
  - **Tutarlılık raporu:** Excel, cihaz ve YBDB karşılaştırılır; CSV olarak alınabilir.
  - **Toplu komut:** SSH ile, isteğe bağlı sudo, hazır komutlar.
  - **Servis raporu:** HTML dosyası; tarayıcıda Yazdır → PDF.
- **Değişince bildir:** izleme modunda değişiklik olunca tarayıcı bildirimi gösterilir; izin yoksa sayfa içi uyarı.
  - Bildirilen değişiklikler: cihaz düştü / geri geldi, yatak ID değişti, MAC uyuşmazlığı, SSH kapandı.
- Ajan:
  - Her taramayı cihaz geçmişine yazar: `%AppData%\RboxAgent\history\<ip>.csv`, 512 KB'ı aşınca son 30 gün tutulur.
  - Yeni uç noktalar: `/api/ping/bed/fix`, `/api/ping/file`, `/api/ping/backups[/restore]`, `/api/ping/history[/summary]`, `GET /api/ping/ybdb`, `/api/ping/bulk` (ndjson).
  - Dosya okuma ve geri yükleme yalnızca güncellemenin yedeklediği 4 dosya ve onların `.bak.<sayı>` yedekleriyle sınırlı.
  - IP yalnızca IPv4 kabul edilir.

## 0.32.0 — 2026-11-28
WPF ile eşitleme, 4. aşama: USB aygıtları penceresi (WPF UsbWindow).
- Cihaz Kontrol: kartın USB karesine tıklayınca **USB aygıtları** paneli açılır.
  - Sütunlar: port, kaynak (HARİCİ / kart içi), aygıt, VID:PID, ağ arayüzü ve IP, durum.
  - Durum sarı olur: sürücü ayrılmışsa ya da hub portunda aşırı akım sayacı varsa.
  - Panel taşınabilir, boyutlandırılabilir; Esc ile kapanır.
- İşlemler (her biri onay sorar):
  - **Unbind:** sürücüyü ayırır.
  - **Bind:** sürücüyü yeniden bağlar.
  - **Sıfırla:** unbind, 5 sn bekleme, bind. Cihazda arka planda çalışır; SSH bağlantısı kopsa da tamamlanır.
- Korumalar:
  - SSH bağlantısının geçtiği aygıt ve hub'lar unbind edilemez.
  - Bu kural ajanda, cihaz üzerinde bir kez daha denetlenir.
- Hub düğmesi kartın içindeki hub'ları (kök hub dahil) gösterir ya da gizler; seçim hatırlanır.
- Panel kapanınca kart yeniden okunur.
- Ajan: `POST /api/control/usb/list` (sudo'suz) ve `POST /api/control/usb/action` (unbind / bind / reset, sudo) eklendi.
  - Aygıt adı biçimi denetlenir; geçersiz istek 400 döner.

## 0.31.0 — 2026-11-28
WPF ile eşitleme, 3. aşama. Karşılığı olan WPF sürümleri: 1.69.0–1.69.11.
- TCP: yeni **Hasta listesi** görünümü. Gelen `"Type": "HB_LIST"` JSON'larındaki her yatak bir satır olur.
  - Görünüm kapalıyken de arka planda güncellenir.
  - Sütunlar: yatak ID / adı, hasta ID / adı, IP, HR, PR, SpO₂, Temp1/2, NIBP, IBP, RR, EKG / Pleth / Art / Resp, HB monitör markası, son veri.
- YBDB bağlıysa hasta, yatak adı, oda ve bölüm dakikada bir ajandan okunur.
  - Satırlar odaya göre gruplanır; gruplar daraltılabilir.
  - Veri gelmeyen dolu yataklar turuncu "veri yok" satırı olarak listelenir (gizlenebilir).
- Excel cihaz listesiyle eşleşme tikleri: yatak ID, yatak adı ve IP.
- Durum noktası: yeşil (veri geliyor), sarı (10 sn'dir gelmiyor), gri (zaman aşımı, 1–10 dk seçilebilir).
- Dalgalar açılırsa hücrede tarama dalgası çizilir:
  - HB_LIST gerçek dalga gönderiyorsa o çizilir.
  - Göndermiyorsa son HR / PR / RR'ye göre soluk ve ince bir temsili şekil çizilir.
- Yatak ID, yatak adı ve hasta ID'ye göre sıralama; tablo sekmeyle ayrılmış olarak kopyalanır.
- "İsimleri gizle" Cihaz Kontrol ile ortaktır; birinde değişince ötekine de yansır.
- Dinleme durunca "son veri" sayacı ve dalgalar durur; yeniden başlayınca durdurulan süre yaşa eklenmez.
- Ajan: `GET /api/tcp/hblist/beds` eklendi (YBDB'den salt okunur yatak / hasta listesi).
- Ajan: Excel okuyucusu HB monitör marka ve model sütunlarını da okur.

## 0.30.0 — 2026-11-28
WPF ile eşitleme, 2. aşama (yalnızca site). Karşılığı olan WPF sürümleri: 1.68.0, 1.68.1 ve 1.69.x.
- HL7 Dalgalar: çizim modu seçilebilir (seçim hatırlanır):
  - **Kaydırma:** dalga sağdan sola kayar.
  - **Tarama** (varsayılan): monitördeki gibi soldan sağa yazılır; yazma başının önündeki boşluk eski taramayı siler. Her karede yalnız yeni sütunlar çizilir, işlemciyi daha az yorar.
- HL7 Dalgalar: **Sade / Ayrıntılı** kart seçimi; tüm yataklarda ve tek yatakta aynı.
  - Ayrıntılı kart tam genişliktedir. Solda dalgalar, sağda dalga olmayan bütün son ölçümler yer alır.
  - Ana değerler büyük kutularda: monitörde HR, SpO₂, NIBP …; ventilatörde Ppeak, PEEP, VTe …
  - Diğer değerler başlıklı gruplardadır (RİTİM, BASINÇ, HACİM, SOLUNUM …). Ventilatör ayarları ayrı **AYARLAR** bölümündedir.
  - Sınır dışı değerler turuncu ya da kırmızıdır.

## 0.29.0 — 2026-11-28
WPF ile eşitleme, 1. aşama (ajan + site). Karşılığı olan WPF sürümleri: 1.64.0, 1.66.0, 1.67.0, 1.67.1, 1.68.5, 1.69.10, 1.70.2 ve 1.70.4.
- Cihaz Kontrol, USB:
  - **Aşırı akım** algılanır (`over_current_count` 0,5 sn arayla iki kez okunur). Aşırı akım varsa USB kutucuğu kırmızı olur; hangi portta kaç kez olduğu ipucunda görünür.
  - USB sayısı artık seri olmayan aygıtları da sayar (HID, ağ vb.). İpucunda iki grup var: "USB seri aygıtlar" ve "Diğer USB aygıtları". Kartın kendi USB hub ve ağ yongaları sayılmaz.
- Cihaz Kontrol, güç: `vcgencmd get_throttled` okunur. Düşük voltaj, hız düşürme veya sıcaklık sınırı varsa kartın üst satırında rozet çıkar; ayrıntı ipucunda.
- Cihaz Kontrol, ağ:
  - IP satırında adresin kaynağını gösteren rozet var: **DHCP** (kalan kira süresiyle) veya **statik** (dhcpcd.conf satırıyla).
  - Yapılandırma ile arayüz uyuşmuyorsa rozet uyarı renginde olur.
- Cihaz Kontrol, filtre menüsü (11 seçenek): kapalı / ulaşılamayan, SerialWorker çalışmayan, herhangi bir servisi kapalı olan, USB aşırı akım, sıcaklık ≥ 60 °C, güç / voltaj sorunu, HDMI uyarısı vb. Yanında temizle düğmesi var.
- Cihaz Kontrol, liste görünümü:
  - Yeni **HASTA** sütunu; "İsimleri gizle" açıksa ad maskelenir.
  - Yatak / oda sütunu 190 px sabit. Hasta adı yatak adının hemen yanında durur, boş yeri HASTA sütunu doldurur, böylece tam ekranda IP'ye yapışmaz.
- Cihaz Güncelleme: 4 yeni simge düğmesi:
  - IP → wlan0 kopyala
  - IP → eth0 kopyala
  - wlan0 temizle
  - eth0 temizle
  
  Düğmeler işaretli satırlara uygulanır; işaretli satır yoksa tümüne.
- YBDB: "Sadece boş yataklar" seçeneği kaldırıldı.
- TCP:
  - Cihaz listesini gizle / göster düğmesi (seçim hatırlanır).
  - Ajan HL7 çerçevelemesini (MLLP / satır sonu) WPF ile aynı şekilde ayırır.
- HL7: Türkçe parametre adları ve birimler WPF ile eşitlendi (Ppeak, Kilo, ayar değerleri vb.).

## 0.28.0 — 2026-11-28
WPF 1.70.3 ile aynı (ajan + site).
- Cihaz Kontrol: eth0 başlığının yanında bağlantı uyarısı. Ajan eth0'ın kablo sinyalini de okur (`/sys/class/net/eth0/carrier`). Sinyal yoksa "kablo takılı değil", okunamıyor ve arayüz kapalıysa "bağlı değil", kablo takılı ama adres yoksa "IP yok" (uyarı renginde; açıklama üzerine gelince).

## 0.27.0 — 2026-11-16
WPF 1.62.0, 1.63.1 ve 1.63.2 ile aynı (yalnızca site).
- Tüm tablolarda **itmeli sütun boyutlandırma**: iki sütun arasındaki çizgi sola çekilince sağdaki sütun genişler; yer önce esnek sütundan (ör. Hasta, ADİ), sonra çizgiye en yakın sütunlardan alınır, hiçbir sütun kaybolmaz (en az 36 px). Sağa çekince soldaki sütun genişler; yer sağdaki sütunlardan alınır, yetmezse tablo yatay kayar. Çizgiye çift tıklama sütunu içeriğine göre boyutlandırır.
- Cihaz Güncelleme: cihaz listesi ile seçenekler alanı arasına sürüklenebilir **ayraç**; seçenekler alanı 440 px'ten ızgaranın ~%65'ine kadar genişler, genişlik tarayıcıda hatırlanır, çift tıklama varsayılana döndürür. Dar ekranda (≤ 1150 px, tek sütun) ayraç gizlenir.
- Seçenekler alanının en küçük genişliği, servis satırlarının (etiket + Dokunma … Durdur) tek satıra sığdığı genişliktir; yazı tipi / yakınlaştırmaya göre ölçülür, ilk açılışta da uygulanır.

## 0.26.1 — 2026-11-16
WPF 1.63.3 ile aynı (yalnızca site).
- Cihaz Güncelleme: seçenek satırı etiketleri kısaldı ("swtui servisi" → swtui, "Web servisi" → web, "cron servisi" → cron; tam birim adı ipucunda) ve etiket sütunu 92 → 68 px; servis satırları 440 px'lik varsayılan alana tek satırda sığar.

## 0.26.0 — 2026-11-16
WPF 1.63.0 ile aynı.
- Cihaz Güncelleme → Sistem: yeni **swtui servisi** ve **Web servisi** satırları (Dokunma / Enable / Disable / Başlat / Durdur), seçili tüm cihazlarda toplu çalışır. Enable: açılışta başlasın + hemen başlat; Disable: açılışta başlamasın + hemen durdur; Başlat / Durdur yalnız şimdi (açılış ayarına dokunmaz). Sonuç gerçek duruma (is-enabled / is-active) göre raporlanır; servis cihazda kurulu değilse uyarıyla atlanır. Kurulum (swtui / Web server) da seçiliyse önce kurulum yapılır. "Tümünü seç" bu satırları değiştirmez, "Kaldır" Dokunma'ya alır.
- Ajan: güncelleme seçeneklerine `swtuiService` / `webService` (WPF ile aynı UpdateCoordinator).

## 0.25.2 — 2026-11-16
WPF 1.61.3 ile aynı (yalnızca site).
- YBDB → Cihazlar tablosunda Yoğun bakım hücresinde oda adının solunda bölüm rengi (Odalar / Yataklar ekranıyla aynı renk). Tarayıcının açılır listesindeki seçeneklerde renk gösterilemez.

## 0.25.1 — 2026-11-16
WPF 1.61.2 ile aynı (yalnızca site).
- YBDB → Cihazlar tablosundaki Yoğun bakım / Yatak listeleri normalde düz metin gibi görünür; satırın üzerine gelince ya da satır seçiliyken ince kenarlık ve ok çıkar. Boş oda soluk "—", "Yatak yok" soluk ve italik.

## 0.25.0 — 2026-11-16
WPF 1.60.0 / 1.61.0 TTY dosya paneli web'e taşındı.
- TTY penceresinin solunda **dosya paneli** (başlıktaki klasör düğmesiyle açılır / kapanır, aradaki çizgiden genişlik ayarlanır; ikisi de tarayıcıda hatırlanır): geri / ileri / üst / ev / yenile, tıklanabilir yol (yola tıklayıp yazılabilir, `~` desteklenir; dosya yolu yazılırsa klasörü açılıp dosya seçilir), sütun sıralama (klasörler önce), gizli dosyalar aç / kapat, yer imleri (varsayılan: /home/pi, publish, /etc, /etc/systemd/system).
- Yeni klasör, yeniden adlandır (F2), sil (Delete, onaylı), çoklu seçim (Ctrl / Shift), sağ tık menüsü, yolu kopyala. Metin dosyası çift tıkla TTY1'de `sudo nano` ile açılır; .deb için **Kur** (`sudo apt install -y`, onaylı); "Bu klasörde TTY1'i aç".
- Tarayıcıya özgü farklar: **İndir** dosyayı tarayıcıya indirir (birden çok öğe ya da klasör zip olur); **Yükle** dosya seçici ya da panele sürükle-bırak (aynı adlı dosyalar için üzerine yazma onayı; klasör sürüklenemez); **updateFiles'ten yükle** ajanın updateFiles klasöründen seçtirir; yer imleri tarayıcıda saklanır.
- TTY başlığına **Konsolu temizle** düğmesi (TTY1'e Ctrl+L gönderir).
- Ajan: `/api/control/files/list|stat|mkdir|rename|delete|exists|upload|upload-work|download|close` (SFTP, gerekirse sudo; WPF ile aynı RemoteFiles kodu). Oturum 2 dk kullanılmazsa kapanır.

## 0.24.1 — 2026-11-16
WPF 1.61.1 ile aynı.
- YBDB → Cihazlar tablosuna **Yoğun bakım** ve **Yatak** sütunları: her satırda açılır liste. Oda seçilince yatak listesi o odanın yataklarıyla dolar; yatak seçilince YatakId hemen veritabanına yazılır (satır başkası tarafından değiştirilmişse yazılmaz, uyarı verilir). "— Yatak yok —" YatakId'yi boşaltır. Ajan kodu değişmedi (yalnızca site).

## 0.24.0 — 2026-11-13
WPF 1.55.0–1.59.0 değişiklikleri web'e taşındı (1.58.3 yalnız WPF'e özgü olduğu için hariç).
- Arayüz kompakt: lacivert üst bant yerine sol ikon şeridi (modüller yalnız simge, adı ipucunda; altta tam ekran, kompakt, tema, çıkış). Sayfa başlığı, ajan, SSH ve cihaz listesi ince üst çubukta. Tam ekranda (F) ikon şeridi kalır. Dar ekranda (≤ 900 px) eski üst bant düzeni.
- Cihaz Kontrol → GENEL KONTROL: yeni **Kart | Liste** seçimi (tarayıcıda hatırlanır). Liste görünümünde her cihaz bir satır: yatak / oda, IP, durum, hizmet kareleri (SW, WEB, TUI, CRON; tıklanarak aç / kapat), sıcaklık, CPU, RAM, disk, çalışma süresi ve işlem düğmeleri. Oda grupları ve daralt / genişlet aynen çalışır.
- Kart ve liste satırına **TTY ekranını göster** düğmesi: cihazın konsolu sayfanın üstünde yüzen küçük bir panelde ~1 sn arayla, renkleriyle görünür. TTY1 | TTY2 seçimi (açılışta TTY2 = swtui), duraklat; cihaz başına tek panel, başlıktan sürüklenir, sağ alttan genişletilir.
- TTY1'e yazılabilir: ekrana tıklayıp doğrudan yazın (Enter, oklar, Tab, F1–F12, Ctrl+harf, Alt+harf; ör. Alt+R gibi bash kısayolları; Ctrl+V yapıştırır) ya da alttaki kutuya komut yazıp Enter. Tuşlar cihazda konsolun girişine konur (TIOCSTI, sudo ile); monitörde açık ekran değişmez. Cihazda python3 gerekir. Ajan: `/api/control/tty/read|send|close` (SSH bağlantısı panel kapanınca ya da 30 sn kullanılmayınca kapanır).
- Cihaz Kontrol kartı kompakt: sıcaklık · çalışma süresi (bilgi renginde) tek satır; işlemci / bellek / depolama yüzde + kullanılan/toplam; son okuma saati düğmelerle aynı satırda. AĞ bölümü kart başına açılır/kapanır, araç çubuğundaki "Ağ ayrıntıları" hepsini birden değiştirir.
- Durum kareleri iki grupta: HİZMETLER (SW, WEB, TUI, CRON) ve SİSTEM (LOGIN, HDMI, USB). Durum arka plan rengiyle: yeşil çalışıyor, gri durmuş, soluk bordo kurulu değil, sarı uyarı (ör. açılışta etkin ama durmuş / geçici), kırmızı hata; ayrıntı ipucunda. USB listesi USB karesinin ipucunda. SerialWorker kurulu değilse "yok" olarak ayırt edilir.
- SW, WEB, TUI ve CRON karelerine tıklanarak servis kalıcı olarak açılır / kapatılır (onay sorulur; SerialWorker kapatılırken veri gönderilmeyeceği ayrıca uyarılır). LOGIN karesi raspi-config otomatik girişini değiştirir (B1/B2 konsol, B3/B4 masaüstü), kartta "yeniden başlatma gerekli" uyarısı kalır. Sonuç gerçek son duruma göre raporlanır, ardından kart yenilenir. Ajan: yeni aç / kapat işlemleri ve WPF ile aynı durum okuması (SW/WEB/TUI açılış ayarı, LOGIN).
- Disk ve RAM doluluğu: %90 ve üstü sarı, %95 ve üstü kırmızı + ⚠; disk dolmak üzereyse ipucunda ne yapılacağı yazar.
- GENEL KONTROL çubuğu yalnız simge: Otomatik yenile, İsimleri gizle ve Ağ ayrıntıları açık / kapalı simge düğmesi (açıkken vurgulu, ipucu durumu da yazar); Cihaz | Hasta, toplu SerialWorker yeniden başlatma ve toplu yeniden başlatma simge.
- Ping Kontrol: "Tüm odaları daralt / genişlet" düğmesi.
- YBDB Odalar: odalar ve yataklar tabloları yoğun bakıma (bölüm) göre gruplu, başlıklar tıklanarak katlanır; "Tüm yoğun bakımları daralt / genişlet" düğmesi. Açık/kapalı durumu yenilemede korunur.
- Cihaz Güncelleme listesi: işaret grubuna "Yalnız hatalıları işaretle" simge düğmesi. DURUM ya da VERSİYON sütununda hata olanlar (Hata, SSH yok, SSH bağlanamadı) işaretlenir, diğerlerinin işareti kalkar; hatalı cihaz yoksa pasif.

## 0.23.1 — 2026-11-13
- Cihaz Güncelleme listesi: YATAK ID, wlan0 ve eth0 (ve IP) hücrelerine çift tıklayınca düzenleme kutusu açılmıyordu. Her tıklama tabloyu yeniden çizdiği için çift tıklama olayı eski hücreye gidiyordu; düzenleme artık ikinci tıklamada başlıyor.

## 0.23.0 — 2026-11-11
- Cihaz Güncelleme → swtui: swtui arka planda tmux içinde çalıştığı için, cihazda tmux yoksa swtui'den önce `updateFiles\tmux\*.deb` paketlerinden çevrimdışı kurulur. Kuruluysa dokunulmaz; paketlerden yalnızca cihazda kurulu olmayanlar kurulur (kütüphaneler eski sürüme düşmez). Ayrı bir tmux seçeneği yoktur.
- swtui kurulumundan sonra `swtui --durum` okunur: arka planda çalışmıyorsa artık yeşil "kuruldu" yerine sarı uyarı gösterilir.

## 0.22.3 — 2026-11-11
- Cihaz Güncelleme: "Tümünü işaretle" / "Temizle" bağlantıları, diğer araç düğmeleriyle aynı boyda tek çerçeveli ikon grubuna dönüştü; yapılacak iş yoksa (hepsi işaretli / hiçbiri işaretli değil) ilgili düğme soluk ve devre dışı.

## 0.22.2 — 2026-11-11
- Cihaz Güncelleme: 1150–1500 px genişlikteki ekranlarda cihaz listesi kartı sağdaki Oturum / Güncellemeler panelinin altına taşıyordu; tablo artık kendi içinde kayar.
- YBDB → Cihazlar → Toplu ekle: dar ekranda (≤1400 px) alanlar yan yana ve içeriğe göre genişlikte; Adi alanı 15 harflik ada göre açılır, sağ alt köşeden elle daraltılıp genişletilebilir.
- YBDB Odalar: oda ve yatak kartları her zaman aynı yükseklikte; filtreler dar ekranda iki satıra inse de alt kenarlar hizalı, tablolar kalan alanı doldurur.
