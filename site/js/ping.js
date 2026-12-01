// Ping Kontrol modülü: Excel'deki cihazlara ping, SSH portu ve MAC kontrolü (WPF PingView karşılığı).
import { api, stream } from "./api.js";
import { $, $$, esc, debounce, toast, copyText, downloadCsv, sortCompare, ipFilter, gridButton, ICONS } from "./util.js";
import { showText, openBackups, openHistory, openConsistency, openBulkCommand, buildServiceReport } from "./pingtools.js";

const ROOM_COLORS = ["#3B82F6", "#10B981", "#F59E0B", "#A855F7", "#EC4899", "#14B8A6", "#EF4444", "#84CC16"];
const DASH = "—";
const isIpv4 = (s) => { const p = String(s || "").trim().split("."); return p.length === 4 && p.every((x) => /^\d{1,3}$/.test(x) && +x <= 255); };

const COLUMNS = [
  { key: "yatak", label: "Yatak", sort: (r) => r.yatak },
  { key: "yatakId", label: "Yatak ID", sort: (r) => r.yatakId },
  { key: "bedId", label: "Okunan yatak ID", sort: (r) => bedSort(cell(r, "bedId").text) },
  { key: "ip", label: "IP", sort: (r) => r.ip },
  { key: "mac", label: "MAC (Excel)", sort: (r) => r.mac },
  { key: "ping", label: "Ping", sort: (r) => (r.res ? r.res.pingSort : Number.MAX_SAFE_INTEGER) },
  { key: "ssh", label: "SSH", sort: (r) => cell(r, "ssh").text },
  { key: "sshb", label: "SSH yanıtı", sort: (r) => cell(r, "sshBanner").text },
  { key: "dmac", label: "Cihaz MAC", sort: (r) => cell(r, "mac").text },
  { key: "vendor", label: "Üretici", sort: (r) => cell(r, "vendor").text },
  { key: "status", label: "Durum", sort: (r) => cell(r, "status").text },
  { key: "reason", label: "Açıklama", sort: (r) => reasonOf(r) },
];

/** AÇIKLAMA sütunu: yatak ID okunamadıysa sebebi (WPF 1.71). */
const reasonOf = (r) => (r.state === "done" ? r.res?.bedReason || "" : "");
/** "Yatak YDYB-28 (192.168.1.181)"; yatak adı yoksa yalnızca IP. */
const who = (r) => (r.yatak ? `${r.yatak} (${r.ip})` : r.ip);
const BED_FIXABLE = ["mismatch", "999", "unread"];

const FILTERS = [
  { id: "all", label: "Tümü", cls: "" },
  { id: "ok", label: "Ulaşılan", cls: "ok" },
  { id: "noreply", label: "Yanıt yok", cls: "warn" },
  { id: "mismatch", label: "MAC uyuşmuyor", cls: "err" },
  { id: "problems", label: "Sorunlu", cls: "err" },
];

/** Okunan yatak ID sıralaması: sayılar sayı olarak, "Okunamadı" / "—" en sona (sortCompare boşları sona atar). */
const bedSort = (t) => (/^\d+$/.test(t) ? +t : "");

/** Hücre içi kopyala düğmesi; yalnızca geçerli MAC adresinde çıkar. */
const copyBtn = (mac, act, title) => /^[0-9A-F]{2}([:-][0-9A-F]{2}){5}$/i.test(mac || "")
  ? `<button class="copy-ip" data-act="${act}" title="${title}">${ICONS.copy}</button>` : "";

/** Satırın ekranda görünen hücresi (durum: bekliyor / çalışıyor / iptal / sonuç). */
function cell(r, col) {
  const R = r.res;
  switch (r.state) {
    case "pending": return { text: "Bekleniyor", sev: "muted", source: "" };
    case "running":
      if (col === "ping") return { text: "…", sev: "muted" };
      if (col === "status") return { text: "Kontrol ediliyor", sev: "info" };
      return { text: "Bekleniyor", sev: "muted", source: "" };
    case "cancelled":
      if (col === "ping") return { text: "İptal", sev: "muted" };
      if (col === "status") return { text: "İptal edildi", sev: "warn" };
      return { text: DASH, sev: "muted", source: "" };
    case "error":
      if (col === "status") return { text: r.error || "Hata", sev: "error" };
      return { text: DASH, sev: "muted", source: "" };
  }
  if (!R) return col === "status" ? { text: "", sev: "none" } : { text: DASH, sev: "muted", source: "" };
  return R[col] ?? { text: DASH, sev: "muted", source: "" };     // eski ajan bu sütunu göndermez
}

