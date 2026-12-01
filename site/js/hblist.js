// TCP "Hasta listesi" görünümü (WPF Modules/HbList): dinleyiciye gelen "Type": "HB_LIST" JSON'larından yatak başına bir satır.
// Görünüm açık olmasa da arka planda güncellenir. Hasta ID'si, adı, yatak adı ve oda / bölüm YBDB bağlıysa ajandan okunur
// (dakikada bir); satırlar odaya göre gruplanır. Excel cihaz listesi yüklüyse yatak ID / ad / IP eşleşme tikleri.
import { api } from "./api.js";
import { $, $$, esc, storeGet, storeSet, unitColor, ICONS } from "./util.js";

const NONE = "—";
const WAVE_HOLD = 10_000;      // dalga bu kadar süre gelmezse tik kalkar
const LATE_AFTER = 10_000;     // bu süreden sonra nokta sarı (gri olma süresi kullanıcının seçimi)
const DB_EVERY = 60_000;       // YBDB yenileme aralığı
const SYNTH_RATE = 250;        // temsili dalganın örnek hızı
const GAP = 5;                 // dalga hücresinde imlecin önündeki boşluk (px)
const NO_DATA_TIP = "YBDB'de dolu ama HB_LIST'te bu yatak için hiç veri gelmedi";
const UNKNOWN_TITLE = "Bölüm bilinmiyor";

const num = (v) => (typeof v === "number" ? (Number.isFinite(v) ? v : null)
  : typeof v === "string" && v.trim() !== "" && Number.isFinite(+v) ? +v : null);
const F = (v) => (v == null ? NONE : String(Math.round(v * 100) / 100));
const bp = (s, d, m) => (s == null && d == null && m == null ? NONE : `${F(s)}/${F(d)} (${F(m)})`);
/** Anahtarlar küçük harfe (WPF büyük / küçük harf duyarsız okur). */
const lc = (o) => (o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v])) : null);
const trEq = (a, b) => a.localeCompare(b, "tr", { sensitivity: "accent" }) === 0;
const mask = (name) => name.split(/\s+/).filter(Boolean).map((w) => w[0].toLocaleUpperCase("tr") + "***").join(" ");
const hideNames = () => storeGet("rbox.ctl.hideNames") !== "0";   // Cihaz Kontrol'deki "İsimleri gizle" ile ortak

/** Excel'de "12", " 12 " ya da "12.0" olabilir (YBDB modülündeki kural). */
function yatakKey(v) {
  const t = String(v ?? "").trim();
  const n = Number(t);
  return t !== "" && Number.isInteger(n) && n >= 0 ? String(n) : t.toLocaleLowerCase("tr");
}

// ── Dalga (WPF HbWave): gerçek örnekler ya da son HR / PR / RR'ye göre temsili şekil ──
const WAVE_KINDS = [["ecg", "EKG", "HR", "--wave-ecg"], ["pleth", "Pleth", "PR", "--wave-pleth"], ["art", "Art", "HR", "--wave-art"], ["resp", "Resp", "RR", "--wave-resp"]];

class HbWave {
  constructor(kind, name, rateName) {
    Object.assign(this, { kind, name, rateName });
    this.buf = new Float64Array(0); this.written = 0; this.sr = 0; this.realAt = -Infinity; this.rate = null;
    this.play = 0; this.lastAdvance = 0; this.playMode = "none"; this.sLo = 0; this.sHi = 0; this.scaled = false;
    this.mode = "none"; this.tip = `${name}: dalga yok`;
  }
  get windowSeconds() { return this.kind === "resp" ? 10 : 3; }

  /** HB_LIST'ten gelen dalga parçası (yoksa ya da boşsa yok sayılır). */
  push(w, now) {
    w = lc(w);
    const s = w?.samples, sr = num(w?.samplerate);
    if (!Array.isArray(s) || !s.length || sr == null || sr <= 0 || sr > 5000) return;
    if (sr !== this.sr || !this.buf.length) {
      this.sr = sr; this.buf = new Float64Array(Math.ceil(sr * 12)); this.written = 0; this.playMode = "none";
    }
    for (const v of s) { const x = num(v); this.buf[this.written % this.buf.length] = x ?? NaN; this.written++; }
    this.realAt = now;
  }

  /** Saniyede bir: temsili hız ve satırın zaman aşımı durumu. */
  update(rate, stale, now) {
    this.rate = rate != null && rate >= 10 && rate <= 300 ? rate : null;
    this.mode = !stale && now - this.realAt < WAVE_HOLD ? "real" : !stale && this.rate != null ? "synth" : "none";
    this.tip = this.mode === "real" ? `${this.name}: gerçek dalga (HB_LIST) · ${Math.round(this.sr)} örnek/sn`
      : this.mode === "synth" ? `${this.name}: TEMSİLİ — gerçek dalga gelmiyor; ${this.rateName} ${Math.round(this.rate)} değerine göre çizilen hazır şekil`
      : stale ? `${this.name}: zaman aşımı, dalga durdu` : `${this.name}: dalga yok (${this.rateName} değeri yok)`;
  }
  stop() { this.mode = "none"; this.tip = `${this.name}: dinleme durduruldu`; }

