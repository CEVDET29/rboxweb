export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Bekleyen çağrıyı geciktirir; flush() bekleyeni hemen çalıştırır (ör. kaydetmeden önce başlatma). */
export function debounce(fn, ms) {
  let t, pending = null;
  const d = (...a) => {
    pending = a;
    clearTimeout(t);
    t = setTimeout(() => { const p = pending; pending = null; fn(...p); }, ms);
  };
  d.flush = async () => {
    if (!pending) return;
    clearTimeout(t);
    const p = pending; pending = null;
    await fn(...p);
  };
  return d;
}

let toastTimer;
/** Panoya kopyalar. Pano API'si izin / odak yüzünden reddederse eski yöntemle (execCommand) dener; olmazsa hata fırlatır. */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return; } catch { /* aşağıda eski yöntem */ }
  const ta = Object.assign(document.createElement("textarea"), { value: text });
  ta.style.cssText = "position:fixed;opacity:0";
  document.body.append(ta); ta.select();
  const ok = document.execCommand("copy"); ta.remove();
  if (!ok) throw new Error("Kopyalanamadı");
}

export function toast(msg, ms = 2600) {
  let el = $(".toast");
  if (!el) { el = document.createElement("div"); el.className = "toast"; document.body.append(el); }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

export function storeGet(key, fallback = null) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
export function storeSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* özel pencere vb. */ }
}

export function sessionGet(key) { try { return sessionStorage.getItem(key); } catch { return null; } }
export function sessionSet(key, v) { try { v == null ? sessionStorage.removeItem(key) : sessionStorage.setItem(key, v); } catch { } }

