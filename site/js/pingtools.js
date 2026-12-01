// Ping Kontrol araçları (WPF 1.72 karşılığı): metin görüntüleyici, yedekler, cihaz geçmişi,
// tutarlılık raporu (Excel · cihaz · YBDB), toplu SSH komutu ve servis raporu.
import { api, stream, agent } from "./api.js";
import { esc, toast, copyText, downloadCsv, ICONS } from "./util.js";

// ── Pencere (modal) ─────────────────────────────────────────────
/** Basit modal: başlık, gövde HTML'i; Esc / arka plan / ✕ kapatır. Dönen: {el, body, close}. */
export function modal(title, bodyHtml, { wide = false, onClose } = {}) {
  const back = document.createElement("div");
  back.className = "modal-back";
  back.innerHTML = `<div class="modal${wide ? " wide" : ""}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-h"><span class="modal-t">${esc(title)}</span>
        <button class="btn ib" data-close title="Kapat (Esc)">${ICONS.xmark}</button></div>
      <div class="modal-b">${bodyHtml}</div></div>`;
  document.body.append(back);
  const top = () => [...document.querySelectorAll(".modal-back")].at(-1) === back;
  const onKey = (e) => { if (e.key === "Escape" && top()) { e.stopPropagation(); close(); } };
  function close() { back.remove(); document.removeEventListener("keydown", onKey, true); onClose?.(); }
  document.addEventListener("keydown", onKey, true);
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  back.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) close(); });
  return { el: back.firstElementChild, body: back.querySelector(".modal-b"), close };
}

/** Salt okunur metin (JsonSettings, yedek içeriği, komut çıktısı). */
export function showText(title, text) {
  const m = modal(title, `<div class="row" style="margin-bottom:8px"><span class="sm muted">${(text || "").split("\n").length} satır</span>
      <span style="flex:1"></span><button class="btn ib" data-copy title="Kopyala">${ICONS.copy}</button></div>
    <pre class="modal-pre"></pre>`, { wide: true });
  m.body.querySelector("pre").textContent = text || "(boş)";
  m.body.querySelector("[data-copy]").addEventListener("click", async () => {
    try { await copyText(text || ""); toast("Kopyalandı"); } catch { toast("Kopyalanamadı"); }
  });
  return m;
}

// ── Yedekler ────────────────────────────────────────────────────
/** Cihazdaki güncelleme yedekleri (JsonSettings, dhcpcd, wpa_supplicant, rc.local): listele, göster, geri yükle. */
export function openBackups(ip, who) {
  const m = modal(`Yedekler — ${who}`, `
    <div class="row" style="margin-bottom:8px"><span class="sm muted" data-st>Yedekler okunuyor…</span><span style="flex:1"></span>
      <button class="btn ib" data-refresh title="Yenile">${ICONS.redo}</button></div>
    <div class="table-wrap modal-table"><table><thead><tr><th>Dosya</th><th>Yedek yolu</th><th>Tarih</th><th>Boyut</th><th></th></tr></thead>
      <tbody></tbody></table></div>
    <div class="sm muted" style="margin-top:8px">Geri yüklemede o anki dosya da önce yedeklenir; işlem geri alınabilir.</div>`, { wide: true });
  const st = m.body.querySelector("[data-st]"), tb = m.body.querySelector("tbody");
  let items = [], busy = false;

  async function load() {
    busy = true; st.textContent = "Yedekler okunuyor…"; tb.innerHTML = "";
    try {
      const r = await api("/api/ping/backups", { method: "POST", body: { ip } });
      items = r.items || [];
      st.textContent = items.length === 0 ? "Bu cihazda yedek yok." : `${items.length} yedek (yeniden eskiye)`;
      tb.innerHTML = items.map((b, i) => `<tr><td><b>${esc(b.fileName)}</b></td><td class="mono sm">${esc(b.path)}</td>
        <td>${esc(b.timeText)}</td><td>${esc(b.sizeText)}</td>
        <td class="actions"><button class="btn mini" data-view="${i}">Göster</button> <button class="btn mini" data-restore="${i}">Geri yükle</button></td></tr>`).join("");
    } catch (e) { st.textContent = "Okunamadı: " + e.message; }
    busy = false;
  }

  m.body.addEventListener("click", async (e) => {
    if (busy) return;
    if (e.target.closest("[data-refresh]")) { load(); return; }
    const v = e.target.closest("[data-view]"), r = e.target.closest("[data-restore]");
    const b = items[+(v || r)?.dataset[v ? "view" : "restore"]];
    if (!b) return;
    if (v) {
      st.textContent = "Okunuyor…";
      try { const x = await api("/api/ping/file", { method: "POST", body: { ip, path: b.path } }); st.textContent = ""; showText(`${b.fileName} yedeği · ${b.timeText} · ${ip}`, x.text); }
      catch (err) { st.textContent = "Okunamadı: " + err.message; }
      return;
    }
    if (!confirm(`${b.original}\n\n${b.timeText} tarihli yedek geri yüklensin mi?\nŞu anki dosya önce yedeklenir.`)) return;
    busy = true; st.textContent = "Geri yükleniyor…";
    try {
      await api("/api/ping/backups/restore", { method: "POST", body: { ip, path: b.path } });
      busy = false; await load(); st.textContent = `${b.fileName} geri yüklendi (${b.timeText}).`;
    } catch (err) { busy = false; st.textContent = "Geri yüklenemedi: " + err.message; }
  });
  load();
}