  /** Ekran karesinden önce: oynatma konumu geçen süre kadar ilerler. */
  advance(now) {
    const dt = this.lastAdvance ? Math.max(0, (now - this.lastAdvance) / 1000) : 0;
    this.lastAdvance = now;
    const mode = this.mode;
    if (mode !== this.playMode) {
      this.playMode = mode;
      // Temsili dalga geçmişi olmayan bir şekil: şerit hemen dolu başlar
      this.play = mode === "real" ? Math.max(0, this.written - this.sr) : this.windowSeconds * SYNTH_RATE;
      this.scaled = false;
      return;
    }
    if (mode === "real") {
      this.play += dt * this.sr;
      // Çok geride kaldıysa ~1 sn geriye atla; veri bittiyse bekle
      if (this.written - this.play > 2.5 * this.sr) this.play = this.written - 1.2 * this.sr;
      if (this.play > this.written) this.play = this.written;
    } else if (mode === "synth") this.play += dt * SYNTH_RATE;
  }

  /** Tarama: imleç sütununa en yeni örnek; sütun başına en küçük / en büyük örnek ve dikey ölçek. */
  columns(width, lo, hi, has) {
    const real = this.playMode === "real";
    const spp = (real ? this.sr : SYNTH_RATE) * this.windowSeconds / width;
    const cursor = Math.floor((this.play / spp) % width);
    let mnAll = Infinity, mxAll = -Infinity;
    for (let x = 0; x < width; x++) {
      let d = cursor - x;
      if (d < 0) d += width;
      const end = this.play - d * spp;
      let a = Math.floor(end - spp) + 1;
      const b = Math.floor(end);
      if (b < a) a = b;
      let mn = Infinity, mx = -Infinity, any = false;
      for (let i = a; i <= b; i++) {
        const v = this.value(i, real);
        if (v == null) continue;
        any = true;
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      has[x] = any; lo[x] = mn; hi[x] = mx;
      if (any) { mnAll = Math.min(mnAll, mn); mxAll = Math.max(mxAll, mx); }
    }
    if (!real) return { cursor, sLo: this.kind === "ecg" ? -0.28 : -0.06, sHi: this.kind === "ecg" ? 0.70 : 1.12 };
    if (mnAll > mxAll) return { cursor, sLo: 0, sHi: 1 };
    // Gerçek dalga: ölçek büyürken hemen, küçülürken yavaşça uyar
    if (!this.scaled) { this.sLo = mnAll; this.sHi = mxAll; this.scaled = true; }
    else {
      this.sLo = mnAll < this.sLo ? mnAll : this.sLo + (mnAll - this.sLo) * 0.03;
      this.sHi = mxAll > this.sHi ? mxAll : this.sHi + (mxAll - this.sHi) * 0.03;
    }
    const pad = Math.max((this.sHi - this.sLo) * 0.08, 1e-6);
    return { cursor, sLo: this.sLo - pad, sHi: this.sHi + pad };
  }

  value(i, real) {
    if (real) {
      if (i < 0 || i >= this.written || i < this.written - this.buf.length) return null;
      const v = this.buf[i % this.buf.length];
      return Number.isNaN(v) ? null : v;
    }
    if (i < 0 || this.rate == null) return null;
    const period = 60 / this.rate, ph = (i / SYNTH_RATE / period) % 1;
    return shape(this.kind, ph, period);
  }
}

// Temsili şekiller (bir vuruş / nefes; 0 → 1 evre)
function shape(k, ph, period) {
  if (k === "ecg") return ecgAt((ph * period) / Math.min(1, (period * 0.9) / 0.46));
  if (k === "pleth") return pulse(ph, 0.16, 0.42, 0.07);
  if (k === "art") return pulse(ph, 0.10, 0.36, 0.13);
  return ph < 0.4 ? (1 - Math.cos((Math.PI * ph) / 0.4)) / 2 : (1 + Math.cos((Math.PI * (ph - 0.4)) / 0.6)) / 2;
}
function ecgAt(u) {
  const L = (a, b, t) => a + (b - a) * t;
  if (u < 0.08) return 0.07 * Math.sin((Math.PI * u) / 0.08);
  if (u < 0.12) return 0;
  if (u < 0.135) return L(0, -0.06, (u - 0.12) / 0.015);
  if (u < 0.155) return L(-0.06, 0.62, (u - 0.135) / 0.02);
  if (u < 0.175) return L(0.62, -0.20, (u - 0.155) / 0.02);
  if (u < 0.19) return L(-0.20, 0, (u - 0.175) / 0.015);
  if (u < 0.27) return 0;
  if (u < 0.44) return 0.14 * Math.sin((Math.PI * (u - 0.27)) / 0.17);
  return 0;
}
function pulse(ph, rise, notchAt, notch) {
  const k = 2.6;
  let y = ph < rise ? Math.sin(((Math.PI / 2) * ph) / rise) : Math.exp((-k * (ph - rise)) / (1 - rise));
  y += notch * Math.exp(-Math.pow((ph - notchAt) / 0.035, 2));
  return y - ph * Math.exp(-k);
}

/** Hücredeki küçük dalga (WPF HbWaveView): gerçek dalga tam renkli, temsili ince ve soluk; yoksa düz soluk çizgi. */
function drawWave(cv, wave, color) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.floor(cv.clientWidth), h = cv.clientHeight;
  if (w < 8 || h < 4) return;
  const W = Math.round(w * dpr), H = Math.round(h * dpr);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = color; ctx.lineJoin = "round"; ctx.lineCap = "round";
  if (wave.mode === "none") {
    ctx.globalAlpha = 0.35; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
    ctx.globalAlpha = 1;
    return;
  }
  if (!cv._lo || cv._lo.length !== w) { cv._lo = new Float64Array(w); cv._hi = new Float64Array(w); cv._has = new Uint8Array(w); }
  const { cursor, sLo, sHi } = wave.columns(w, cv._lo, cv._hi, cv._has);
  const range = sHi - sLo || 1;
  const Y = (v) => 1 + (h - 2) * (1 - (v - sLo) / range);
  ctx.beginPath();
  let open = false, lastY = 0;
  for (let x = 0; x < w; x++) {
    let ahead = x - cursor;
    if (ahead < 0) ahead += w;
    if ((ahead >= 1 && ahead <= GAP) || !cv._has[x]) { open = false; continue; }
    const yLo = Y(cv._lo[x]), yHi = Y(cv._hi[x]);
    const [y1, y2] = Math.abs(lastY - yLo) < Math.abs(lastY - yHi) ? [yLo, yHi] : [yHi, yLo];
    if (!open) { ctx.moveTo(x + 0.5, y1); open = true; } else ctx.lineTo(x + 0.5, y1);
    if (Math.abs(y2 - y1) > 0.5) ctx.lineTo(x + 0.5, y2);
    lastY = y2;
    if (x === cursor) open = false;   // imleçten sonrası bir önceki tarama
  }
  const real = wave.mode === "real";
  ctx.globalAlpha = real ? 1 : 0.55;
  ctx.lineWidth = real ? 1.3 : 1;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

// ── Yatak (WPF HbBedVm) ──
class HbBed {
  constructor(id, unit) {
    Object.assign(this, { id, unit, yatakAdi: NONE, monitor: NONE, idOk: false, nameOk: false, ipOk: false, idTip: "", nameTip: "", ipTip: "",
      hasta: NONE, hastaId: null, name: "", ip: NONE, v: {}, ageText: "", ageState: "fresh", tip: "", noData: false, jsonName: "",
      src: { dbConnected: false, inDb: false, dbName: null, excelLoaded: false, excel: null },
      at: {}, rates: {}, ageAtReceive: 0, receivedAt: 0, tipBase: "" });
    this.waves = Object.fromEntries(WAVE_KINDS.map(([k, n, r]) => [k, new HbWave(k, n, r)]));
  }
  get silent() { return this.ageState === "silent"; }
  has(k) { return Date.now() - (this.at[k] ?? -Infinity) < WAVE_HOLD; }