/** Excel'in doğrudan açabileceği CSV: ";" ayraç (Türkçe Excel), UTF-8 BOM. */
export function downloadCsv(fileName, headers, rows) {
  const sep = ";";
  const cell = (v) => {
    const s = String(v ?? "");
    return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [headers, ...rows].map((r) => r.map(cell).join(sep));
  const blob = new Blob(["﻿" + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ── IP alanları için giriş kuralı (WPF Common/IpInput.cs ile aynı) ──
// Yalnızca rakam ve nokta, en fazla 4 oktet, her oktet 0–255 (uymayacaksa giriş yapılmaz). Oktetlerin baştaki
// sıfırları atılır: "02.03.200.01" → "2.3.200.1" ("0" tek başına kalır; 0.0.0.0 geçerli).
// Maske alanında ayrıca "/24" ya da "24" (CIDR 0–32) yazılabilir.

/** Oktetlerin baştaki sıfırlarını atar; caret: imleç konumu, yeni konumu da döner. Maskedeki "/024" → "/24". */
export function normalizeIp(text, caret = text.length) {
  let out = "", newCaret = -1, segStart = 0;
  for (let i = 0; i < text.length; i++) {
    if (i === caret) newCaret = out.length;
    const c = text[i];
    if (c === "." || c === "/") { out += c; segStart = out.length; continue; }
    // Bu oktette şimdiye kadar yalnızca "0" varsa ve ardından rakam geliyorsa o sıfır atılır
    if (/\d/.test(c) && out.length - segStart === 1 && out[segStart] === "0") {
      out = out.slice(0, segStart);
      if (newCaret > segStart) newCaret--;
    }
    out += c;
  }
  return { text: out, caret: newCaret < 0 ? out.length : newCaret };
}

/** Yazılmakta olan (yarım da olabilir: "172.16.") IPv4 geçerli mi (baştaki sıfırlar atılmış hâliyle). */
export function isPartialIp(text) {
  if (text === "") return true;
  if (!/^[\d.]*$/.test(text)) return false;
  const parts = text.split(".");
  if (parts.length > 4) return false;
  return parts.every((p, i) => (p === "" ? i === parts.length - 1 && i > 0 : p.length <= 3 && +p <= 255));
}

/** Ağ maskesi: IPv4 biçimi ya da CIDR ("/24", "24"). */
export function isPartialMask(text) {
  if (text.startsWith("/")) { const n = text.slice(1); return n === "" || (/^\d{1,2}$/.test(n) && +n <= 32); }
  return isPartialIp(text);
}

/** Metin kutusuna yalnızca kurala uyan girişi (yazma / yapıştırma) kabul ettirir. kind: "ip" | "mask". */
export function ipFilter(input, kind = "ip") {
  const ok = (t) => (kind === "mask" ? isPartialMask(t) : isPartialIp(t));
  input.addEventListener("beforeinput", (e) => {
    const paste = e.inputType === "insertFromPaste" || e.inputType === "insertFromDrop";
    if (e.data == null && !paste) return;                               // silme / biçim: serbest
    const el = e.target;
    // Yapıştırmada baştaki / sondaki boşluk ve satır sonu atılır (Excel hücresinden kopyalama)
    const data = paste ? (e.data ?? e.dataTransfer?.getData("text/plain") ?? "").trim() : e.data;
    // Kayıtlı değer zaten kurala uymuyorsa (eski ayar) düzeltmeye izin ver: yalnızca karakter türü denetlenir
    if (!ok(normalizeIp(el.value).text)) { if (!/^[\d./]*$/.test(data)) e.preventDefault(); return; }
    const start = el.selectionStart, raw = el.value.slice(0, start) + data + el.value.slice(el.selectionEnd);
    const n = normalizeIp(raw, start + data.length);
    if (!ok(n.text)) { e.preventDefault(); return; }
    if (paste || n.text !== raw) {
      // Kırpılmış / sıfırları atılmış metni kendimiz yaz
      e.preventDefault();
      el.value = n.text;
      el.setSelectionRange(n.caret, n.caret);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}

/** Oda / yoğun bakım (bölüm) renkleri; WPF'teki UnitColors ile aynı sıra. */
export const UNIT_COLORS = ["#3B82F6", "#10B981", "#F59E0B", "#A855F7", "#EC4899", "#14B8A6", "#EF4444", "#84CC16"];
export const unitColor = (i) => (i < 0 ? "transparent" : UNIT_COLORS[i % UNIT_COLORS.length]);

// ── Ortak sıralama (WPF Common/GridSort.cs ile aynı kural) ─────────────
const IP_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const MAC_RE = /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i;
const isEmptyVal = (v) => v == null || (typeof v === "number" ? Number.isNaN(v) : String(v).trim() === "");
function ipNum(s) {
  const m = IP_RE.exec(s); if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((x) => x <= 255) ? ((o[0] * 256 + o[1]) * 256 + o[2]) * 256 + o[3] : null;
}

/**
 * Tablo sıralaması: sayılar sayısal ("9" < "12"), IPv4 oktet oktet, MAC onaltılık, metinler Türkçe ve içindeki
 * sayılar sayısal ("Yatak 2" < "Yatak 10"); boş değerler her iki yönde de sonda. dir: 1 artan, -1 azalan.
 */
export function sortCompare(a, b, dir = 1) {
  const ea = isEmptyVal(a), eb = isEmptyVal(b);
  if (ea || eb) return ea && eb ? 0 : ea ? 1 : -1;
  if (typeof a === "boolean" && typeof b === "boolean") return (a - b) * dir;
  const na = typeof a === "number" ? a : /^\s*-?\d+(\.\d+)?\s*$/.test(a) ? Number(a) : null;
  const nb = typeof b === "number" ? b : /^\s*-?\d+(\.\d+)?\s*$/.test(b) ? Number(b) : null;
  if (na != null && nb != null) return (na - nb) * dir;
  const sa = String(a).trim(), sb = String(b).trim();
  const ia = ipNum(sa), ib = ipNum(sb);
  if (ia != null && ib != null) return (ia - ib) * dir;
  if (MAC_RE.test(sa) && MAC_RE.test(sb)) {
    const ka = sa.replace(/[:-]/g, "").toUpperCase(), kb = sb.replace(/[:-]/g, "").toUpperCase();
    return (ka < kb ? -1 : ka > kb ? 1 : 0) * dir;
  }
  return sa.localeCompare(sb, "tr", { numeric: true, sensitivity: "base" }) * dir;
}

export const ICONS = {
  ping: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12h4l3-8 4 16 3-8h6"/></svg>',
  update: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>',
  control: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
  ybdb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg>',
  files: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg>',
  palette: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.7-.9 1.4-1.8l-.4-1.2A1.5 1.5 0 0 1 14.4 16H17a4 4 0 0 0 4-4c0-5-4-9-9-9z"/><circle cx="7.5" cy="11" r="1.2" fill="currentColor"/><circle cx="10" cy="7" r="1.2" fill="currentColor"/><circle cx="14.5" cy="7" r="1.2" fill="currentColor"/><circle cx="17" cy="11" r="1.2" fill="currentColor"/></svg>',
  port: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="12" rx="2"/><path d="M8 7V4h8v3M7 12v3M10.3 12v3M13.7 12v3M17 12v3"/></svg>',
  tcp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/></svg>',
  chip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3m0 0l-4 4m4-4l4 4M4 21h16"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  chevrons: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8l5-5 5 5M7 16l5 5 5-5"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/></svg>',
  version: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/><path d="M12 8v4l2 2"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  redo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  checkAll: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="7" width="14" height="14" rx="2.5"/><path d="M3 15V5.5A2.5 2.5 0 0 1 5.5 3H15"/><path d="M10.5 14l2.5 2.5 4.5-5"/></svg>',
  checkNone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  term: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l6-6-6-6M12 19h8"/></svg>',
  globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16"/></svg>',
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9.5h18M3 15h18M9 4v16M15 4v16"/></svg>',
  power: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v9"/><path d="M6.3 6.8a8 8 0 1 0 11.4 0"/></svg>',
  wifi: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.6 16a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19.3" r="1" fill="currentColor"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  xmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
  filter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/></svg>',
  ethernet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M4 8h16v10H4z"/><path d="M9 8V5h6v3"/><path d="M8 18v-3M11 18v-3M14 18v-3M17 18v-3"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5L2.5 20h19z"/><path d="M12 10v4.5M12 17.3v.2"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8.5 6h12M8.5 12h12M8.5 18h12"/><path d="M3.8 6h.4M3.8 12h.4M3.8 18h.4" stroke-width="2.8"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 20L20 4"/></svg>',
  screen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3.5" width="19" height="14" rx="2"/><path d="M6.5 8l2.5 2.5-2.5 2.5M11.5 13h4M8 21h8"/></svg>',
  timer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v4.5h-4.5"/><path d="M12 8v4l2.5 2"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
  eraser: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20H8.5L4 15.5a2 2 0 0 1 0-2.8L13.2 3.5a2 2 0 0 1 2.8 0l4.5 4.5a2 2 0 0 1 0 2.8L11 20"/><path d="M9 9l6.5 6.5"/></svg>',
  pulse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12h4l2.5-6 4 13 3-9 1.5 2H22"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>',
};

// ── Sütun genişliği (WPF DataGrid gibi) ─────────────────────────────
// data-cols="anahtar" verilmiş sabit düzenli tablolarda (table.fixed + colgroup) başlık hücresinin kenarı sürüklenir,
// kenara çift tıklayınca sütun içeriğine sığar. Genişlikler tarayıcıda hatırlanır (rbox.cols.<anahtar>). Genişliği
// verilmemiş sütun (ör. Hasta) kalan yeri doldurur; onun kayıtlı değeri en küçük genişliğidir. Başlığı yeniden
// çizilen ya da sonradan oluşturulan tablolar da kapsanır (belge düzeyinde dinleyici + MutationObserver).
const COL_EDGE = 6, COL_MIN = 36;

/** Tablonun sütun bilgisi; ilk çağrıda HTML'deki varsayılanlar saklanır. */
function colInfo(table) {
  if (table._cols) return table._cols;
  const cols = [...table.querySelectorAll(":scope > colgroup > col")];
  const def = cols.map((c) => parseFloat(c.style.width) || null);
  const flex = def.indexOf(null);
  const minW0 = parseFloat(table.style.minWidth) || 0;
  const fixedSum = def.reduce((s, w) => s + (w || 0), 0);
  const flexMin = flex < 0 ? 0 : Math.max(120, minW0 - fixedSum);
  return (table._cols = { cols, def, flex, minW0, flexMin, w: def.map((w, i) => (i === flex ? flexMin : w)) });
}

function applyCols(table, widths, save) {
  const ci = colInfo(table);
  ci.w = widths;
  ci.cols.forEach((c, i) => { if (i !== ci.flex) c.style.width = widths[i] + "px"; });
  table.style.minWidth = widths.reduce((s, w) => s + w, 0) + "px";
  if (save) storeSet("rbox.cols." + table.dataset.cols, JSON.stringify(widths.map(Math.round)));
}

function restoreCols(table) {
  if (table._colsRestored) return;
  table._colsRestored = true;
  const ci = colInfo(table);
  let saved = null;
  try { saved = JSON.parse(storeGet("rbox.cols." + table.dataset.cols) || "null"); } catch { /* bozuk kayıt */ }
  if (Array.isArray(saved) && saved.length === ci.cols.length && saved.every((x) => x >= COL_MIN && x < 5000)) applyCols(table, saved);
}

/** Fare başlık hücresinin bir kenarındaysa genişliği değişecek sütunun sırası; değilse -1. */
function edgeColumn(e) {
  const th = e.target.closest?.("table.fixed[data-cols] > thead th");
  if (!th) return { th: null, idx: -1 };
  const r = th.getBoundingClientRect();
  let cell = null;
  if (e.clientX >= r.right - COL_EDGE) cell = th;
  else if (e.clientX <= r.left + COL_EDGE) cell = th.previousElementSibling;
  if (!cell) return { th, idx: -1 };
  let idx = 0;
  for (let p = cell.previousElementSibling; p; p = p.previousElementSibling) idx += p.colSpan || 1;
  return { th, idx };
}

/** Sütunun içeriğe sığan genişliği: başlık ve (en çok 600) satırın taşan içeriği dahil. */
function fitWidth(table, idx) {
  const ncol = colInfo(table).cols.length;
  const need = (cell) => {
    let w = cell.scrollWidth;
    // Rozet gibi kendi içinde "…" ile kesilen öğeler hücreyi taşırmaz: onların taşan kısmı da eklenir
    for (const k of cell.querySelectorAll(".badge, b, span")) if (k.scrollWidth > k.clientWidth) w = Math.max(w, cell.clientWidth + k.scrollWidth - k.clientWidth);
    return w;
  };
  let w = 0;
  const hr = table.tHead?.rows[0];
  if (hr && hr.cells.length === ncol) w = need(hr.cells[idx]);
  const rows = table.tBodies[0]?.rows ?? [];
  for (let i = 0; i < rows.length && i < 600; i++) if (rows[i].cells.length === ncol) w = Math.max(w, need(rows[i].cells[idx]));
  return Math.min(Math.max(COL_MIN, Math.ceil(w) + 4), 900);
}

const FLEX_MIN = 60;

/**
 * İtmeli sütun boyutlandırma (WPF 1.62.0 GridColumns): sürüklenen, b ile b+1 sütunları arasındaki çizgidir.
 *  • sola (dx < 0): sağdaki sütun genişler; yer önce soldaki dolduran sütundan, sonra çizgiye en yakın sütundan
 *    başlayarak (b, b-1 …) alınır; her sütun en küçük genişliğinde durur, kaybolmaz.
 *  • sağa (dx > 0): soldaki sütun genişler; yer önce sağdaki dolduran sütundan, sonra çizgiye en yakın sütunlardan
 *    alınır; yer kalmazsa tablo genişler (yatay kayar).
 * Son sütunun sağ kenarı yalnız o sütunu boyutlandırır. Hep sürüklemenin başındaki genişliklerden (S) hesaplanır.
 */
function pushWidths(S, mins, b, dx, flex) {
  const w = S.map(Math.round), n = w.length;
  dx = Math.round(dx);
  if (b >= n - 1) { w[b] = Math.max(mins[b], w[b] + dx); return w; }
  const take = (order, need) => {
    let got = 0;
    for (const i of order) {
      if (got >= need) break;
      const c = Math.min(need - got, Math.max(0, w[i] - mins[i]));
      w[i] -= c; got += c;
    }
    return got;
  };
  if (dx < 0) {
    const order = flex >= 0 && flex <= b ? [flex] : [];
    for (let i = b; i >= 0; i--) if (i !== flex) order.push(i);
    w[b + 1] += take(order, -dx);
  } else if (dx > 0) {
    const order = flex > b ? [flex] : [];
    for (let i = b + 1; i < n; i++) if (i !== flex) order.push(i);
    take(order, dx);
    w[b] += dx;
  }
  return w;
}

let fillOn = false, fillRaf = 0, fillTmr = 0;
/** data-fill işaretli öğelerin yüksekliğini sayfa pencerenin altına tam oturacak şekilde ayarlar.
 *  data-fill="1400" → pencere 1400px'ten darsa dokunmaz (alt alta dizilen yerleşimler için). */
export function refill() {
  if (fillRaf) return;
  // Arka plandaki sekmede rAF durur; zamanlayıcı yedeği sayfa görünmezken de yerleşimi günceller
  const run = () => { cancelAnimationFrame(fillRaf); clearTimeout(fillTmr); fillRaf = 0; fillNow(); };
  fillRaf = requestAnimationFrame(run);
  fillTmr = setTimeout(run, 100);
}
export function installFill() {
  if (fillOn) return;
  fillOn = true;
  addEventListener("resize", refill);
  const ro = new ResizeObserver(refill);
  ro.observe(document.body);
  ro.observe(document.querySelector("main"));          // body en az 100vh: içerik kısalınca body değişmez, main değişir
  new MutationObserver(refill).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  new MutationObserver(refill).observe(document.getElementById("view"), { childList: true });
  refill();
}
function fillNow() {
  const main = document.querySelector("main");
  if (!main) return;
  const sx = scrollX, sy = scrollY;
  const mainBottom = () => main.getBoundingClientRect().bottom + parseFloat(getComputedStyle(main).marginBottom || 0);
  // Yan yana iki öğe birbirinin satır yüksekliğini etkiler: ikinci geçiş ilkini son duruma oturtur
  const els = [...document.querySelectorAll("[data-fill]")];
  for (const el of els.length > 1 ? [...els, ...els] : els) {
    if (!el.offsetParent) continue;
    if (innerWidth < (+el.dataset.fill || 0)) { el.style.height = el.style.maxHeight = ""; continue; }
    const scrollers = [el, ...el.querySelectorAll(".table-wrap, .logbox, .tcp-con")].map((s) => [s, s.scrollTop]);
    const h = el.getBoundingClientRect().height;
    el.style.maxHeight = "none";
    el.style.height = h + "px";
    const gap = innerHeight - mainBottom();          // + boşluk, − taşma
    const b0 = mainBottom();
    el.style.height = (h + 4000) + "px";
    const grow = mainBottom() - b0;                   // öğe 4000 uzayınca sayfa ne kadar uzadı
    const nh = Math.max(160, Math.round(h + 4000 - grow + gap));
    el.style.height = (Math.abs(nh - h) < 2 ? h : nh) + "px";
    scrollers.forEach(([s, t]) => { s.scrollTop = t; });
  }
  if (scrollX !== sx || scrollY !== sy) scrollTo(sx, sy);
}

let colResizeOn = false;
/** Sütun genişliği ayarını tüm sayfada etkinleştirir (bir kez, app.js çağırır). */
export function installColumnResize() {
  if (colResizeOn) return;
  colResizeOn = true;
  document.querySelectorAll("table.fixed[data-cols]").forEach(restoreCols);
  new MutationObserver((recs) => {
    for (const r of recs) for (const n of r.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.matches("table.fixed[data-cols]")) restoreCols(n);
      else if (n.firstElementChild) n.querySelectorAll("table.fixed[data-cols]").forEach(restoreCols);
    }
  }).observe(document.body, { childList: true, subtree: true });

  let hoverTh = null;
  document.addEventListener("pointermove", (e) => {
    if (e.buttons) return;
    const { th, idx } = edgeColumn(e);
    if (hoverTh && hoverTh !== th) hoverTh.classList.remove("col-edge");
    hoverTh = th;
    th?.classList.toggle("col-edge", idx >= 0);
  }, { passive: true });

  document.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const { th, idx } = edgeColumn(e);
    if (idx < 0) return;
    e.preventDefault();
    const table = th.closest("table");
    restoreCols(table);
    const ci = colInfo(table);
    // Sürüklemenin başında her sütunun görünen genişliği (dolduran sütun kalan yeri kaplıyor olabilir)
    const shown = [...table.tHead.rows[0].cells].map((c) => c.getBoundingClientRect().width);
    if (shown.length !== ci.w.length) return;
    const mins = shown.map((_, i) => (i === ci.flex ? FLEX_MIN : COL_MIN));
    const start = e.clientX;
    let moved = false;
    document.body.classList.add("col-resizing");
    // Kenarda basılınca gelen "click" (sürükleme ya da çift tıklama) sıralama yapmasın
    const stop = (ce) => { ce.stopPropagation(); ce.preventDefault(); };
    table.addEventListener("click", stop, { capture: true });
    const move = (ev) => {
      const dx = ev.clientX - start;
      if (!moved && Math.abs(dx) < 2) return;
      moved = true;
      const w = pushWidths(shown, mins, idx, dx, ci.flex);
      // Dolduran sütunun kayıtlı değeri en küçük genişliğidir: varsayılandan büyük kaydedilmesin ki pencere
      // daralınca tablo gereksiz yere yatay kaymasın (geniş pencerede yine kalan yeri doldurur)
      if (ci.flex >= 0) w[ci.flex] = Math.max(mins[ci.flex], Math.min(w[ci.flex], ci.flexMin));
      applyCols(table, w);
    };
    const up = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.body.classList.remove("col-resizing");
      if (moved) applyCols(table, ci.w, true);
      setTimeout(() => table.removeEventListener("click", stop, { capture: true }), 60);
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  });

  document.addEventListener("dblclick", (e) => {
    const { th, idx } = edgeColumn(e);
    if (idx < 0) return;
    e.preventDefault();
    const table = th.closest("table");
    restoreCols(table);
    const ci = colInfo(table);
    const w = [...ci.w];
    w[idx] = fitWidth(table, idx);
    applyCols(table, w, true);
  });
}

/**
 * İki sütunlu ızgaranın arasına sürüklenebilir ayraç koyar (WPF ColumnSplitter gibi): sol sütunun genişliği
 * sürükleyerek değişir, çift tıklayınca varsayılana döner, tarayıcıda hatırlanır (storeKey). Izgara tek sütuna
 * indiğinde (dar ekran, CSS) ayraç gizlenir. Izgaraya "split" sınıfı eklenir; genişlik --split-left değişkeninde.
 * side: "right" ile sağdaki sütun boyutlanır (--split-right; minRight o zaman soldaki sütunun en küçüğüdür).
 * min / max sayı ya da her sürüklemede okunan işlev olabilir (ör. ölçülen en küçük genişlik, ızgaranın %65'i).
 * Sağ tarafta CSS'teki --split-min değişkeni (verilmişse) kayıtlı genişliğin de altına inilmesini engeller.
 */
export function columnSplitter(grid, storeKey, { min = 260, minRight = 360, max = Infinity, side = "left" } = {}) {
  const right = side === "right";
  const varName = right ? "--split-right" : "--split-left";
  const val = (v) => (typeof v === "function" ? v() : v);
  grid.classList.add("split");
  const handle = document.createElement("div");
  handle.className = "vsplit";
  handle.title = "Sürükleyerek genişliği ayarlayın · çift tıklayınca varsayılan";
  grid.firstElementChild.after(handle);
  const pane = () => (right ? grid.lastElementChild : grid.firstElementChild);
  const apply = (px) => {
    if (px == null) { grid.style.removeProperty(varName); return; }
    // Pencere daralırsa öbür sütun en az minRight kalsın
    const v = `min(${Math.round(px)}px, calc(100% - ${minRight + 16}px))`;
    grid.style.setProperty(varName, right ? `max(var(--split-min, 0px), ${v})` : v);
  };
  const saved = Number(storeGet(storeKey));
  if (saved > 0) apply(saved);
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { handle.setPointerCapture(e.pointerId); } catch { /* etkin işaretçi yok */ }
    handle.classList.add("drag");
    const start = e.clientX, w0 = pane().getBoundingClientRect().width;
    const total = grid.getBoundingClientRect().width;
    const hi = Math.min(val(max), total - minRight - handle.offsetWidth), lo = val(min);
    const move = (ev) => {
      const dx = ev.clientX - start;
      apply(Math.max(lo, Math.min(w0 + (right ? -dx : dx), hi)));
    };
    const up = () => {
      handle.classList.remove("drag");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      storeSet(storeKey, String(Math.round(pane().getBoundingClientRect().width)));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });
  handle.addEventListener("dblclick", () => { apply(null); storeSet(storeKey, ""); });
}

// ── Ortak ızgara çizgileri (WPF Common/GridLines): bir modülde açılınca tüm tablolarda açılır ──
const GRID_KEY = "rbox.upd.grid";
const gridOn = () => storeGet(GRID_KEY) === "1";
function applyGrid(on) {
  document.documentElement.classList.toggle("gridlines", on);
  document.querySelectorAll(".grid-toggle").forEach((b) => b.setAttribute("aria-pressed", String(on)));
}
/** Modül araç çubuğuna konan ızgara düğmesi (HTML). Tıklama tek yerden (aşağıda) yakalanır. */
export const gridButton = (extra = "") =>
  `<button class="btn icon grid-toggle ${extra}" aria-pressed="${gridOn()}" title="Izgara çizgilerini göster / gizle (tüm tablolarda)">${ICONS.grid}</button>`;
document.addEventListener("click", (e) => {
  if (!e.target.closest(".grid-toggle")) return;
  const on = !gridOn();
  storeSet(GRID_KEY, on ? "1" : "");
  applyGrid(on);
});
applyGrid(gridOn());
