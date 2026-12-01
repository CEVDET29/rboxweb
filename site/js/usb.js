// USB aygıtları paneli (WPF UsbWindow): Cihaz Kontrol kartındaki USB karesine tıklanınca açılır.
// Cihazın USB aygıtlarını ve hub'larını listeler; sürücüyü ayırır (unbind) / bağlar (bind) ya da sıfırlar (unbind → 5 sn → bind).
// Okuma / komutlar ajandadır (/api/control/usb/*; liste sudo'suz, işlemler sudo ile). Cihaz başına tek panel; başlıktan sürüklenir.
import { api } from "./api.js";
import { esc, ICONS, storeGet, storeSet } from "./util.js";
import { usbClassify, usbTitle, usbTypeName } from "./control.js";
import { nextZ } from "./tty.js";

const VALID = /^(\d+-\d+(\.\d+)*|usb\d+)$/;
const panels = new Map();   // ip → panel

/** Paneli açar (açıksa öne getirir). onClosed: panel kapanınca (WPF'te pencere kapanınca kart yeniden okunur). */
export function openUsb(ip, name, onClosed) {
  const p = panels.get(ip);
  if (p) { p.front(); return; }
  panels.set(ip, createPanel(ip, name, onClosed));
}

/** "usb1" → [1, ""], "1-1.2" → [1, "1.2"]: kök hub önce, sonra bağlantı ağacı sırası. */
function sortKey(n) {
  if (n.startsWith("usb")) return [+n.slice(3) || 0, ""];
  const i = n.indexOf("-");
  return [+n.slice(0, i) || 0, n.slice(i + 1)];
}
/** Aygıt dev, hub'ın arkasında mı: "usb1" → "1-…", "1-1" → "1-1.…". */
const isBehind = (hub, dev) => (hub.startsWith("usb") ? dev.startsWith(hub.slice(3) + "-") : dev.startsWith(hub + "."));

/** Ajanın ham DEV= / HUB= satırları → satırlar (WPF UsbWindow.Parse). */
export function parseUsb(stdout, ip) {
  const rows = [], hubs = [];
  for (const line of String(stdout).replace(/\r/g, "").split("\n")) {
    if (line.startsWith("HUB=")) { const h = line.slice(4).split("|"); if (h.length >= 7 && VALID.test(h[0])) hubs.push(h); continue; }
    if (!line.startsWith("DEV=")) continue;
    const p = line.slice(4).split("|");
    if (p.length < 6 || !VALID.test(p[0])) continue;
    const nets = p[5].split(" ").filter(Boolean).map((x) => { const i = x.indexOf("="); return i > 0 ? [x.slice(0, i), x.slice(i + 1)] : [x, ""]; });
    const vidPid = p[1].toUpperCase();
    const c = usbClassify(p[0], vidPid, p[6] ?? "");
    const type = usbTypeName(p[7] ?? "", p[8] ?? "");
    rows.push({ name: p[0], vidPid, title: usbTitle(p[2], p[3], vidPid, type), driver: p[4].trim(), nets,
      carries: nets.some((n) => n[1] === ip), internal: c.internal, reason: c.reason, hub: false, downstream: 0, oc: [] });
  }
  // Hub'lar: arkasındaki aygıtlar ve SSH bağlantısı aygıt satırlarından ve diğer hub'lardan bulunur
  const all = [...rows.map((r) => r.name), ...hubs.map((h) => h[0])];
  const carrying = rows.filter((r) => r.carries).map((r) => r.name);
  for (const h of hubs) {
    const name = h[0], ports = parseInt(h[5], 10) || 0;
    const oc = h[6].split(" ").filter(Boolean).map((x) => x.split(":")).filter((x) => x.length === 2)
      .map(([a, b]) => [parseInt(a, 10), parseInt(b, 10)]).filter(([a, b]) => Number.isFinite(a) && b > 0).sort((a, b) => a[0] - b[0]);
    const kind = (name.startsWith("usb") ? "kök hub" : "hub") + (ports > 0 ? `, ${ports} port` : "");
    const vidPid = h[1].toUpperCase(), title = usbTitle(h[2], h[3], vidPid, "");
    const c = usbClassify(name, vidPid, h[7] ?? "");
    rows.push({ name, vidPid, title: title === "(adsız)" ? kind : `${title} · ${kind}`, driver: h[4].trim(), nets: [],
      carries: carrying.some((n) => isBehind(name, n)), internal: c.internal, reason: c.reason, hub: true,
      downstream: all.filter((n) => isBehind(name, n)).length, oc });
  }
  return rows.sort((a, b) => { const [x, y] = [sortKey(a.name), sortKey(b.name)]; return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0); });
}