  markNoData() {
    this.noData = true;
    for (const k of ["hr", "pr", "spo2", "temp1", "temp2", "nibp", "ibp", "rr"]) this.v[k] = NONE;
    this.ageText = "veri yok"; this.tip = NO_DATA_TIP;
  }
  setPatient(hastaId, name) { this.hastaId = hastaId ?? null; this.hasta = hastaId != null ? String(hastaId) : NONE; this.name = (name ?? "").trim(); }
  hastaAdi(hide) { return !this.name ? NONE : hide ? mask(this.name) : this.name; }
  setSources(src) { this.src = src; this.updateMatch(); }

  updateMatch() {
    const s = this.src, ex = s.excel, db = (s.dbName ?? "").trim();
    this.yatakAdi = db || this.jsonName || NONE;
    // Yatak ID: YBDB'de ve Excel'de var
    this.idOk = s.inDb && !!ex;
    this.idTip = this.idOk ? "Yatak ID YBDB'de ve Excel'de var" : [
      !s.dbConnected ? "YBDB bağlı değil" : !s.inDb ? "Yatak ID YBDB'de yok" : null,
      !s.excelLoaded ? "Excel cihaz listesi yüklü değil" : !ex ? "Yatak ID Excel'de yok" : null,
    ].filter(Boolean).join(" · ");
    // Yatak adı: YBDB'deki ad Excel'deki adla aynı
    this.nameOk = !!db && !!ex && ex.names.some((n) => trEq(n, db));
    this.nameTip = this.nameOk ? "Yatak adı YBDB ve Excel'de aynı"
      : !db ? (!s.dbConnected ? "YBDB bağlı değil (HB_LIST'teki ad)" : "YBDB'de yatak adı yok")
      : !ex ? (!s.excelLoaded ? "Excel cihaz listesi yüklü değil" : "Yatak ID Excel'de yok")
      : !ex.names.length ? "Excel'de bu yatağın adı boş"
      : `Excel'deki ad farklı: ${ex.names.join(", ")}`;
    // IP: HB_LIST'teki IP Excel'de bu yatak ID'nin IP'si
    this.ipOk = this.ip !== NONE && !!ex && ex.ips.includes(this.ip);
    this.monitor = ex?.monitors.length ? ex.monitors.join(", ") : NONE;
    this.ipTip = this.ipOk ? "IP Excel'de bu yatağın IP'si"
      : this.ip === NONE ? "HB_LIST'te IP yok"
      : !ex ? (!s.excelLoaded ? "Excel cihaz listesi yüklü değil" : "Yatak ID Excel'de yok")
      : !ex.ips.length ? "Excel'de bu yatağın IP'si boş"
      : `Excel'deki IP farklı: ${ex.ips.join(", ")}`;
  }