// ── Cihaz geçmişi ───────────────────────────────────────────────
const pct = (v) => (v == null ? "veri yok" : "%" + String(v).replace(".", ","));

/** Bir cihazın Ping Kontrol geçmişi: son görülme, çalışma oranı, kesintiler ve kontrol listesi. */
export async function openHistory(ip, who) {
  const m = modal(`Cihaz geçmişi — ${who}`, `<div data-sum class="row" style="gap:18px;margin-bottom:10px"><span class="muted">Okunuyor…</span></div>
    <div class="row" style="margin-bottom:8px"><label class="chk"><input type="checkbox" data-changes checked> Yalnızca değişiklikler</label>
      <span style="flex:1"></span><span class="sm muted" data-count></span></div>
    <div class="table-wrap modal-table"><table><thead><tr><th>Zaman</th><th>Ping</th><th>Yatak ID</th><th>Sorun</th><th>Durum</th></tr></thead><tbody></tbody></table></div>
    <div class="sm muted" data-folder style="margin-top:8px"></div>`, { wide: true });
  const $b = (s) => m.body.querySelector(s);
  let data;
  try { data = await api("/api/ping/history", { method: "POST", body: { ip } }); }
  catch (e) { $b("[data-sum]").innerHTML = `<span class="txt-error">Okunamadı: ${esc(e.message)}</span>`; return; }
  const s = data.summary, all = data.records || [];
  $b("[data-sum]").innerHTML = `<span>Son görülme: <b>${esc(s.lastSeen || "hiç yanıt yok")}</b></span>
    <span>Son 24 saat: <b>${pct(s.uptime24h)}</b></span><span>Son 7 gün: <b>${pct(s.uptime7d)}</b></span>
    <span>7 günde kesinti: <b>${s.outages7d}</b></span>`;
  $b("[data-folder]").textContent = "Kayıt klasörü (ajan bilgisayarı): " + data.folder;

  function fill() {
    let rows = all;
    if ($b("[data-changes]").checked) {
      rows = all.filter((r, i) => { const p = all[i - 1]; return !p || r.pingOk !== p.pingOk || r.bedId !== p.bedId || r.problem !== p.problem || r.status !== p.status; });
    }
    rows = [...rows].reverse();
    $b("[data-count]").textContent = all.length === 0 ? "" : `${rows.length} satır · toplam ${all.length} kontrol`;
    $b("tbody").innerHTML = all.length === 0
      ? `<tr><td colspan="5" class="empty">Kayıt yok. Bu cihaz tarandıkça (elle ya da izleme modunda) geçmiş birikir.</td></tr>`
      : rows.map((r) => `<tr><td class="mono sm">${esc(r.time)}</td>
          <td>${r.pingOk === true ? `<span class="badge sev-ok">${r.pingMs < 1 ? "<1" : r.pingMs} ms</span>` : r.pingOk === false ? `<span class="badge sev-warn">Yanıt yok</span>` : "—"}</td>
          <td class="mono">${esc(r.bedId) || "—"}</td><td>${r.problem ? `<span class="badge sev-error">Sorunlu</span>` : ""}</td><td>${esc(r.status)}</td></tr>`).join("");
  }
  $b("[data-changes]").addEventListener("change", fill);
  fill();
}