export function createPing(ctx) {
  const root = document.createElement("div");
  root.className = "stack";

  // ── Durum ───────────────────────────────────────────────────
  let rows = [];
  let rooms = [];                     // [{title, idx, collapsed}]
  let fileName = "";
  let running = false;
  let done = 0, total = 0, changedCount = 0;
  let runId = null, abortCtl = null;
  let filter = "all";
  let search = "";
  let sort = { key: null, dir: 1 };
  let lastRunInfo = "";
  let monitorTimer = null;
  let cfg = { checkSsh: false, checkSshBanner: false, checkMac: false, checkVendor: false, sshMacFallback: false, checkBedId: false, monitorIntervalMin: 5, notifyOnChange: true, oui: "" };
  let events = [];                    // izleme taramasındaki değişiklikler (bildirim)

  // ── İskelet ─────────────────────────────────────────────────
  root.innerHTML = `
    <section class="card">
      <div class="card-h">Tarama</div>
      <div class="card-b">
        <!-- Başlat / CSV ve özet hapları (tıklanınca tabloyu filtreler); dar ekranda alt satıra kayar -->
        <div class="row tight">
          <button class="btn primary" id="pStart">${ICONS.play} <span>Kontrolü başlat</span></button>
          <button class="btn" id="pExport">${ICONS.down} CSV</button>
          ${gridButton()}
          <button class="btn ib" id="pFixBeds" title="Yatak ID'leri düzelt · işaretli satırlarda farklı / 999 / okunamamış yatak ID'yi Excel'dekiyle cihaza yazar">${ICONS.pencil}</button>
          <button class="btn ib" id="pToUpdate" title="Sorunlu cihazları Cihaz Güncelleme'ye gönder (yalnızca onlar işaretlenir)">${ICONS.send}</button>
          <button class="btn ib" id="pConsistency" title="Tutarlılık raporu · Excel, cihazdaki yatak ID ve YBDB karşılaştırması">${ICONS.checkAll}</button>
          <button class="btn ib" id="pBulk" title="Toplu komut · işaretli cihazlarda SSH komutu çalıştır">${ICONS.term}</button>
          <button class="btn ib" id="pReport" title="Servis raporu (HTML; tarayıcıda Yazdır → PDF)">${ICONS.list}</button>
          <span style="margin-right:12px"></span>
          <span class="spills" id="pTiles"></span>
          <span class="spacer" style="flex:1"></span>
          <label class="chk"><input type="checkbox" id="oMonitor"> <span id="oMonitorText">İzleme modu</span></label>
          <label class="chk" title="İzleme modunda bir cihaz düşünce / geri gelince, yatak ID değişince, MAC uyuşmazlığı ya da SSH kapanınca tarayıcı bildirimi gösterir"><input type="checkbox" id="oNotify"> Değişince bildir</label>
        </div>
        <div class="progress" style="margin-top:12px"><div id="pBar"></div></div>
        <div class="sm muted" style="margin-top:6px"><span id="pStatus">Hazır</span> · <b id="pFile">Cihaz listesi seçilmedi</b> <span id="pFileSub">— üst banttaki "Cihaz listesi" düğmesinden Excel seçin.</span></div>
        <hr class="divider" style="margin:12px 0">
        <div class="row" style="gap:20px">
          <span class="sm muted">Kontroller</span>
          <label class="chk"><input type="checkbox" id="oSsh"> SSH portu (22)</label>
          <label class="chk" title="Port 22 açıkken sshd gerçekten cevap veriyor mu (karşılama satırı, 1,5 sn).&#10;Port açık ama yanıt yoksa cihaza SSH ile bağlanılamaz; güncelleme bu cihazda başarısız olur."><input type="checkbox" id="oSshB"> SSH yanıtı</label>
          <label class="chk"><input type="checkbox" id="oMac"> MAC adresi</label>
          <label class="chk" title="ARP'den MAC okunamazsa SSH ile cihazdan okur"><input type="checkbox" id="oFallback"> SSH ile MAC (yedek)</label>
          <label class="chk"><input type="checkbox" id="oVendor"> Üretici</label>
          <label class="chk" title="Cihazdaki JsonSettings.json'dan YatakId SSH ile okunur ve Excel'deki yatak ID ile karşılaştırılır.&#10;Yeşil: aynı · Bordo: farklı (sorunlu sayılır) · Mavi: 999"><input type="checkbox" id="oBedId"> Yatak ID</label>
          <span class="sm muted">SSH kullanıcı / şifre: üst banttaki <b>SSH</b> düğmesinden (tüm modüller için ortak)</span>
        </div>
      </div>
    </section>

    <div class="ping-split" id="pSplit">
    <section class="card">
      <div class="card-b row" style="padding-bottom:12px">
        <!-- Elle IP ekleme (Excel'de olmayan cihaz): ortak IP kuralı (util.js ipFilter) -->
        <span class="row tight"><input type="text" id="pNewIp" class="mono-input" placeholder="IP adresi" style="width:150px" autocomplete="off"
          title="Listede olmayan bir cihazı ekleyin: IP yazıp Enter ya da + (Oda belirtilmemiş grubuna eklenir)">
        <button class="btn ib" id="pAddIp" title="Ekle · IP'yi listeye ekle">${ICONS.plus}</button></span>
        <button class="btn ib" id="pToggleRooms" title="Tüm odaları daralt / genişlet">${ICONS.chevrons}</button>
        <input type="search" id="pSearch" placeholder="Ara: oda, yatak, IP, MAC…  (Ctrl+F)" style="width:340px;max-width:100%">
        <span class="sm muted" id="pCount"></span>
        <span class="spacer" style="flex:1"></span>
        <span class="sm muted">Sürekli ping için satıra çift tıklayın</span>
      </div>
      <div class="table-wrap"><table class="fixed" data-cols="ping" style="min-width:1880px">
        <colgroup><col style="width:44px"><col style="width:120px"><col style="width:80px"><col style="width:130px"><col style="width:130px"><col style="width:150px"><col style="width:96px"><col style="width:80px"><col style="width:110px"><col style="width:170px"><col><col style="width:150px"><col style="width:240px"><col style="width:280px"></colgroup>
        <thead><tr id="pHead"></tr></thead>
        <tbody id="pBody"></tbody>
      </table></div>
    </section>

    <!-- Sürekli ping ("ping ip -t"): her IP bir sekme; ping ajanda atılır, satırlar saniyede bir alınır -->
    <aside class="card lp" id="lpPanel" hidden>
      <div class="card-h row" style="justify-content:space-between">Sürekli ping
        <button class="lp-x" id="lpCloseAll" title="Tüm sürekli pingleri kapat">✕</button></div>
      <div class="lp-tabs" id="lpTabs" role="tablist"></div>
      <div class="lp-bar">
        <span class="lp-stat" id="lpStat"></span>
        <span class="spacer" style="flex:1"></span>
        <button class="btn mini" id="lpToggle"></button>
        <button class="btn mini" id="lpClear" title="Ekranı temizle (ping sürer)">Temizle</button>
        <button class="btn mini icon-only" id="lpCopy" title="Çıktıyı kopyala">${ICONS.copy}</button>
      </div>
      <div class="lp-con" id="lpCon"></div>
      <div class="lp-add">
        <input type="text" id="lpNew" placeholder="Başka IP / ad…" autocomplete="off">
        <button class="btn mini ib" id="lpAdd" title="Ekle · IP / adı izlemeye ekle (Enter)">${ICONS.plus}</button>
      </div>
    </aside>
    </div>`;

  const q = (id) => $("#" + id, root);
  const el = {
    file: q("pFile"), fileSub: q("pFileSub"),
    start: q("pStart"), export: q("pExport"), bar: q("pBar"), status: q("pStatus"),
    ssh: q("oSsh"), sshb: q("oSshB"), mac: q("oMac"), vendor: q("oVendor"), fallback: q("oFallback"), bedId: q("oBedId"),
    monitor: q("oMonitor"), monitorText: q("oMonitorText"), notify: q("oNotify"),
    tiles: q("pTiles"), search: q("pSearch"), count: q("pCount"), head: q("pHead"), body: q("pBody"),
  };

  // ── Ayarlar (ajanda saklanır) ───────────────────────────────
  async function loadSettings() {
    try { cfg = await api("/api/settings/ping"); } catch { return; }
    el.ssh.checked = cfg.checkSsh; el.sshb.checked = !!cfg.checkSshBanner; el.mac.checked = cfg.checkMac; el.vendor.checked = cfg.checkVendor;
    el.fallback.checked = cfg.sshMacFallback; el.bedId.checked = !!cfg.checkBedId; el.notify.checked = cfg.notifyOnChange !== false;
    el.monitorText.textContent = `İzleme modu (her ${cfg.monitorIntervalMin} dk)`;
    updateStatus();
  }

  const saveSettings = debounce(async () => {
    const body = {
      checkSsh: el.ssh.checked, checkSshBanner: el.sshb.checked, checkMac: el.mac.checked,
      checkVendor: el.vendor.checked, sshMacFallback: el.fallback.checked, checkBedId: el.bedId.checked,
      notifyOnChange: el.notify.checked,
    };
    try {
      await api("/api/settings/ping", { method: "PUT", body });
      Object.assign(cfg, body);
    } catch (e) { toast("Ayarlar kaydedilemedi: " + e.message); }
  }, 500);

  [el.ssh, el.sshb, el.mac, el.vendor, el.fallback, el.bedId, el.notify].forEach((c) => c.addEventListener("change", () => { syncOptionDeps(); saveSettings(); }));
  // Bildirim izni yalnızca kullanıcı kutuyu açınca istenir (tarayıcılar sayfa açılışında istemeye izin vermez)
  el.notify.addEventListener("change", () => {
    if (el.notify.checked && "Notification" in window && Notification.permission === "default") Notification.requestPermission();
  });

  function syncOptionDeps() {
    // "SSH ile MAC" yalnızca MAC ve SSH açıkken anlamlı (WPF ile aynı mantık)
    el.fallback.disabled = !(el.mac.checked && el.ssh.checked);
  }

  // ── Liste yükleme ───────────────────────────────────────────
  function setDevices(devices) {
    if (running) { toast("Kontrol sürerken liste değiştirilemez."); return false; }
    const map = new Map();
    rooms = [];
    rows = devices.rows.map((d, id) => {
      const key = d.oda.toLocaleLowerCase("tr");
      if (!map.has(key)) { map.set(key, rooms.length); rooms.push({ title: d.oda || "(Oda belirtilmemiş)", idx: rooms.length, collapsed: false }); }
      return { ...d, id, room: map.get(key), checked: true, state: "idle", res: null, optKey: null, changed: false, error: "" };
    });
    fileName = devices.fileName;
    lastRunInfo = "";
    el.file.textContent = fileName || "Cihaz listesi seçilmedi";
    el.fileSub.textContent = fileName
      ? `— ${rows.length} cihaz · ${rooms.length} grup`
      : `— üst banttaki "Cihaz listesi" düğmesinden Excel seçin.`;
    stopMonitorIfEmpty();
    updateUi();
    render();
    return true;
  }

  // ── Kontrol çalıştırma ──────────────────────────────────────
  const optKey = () => `${el.ssh.checked}|${el.sshb.checked}|${el.mac.checked}|${el.fallback.checked}|${el.bedId.checked}`;

  // ── Elle IP ekleme / satırı kaldırma (WPF PingViewModel.AddIp / RemoveItem) ──
  const newIp = q("pNewIp");
  ipFilter(newIp, "ip");
  function addIp() {
    const ip = newIp.value.trim();
    if (running) { toast("Kontrol sürerken IP eklenemez."); return; }
    if (!isIpv4(ip)) { toast("Geçerli bir IP girin."); return; }
    if (rows.some((r) => r.ip === ip)) { toast(`${ip} zaten listede.`); return; }
    let room = rooms.findIndex((x) => x.title === "(Oda belirtilmemiş)");
    if (room < 0) { room = rooms.length; rooms.push({ title: "(Oda belirtilmemiş)", idx: room, collapsed: false }); }
    rows.push({ oda: "", yatak: "", yatakId: "", ip, ipSort: 0, mac: "", macInvalid: false,
      id: rows.length, room, checked: true, state: "idle", res: null, optKey: null, changed: false, error: "" });
    newIp.value = "";
    updateUi(); render();
    el.status.textContent = `${ip} eklendi`;
  }
  q("pAddIp").addEventListener("click", addIp);
  // Tüm odaları daralt / genişlet: açık oda varsa hepsi kapanır, yoksa hepsi açılır (WPF 1.55)
  q("pToggleRooms").addEventListener("click", () => {
    const anyOpen = rooms.some((r) => !r.collapsed);
    rooms.forEach((r) => { r.collapsed = anyOpen; });
    render();
  });
  newIp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addIp(); } });

  function removeRow(r) {
    if (running) { toast("Kontrol sürerken satır kaldırılamaz."); return; }
    rows = rows.filter((x) => x !== r);
    rows.forEach((x, i) => { x.id = i; });            // satır kimliği = dizideki sıra (akıştaki id ile eşleşir)
    updateUi(); render();
  }

  async function runChecks(list, reset) {
    if (running || list.length === 0) return;
    running = true; done = 0; total = list.length; changedCount = 0; runId = null;
    abortCtl = new AbortController();
    const key = optKey();
    if (reset) list.forEach((r) => { r.state = "pending"; });
    // Seçenekler ve SSH bilgisi kaydedilmeden başlamasın (ajan kayıtlı değerleri okur)
    await saveSettings.flush();
    await ctx.flushSsh?.();
    updateUi(); render();

    try {
      await stream("/api/ping/run", { rows: list.map((r) => ({ id: r.id, ip: r.ip, mac: r.mac, yatakId: r.yatakId })), quiet: !reset }, (m) => onMessage(m, key, reset), abortCtl.signal);
    } catch (e) {
      if (e.name !== "AbortError") {
        toast("Kontrol kesildi: " + e.message);
        list.forEach((r) => { if (r.state === "pending" || r.state === "running") { r.state = "error"; r.error = "Bağlantı koptu"; } });
      }
    } finally {
      const cancelled = abortCtl?.signal.aborted || list.some((r) => r.state === "cancelled");
      running = false; abortCtl = null; runId = null;
      const t = new Date().toLocaleTimeString("tr-TR");
      lastRunInfo = cancelled ? `Son tarama ${t} iptal edildi`
        : `Son tarama ${t}` + (changedCount > 0 ? ` · ${changedCount} cihazda değişiklik` : "");
      notifyEvents(!reset);
      updateUi(); render();
    }
  }

  // ── İzleme bildirimleri (WPF "Değişince bildir") ────────────
  /** Önceki ve yeni sonuç arasındaki önemli değişiklikler. */
  function collectEvents(r, prev, now) {
    const w = `${r.oda ? r.oda + " / " : ""}${r.yatak || r.ip}`;
    if (prev.pingOk === true && now.pingOk === false) events.push({ warn: true, text: `${w}: yanıt vermiyor` });
    else if (prev.pingOk === false && now.pingOk === true) events.push({ warn: false, text: `${w}: yeniden yanıt veriyor` });
    if (prev.deviceBedId != null && now.deviceBedId != null && prev.deviceBedId !== now.deviceBedId)
      events.push({ warn: true, text: `${w}: yatak ID ${prev.deviceBedId} → ${now.deviceBedId}` });
    if (prev.macMatch !== false && now.macMatch === false) events.push({ warn: true, text: `${w}: MAC Excel'le uyuşmuyor` });
    if (prev.sshOpen === true && now.sshOpen === false && now.pingOk === true) events.push({ warn: true, text: `${w}: SSH kapandı` });
  }

  function notifyEvents(fromMonitor) {
    const ev = events; events = [];
    if (!fromMonitor || !el.notify.checked || ev.length === 0) return;
    const title = `Ping izleme: ${ev.length} değişiklik`;
    const body = ev.slice(0, 4).map((e) => e.text).join("\n") + (ev.length > 4 ? `\n+${ev.length - 4} değişiklik daha` : "");
    if ("Notification" in window && Notification.permission === "granted") {
      try { new Notification(title, { body, tag: "rbox-ping", requireInteraction: ev.some((e) => e.warn) }); return; } catch { /* aşağıda */ }
    }
    toast(`${title} — ${body.replace(/\n/g, " · ")}`, 8000);
  }

  function onMessage(m, key, reset) {
    if (m.type === "start") { runId = m.runId; return; }
    const r = rows[m.id];
    if (m.type === "running") { if (reset && r) r.state = "running"; }
    else if (m.type === "cancelled") { if (r) { r.state = "cancelled"; r.res = null; r.changed = false; done++; } }
    else if (m.type === "item") {
      if (!r) return;
      if (m.error) { r.state = "error"; r.error = m.status.text; r.res = null; r.changed = false; }
      else {
        r.changed = !!r.res && r.optKey === key && r.res.signature !== m.signature;
        if (r.changed) changedCount++;
        if (!reset && r.res) collectEvents(r, r.res, m);
        r.res = m; r.optKey = key; r.state = "done";
      }
      done++;
    }
    scheduleRender();
  }

  let raf = 0;
  function scheduleRender() {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; updateUi(); render(); });
  }

  async function startStop() {
    if (running) {
      el.status.textContent = "Durduruluyor…";
      if (runId) api("/api/ping/cancel?id=" + runId, { method: "POST" }).catch(() => {});
      return;
    }
    if (rows.length === 0) { toast("Önce üst banttaki \"Cihaz listesi\" düğmesinden bir Excel dosyası seçin."); return; }
    const list = checkedRows();
    if (list.length === 0) { toast("Kontrol edilecek cihaz seçilmedi. Tablodaki kutulardan cihaz ya da oda işaretleyin.", 4000); return; }
    runChecks(list, true);
  }

  // Kontrol ve izleme modu yalnızca işaretli cihazlara ping atar; satırdaki düğmeler seçimden bağımsızdır.
  const checkedRows = () => rows.filter((r) => r.checked);
  el.start.addEventListener("click", startStop);

  // ── İzleme modu ─────────────────────────────────────────────
  el.monitor.addEventListener("change", () => {
    clearInterval(monitorTimer); monitorTimer = null;
    if (el.monitor.checked) {
      if (rows.length === 0) { toast("İzleme modu için önce bir Excel dosyası seçin."); el.monitor.checked = false; return; }
      monitorTimer = setInterval(() => { if (!running) runChecks(checkedRows(), false); }, cfg.monitorIntervalMin * 60_000);
      if (!running) runChecks(checkedRows(), false);
    }
    updateStatus();
  });
  function stopMonitorIfEmpty() {
    if (rows.length === 0 && monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; el.monitor.checked = false; }
  }

  // ── Filtre, arama, sıralama ─────────────────────────────────
  const macKey = (s) => (s || "").replace(/[:\-.\s]/g, "").toUpperCase();

  function passes(r) {
    const R = r.res;
    const modeOk = {
      all: true,
      ok: R?.pingOk === true,
      noreply: R?.pingOk === false,
      mismatch: R?.macMatch === false,
      problems: !R || R.hasProblem,
    }[filter];
    if (!modeOk) return false;

    const s = search.trim().toLocaleLowerCase("tr");
    if (!s) return true;
    const dm = R?.mac?.text && R.mac.text !== DASH ? R.mac.text : "";
    const bed = /^\d+$/.test(R?.bedId?.text || "") ? R.bedId.text : "";
    const hay = [rooms[r.room].title, r.yatak, r.yatakId, bed, r.ip, r.mac, dm].join("\n").toLocaleLowerCase("tr");
    if (hay.includes(s)) return true;
    const mk = macKey(search);
    return mk.length >= 4 && (macKey(r.mac).includes(mk) || macKey(dm).includes(mk));
  }

  function visibleRows() {
    let list = rows.filter(passes);
    const col = COLUMNS.find((c) => c.key === sort.key);
    list.sort((a, b) => {
      if (a.room !== b.room) return a.room - b.room;          // gruplar Excel sırasında kalır
      if (!col) return a.id - b.id;
      return sortCompare(col.sort(a), col.sort(b), sort.dir) || a.id - b.id;
    });
    return list;
  }

  el.search.addEventListener("input", debounce(() => { search = el.search.value; render(); }, 120));
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && root.offsetParent !== null) {
      e.preventDefault(); el.search.focus(); el.search.select();
    }
  });

  el.head.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-k]"); if (!th) return;
    sort = sort.key === th.dataset.k ? { key: th.dataset.k, dir: -sort.dir } : { key: th.dataset.k, dir: 1 };
    render();
  });

  el.tiles.addEventListener("click", (e) => {
    const t = e.target.closest("[data-f]"); if (!t) return;
    filter = filter === t.dataset.f ? "all" : t.dataset.f; render();
  });

  // ── Çizim ───────────────────────────────────────────────────
  function badge(c) {
    if (!c.text) return "";
    return `<span class="badge sev-${c.sev}">${esc(c.text)}</span>`;
  }

  function stats() {
    return {
      ok: rows.filter((r) => r.res?.pingOk === true).length,
      noreply: rows.filter((r) => r.res?.pingOk === false).length,
      mismatch: rows.filter((r) => r.res?.macMatch === false).length,
      problems: rows.filter((r) => r.res?.hasProblem).length,
    };
  }

  function render() {
    // Üst kutucuklar
    const s = stats();
    const tile = (id, label, n, cls, tip) =>
      `<button class="spill ${cls}" data-f="${id}" aria-pressed="${filter === id}" title="${tip}">${cls ? "<i></i>" : ""}<span class="l">${label}</span><b>${n}</b></button>`;
    el.tiles.innerHTML =
      tile("all", "Toplam", rows.length, "", "Tüm cihazları göster") + tile("ok", "PING OK", s.ok, "ok", "Yalnızca ping yanıtı verenler") +
      tile("noreply", "Yanıt yok", s.noreply, "warn", "Yalnızca yanıt vermeyenler") +
      tile("mismatch", "MAC uyuşmazlığı", s.mismatch, "err", "Yalnızca MAC'i Excel'le uyuşmayanlar") +
      tile("problems", "Sorunlu", s.problems, "err", "Yalnızca sorunlu cihazlar");

    // Başlık
    const nChecked = rows.filter((r) => r.checked).length;
    const allState = nChecked === 0 ? false : nChecked === rows.length ? true : null;
    el.head.innerHTML = `<th style="cursor:default"><input type="checkbox" id="pAllBox" ${allState ? "checked" : ""} ${running ? "disabled" : ""}
        title="Tümünü seç / kaldır (yalnızca seçili cihazlar kontrol edilir)"></th>` +
      COLUMNS.map((c) =>
      `<th data-k="${c.key}">${c.label}${sort.key === c.key ? `<span class="arr">${sort.dir > 0 ? "▲" : "▼"}</span>` : ""}</th>`).join("") + "<th></th>";
    const allBox = $("#pAllBox", el.head); if (allBox) allBox.indeterminate = allState === null;

    const list = visibleRows();
    el.count.textContent = rows.length ? `${list.length} / ${rows.length} satır` : "";

    if (rows.length === 0) {
      el.body.innerHTML = `<tr><td class="empty" colspan="${COLUMNS.length + 2}">Cihaz listesi yok.<br>Yukarıdan bir Excel dosyası seçin ya da buraya sürükleyin.</td></tr>`;
      return;
    }
    if (list.length === 0) {
      el.body.innerHTML = `<tr><td class="empty" colspan="${COLUMNS.length + 2}">Filtreye uyan satır yok.</td></tr>`;
      return;
    }

    let html = "", lastRoom = -1;
    for (const r of list) {
      const room = rooms[r.room];
      if (r.room !== lastRoom) {
        lastRoom = r.room;
        const members = rows.filter((x) => x.room === r.room);
        const prob = members.filter((x) => x.res?.hasProblem).length;
        const mc = members.filter((x) => x.checked).length;
        // Oda kutusu satırlardaki kutuyla aynı sütunda; karışıksa yarı dolu (indeterminate, aşağıda atanır)
        html += `<tr class="group" data-room="${r.room}" style="cursor:pointer">
          <td><input type="checkbox" data-roomcheck="${r.room}" ${mc === members.length ? "checked" : ""} data-mixed="${mc > 0 && mc < members.length ? 1 : 0}"
            ${running ? "disabled" : ""} title="Bu odadaki tüm cihazları seç / kaldır"></td><td colspan="${COLUMNS.length + 1}">
          <span class="gchip" style="background:${ROOM_COLORS[r.room % ROOM_COLORS.length]}"></span>${room.collapsed ? "▸" : "▾"} ${esc(room.title)}
          <span class="gcount">${members.length} cihaz${mc < members.length ? ` · ${mc} seçili` : ""}${prob ? ` · <span class="txt-error">${prob} sorunlu</span>` : ""}</span></td></tr>`;
      }
      if (room.collapsed) continue;

      const bed = cell(r, "bedId");
      const bedHtml = bed.sev.startsWith("bed-") ? `<span class="badge ${bed.sev}">${esc(bed.text)}</span>`
        : `<span class="mono ${bed.sev === "muted" ? "txt-muted" : ""}">${esc(bed.text)}</span>`;
      const ping = cell(r, "ping"), ssh = cell(r, "ssh"), sshb = cell(r, "sshBanner"), dm = cell(r, "mac"), ven = cell(r, "vendor"), st = cell(r, "status");
      html += `<tr class="item${r.changed ? " changed" : ""}${r.checked ? "" : " off"}" data-id="${r.id}">
        <td><input type="checkbox" data-check ${r.checked ? "checked" : ""} ${running ? "disabled" : ""}></td>
        <td>${esc(r.yatak) || DASH}</td>
        <td>${esc(r.yatakId) || DASH}</td>
        <td title="${esc(bed.tip || "")}">${bedHtml}</td>
        <td class="mono"><span class="ipcell">${esc(r.ip)}<button class="copy-ip" data-act="copy" title="IP adresini kopyala">${ICONS.copy}</button></span></td>
        <td class="mono ${r.macInvalid ? "txt-error" : ""}" title="${r.macInvalid ? "Geçersiz MAC" : ""}"><span class="ipcell">${esc(r.mac) || DASH}${copyBtn(r.mac, "copyxmac", "Excel'deki MAC'i kopyala")}</span></td>
        <td>${badge(ping)}</td>
        <td>${badge(ssh)}</td>
        <td title="${esc(sshb.tip || "")}">${badge(sshb)}</td>
        <td class="mono ${dm.sev === "error" ? "txt-error" : dm.sev === "muted" ? "txt-muted" : ""}"><span class="ipcell">${esc(dm.text)}${copyBtn(dm.text, "copydmac", "Cihaz MAC'ini kopyala")}</span>${dm.source ? `<span class="src">${dm.source}</span>` : ""}</td>
        <td class="${ven.sev === "warn" ? "" : ven.sev === "muted" ? "txt-muted" : ""}">${ven.sev === "warn" ? badge(ven) : esc(ven.text)}</td>
        <td>${badge(st)}${r.changed ? ' <span class="badge sev-warn" title="Önceki taramaya göre değişti">değişti</span>' : ""}</td>
        <td class="sm reason" title="${esc(reasonOf(r))}">${esc(reasonOf(r))}</td>
        <td class="actions">
          <button class="btn icon" data-act="more" title="Diğer işlemler: yatak ID düzelt, JsonSettings, yedekler, geçmiş (sağ tık da açar)">${ICONS.list}</button>
          <button class="btn icon" data-act="live" title="Sürekli ping (ping -t) — sağ panelde açılır">${ICONS.ping}</button>
          <button class="btn icon" data-act="recheck" title="Yeniden kontrol et">${ICONS.redo}</button>
          <button class="btn icon" data-act="copy" title="IP'yi kopyala">${ICONS.copy}</button>
          <button class="btn icon" data-act="copymac" title="MAC'i kopyala (cihazdan okunan, yoksa Excel'deki)">${ICONS.chip}</button>
          <button class="btn icon" data-act="ssh" title="SSH ile bağlan (sunucuda terminal açar)">${ICONS.term}</button>
          <button class="btn icon" data-act="web" title="Tarayıcıda aç">${ICONS.globe}</button>
          <button class="btn icon" data-act="remove" title="Listeden kaldır (Excel dosyasına dokunulmaz)">${ICONS.trash}</button>
        </td></tr>`;
    }
    el.body.innerHTML = html;
    $$("input[data-mixed='1']", el.body).forEach((i) => { i.indeterminate = true; });
  }

  el.head.addEventListener("change", (e) => {
    if (e.target.id !== "pAllBox" || running) return;
    rows.forEach((r) => (r.checked = e.target.checked)); updateUi(); render();
  });

  el.body.addEventListener("change", (e) => {
    if (running) return;
    if (e.target.matches("input[data-roomcheck]")) {
      const room = +e.target.dataset.roomcheck;
      rows.forEach((r) => { if (r.room === room) r.checked = e.target.checked; });
    } else if (e.target.matches("input[data-check]")) {
      rows[+e.target.closest("tr").dataset.id].checked = e.target.checked;
    } else return;
    updateUi(); render();
  });

  el.body.addEventListener("click", async (e) => {
    if (e.target.matches("input[type=checkbox]")) return;         // seçim kutusu: odayı açıp kapatmasın
    const g = e.target.closest("tr.group");
    if (g) { const room = rooms[+g.dataset.room]; room.collapsed = !room.collapsed; render(); return; }

    const btn = e.target.closest("[data-act]"); if (!btn) return;
    const r = rows[+btn.closest("tr").dataset.id];
    switch (btn.dataset.act) {
      case "live": openLive(r.ip, r.yatak); break;
      case "recheck": if (!running) runChecks([r], true); break;
      case "copy":
        try { await copyText(r.ip); toast("IP kopyalandı: " + r.ip); } catch { toast("Kopyalanamadı"); }
        break;
      case "copymac": {
        // Cihazdan okunan MAC geçerliyse o, değilse Excel'deki
        const read = r.state === "pending" || r.state === "running" ? "" : r.res?.mac?.text;
        const mac = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/i.test(read || "") ? read : (r.mac || "");
        if (!mac) { toast("Bu satırda MAC yok"); break; }
        try { await copyText(mac); toast("MAC kopyalandı: " + mac); } catch { toast("Kopyalanamadı"); }
        break;
      }
      case "copyxmac": case "copydmac": {
        const mac = btn.dataset.act === "copyxmac" ? r.mac : cell(r, "mac").text;
        try { await copyText(mac); toast("MAC kopyalandı: " + mac); } catch { toast("Kopyalanamadı"); }
        break;
      }
      case "ssh":
        try { await api("/api/ping/ssh", { method: "POST", body: { ip: r.ip } }); } catch (err) { toast("SSH başlatılamadı: " + err.message); }
        break;
      case "web": window.open(`http://${r.ip}/`, "_blank", "noopener"); break;
      case "remove": removeRow(r); break;
      case "more": { const b = btn.getBoundingClientRect(); openRowMenu(r, b.right, b.bottom + 4, true); break; }
    }
  });

  // Sağ tık: WPF bağlam menüsü karşılığı
  el.body.addEventListener("contextmenu", (e) => {
    const tr = e.target.closest("tr.item"); if (!tr || e.target.closest("input")) return;
    e.preventDefault();
    openRowMenu(rows[+tr.dataset.id], e.clientX, e.clientY, false);
  });

  // ── Satır menüsü ve araçlar (WPF 1.72) ──────────────────────
  /** Excel'deki yatak ID cihaza yazılabilir mi (Excel'de sayı var ve cihazdaki farklı / 999 / okunamamış). */
  const bedTarget = (r) => { const t = String(r.yatakId || "").trim(); return /^\d+$/.test(t) && +t > 0 ? +t : 0; };
  const canFixBed = (r) => !!r.ip && bedTarget(r) > 0 && r.state === "done" && BED_FIXABLE.includes(r.res?.bedState);

  let menuEl = null;
  function closeMenu() { menuEl?.remove(); menuEl = null; }
  document.addEventListener("mousedown", (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
  addEventListener("scroll", closeMenu, true);

  function openRowMenu(r, x, y, alignRight) {
    closeMenu();
    if (!r?.ip) return;
    const t = bedTarget(r);
    const items = [
      { act: "fixbed", label: t ? `Yatak ID'yi düzelt (Excel: ${t})` : "Yatak ID'yi düzelt", off: !canFixBed(r) || running,
        tip: canFixBed(r) ? "Cihazdaki JsonSettings.json'a Excel'deki yatak ID yazılır (eski dosya yedeklenir)"
          : "Yalnızca 'Yatak ID' kontrolüyle taranmış, Excel'de yatak ID'si olan ve cihazdaki ID farklı / 999 / okunamamış satırlarda" },
      { act: "json", label: "JsonSettings.json'u göster" },
      { act: "backups", label: "Yedekler…", tip: "Güncellemelerin bıraktığı .bak yedekleri: göster, geri yükle" },
      { act: "history", label: "Geçmiş…", tip: "Son görülme, çalışma oranı, kesintiler" },
    ];
    menuEl = document.createElement("div");
    menuEl.className = "ctx-menu";
    menuEl.setAttribute("role", "menu");
    menuEl.innerHTML = `<div class="ctx-h">${esc(who(r))}</div>` + items.map((i) =>
      `<button role="menuitem" data-m="${i.act}" ${i.off ? "disabled" : ""} title="${esc(i.tip || "")}">${esc(i.label)}</button>`).join("");
    document.body.append(menuEl);
    const w = menuEl.offsetWidth, h = menuEl.offsetHeight;
    menuEl.style.left = Math.max(8, Math.min((alignRight ? x - w : x), innerWidth - w - 8)) + "px";
    menuEl.style.top = Math.max(8, Math.min(y, innerHeight - h - 8)) + "px";
    menuEl.addEventListener("click", (e) => {
      const b = e.target.closest("[data-m]"); if (!b || b.disabled) return;
      closeMenu();
      ({ fixbed: () => fixBed(r), json: () => showJson(r), backups: () => openBackups(r.ip, who(r)), history: () => openHistory(r.ip, who(r)) })[b.dataset.m]();
    });
  }

  async function fixBed(r) {
    const bed = bedTarget(r);
    if (!confirm(`${who(r)}\n\nCihazdaki yatak ID: ${r.res?.deviceBedId ?? "okunamadı"}\nYazılacak (Excel): ${bed}\n\n` +
      "JsonSettings.json güncellenecek; eski dosya cihazda yedeklenir. Uygulamanın yeni ID'yi kullanması için cihazdaki servisin yeniden başlaması gerekebilir.\n\nDevam edilsin mi?")) return;
    el.status.textContent = `${r.ip}: yatak ID yazılıyor…`;
    try {
      await ctx.flushSsh?.();
      const x = await api("/api/ping/bed/fix", { method: "POST", body: { ip: r.ip, bedId: bed } });
      toast(`${r.yatak || r.ip}: yatak ID ${x.old} → ${x.now} yazıldı.`, 4000);
      el.bedId.checked = true; saveSettings();
      await runChecks([r], true);
    } catch (e) {
      el.status.textContent = `${r.ip}: yatak ID yazılamadı.`;
      alert(`${who(r)}: ${e.message}`);
    }
  }

  /** İşaretli satırlardan yatak ID'si Excel'le uyuşmayan / 999 / okunamamış olanların hepsini düzeltir. */
  async function fixBeds() {
    if (running) return;
    const targets = checkedRows().filter(canFixBed);
    if (targets.length === 0) {
      alert("İşaretli satırlarda düzeltilecek yatak ID yok.\n\nÖnce 'Yatak ID' kontrolü açıkken tarayın; farklı, 999 ya da okunamamış (ve Excel'de yatak ID'si olan) satırlar düzeltilir.");
      return;
    }
    const list = targets.slice(0, 15).map((r) => `  ${who(r)}: ${r.res?.deviceBedId ?? "okunamadı"} → ${bedTarget(r)}`).join("\n")
      + (targets.length > 15 ? `\n  … ve ${targets.length - 15} cihaz daha` : "");
    if (!confirm(`${targets.length} cihazda Excel'deki yatak ID yazılacak:\n\n${list}\n\nEski dosyalar cihazlarda yedeklenir. Devam edilsin mi?`)) return;
    await ctx.flushSsh?.();
    let done = 0, ok = 0, next = 0;
    const errors = [];
    const worker = async () => {
      while (next < targets.length) {
        const r = targets[next++];
        try { await api("/api/ping/bed/fix", { method: "POST", body: { ip: r.ip, bedId: bedTarget(r) } }); ok++; }
        catch (e) { errors.push(`${who(r)}: ${e.message}`); }
        el.status.textContent = `Yatak ID yazılıyor: ${++done}/${targets.length}`;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, targets.length) }, worker));
    el.bedId.checked = true; saveSettings();
    await runChecks(targets, true);
    const summary = `Yatak ID düzeltme: ${ok}/${targets.length} cihaz yazıldı` + (errors.length ? `, ${errors.length} hata` : "");
    toast(summary, 5000);
    if (errors.length) alert("Yazılamayanlar:\n\n" + errors.slice(0, 20).join("\n"));
  }

  async function showJson(r) {
    el.status.textContent = `${r.ip}: JsonSettings.json okunuyor…`;
    try {
      await ctx.flushSsh?.();
      const x = await api("/api/ping/file", { method: "POST", body: { ip: r.ip } });
      el.status.textContent = `${r.ip}: JsonSettings.json okundu.`;
      showText(`JsonSettings.json — ${who(r)}`, x.text);
    } catch (e) {
      el.status.textContent = `${r.ip}: JsonSettings.json okunamadı.`;
      alert(`${who(r)}: ${e.message}`);
    }
  }

  const isProblem = (r) => r.state === "done" && (r.res?.hasProblem || ["999", "unread"].includes(r.res?.bedState));

  q("pFixBeds").addEventListener("click", fixBeds);
  q("pToUpdate").addEventListener("click", () => {
    const ips = [...new Set(rows.filter((r) => r.ip && isProblem(r)).map((r) => r.ip))];
    if (ips.length === 0) { alert("Sorunlu cihaz yok. Önce tarama yapın."); return; }
    ctx.sendToUpdate?.(ips);
  });
  q("pConsistency").addEventListener("click", () => {
    if (rows.length === 0) { toast("Önce cihaz listesi seçin."); return; }
    openConsistency(rows.map((r) => ({ oda: r.oda, yatak: r.yatak, yatakId: r.yatakId, ip: r.ip, res: r.state === "done" ? r.res : null })));
  });
  q("pBulk").addEventListener("click", async () => {
    const targets = checkedRows().filter((r) => r.ip);
    if (targets.length === 0) { alert("Komutun çalışacağı cihazları tablodaki onay kutularıyla işaretleyin."); return; }
    await ctx.flushSsh?.();
    openBulkCommand(targets.map((r) => ({ ip: r.ip, who: who(r) })));
  });
  q("pReport").addEventListener("click", async () => {
    if (rows.length === 0) { toast("Önce cihaz listesi seçin."); return; }
    const items = rows.map((r) => ({
      oda: r.oda || rooms[r.room].title, yatak: r.yatak, yatakId: r.yatakId, ip: r.ip, res: r.state === "done" ? r.res : null,
      ping: cell(r, "ping").text, deviceBed: cell(r, "bedId").text, status: cell(r, "status").text, reason: reasonOf(r),
    }));
    const html = await buildServiceReport(items, fileName || "—", lastRunInfo);
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    const name = `${(fileName || "RasyoBOX").replace(/\.[^.]+$/, "")}_servis_raporu_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.html`;
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    el.status.textContent = "Servis raporu indirildi: " + name;
  });

  // Satıra çift tıklama: o IP için sürekli ping (düğmelerin üzerinde değilse)
  el.body.addEventListener("dblclick", (e) => {
    if (e.target.closest("[data-act], input")) return;
    const tr = e.target.closest("tr.item"); if (!tr) return;
    const r = rows[+tr.dataset.id];
    window.getSelection()?.removeAllRanges();          // çift tıklamanın seçtiği metni bırak
    openLive(r.ip, r.yatak);
  });

  // ── Sürekli ping paneli ─────────────────────────────────────
  const LP_MAX_LINES = 3000;
  const lp = {
    panel: q("lpPanel"), split: q("pSplit"), tabs: q("lpTabs"), stat: q("lpStat"), toggle: q("lpToggle"),
    clear: q("lpClear"), copy: q("lpCopy"), con: q("lpCon"), input: q("lpNew"), add: q("lpAdd"), closeAll: q("lpCloseAll"),
  };
  let live = [];              // [{id, ip, label, lines:[{time,text,kind}], cursor, running, up, sent, received, lost, lastMs, minMs, maxMs, avgMs}]
  let activeLive = null, pollTimer = null, polling = false;

  async function openLive(ip, label = "") {
    ip = String(ip || "").trim();
    if (!ip) return;
    const existing = live.find((s) => s.ip === ip);
    if (existing) {
      activeLive = existing.id;
      if (!existing.running) await liveAction("resume", existing);
      renderLive(true);
      return;
    }
    try {
      const r = await api("/api/ping/live/start", { method: "POST", body: { ip } });
      live.push({ id: r.id, ip, label, lines: [], cursor: 0, running: true, up: null, sent: 0, received: 0, lost: 0 });
      activeLive = r.id;
      renderLive(true);
      ensurePolling();
    } catch (e) { toast(e.message, 4000); }
  }

  async function liveAction(kind, s) {
    try { await api(`/api/ping/live/${kind}`, { method: "POST", body: { id: s.id } }); } catch (e) { toast(e.message, 4000); }
    if (kind === "resume") { s.running = true; ensurePolling(); }
  }

  function closeLive(s) {
    liveAction("remove", s);
    live = live.filter((x) => x !== s);
    if (activeLive === s.id) activeLive = live.at(-1)?.id ?? null;
    renderLive(true);
  }

  function ensurePolling() {
    if (!pollTimer) pollTimer = setInterval(pollLive, 1000);
  }

  async function pollLive() {
    if (polling) return;
    if (live.length === 0) { clearInterval(pollTimer); pollTimer = null; return; }
    polling = true;
    try {
      const cursors = Object.fromEntries(live.map((s) => [s.id, s.cursor]));
      const r = await api("/api/ping/live/poll", { method: "POST", body: { cursors } });
      let activeNew = [];
      for (const u of r.sessions) {
        const s = live.find((x) => x.id === u.id); if (!s) continue;
        if (u.gone) { s.running = false; continue; }
        Object.assign(s, { running: u.running, up: u.up, sent: u.sent, received: u.received, lost: u.lost, lastMs: u.lastMs, minMs: u.minMs, maxMs: u.maxMs, avgMs: u.avgMs });
        if (u.lines.length) {
          s.cursor = u.lines.at(-1).seq;
          s.lines.push(...u.lines);
          if (s.lines.length > LP_MAX_LINES) s.lines.splice(0, s.lines.length - LP_MAX_LINES);
          if (s.id === activeLive) activeNew = u.lines;
        }
      }
      renderLive(false, activeNew);
    } catch { /* ajan geçici olarak yanıt vermedi: bir sonraki turda yeniden denenir */ }
    finally { polling = false; }
  }

  const lineHtml = (l) => `<div class="${l.kind}"><span class="t">${esc(l.time)}</span>${esc(l.text) || "&nbsp;"}</div>`;

  /** full: sekmeler ve konsol baştan çizilir; değilse yalnızca yeni satırlar eklenir. */
  function renderLive(full, newLines = []) {
    const open = live.length > 0;
    lp.panel.hidden = !open;
    lp.split.classList.toggle("live", open);
    if (!open) return;
    const s = live.find((x) => x.id === activeLive) ?? live[0];
    activeLive = s.id;

    lp.tabs.innerHTML = live.map((x) => `<div class="lp-tab" role="tab" data-lid="${x.id}" aria-selected="${x.id === s.id}"
        title="${esc(x.label ? `${x.label} · ${x.ip}` : x.ip)}">
        <span class="lp-dot ${x.up === true ? "up" : x.up === false ? "down" : ""}${x.running ? "" : " off"}"></span>${esc(x.ip)}
        <button class="lp-x" data-close="${x.id}" title="Kapat">✕</button></div>`).join("");

    const pct = s.sent ? Math.round((100 * s.lost) / s.sent) : 0;
    lp.stat.innerHTML = s.sent
      ? `<b class="${s.up ? "txt-ok" : "txt-error"}">${s.up ? "Yanıt veriyor" : "Yanıt yok"}</b> · Giden ${s.sent} · Alınan ${s.received} · <span class="${s.lost ? "txt-error" : ""}">Kayıp ${s.lost} (%${pct})</span>${s.avgMs != null ? ` · ort. ${s.avgMs} ms` : ""}`
      : `<span class="muted">${s.running ? "Başlıyor…" : "Durduruldu"}</span>`;
    lp.toggle.textContent = s.running ? "Durdur" : "Devam";
    lp.toggle.title = s.running ? "Ctrl+C gibi: durdurur ve istatistiği yazar" : "Aynı adrese yeniden ping atmaya başlar";

    const atBottom = lp.con.scrollHeight - lp.con.scrollTop - lp.con.clientHeight < 40;
    if (full || lp.con.dataset.lid !== String(s.id)) {
      lp.con.dataset.lid = s.id;
      lp.con.innerHTML = s.lines.map(lineHtml).join("");
      lp.con.scrollTop = lp.con.scrollHeight;
    } else if (newLines.length) {
      lp.con.insertAdjacentHTML("beforeend", newLines.map(lineHtml).join(""));
      while (lp.con.childElementCount > LP_MAX_LINES) lp.con.firstElementChild.remove();
      if (atBottom) lp.con.scrollTop = lp.con.scrollHeight;     // kullanıcı yukarı kaydırdıysa yerinde kalsın
    }
  }

  lp.tabs.addEventListener("click", (e) => {
    const x = e.target.closest("[data-close]");
    if (x) { const s = live.find((v) => v.id === +x.dataset.close); if (s) closeLive(s); return; }
    const t = e.target.closest("[data-lid]");
    if (t) { activeLive = +t.dataset.lid; renderLive(true); }
  });
  lp.toggle.addEventListener("click", async () => {
    const s = live.find((x) => x.id === activeLive); if (!s) return;
    await liveAction(s.running ? "stop" : "resume", s);
    setTimeout(pollLive, 300);
  });
  lp.clear.addEventListener("click", () => {
    const s = live.find((x) => x.id === activeLive); if (!s) return;
    s.lines = []; renderLive(true);
  });
  lp.copy.addEventListener("click", async () => {
    const s = live.find((x) => x.id === activeLive); if (!s) return;
    try { await navigator.clipboard.writeText(s.lines.map((l) => `[${l.time}] ${l.text}`).join("\r\n")); toast("Çıktı kopyalandı"); }
    catch { toast("Kopyalanamadı"); }
  });
  lp.closeAll.addEventListener("click", () => { [...live].forEach(closeLive); });
  const addFromInput = () => { const v = lp.input.value.trim(); if (v) { openLive(v); lp.input.value = ""; } };
  lp.add.addEventListener("click", addFromInput);
  lp.input.addEventListener("keydown", (e) => { if (e.key === "Enter") addFromInput(); });

  el.export.addEventListener("click", () => {
    const list = visibleRows();
    if (!list.length) { toast("Dışa aktarılacak satır yok."); return; }
    const headers = ["ODA ADI", "Yatak ADI", "YATAK ID", "Okunan yatak ID", "IP", "MAC (Excel)", "Ping", "SSH", "SSH yanıtı", "Cihaz MAC", "MAC kaynağı", "Üretici", "Durum"];
    const data = list.map((r) => [
      rooms[r.room].title, r.yatak, r.yatakId, cell(r, "bedId").text, r.ip, r.mac,
      cell(r, "ping").text, cell(r, "ssh").text, cell(r, "sshBanner").text, cell(r, "mac").text, cell(r, "mac").source || "",
      cell(r, "vendor").text, cell(r, "status").text + (r.changed ? " (değişti)" : ""),
    ]);
    const base = (fileName || "PingKontrol").replace(/\.[^.]+$/, "");
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    downloadCsv(`${base}_sonuc_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.csv`, headers, data);
    el.status.textContent = `${list.length} satır dışa aktarıldı`;
  });

  // ── Durum çubuğu ────────────────────────────────────────────
  function updateStatus() {
    const parts = [];
    if (running) parts.push(`${done}/${total} tamamlandı`);
    else if (lastRunInfo) parts.push(lastRunInfo);
    if (el.monitor.checked) parts.push(`İzleme açık · her ${cfg.monitorIntervalMin} dk`);
    if (cfg.oui) parts.push(cfg.oui);
    el.status.textContent = parts.length ? parts.join("  ·  ") : "Hazır";
  }

  function updateUi() {
    const nChecked = rows.filter((r) => r.checked).length;
    el.start.innerHTML = running ? `${ICONS.stop} <span>Durdur</span>`
      : `${ICONS.play} <span>${nChecked < rows.length ? `Seçilenleri kontrol et (${nChecked})` : "Kontrolü başlat"}</span>`;
    el.start.classList.toggle("danger", running);
    el.start.classList.toggle("primary", !running);
    el.bar.style.width = total ? `${Math.round((done / total) * 100)}%` : "0";
    updateStatus();
  }

  syncOptionDeps();
  render();

  return {
    root,
    onShow: loadSettings,
    isBusy: () => running,
    setDevices,
  };
}