  apply(b, sentAt, source, now, silentMs) {
    this.noData = false;
    const name = String(b.yatakadi ?? "").trim();
    const ip = String(b.ip ?? "").trim() || NONE;
    if (ip !== this.ip || name !== this.jsonName) { this.jsonName = name; this.ip = ip; this.updateMatch(); }
    const hr = num(b.hrfromecg) ?? num(b.hr), pr = num(b.hrfrompulseox);
    Object.assign(this.v, {
      hr: F(hr), pr: F(pr), spo2: F(num(b.spo2)), temp1: F(num(b.temp1)), temp2: F(num(b.temp2)),
      nibp: bp(num(b.nibp_sys), num(b.nibp_dia), num(b.nibp_mean)), ibp: bp(num(b.ibp_sys), num(b.ibp_dia), num(b.ibp_mean)), rr: F(num(b.resprate)),
    });
    for (const [k] of WAVE_KINDS) {
      const w = b[k + "wave"];
      if (w != null) this.at[k] = now;
      this.waves[k].push(w, now);
    }
    // Temsili dalga hızları: EKG → HR; Pleth → PR (SpO2 ölçülüyorsa); Art → HR (IBP ölçülüyorsa); Resp → RR
    const ibp = num(b.ibp_sys) != null || num(b.ibp_dia) != null || num(b.ibp_mean) != null;
    this.rates = { ecg: hr, pleth: num(b.spo2) != null || pr != null ? pr ?? hr : null, art: ibp ? hr ?? pr : null, resp: num(b.resprate) };
    // Yaş gönderenin saatiyle (SentAt − LastSeen): bu bilgisayarın saati kaymış olsa da doğru
    const ls = b.lastseen ? Date.parse(b.lastseen) : NaN;
    this.ageAtReceive = Number.isFinite(sentAt) && Number.isFinite(ls) && sentAt >= ls ? sentAt - ls : 0;
    this.receivedAt = now;
    this.tipBase = `HB_LIST'teki yatak adı: ${this.jsonName || NONE} · kaynak ${source}`
      + (Number.isFinite(ls) ? ` · son ölçüm ${new Date(ls).toLocaleTimeString("tr-TR")}` : "");
    this.tick(now, silentMs);
  }

  /** Saniyede bir: "N sn önce", durum rengi ve dalgalar. */
  tick(now, silentMs) {
    if (this.noData) return;
    const age = Math.max(0, this.ageAtReceive + (now - this.receivedAt));
    this.ageState = age < LATE_AFTER ? "fresh" : age <= silentMs ? "late" : "silent";
    const s = age / 1000;
    this.ageText = s < 60 ? `${Math.floor(s)} sn önce` : s < 3600 ? `${Math.floor(s / 60)} dk önce` : `${Math.floor(s / 3600)} sa önce`;
    this.tip = `Son veri ${this.ageText} · ${this.tipBase}`;
    for (const [k] of WAVE_KINDS) this.waves[k].update(this.rates[k] ?? null, this.silent, now);
  }
  pause() { for (const w of Object.values(this.waves)) w.stop(); }
  resume(ms) { this.receivedAt += ms; }