// ── Tutarlılık raporu ───────────────────────────────────────────
const bedKey = (s) => { const t = String(s ?? "").trim(); return /^-?\d+$/.test(t) ? String(+t) : t; };
const norm = (s) => String(s ?? "").trim().toLocaleUpperCase("tr");
const SEV_ORDER = { error: 0, warn: 1, info: 2, ok: 3 };
const RESULT_TEXT = { ok: "Tutarlı", error: "Hatalı", warn: "Kontrol et", info: "Bilgi" };

/**
 * Excel cihaz listesi, cihazdan okunan yatak ID (Ping sonucu) ve YBDB (Yatak / Cihaz tabloları) karşılaştırması.
 * items: [{oda, yatak, yatakId, ip, res}] — res yalnızca tamamlanmış taramada dolu. YBDB bağlı değilse yalnızca Excel ve cihaz.
 */
export function openConsistency(items) {
  const m = modal("Tutarlılık raporu — Excel · cihaz · YBDB", `
    <div class="row" style="margin-bottom:8px"><label class="chk"><input type="checkbox" data-probs> Yalnızca sorunlular</label>
      <span style="flex:1"></span>
      <button class="btn ib" data-refresh title="Yenile">${ICONS.redo}</button>
      <button class="btn ib" data-csv title="CSV olarak dışa aktar">${ICONS.down}</button></div>
    <div class="sm muted" data-st style="margin-bottom:8px">Karşılaştırılıyor…</div>
    <div class="table-wrap modal-table"><table><thead><tr><th>Oda</th><th>Yatak</th><th>Yatak ID</th><th>IP</th><th>Cihazdaki ID</th>
      <th>YBDB yatak</th><th>YBDB cihazları</th><th>Sonuç</th><th>Açıklama</th></tr></thead><tbody></tbody></table></div>`, { wide: true });
  const $b = (s) => m.body.querySelector(s);
  let rows = [];

  async function build() {
    $b("[data-st]").textContent = "Karşılaştırılıyor…";
    let beds = null, devices = null, note;
    try {
      const y = await api("/api/ping/ybdb");
      if (!y.connected) note = "YBDB'ye bağlı değil: YBDB sütunları boş (YBDB Oda Yönetimi'nden bağlanın).";
      else if (y.error) note = "YBDB okunamadı: " + y.error;
      else { beds = y.beds; devices = y.devices; note = `YBDB: ${beds.length} yatak, ${devices.length} cihaz kaydı.`; }
    } catch (e) { note = "YBDB okunamadı: " + e.message; }

    const bedMap = new Map(), devMap = new Map();
    (beds || []).forEach((b) => { const k = bedKey(b.yatakId); if (!bedMap.has(k)) bedMap.set(k, b); });
    (devices || []).forEach((d) => { const k = bedKey(d.yatakId); if (!k) return; if (!devMap.has(k)) devMap.set(k, []); devMap.get(k).push(d.adi || "?"); });
    const group = (f) => { const g = new Map(); items.forEach((i) => { const k = f(i); if (k) { if (!g.has(k)) g.set(k, []); g.get(k).push(i); } }); return g; };
    const byBed = group((i) => bedKey(i.yatakId)), byIp = group((i) => i.ip);

    rows = items.map((it) => {
      const bed = bedKey(it.yatakId), R = it.res, f = [];
      const row = { oda: it.oda, yatak: it.yatak, excelBedId: it.yatakId, ip: it.ip,
        deviceBedId: R?.deviceBedId ?? (R?.bedState === "unread" ? "okunamadı" : ""), ybdbBed: "", ybdbDevices: "", f };
      const others = (list) => list.filter((x) => x !== it).map((x) => x.yatak || x.ip).join(", ");
      if (!bed) f.push(["warn", "Excel'de yatak ID yok"]);
      else if (byBed.get(bed).length > 1) f.push(["error", "Excel'de aynı yatak ID başka satırda da var: " + others(byBed.get(bed))]);
      if (it.ip && byIp.get(it.ip).length > 1) f.push(["error", "Excel'de aynı IP başka satırda da var: " + others(byIp.get(it.ip))]);

      switch (R?.bedState) {
        case "mismatch": f.push(["error", `Cihazdaki yatak ID farklı: ${R.deviceBedId}`]); break;
        case "999": f.push(["warn", "Cihazdaki yatak ID 999 (ayarlanmamış)"]); break;
        case "unread": f.push(["warn", "Cihazdan yatak ID okunamadı: " + (R.bedReason || "?")]); break;
        case "match": case "noexcel": break;
        default: f.push(["info", "Cihazın yatak ID'si henüz okunmadı (Ping'de 'Yatak ID' ile tarayın)"]);
      }
      if (beds && bed) {
        const yb = bedMap.get(bed);
        if (yb) { row.ybdbBed = `${yb.oda} / ${yb.yatak}`; if (norm(yb.yatak) !== norm(it.yatak)) f.push(["info", `YBDB'deki yatak adı farklı: ${yb.yatak}`]); }
        else { row.ybdbBed = "yok"; f.push(["error", "YBDB'de bu yatak ID yok"]); }
      }
      if (devices && bed) {
        const names = devMap.get(bed);
        if (names) row.ybdbDevices = names.join(", ");
        else { row.ybdbDevices = "—"; f.push(["info", "YBDB'de bu yatağa cihaz (monitör / ventilatör) kaydı yok"]); }
      }
      row.sev = f.length === 0 ? "ok" : f.some((x) => x[0] === "error") ? "error" : f.some((x) => x[0] === "warn") ? "warn" : "info";
      row.issues = [...f].sort((a, b) => SEV_ORDER[a[0]] - SEV_ORDER[b[0]]).map((x) => x[1]).join(" · ");
      return row;
    });
    fill();
    const err = rows.filter((r) => r.sev === "error").length, warn = rows.filter((r) => r.sev === "warn").length;
    $b("[data-st]").textContent = `${rows.length} satır · ${err} hatalı · ${warn} kontrol edilmeli  ·  ${note}`;
  }

  function fill() {
    const list = rows.filter((r) => !$b("[data-probs]").checked || r.sev === "error" || r.sev === "warn")
      .sort((a, b) => SEV_ORDER[a.sev] - SEV_ORDER[b.sev]);
    $b("tbody").innerHTML = list.length === 0 ? `<tr><td colspan="9" class="empty">Gösterilecek satır yok.</td></tr>`
      : list.map((r) => `<tr><td>${esc(r.oda)}</td><td>${esc(r.yatak)}</td><td class="mono">${esc(r.excelBedId)}</td><td class="mono">${esc(r.ip)}</td>
        <td class="mono">${esc(r.deviceBedId)}</td><td>${esc(r.ybdbBed)}</td><td>${esc(r.ybdbDevices)}</td>
        <td><span class="badge sev-${r.sev}">${RESULT_TEXT[r.sev]}</span></td>
        <td class="sm" title="${esc(r.f.map((x) => "• " + x[1]).join("\n"))}">${esc(r.issues)}</td></tr>`).join("");
  }

  $b("[data-probs]").addEventListener("change", fill);
  $b("[data-refresh]").addEventListener("click", build);
  $b("[data-csv]").addEventListener("click", () => {
    if (!rows.length) return;
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    downloadCsv(`tutarlilik_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.csv`,
      ["ODA", "YATAK", "YATAK ID", "IP", "CİHAZDAKİ ID", "YBDB YATAK", "YBDB CİHAZLARI", "SONUÇ", "AÇIKLAMA"],
      rows.map((r) => [r.oda, r.yatak, r.excelBedId, r.ip, r.deviceBedId, r.ybdbBed, r.ybdbDevices, RESULT_TEXT[r.sev], r.issues]));
  });
  build();
}