function createPanel(ip, name, onClosed) {
  const el = document.createElement("div");
  el.className = "ttyp usbp";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", `USB aygıtları · ${name}`);
  const w = Math.max(480, Math.min(980, innerWidth - 32));   // gizli sekmede innerWidth 0 olabilir
  el.style.width = w + "px";
  el.style.left = Math.max(16, (innerWidth - w) / 2) + "px";
  el.style.top = "90px";
  let showHubs = storeGet("rbox.usb.hubs") === "1";
  let rows = [], readAt = null, doneText = null, busy = false, closed = false;

  el.innerHTML = `
    <div class="ttyp-h">
      <span class="ttyp-t" title="${esc(name)}">${ICONS.chip}<b>USB aygıtları · ${esc(name)}</b></span>
      <button class="btn icon" data-x="refresh" title="Listeyi yenile">${ICONS.redo}</button>
      <button class="btn icon" data-x="hubs" aria-pressed="${showHubs}">${ICONS.list}</button>
      <button class="btn icon" data-x="close" title="Kapat">${ICONS.xmark}</button>
    </div>
    <div class="usbp-st sm muted"></div>
    <div class="table-wrap usbp-w"><table class="compact usbp-t"><thead><tr>
      <th>PORT</th><th>KAYNAK</th><th>AYGIT</th><th>VID:PID</th><th>AĞ</th><th>DURUM</th><th>İŞLEM</th></tr></thead><tbody></tbody></table></div>
    <div class="ttyp-f usbp-note">Unbind: aygıtın sürücüsü ayrılır, aygıt kullanılamaz (port elektriği kesilmez). Bind: yeniden bağlar. Sıfırla: unbind, 5 sn bekleme, bind; cihazda arka planda çalışır, SSH bağlantısı kopsa da tamamlanır. Değişiklikler kalıcı değildir: cihaz yeniden başlatılınca hepsi bağlı açılır. HARİCİ: sonradan takılmış aygıt; kart içi: kartın üzerindeki çip (ör. Ethernet). Kart içi hub'lar hub düğmesiyle listelenir (takılan hub'lar her zaman görünür); hub'larda yalnızca Sıfırla var (arkasındaki tüm aygıtlar birkaç saniye kopar), portunda aşırı akım sayacı varsa durum sarı olur.</div>`;
  document.body.append(el);
  const st = el.querySelector(".usbp-st"), tbody = el.querySelector("tbody"), hubsBtn = el.querySelector("[data-x=hubs]");
  const front = () => { el.style.zIndex = nextZ(); };
  front();

  const setStatus = (t) => { st.textContent = t; };
  function setBusy(on, text) {
    busy = on;
    el.querySelectorAll("tbody button, [data-x=refresh]").forEach((b) => (b.disabled = on || b.dataset.off === "1"));
    if (text != null) setStatus(text);
  }

  async function load(done = null) {
    if (busy || closed) return;
    setBusy(true, "Okunuyor…");
    try {
      const r = await api("/api/control/usb/list", { method: "POST", body: { ip } });
      if (!r.ok) { setStatus("Okunamadı: " + r.error); return; }
      rows = parseUsb(r.stdout, ip);
      readAt = new Date();
      doneText = done;
      render();
    } catch (e) { setStatus("Okunamadı: " + e.message); }
    finally { setBusy(false); }
  }

  /** Kapalıyken yalnızca kart içi hub'lar (kök hub dahil) gizlenir; sonradan takılmış hub'lar her zaman görünür. */
  function render() {
    hubsBtn.setAttribute("aria-pressed", String(showHubs));
    hubsBtn.title = `Hub'ları göster: ${showHubs ? "açık" : "kapalı"} · kartın içindeki hub'ları (kök hub dahil) da listele. Sonradan takılan hub'lar her zaman görünür. Aşırı akım sayaçları ve Sıfırla hub satırında.`;
    if (!readAt) return;
    const vis = showHubs ? rows : rows.filter((r) => !(r.hub && r.internal));
    const boardHubs = rows.filter((r) => r.hub && r.internal).length;
    const external = rows.filter((r) => !r.internal && !r.hub).length, internalDevs = rows.filter((r) => !r.hub && r.internal).length;
    setStatus((doneText ? doneText + " · " : "") + (external ? `${external} harici` : "harici aygıt yok")
      + (internalDevs ? ` · ${internalDevs} kart içi` : "")
      + (boardHubs ? (showHubs ? ` · ${boardHubs} kart içi hub` : ` · ${boardHubs} kart içi hub gizli`) : "")
      + ` · ${readAt.toLocaleTimeString("tr-TR")}`);
    tbody.innerHTML = vis.length ? vis.map(rowHtml).join("") : `<tr><td colspan="7" class="muted">USB aygıtı yok</td></tr>`;
  }

  function rowHtml(r) {
    const bound = r.driver.length > 0, warn = !bound || r.oc.length > 0;
    const state = !bound ? "unbind edildi" : r.oc.length ? "aşırı akım" : "bağlı";
    const drvTip = (bound ? `Sürücü: ${r.driver}` : "Sürücüsü ayrılmış (Bind ile geri bağlanır)")
      + (r.oc.length ? "\nAşırı akım (açılıştan beri):\n" + r.oc.map(([p, c]) => `   port ${p}: ${c} kez`).join("\n") : "");
    const net = r.nets.length ? r.nets.map(([i, a]) => (a ? `${i} ${a}` : i)).join(", ") : "—";
    const canUnbind = bound && !r.carries;
    const unbindTip = r.carries ? "SSH bağlantısı bu aygıttan geçiyor: unbind edilirse bağlantı kopar ve geri bağlanamaz. Sıfırla'yı kullanın." : "Sürücüyü ayır (aygıt kullanılamaz olur)";
    const btn = (act, label, on, tip) => `<button class="btn mini" data-a="${act}" data-n="${esc(r.name)}" data-off="${on ? 0 : 1}" ${on && !busy ? "" : "disabled"} title="${esc(tip)}">${label}</button>`;
    return `<tr class="${r.internal ? "usb-int" : ""}">
      <td class="mono">${esc(r.name)}</td>
      <td>${r.internal ? `<span class="muted" title="${esc("Kartın üzerinde: " + r.reason)}">kart içi</span>` : `<span class="usb-pill" title="Sonradan takılmış aygıt">HARİCİ</span>`}</td>
      <td class="usb-title" title="${esc(r.title)}">${esc(r.title)}</td>
      <td class="mono">${esc(r.vidPid)}</td>
      <td>${esc(net)}</td>
      <td style="color:var(${warn ? "--warn-text" : "--ok-text"})" title="${esc(drvTip)}">${state}</td>
      <td class="usb-act">${r.hub ? "" : btn("unbind", "Unbind", canUnbind, unbindTip)}${btn("bind", "Bind", !bound, "Sürücüyü yeniden bağla")}${btn("reset", "Sıfırla", bound, "Unbind, 5 sn bekleme, bind (cihazda arka planda)")}</td></tr>`;
  }

  async function act(action, n) {
    const r = rows.find((x) => x.name === n);
    if (busy || !r || !VALID.test(n)) return;
    if (action === "unbind" && (r.carries || r.hub)) return;
    const what = `${r.name} · ${r.title}`;
    const hubNote = r.hub && r.downstream > 0 ? `\n\nBu hub'ın arkasındaki ${r.downstream} aygıt / hub da birkaç saniye kopar ve yeniden tanınır.` : "";
    const q = action === "unbind"
      ? `${name}\n\n${what}\nsürücüsü AYRILSIN (unbind) mı?\n\nAygıt, Bind ile geri bağlanana ya da cihaz yeniden başlatılana kadar kullanılamaz.`
        + (r.nets.length ? `\nAğ arayüzü (${r.nets.map((x) => x[0]).join(", ")}) kaybolur.` : "")
      : action === "bind" ? `${name}\n\n${what}\nsürücüsü yeniden BAĞLANSIN (bind) mı?`
      : `${name}\n\n${what}\nSIFIRLANSIN mı? (unbind → 5 sn → bind)` + hubNote
        + (r.carries ? "\n\nSSH bağlantısı bu aygıttan geçiyor: bağlantı birkaç saniye kopar, sonra liste yenilenir." : "");
    if (!confirm(q)) return;

    const done = action === "unbind" ? `${n} unbind edildi` : action === "bind" ? `${n} bağlandı` : `${n} sıfırlandı`;
    const wait = action === "reset" ? (r.carries ? 15 : 8) : 0;
    setBusy(true, action === "reset" ? "Sıfırlanıyor…" : "Komut gönderiliyor…");
    let res;
    try { res = await api("/api/control/usb/action", { method: "POST", body: { ip, name: n, action } }); }
    catch (e) { res = { ok: false, error: e.message }; }
    finally { setBusy(false); }
    if (closed) return;
    if (!res.ok && !(action === "reset" && r.carries)) {
      setStatus("Komut başarısız");
      alert(`${what}\n\nKomut başarısız.\n${res.error || ""}`);
      await load();
      return;
    }
    if (wait) {
      setBusy(true, `Sıfırlama sürüyor, ${wait} sn sonra liste yenilenecek…`);
      await new Promise((ok) => setTimeout(ok, wait * 1000));
      setBusy(false);
    }
    await load(done);
  }

  function close() {
    if (closed) return;
    closed = true;
    el.remove();
    panels.delete(ip);
    onClosed?.();
  }

  el.addEventListener("pointerdown", front, true);
  el.addEventListener("click", (e) => {
    const a = e.target.closest("[data-a]");
    if (a) { act(a.dataset.a, a.dataset.n); return; }
    const b = e.target.closest("[data-x]");
    if (!b) return;
    if (b.dataset.x === "close") close();
    else if (b.dataset.x === "refresh") load();
    else if (b.dataset.x === "hubs") { showHubs = !showHubs; storeSet("rbox.usb.hubs", showHubs ? "1" : "0"); render(); }
  });
  el.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

  const head = el.querySelector(".ttyp-h");
  head.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;
    const r = el.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    head.setPointerCapture(e.pointerId);
    const move = (m) => {
      el.style.left = Math.min(innerWidth - 80, Math.max(0, m.clientX - dx)) + "px";
      el.style.top = Math.min(innerHeight - 40, Math.max(0, m.clientY - dy)) + "px";
    };
    const up = () => { head.removeEventListener("pointermove", move); head.removeEventListener("pointerup", up); };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
  });

  render();
  load();
  return { front: () => { front(); el.querySelector("[data-x=close]").focus(); } };
}