  copyCells(hide) {
    const u = this.unit;
    return [u.unknown ? "" : u.bolum, u.unknown ? "" : u.title, String(this.id), this.yatakAdi, this.hasta, this.hastaAdi(hide), this.ip,
      this.v.hr, this.v.pr, this.v.spo2, this.v.temp1, this.v.temp2, this.v.nibp, this.v.ibp, this.v.rr,
      ...WAVE_KINDS.map(([k]) => (this.has(k) ? "var" : "")), this.monitor, this.ageText].map((x) => (x === NONE || x == null ? "" : x)).join("\t");
  }
}
const COPY_HEADER = "Bölüm\tOda\tYatak ID\tYatak Adı\tHasta ID\tHasta\tIP\tHR\tPR\tSpO2\tTemp1\tTemp2\tNIBP\tIBP\tRR\tEKG\tPleth\tArt\tResp\tHB Monitör\tSon veri";

const COLS = [
  ["id", "YATAK ID", "Sıralamak için tıklayın · nokta: yeşil veri geliyor, sarı 10 sn'dir gelmiyor, gri zaman aşımı, turuncu hiç veri gelmedi · ✓ YBDB'de ve Excel'de var"],
  ["name", "YATAK ADI", "YBDB'deki yatak adı (yoksa HB_LIST'teki) · sıralamak için tıklayın · ✓ Excel'deki adla aynı"],
  ["hid", "HASTA ID", "Yatan hastanın YBDB HastaId'si · sıralamak için tıklayın"],
  ["pat", "HASTA", "Yatan hastanın adı (YBDB)"], ["ip", "IP", "HB_LIST'teki IP · ✓ Excel'de bu yatağın IP'si"],
  ["hr", "HR"], ["pr", "PR"], ["spo2", "SpO₂"], ["temp1", "TEMP1"], ["temp2", "TEMP2"],
  ["nibp", "NIBP", "Sistolik/Diyastolik (Ortalama)"], ["ibp", "IBP", "Sistolik/Diyastolik (Ortalama)"], ["rr", "RR"],
  ["ecg", "EKG"], ["pleth", "PLETH"], ["art", "ART"], ["resp", "RESP"],
  ["mon", "HB MONİTÖR MARKA", "Excel'deki hastabaşı monitörü (marka - model)"], ["age", "SON VERİ"],
];
const SORTABLE = new Set(["id", "name", "hid"]);

export function createHbList() {
  const root = document.createElement("section");
  root.className = "card hbl";
  const beds = new Map();               // YatakId → HbBed
  const units = new Map();              // bölüm + oda → ünite (daraltma durumu korunur)
  const UNKNOWN = { key: "\u001f?", title: UNKNOWN_TITLE, bolum: "", unknown: true, order: -1, collapsed: false, summary: "" };
  let dbBeds = new Map(), unitOrder = new Map(), dbConnected = false, dbAt = 0, dbBusy = false, dbNote = "";
  let excel = null;                     // yatak anahtarı → { names, ips, monitors } (null: liste yüklü değil)
  let silentMin = Math.min(10, Math.max(1, +storeGet("rbox.hb.silent", "1") || 1));
  let showWaves = storeGet("rbox.hb.waves") === "1";
  let showNoData = storeGet("rbox.hb.nodata") !== "0";
  let sort = null;                      // { key, dir }
  let statusText = "Henüz HB_LIST gelmedi", countText = "";
  let paused = false, pausedAt = 0, shown = false, clock = null, raf = 0, lastFrame = 0, sig = "";
  const silentMs = () => silentMin * 60_000;
  const PAUSED = " · dinleme durduruldu";

  root.innerHTML = `
    <div class="card-h h7-head"><span>Hasta listesi · HB_LIST</span><span class="h7-status" id="hbStatus"></span><span class="spacer"></span>
      <span class="row tight hb-tools">
        <label class="row tight sm" title="Bu süre boyunca veri gelmeyen yatak pasif sayılır ve satırı soluk gösterilir">${ICONS.timer} Zaman aşımı
          <select id="hbSilent" style="width:80px">${Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}">${i + 1} dk</option>`).join("")}</select></label>
        <button class="btn ib tgl" id="hbHide">${ICONS.eyeOff}</button>
        <button class="btn ib tgl" id="hbWaves">${ICONS.pulse}</button>
        <button class="btn ib tgl" id="hbNoData">${ICONS.user}</button>
        <button class="btn ib" id="hbFold" title="Tüm yoğun bakımları daralt / genişlet">${ICONS.chevrons}</button>
      </span></div>
    <div class="card-b"><div class="table-wrap hb-wrap" id="hbWrap" data-fill></div></div>`;
  const q = (id) => $("#" + id, root);
  const el = { status: q("hbStatus"), silent: q("hbSilent"), hide: q("hbHide"), waves: q("hbWaves"), noData: q("hbNoData"), fold: q("hbFold"), wrap: q("hbWrap") };
  el.silent.value = String(silentMin);

  // ── Veri ──
  /** Yeni TCP satırları: tamamlanmış JSON'lardan HB_LIST olanlar tabloya işlenir. */
  function feed(lines) {
    let any = false;
    for (const l of lines) {
      if (!l.json?.length) continue;
      for (const j of l.json) {
        if (j.error || !j.text.includes("HB_LIST")) continue;
        let o;
        try { o = lc(JSON.parse(j.text)); } catch { continue; }
        if (o?.type !== "HB_LIST" || !Array.isArray(o.beds)) continue;
        apply(o, l.remote || "", l.time);
        any = true;
      }
    }
    if (any) render();
  }

  function apply(list, source, time) {
    const now = Date.now(), sentAt = list.sentat ? Date.parse(list.sentat) : NaN;
    for (const raw of list.beds) {
      const b = lc(raw);
      const id = num(b?.yatakid);
      if (id == null) continue;
      let bed = beds.get(id);
      if (!bed) { bed = new HbBed(id, UNKNOWN); setBed(bed); beds.set(id, bed); }
      bed.apply(b, sentAt, source, now, silentMs());
    }
    statusText = `Son HB_LIST ${String(time).slice(0, 8)} · ${source}` + (paused ? PAUSED : "");
    startClock();
    updateCounts();
    if (now - dbAt > DB_EVERY) refreshDb();
  }

  /** TCP dinlemesi durdu / başladı: durunca SON VERİ saymaz, dalgalar durur; başlayınca durdurulu süre yaşa eklenmez. */
  function setActive(active) {
    const now = Date.now();
    if (!active) {
      if (paused) return;
      paused = true; pausedAt = now;
      for (const b of beds.values()) b.pause();
      if (!statusText.endsWith(PAUSED)) statusText += PAUSED;
    } else {
      if (!paused) return;
      paused = false;
      for (const b of beds.values()) b.resume(now - pausedAt);
      if (statusText.endsWith(PAUSED)) statusText = statusText.slice(0, -PAUSED.length);
      tick();
    }
    render();
  }

  function startClock() { if (!clock && (beds.size || dbConnected)) clock = setInterval(tick, 1000); }
  function tick() {
    const now = Date.now();
    if (!paused) for (const b of beds.values()) b.tick(now, silentMs());
    updateCounts();
    if ((beds.size || dbConnected) && now - dbAt > DB_EVERY) refreshDb();
    render();
  }

  function updateCounts() {
    const all = [...beds.values()];
    const silent = all.filter((b) => b.silent).length, noData = all.filter((b) => b.noData).length;
    countText = !all.length ? "" : `${all.length - silent - noData} aktif` + (silent ? `, ${silent} sessiz` : "")
      + (noData ? `, ${noData} veri yok` + (showNoData ? "" : " (gizli)") : "");
    const by = new Map();
    for (const b of all) { if (!by.has(b.unit)) by.set(b.unit, []); by.get(b.unit).push(b); }
    for (const [u, g] of by) {
      const s = g.filter((b) => b.silent).length, n = g.filter((b) => b.noData).length;
      // Oda adı bölümle aynı değilse bölüm de yazılır (Yenidoğan 1 / 2 → "YENİ DOĞAN YOĞUN BAKIM · 11 yatak")
      const prefix = u.bolum && !trEq(u.bolum, u.title) ? `${u.bolum} · ` : "";
      u.summary = prefix + `${g.length} yatak` + (s ? ` · ${s} sessiz` : "") + (n ? ` · ${n} veri yok` : "");
    }
  }

  // ── YBDB (ajan, salt okunur) ──
  async function refreshDb() {
    if (dbBusy) return;
    dbAt = Date.now(); dbBusy = true;
    try {
      const r = await api("/api/tcp/hblist/beds");
      dbBeds = new Map(r.beds.map((b) => [b.yatakId, b]));
      dbConnected = true; dbNote = "";
      applyBeds(r.units || []);
    } catch (e) {
      // Bağlı değil: YBDB bilgileri kalkar. Erişilemedi: eldekiler kalır, bir dakika sonra yeniden denenir
      if (e.status === 409 || e.status === 404) {
        dbNote = e.status === 404 ? "Ajan Hasta listesinin YBDB okumasını desteklemiyor — ajanı güncelleyin (0.31.0+)" : "";
        if (dbBeds.size || dbConnected) { dbConnected = false; dbBeds = new Map(); applyBeds([]); }
      } else dbNote = "YBDB okunamadı: " + e.message;
    } finally {
      dbBusy = false;
      render();
    }
  }

  function applyBeds(unitNames) {
    unitOrder = new Map([...new Set(unitNames.map((x) => x.trim().toLocaleUpperCase("tr")))].sort((a, b) => a.localeCompare(b, "tr")).map((x, i) => [x, i]));
    for (const u of units.values()) u.order = unitOrder.get(u.bolum.toLocaleUpperCase("tr")) ?? -1;
    for (const b of beds.values()) setBed(b);
    syncDbBeds();
    updateCounts();
  }

  /** YBDB'de dolu her yatak listede olsun ("veri yok"); hasta çıkmışsa / YBDB koptuysa hiç veri gelmemiş satırlar kalkar. */
  function syncDbBeds() {
    for (const b of [...beds.values()]) if (b.noData && dbBeds.get(b.id)?.hastaId == null) beds.delete(b.id);
    for (const [id, info] of dbBeds) {
      if (info.hastaId == null || beds.has(id)) continue;
      const b = new HbBed(id, UNKNOWN);
      b.markNoData();
      setBed(b);
      beds.set(id, b);
    }
    startClock();
  }

  function setBed(b) {
    const info = dbBeds.get(b.id) ?? null;
    b.setPatient(info?.hastaId, info?.hastaAdi);
    b.unit = unitFor(info?.bolum, info?.odaAdi);
    b.setSources({ dbConnected, inDb: !!info, dbName: info?.yatakAdi ?? null, excelLoaded: !!excel, excel: excel?.get(String(b.id)) ?? null });
  }

  /** Yatağın ünitesi: odası (bölüm + oda adına göre tek nesne); oda adı yoksa bölüm adı. */
  function unitFor(bolum, oda) {
    bolum = (bolum ?? "").trim(); oda = (oda ?? "").trim();
    if (!bolum && !oda) return UNKNOWN;
    const title = oda || bolum, key = bolum.toLocaleUpperCase("tr") + "\u001f" + title.toLocaleUpperCase("tr");
    let u = units.get(key);
    if (!u) {
      u = { key, title, bolum, unknown: false, order: unitOrder.get(bolum.toLocaleUpperCase("tr")) ?? -1, collapsed: false, summary: "" };
      units.set(key, u);
    }
    return u;
  }

  /** Ortak cihaz listesi (Excel; IP'siz satırlar dahil): eşleşme tikleri ve monitör markası. */
  function setExcel(rows) {
    if (!rows?.length) excel = null;
    else {
      excel = new Map();
      const uniq = (a) => a.filter((x, i) => x && a.findIndex((y) => trEq(y, x)) === i);
      for (const r of rows) {
        const k = yatakKey(r.yatakId);
        if (!k) continue;
        let e = excel.get(k);
        if (!e) excel.set(k, (e = { names: [], ips: [], monitors: [] }));
        e.names.push(String(r.yatak ?? "").trim());
        e.ips.push(String(r.ip ?? "").trim());
        e.monitors.push([r.hbMarka, r.hbModel].map((x) => String(x ?? "").trim()).filter(Boolean).join(" - "));
      }
      for (const e of excel.values()) { e.names = uniq(e.names); e.ips = [...new Set(e.ips.filter(Boolean))]; e.monitors = uniq(e.monitors); }
    }
    for (const b of beds.values()) setBed(b);
    render();
  }

  function clear() {
    beds.clear();
    statusText = "Henüz HB_LIST gelmedi" + (paused ? PAUSED : ""); countText = "";
    syncDbBeds();   // YBDB'deki dolu yataklar temizlemeden sonra da listede kalır ("veri yok")
    updateCounts();
    sig = "";
    render();
  }

  // ── Sıra: ünite (bölüm, sonra oda; bilinmeyen en sonda), içinde seçili sütun ya da yatak ID ──
  const unitKey = (u) => (u.unknown ? "1" : "0") + "\u001f" + u.bolum + "\u001f" + u.title;
  function ordered() {
    const list = [...beds.values()].filter((b) => showNoData || !b.noData);
    const field = (b) => (sort.key === "id" ? b.id : sort.key === "hid" ? b.hastaId : b.yatakAdi === NONE ? null : b.yatakAdi);
    list.sort((a, b) => {
      const u = unitKey(a.unit).localeCompare(unitKey(b.unit), "tr");
      if (u) return u;
      if (sort) {
        const x = field(a), y = field(b);
        if (x == null || y == null) { if (x !== y) return x == null ? 1 : -1; }   // boşlar sonda
        else { const c = typeof x === "number" ? x - y : String(x).localeCompare(String(y), "tr", { numeric: true }); if (c) return c * sort.dir; }
      }
      return a.id - b.id;
    });
    return list;
  }

  // ── Çizim ──
  const tick1 = (ok, tip) => `<span class="hb-tk${ok ? " on" : ""}" title="${esc(tip)}">${ok ? "✓" : ""}</span>`;
  function cell(b, k, hide) {
    switch (k) {
      case "id": return [`<i class="hb-dot ${b.noData ? "nodata" : b.ageState}"></i><b class="mono">${b.id}</b>${tick1(b.idOk, b.idTip)}`, b.idTip];
      case "name": return [`${esc(b.yatakAdi)}${tick1(b.nameOk, b.nameTip)}`, b.nameTip];
      case "hid": return [esc(b.hasta), ""];
      case "pat": return [esc(b.hastaAdi(hide)), ""];
      case "ip": return [`<span class="mono">${esc(b.ip)}</span>${tick1(b.ipOk, b.ipTip)}`, b.ipTip];
      case "mon": return [esc(b.monitor), ""];
      case "age": return [esc(b.ageText), ""];
      case "ecg": case "pleth": case "art": case "resp":
        return showWaves ? [`<canvas class="hbw" data-w="${k}"></canvas>`, b.waves[k].tip]
          : [b.has(k) ? `<span class="hb-tk on">✓</span>` : "", b.has(k) ? `${b.waves[k].name} dalgası son 10 sn içinde geldi` : ""];
      default: return [esc(b.v[k] ?? ""), ""];
    }
  }

  function render() {
    if (!shown) return;
    const hide = hideNames();
    el.status.innerHTML = esc(statusText) + (countText ? ` · <span class="hb-count">${esc(countText)}</span>` : "")
      + (dbNote ? ` · <span class="hb-note">${esc(dbNote)}</span>` : "");
    tgl(el.hide, hide, "İsimleri gizle", 'hasta adları "A*** Y***" olarak görünür (ekran paylaşımı için; Cihaz Kontrol ile ortak)');
    tgl(el.waves, showWaves, "Dalgalar", "EKG / Pleth / Art / Resp hücrelerinde dalga: HB_LIST gerçek dalga gönderiyorsa o, göndermiyorsa son HR / PR / RR değerine göre TEMSİLİ (soluk, ince) çizim");
    tgl(el.noData, showNoData, "Verisi olmayan dolu yataklar", "YBDB kaydına göre dolu ama HB_LIST ile hiç verisi gelmemiş yataklar turuncu yazıyla listelenir");
    if (!beds.size) {
      sig = "";
      el.wrap.innerHTML = `<div class="tcp-empty">Henüz HB_LIST gelmedi. Dinleyiciyi başlatın; gelen her "Type": "HB_LIST" JSON'undaki yataklar burada satır satır görünür (görünüm açık olmasa da arka planda güncellenir).</div>`;
      stopFrames();
      return;
    }
    const list = ordered();
    const groups = [];
    for (const b of list) { let g = groups.at(-1); if (!g || g.unit !== b.unit) groups.push((g = { unit: b.unit, beds: [] })); g.beds.push(b); }
    const s = `${showWaves}|${sort?.key}${sort?.dir}|` + groups.map((g) => g.unit.key + (g.unit.collapsed ? "-" : "+") + (g.unit.collapsed ? "" : g.beds.map((b) => b.id).join(","))).join("|");
    if (s !== sig) {
      sig = s;
      const head = COLS.map(([k, l, t]) => `<th class="${SORTABLE.has(k) ? "hb-sort" : ""}"${SORTABLE.has(k) ? ` data-sort="${k}"` : ""}${t ? ` title="${esc(t)}"` : ""}>${l}${sort?.key === k ? (sort.dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("");
      el.wrap.innerHTML = `<table class="hbt"><thead><tr>${head}</tr></thead><tbody>${groups.map((g) =>
        `<tr class="group" data-u="${esc(g.unit.key)}" style="cursor:pointer"><td colspan="${COLS.length}">${g.unit.order >= 0 ? `<span class="gchip" style="background:${unitColor(g.unit.order)}"></span>` : ""}${g.unit.collapsed ? "▸" : "▾"} ${esc(g.unit.title)} <span class="gcount"></span></td></tr>`
        + (g.unit.collapsed ? "" : g.beds.map((b) => `<tr class="hbr" data-id="${b.id}">${COLS.map(([k]) => `<td data-c="${k}"></td>`).join("")}</tr>`).join(""))).join("")}</tbody></table>`;
    }
    // Hücreler yerinde güncellenir (değişmeyen dokunulmaz; dalga tuvalleri korunur)
    for (const g of groups) {
      const gc = el.wrap.querySelector(`tr.group[data-u="${CSS.escape(g.unit.key)}"] .gcount`);
      if (gc && gc.textContent !== g.unit.summary) gc.textContent = g.unit.summary;
    }
    for (const tr of el.wrap.querySelectorAll("tr.hbr")) {
      const b = beds.get(+tr.dataset.id);
      if (!b) continue;
      const cls = "hbr" + (b.silent ? " silent" : "") + (b.noData ? " nodata" : "");
      if (tr.className !== cls) tr.className = cls;
      if (tr.title !== b.tip) tr.title = b.tip;
      for (const td of tr.children) {
        const [h, t] = cell(b, td.dataset.c, hide);
        if (td._h !== h) { td._h = h; td.innerHTML = h; }
        if (t && td.title !== t) td.title = t;
      }
    }
    if (showWaves) startFrames(); else stopFrames();
  }

  function tgl(b, on, name, what) {
    b.setAttribute("aria-pressed", String(on));
    b.title = `${name}: ${on ? "açık" : "kapalı"} · ${what}`;
  }

  // Dalga hücreleri: görünürken ortak döngü (saniyede ~20 kare)
  function frame(t) {
    raf = requestAnimationFrame(frame);
    if (t - lastFrame < 48) return;
    lastFrame = t;
    const now = Date.now(), cs = getComputedStyle(root);
    const colors = Object.fromEntries(WAVE_KINDS.map(([k, , , v]) => [k, cs.getPropertyValue(v).trim() || "#94A3B8"]));
    for (const cv of el.wrap.querySelectorAll("canvas.hbw")) {
      const b = beds.get(+cv.closest("tr").dataset.id), k = cv.dataset.w;
      if (!b) continue;
      b.waves[k].advance(now);
      drawWave(cv, b.waves[k], colors[k]);
    }
  }
  function startFrames() { if (!raf && shown) { lastFrame = 0; raf = requestAnimationFrame(frame); } }
  function stopFrames() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }

  // ── Olaylar ──
  el.silent.addEventListener("change", () => { silentMin = +el.silent.value; storeSet("rbox.hb.silent", String(silentMin)); tick(); });
  el.hide.addEventListener("click", () => {
    storeSet("rbox.ctl.hideNames", hideNames() ? "0" : "1");
    window.dispatchEvent(new CustomEvent("rbox-hidenames"));
  });
  window.addEventListener("rbox-hidenames", () => render());
  el.waves.addEventListener("click", () => { showWaves = !showWaves; storeSet("rbox.hb.waves", showWaves ? "1" : "0"); render(); });
  el.noData.addEventListener("click", () => { showNoData = !showNoData; storeSet("rbox.hb.nodata", showNoData ? "1" : "0"); updateCounts(); render(); });
  el.fold.addEventListener("click", () => {
    const us = [...new Set([...beds.values()].map((b) => b.unit))];
    const anyOpen = us.some((u) => !u.collapsed);
    for (const u of us) u.collapsed = anyOpen;
    render();
  });
  el.wrap.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort]");
    if (th) {
      const k = th.dataset.sort;
      sort = sort?.key !== k ? { key: k, dir: 1 } : sort.dir > 0 ? { key: k, dir: -1 } : null;
      render();
      return;
    }
    const g = e.target.closest("tr.group");
    if (g) {
      const u = [...units.values(), UNKNOWN].find((x) => x.key === g.dataset.u);
      if (u) { u.collapsed = !u.collapsed; render(); }
    }
  });

  return {
    root, feed, setExcel, setActive, clear,
    get hasBeds() { return beds.size > 0; },
    /** Görünüm açıldı / kapandı: kapalıyken çizilmez (veri yine işlenir). İlk açılışta YBDB'deki dolu yataklar okunur. */
    setShown(on) {
      shown = on;
      if (!on) { stopFrames(); return; }
      sig = "";
      if (Date.now() - dbAt > DB_EVERY) refreshDb();
      render();
    },
    /** Tablo sekmeyle ayrılmış (Excel'e yapıştırılabilir), ekrandaki sırayla. */
    copyText() {
      const hide = hideNames();
      return [COPY_HEADER, ...ordered().map((b) => b.copyCells(hide))].join("\r\n") + "\r\n";
    },
  };
}