// ── Toplu SSH komutu ────────────────────────────────────────────
const PRESETS = ["uptime -p", "df -h / | tail -1", "free -m | awk 'NR==2'", "vcgencmd measure_temp", "vcgencmd get_throttled",
  "hostname -I", "cat /proc/loadavg", "date '+%Y-%m-%d %H:%M:%S'"];

/** İşaretli cihazlarda aynı komut (en fazla 4 cihaz aynı anda). targets: [{ip, who}]. */
export function openBulkCommand(targets) {
  let ctl = null;
  const m = modal(`Toplu komut — ${targets.length} cihaz`, `
    <div class="row" style="gap:8px;margin-bottom:8px">
      <input type="text" data-cmd class="mono-input" placeholder="Komut (ör. uptime -p)" style="flex:1;min-width:260px" autocomplete="off">
      <select data-preset title="Hazır komut"><option value="">Hazır komut…</option>${PRESETS.map((p) => `<option>${esc(p)}</option>`).join("")}</select>
      <label class="chk" title="Komut root olarak çalışır (sudo, SSH şifresiyle)"><input type="checkbox" data-sudo> sudo (root)</label>
      <label class="chk" title="Cihaz başına en uzun süre">Süre <input type="number" data-timeout value="30" min="3" max="600" style="width:64px"> sn</label>
      <button class="btn primary" data-run>Çalıştır</button></div>
    <div class="row" style="margin-bottom:8px"><span class="sm muted" data-st>Komutu yazıp Çalıştır'a basın. SSH bilgisi üst banttaki ortak SSH kullanıcısıdır.</span>
      <span style="flex:1"></span><button class="btn ib" data-copy title="Sonuçları kopyala">${ICONS.copy}</button></div>
    <div class="table-wrap modal-table"><table><thead><tr><th style="width:200px">Cihaz</th><th style="width:110px">Sonuç</th><th>Çıktı</th></tr></thead><tbody></tbody></table></div>`,
  { wide: true, onClose: () => ctl?.abort() });
  const $b = (s) => m.body.querySelector(s);
  const res = targets.map((t) => ({ ...t, state: "idle", exitCode: null, output: "", error: "" }));
  const outOf = (r) => (r.output || "") + (r.error ? (r.output ? "\n" : "") + r.error : "");

  function fill() {
    $b("tbody").innerHTML = res.map((r, i) => {
      const badge = r.state === "running" ? `<span class="badge sev-info">Çalışıyor</span>`
        : r.state === "done" ? (r.exitCode === 0 ? `<span class="badge sev-ok">Tamam</span>`
          : `<span class="badge sev-error">${r.exitCode < 0 ? "Bağlanamadı" : "Çıkış " + r.exitCode}</span>`)
        : r.state === "cancelled" ? `<span class="badge sev-warn">İptal</span>` : `<span class="sev-muted">—</span>`;
      const out = outOf(r);
      return `<tr><td>${esc(r.who)}</td><td>${badge}</td>
        <td><pre class="bulk-out" data-out="${i}" title="Tümünü görmek için tıklayın">${esc(out.length > 600 ? out.slice(0, 600) + "…" : out)}</pre></td></tr>`;
    }).join("");
  }

  $b("[data-preset]").addEventListener("change", (e) => { if (e.target.value) $b("[data-cmd]").value = e.target.value; e.target.value = ""; $b("[data-cmd]").focus(); });
  $b("[data-cmd]").addEventListener("keydown", (e) => { if (e.key === "Enter") $b("[data-run]").click(); });
  $b("tbody").addEventListener("click", (e) => {
    const p = e.target.closest("[data-out]"); if (!p) return;
    const r = res[+p.dataset.out], out = outOf(r);
    if (out) showText(`Çıktı — ${r.who}`, out);
  });
  $b("[data-copy]").addEventListener("click", async () => {
    const txt = res.filter((r) => r.state === "done").map((r) => `### ${r.who} (çıkış ${r.exitCode})\n${outOf(r)}`).join("\n\n");
    if (!txt) { toast("Henüz sonuç yok"); return; }
    try { await copyText(txt); toast("Sonuçlar kopyalandı"); } catch { toast("Kopyalanamadı"); }
  });

  $b("[data-run]").addEventListener("click", async () => {
    if (ctl) { ctl.abort(); return; }
    const command = $b("[data-cmd]").value.trim();
    if (!command) { toast("Komut yazın."); return; }
    const sudo = $b("[data-sudo]").checked;
    if (!confirm(`${targets.length} cihazda çalıştırılsın mı?${sudo ? " (root olarak)" : ""}\n\n${command}`)) return;
    res.forEach((r) => Object.assign(r, { state: "idle", exitCode: null, output: "", error: "" }));
    ctl = new AbortController();
    const run = $b("[data-run]");
    run.textContent = "Durdur"; run.classList.replace("primary", "danger");
    let done = 0;
    $b("[data-st]").textContent = `Çalışıyor: 0/${res.length}`;
    fill();
    try {
      await stream("/api/ping/bulk", { targets: res.map((r, i) => ({ id: i, ip: r.ip })), command, sudo, timeoutSeconds: +$b("[data-timeout]").value || 30 },
        (msg) => {
          const r = res[msg.id];
          if (msg.type === "running" && r) r.state = "running";
          else if (msg.type === "item" && r) { Object.assign(r, { state: "done", exitCode: msg.exitCode, output: msg.output, error: msg.error }); done++; }
          else return;
          $b("[data-st]").textContent = `Çalışıyor: ${done}/${res.length}`;
          fill();
        }, ctl.signal);
    } catch (e) { if (e.name !== "AbortError") toast("Komut kesildi: " + e.message, 4000); }
    const aborted = ctl?.signal.aborted;
    res.forEach((r) => { if (r.state === "running" || (aborted && r.state === "idle")) r.state = "cancelled"; });
    ctl = null;
    if (!m.el.isConnected) return;
    const ok = res.filter((r) => r.state === "done" && r.exitCode === 0).length;
    $b("[data-st]").textContent = `${ok}/${res.length} cihazda başarılı` + (aborted ? " · durduruldu" : "");
    run.textContent = "Çalıştır"; run.classList.replace("danger", "primary");
    fill();
  });
  fill();
  $b("[data-cmd]").focus();
}

// ── Servis raporu (HTML) ────────────────────────────────────────
/**
 * Tek dosyalık servis raporu (tarayıcıda "Yazdır → PDF olarak kaydet"): özet, sorunlu cihazlar (sebebiyle),
 * son 7 günün çalışma oranı ve tüm cihazlar. items: [{oda, yatak, yatakId, ip, res, ping, deviceBed, status, reason}].
 */
export async function buildServiceReport(items, excelName, lastRunInfo) {
  let uptime = {};
  try { uptime = await api("/api/ping/history/summary", { method: "POST", body: { ips: items.filter((i) => i.ip).map((i) => i.ip) } }); } catch { /* özet olmadan */ }
  const H = (s) => esc(s ?? "");
  const checkedItems = items.filter((i) => i.res);
  const isBedIssue = (i) => ["mismatch", "999", "unread"].includes(i.res?.bedState);
  const problems = checkedItems.filter((i) => i.res.hasProblem || ["999", "unread"].includes(i.res.bedState));
  const n = (f) => items.filter(f).length;
  const up = (ip) => {
    const s = uptime[ip];
    return !s || s.uptime7d == null ? "—" : "%" + String(s.uptime7d).replace(".", ",") + (s.outages7d > 0 ? ` (${s.outages7d} kesinti)` : "");
  };
  const row = (i, withReason) => `<tr${i.res?.hasProblem ? ' class="bad"' : ""}><td>${H(i.oda)}</td><td>${H(i.yatak)}</td><td>${H(i.yatakId)}</td>
    <td class="mono">${H(i.ip)}</td><td>${H(i.ping)}</td><td>${H(i.deviceBed)}</td><td>${H(i.status)}</td><td>${withReason ? H(i.reason) : H(up(i.ip))}</td></tr>`;
  const head = "<tr><th>Oda</th><th>Yatak</th><th>Yatak ID</th><th>IP</th><th>Ping</th><th>Cihazdaki ID</th><th>Durum</th>";
  const now = new Date().toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" });

  return `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>RasyoBOX servis raporu</title><style>
:root{--bg:#fff;--fg:#1d2433;--muted:#5d6779;--line:#d9dee7;--head:#f3f5f9;--bad:#fdecec;--accent:#1f3a68}
@media (prefers-color-scheme:dark){:root{--bg:#14171d;--fg:#e6e9ef;--muted:#9aa3b2;--line:#2c323d;--head:#1d2129;--bad:#3a1f22;--accent:#8fb3ff}}
@media print{:root{--bg:#fff;--fg:#000;--muted:#444;--line:#bbb;--head:#eee;--bad:#fbe3e3;--accent:#1f3a68}}
body{font:13px 'Segoe UI',Arial,sans-serif;background:var(--bg);color:var(--fg);margin:28px}
h1{font-size:20px;color:var(--accent);margin:0 0 4px}h2{font-size:15px;margin:26px 0 8px}
.muted{color:var(--muted)}.cards{display:flex;flex-wrap:wrap;gap:10px;margin-top:16px}
.card{border:1px solid var(--line);border-radius:8px;padding:10px 14px;min-width:120px}.card b{display:block;font-size:20px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid var(--line);padding:5px 7px;text-align:left;vertical-align:top}
th{background:var(--head);font-size:11.5px;text-transform:uppercase}tr.bad td{background:var(--bad)}.mono{font-family:Consolas,monospace}
</style></head><body>
<h1>RasyoBOX servis raporu</h1>
<div class="muted">${H(now)} · Cihaz listesi: ${H(excelName)} · ${H(lastRunInfo || "tarama yok")} · RasyoBOX Web · ajan ${H(agent.info?.version || "?")}</div>
<div class="cards"><div class="card">Toplam<b>${items.length}</b></div><div class="card">Kontrol edilen<b>${checkedItems.length}</b></div>
<div class="card">Ping OK<b>${n((i) => i.res?.pingOk === true)}</b></div><div class="card">Yanıt yok<b>${n((i) => i.res?.pingOk === false)}</b></div>
<div class="card">MAC uyuşmazlığı<b>${n((i) => i.res?.macMatch === false)}</b></div><div class="card">Yatak ID sorunu<b>${n(isBedIssue)}</b></div></div>
<h2>Sorunlu cihazlar (${problems.length})</h2>
${problems.length === 0 ? '<p class="muted">Sorunlu cihaz yok.</p>' : `<table>${head}<th>Açıklama</th></tr>${problems.map((i) => row(i, true)).join("")}</table>`}
<h2>Tüm cihazlar (${items.length})</h2><table>${head}<th>Son 7 gün</th></tr>${items.map((i) => row(i, false)).join("")}</table>
${checkedItems.length < items.length ? `<p class="muted">${items.length - checkedItems.length} cihaz bu oturumda kontrol edilmedi.</p>` : ""}
</body></html>`;
}
