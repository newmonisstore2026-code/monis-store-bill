/* New Monis Store Bill – බඩු ඉල්ලීම
   The restaurant's sections ask for items from Main Stores on one bill a day (or more).
   A new bill is kept on the phone first and sent when there is internet. Back end: Supabase functions sb_* (project/supabase_setup.sql). */
"use strict";
const APP_VERSION = "1.1.0";

// ================================================================ storage, small helpers
const LS = {
  get(k, d) { try { const v = localStorage.getItem("sb1_" + k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem("sb1_" + k, JSON.stringify(v)); return true; } catch (_) { return false; } },
  del(k) { try { localStorage.removeItem("sb1_" + k); } catch (_) {} },
};
const $ = (id) => document.getElementById(id), app = $("app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const bi = (si, en) => `${esc(si)}<span class="en">${esc(en)}</span>`;
const nm = (i) => (i.si && i.si !== i.en ? bi(i.si, i.en) : esc(i.en));
const LK = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const lk = (d = Date.now()) => { const p = Object.fromEntries(LK.formatToParts(d).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`; };
const today = () => lk().slice(0, 10);
const addD = (d, n) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const num = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 3 });
const whole = (u) => u === "pcs" || u === "pack";
// "" or 0 = not on the bill. Returns a number, null (empty) or NaN (not a usable quantity)
const parse = (t, u) => { t = String(t ?? "").trim(); if (!t || /^0+(\.0*)?$/.test(t)) return null; return /^\d{1,6}(\.\d{1,3})?$/.test(t) && !(whole(u) && +t % 1) ? +t : NaN; };
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function newId() { // same bill number style as Snacks, so Main Stores scans it with its present screen
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", r = crypto.getRandomValues(new Uint8Array(4));
  return "SR" + today().slice(2).replaceAll("-", "") + "-" + Array.from(r, (b) => abc[b % 32]).join("");
}
const ROLE = { ADMIN: ["ඇඩ්මින්", "Admin"], MANAGER: ["මැනේජර්", "Manager"], CASHIER: ["කැෂියර්", "Cashier"] };
const PERM = { make: ["බිල් හදන්න", "Make bills"], change: ["බිල් වෙනස් කරන්න / මකන්න", "Edit and delete bills"], preset: ["ප්‍රීසෙට් හදන්න", "Make presets"], report: ["වාර්තා බලන්න", "See reports"], section: ["සෙක්ෂන් වෙනස් කරන්න", "Change sections"] };
const USUAL = { ADMIN: Object.keys(PERM), MANAGER: ["make", "change", "preset", "report"], CASHIER: ["make"] };

let tTimer;
function toast(text, opt = {}) {
  const t = $("toast"); t.className = opt.bad ? "bad" : ""; t.replaceChildren(document.createTextNode(text)); t.hidden = false;
  if (opt.undo) { const b = document.createElement("button"); b.textContent = "ආපසු / Undo"; b.onclick = () => { t.hidden = true; opt.undo(); }; t.append(b); }
  clearTimeout(tTimer); tTimer = setTimeout(() => (t.hidden = true), opt.ms || (opt.undo || opt.bad ? 8000 : 4000));
}
// a question inside the app; answers true, the typed text, or null
function ask({ si, en, ok = ["හරි", "Yes"], danger, input, type = "text" }) {
  const d = $("askDlg");
  d.innerHTML = `<form method="dialog"><h2>${bi(si, en)}</h2>${input ? `<div><label for="askIn">${esc(input)}</label><input id="askIn" type="${type}" maxlength="200" autocomplete="off"></div>` : ""}
    <div class="acts"><button value="" class="soft" formnovalidate>${bi("එපා", "No")}</button><button id="askOk" value="ok" class="${danger ? "bad" : ""}">${bi(ok[0], ok[1])}</button></div></form>`;
  d.returnValue = ""; d.showModal(); if (input) $("askIn").focus(); else $("askOk").focus();
  return new Promise((res) => { d.onclose = () => res(d.returnValue === "ok" ? (input ? $("askIn").value.trim() : true) : null); });
}
$("askDlg").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.id === "askIn") { e.preventDefault(); $("askOk").click(); } });

// ================================================================ Supabase (plain fetch)
class NetError extends Error {} class AuthError extends Error {} class ApiError extends Error {}
const CFG = window.NM_CONFIG, email = (u) => { const [a, b] = CFG.STAFF_EMAIL_BASE.split("@"); return `${a}+${String(u).trim().toLowerCase()}@${b}`; };
async function http(path, opts = {}, ms = 20000) {
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), ms); let res, data = null;
  try {
    res = await fetch(CFG.SUPABASE_URL + path, { ...opts, signal: ctl.signal, headers: { apikey: CFG.SUPABASE_KEY, "Content-Type": "application/json", ...(opts.headers || {}) } });
    const text = await res.text(); try { data = JSON.parse(text); } catch (_) {}
  } catch (_) { throw new NetError("ඉන්ටර්නෙට් නැහැ / No internet connection"); } finally { clearTimeout(tm); }
  if (res.status >= 500 || res.status === 429) throw new NetError("Server එක busy. ටිකකින් ආයෙ බලන්න / Server is busy, try again");
  return { res, data };
}
const session = () => LS.get("session", null);
const saveSession = (s) => LS.set("session", { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600), user_id: s.user && s.user.id });
async function signIn(username, password) {
  const { res, data } = await http("/auth/v1/token?grant_type=password", { method: "POST", body: JSON.stringify({ email: email(username), password }) });
  if (!res.ok) throw new ApiError(/invalid login/i.test(JSON.stringify(data)) ? "Username එක හරි password එක හරි වැරදියි / Wrong username or password" : (data && (data.msg || data.message)) || "Sign-in failed");
  saveSession(data);
}
// the Admin makes a sign-in for somebody else; the Admin stays signed in. Returns true when the username already existed.
async function makeLogin(username, password, name) {
  const { res, data } = await http("/auth/v1/signup", { method: "POST", body: JSON.stringify({ email: email(username), password, data: { store_bill: true, full_name: name } }) });
  if (res.ok) return false;
  if (/already/i.test(JSON.stringify(data))) return true;
  throw new ApiError((data && (data.msg || data.message)) || "Could not make the sign-in");
}
let refreshing = null;
function refreshSession() {
  return (refreshing ||= (async () => {
    const s = session(); if (!s) throw new AuthError("Please sign in");
    const { res, data } = await http("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: JSON.stringify({ refresh_token: s.refresh_token }) });
    if (!res.ok) throw new AuthError("ආයෙ sign in වෙන්න / Please sign in again"); saveSession(data);
  })().finally(() => (refreshing = null)));
}
async function rpc(fn, p = {}) {
  if (!session()) throw new AuthError("Please sign in");
  if (session().expires_at - 60 < Date.now() / 1000) await refreshSession();
  const call = () => http("/rest/v1/rpc/" + fn, { method: "POST", headers: { Authorization: "Bearer " + session().access_token }, body: JSON.stringify({ p }) });
  let { res, data } = await call(); if (res.status === 401) { await refreshSession(); ({ res, data } = await call()); }
  if (res.status === 401) throw new AuthError("ආයෙ sign in වෙන්න / Please sign in again");
  if (!res.ok) { const m = (data && data.message) || "Server error " + res.status, c = /^([A-Z_]+): /.exec(m); if (c && c[1] === "NOT_SIGNED_IN") throw new AuthError(m.slice(c[0].length)); const e = new ApiError(c ? m.slice(c[0].length) : m); e.code = c && c[1]; throw e; }
  return data;
}

// ================================================================ state
let B = LS.get("boot", null);          // what the server sent last: me, items, sections, presets, bills, users
let Q = LS.get("queue", []);           // new bills kept on this phone until the server has them
let D = LS.get("draft", null);         // the table being filled in
let held = LS.get("held", null);       // a half-filled bill, kept while a preset or an older bill is edited
let noAccess = null, needSignIn = false, online = navigator.onLine, syncing = null, again = false, busy = false, byId = {}, seen = new Map();
const blank = (kind = "bill") => ({ kind, day: today(), name: "", note: "", by: "", q: {}, extra: {}, editing: null, version: null });
D ||= blank();
const saveDraft = () => { LS.set("draft", D); if (held) LS.set("held", held); else LS.del("held"); };
const saveQueue = () => { if (!LS.set("queue", Q)) toast("ෆෝන් එකේ ඉඩ නැහැ, බිල් තියාගන්න බැරි වෙයි / Phone storage is full, bills may not be kept", { bad: 1 }); };
function setItems() { byId = Object.fromEntries(((B && B.items) || []).map(([id, si, en, u, on]) => [id, { id, si, en: String(en).replace(/\s+/g, " "), u, on: on !== false }])); }
function setBoot(b) { if (b.same) return false; B = b; LS.set("boot", b); setItems(); return true; }
setItems();
const me = () => B.me, isAdmin = () => me().role === "ADMIN", can = (p) => isAdmin() || me().perms.includes(p);
const mine = () => Q.filter((e) => e.user_id === (session() || {}).user_id);
// bills on this phone that the server does not have yet, then the server's
const allBills = () => { const q = mine(), has = new Set(q.map((e) => e.id)); return [...q.map(asBill), ...B.bills.filter((b) => !has.has(b.id))]; };
const asBill = (e) => ({ ...e, at: lk(e.saved_at), status: e.state === "attention" ? "attention" : "unsent" });
const findBill = (id) => allBills().find((b) => b.id === id) || seen.get(id);

// quantities {section: {item: qty}} -> bill lines, in the order of the sections and their items
function linesOf(q, extra = {}) {
  return B.sections.flatMap((sec) => { const o = q[sec.id] || {};
    return [...new Set([...sec.items, ...(extra[sec.id] || []), ...Object.keys(o)])].filter((sid) => byId[sid] && parse(o[sid], byId[sid].u) > 0)
      .map((sid) => ({ sec: sec.id, secSi: sec.si, secEn: sec.en, sid, si: byId[sid].si, en: byId[sid].en, unit: byId[sid].u, qty: parse(o[sid], byId[sid].u) })); });
}
const rowsOf = (sec) => [...new Set([...sec.items.filter((k) => byId[k] && byId[k].on), ...(D.extra[sec.id] || []), ...Object.keys(D.q[sec.id] || {}).filter((k) => String(D.q[sec.id][k]).trim())])].filter((k) => byId[k]);
const groups = (lines) => { const m = new Map(); lines.forEach((l) => { if (!m.has(l.sec)) m.set(l.sec, []); m.get(l.sec).push(l); }); return [...m.values()]; };
const slim = (lines) => lines.map((l) => ({ sec: l.sec, sid: l.sid, qty: l.qty }));
const qOf = (lines) => { const q = {}; lines.forEach((l) => ((q[l.sec] ||= {})[l.sid] = String(l.qty))); return q; };
const take = (q) => Object.fromEntries(Object.entries(q).map(([s, o]) => [s, Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]))]));
const hasQty = () => Object.values(D.q).some((o) => Object.values(o).some((v) => String(v).trim()));

// ================================================================ sync: one at a time, a request during a sync goes round once more
async function sendOne(e) {
  try {
    const r = await rpc("sb_save_bill", { request_id: e.rid, id: e.id, day: e.day, by: e.by, note: e.note, lines: slim(e.lines), saved_at: new Date(e.saved_at).toISOString(), offline: !!e.offline });
    Q = Q.filter((x) => x.rid !== e.rid); saveQueue(); setBoot(r.boot);
    if (r.cleared) toast("Admin reset කරපු නිසා පරණ බිලක් අයින් කළා / An old bill was cleared by the Admin's reset", { ms: 8000 });
    return true;
  } catch (err) {
    if (err instanceof NetError) { e.offline = true; online = false; } else if (err instanceof AuthError) needSignIn = true;
    else if (err.code === "NO_ACCESS") noAccess = err.message;
    else { e.state = "attention"; e.message = err.message; e.code = err.code; }
    saveQueue(); return e.state === "attention";
  }
}
function sync() {
  if (!session()) return Promise.resolve();
  if (syncing) { again = true; return syncing; }
  const run = async () => { do {
    again = false; Q = LS.get("queue", Q);
    for (const e of mine()) if (e.state !== "attention" && !(await sendOne(e))) break;
    if (!needSignIn) try { const b = await rpc("sb_boot", { rev: B && B.rev }); online = true; noAccess = null; setBoot(b); }
      catch (err) { if (err instanceof NetError) online = false; else if (err instanceof AuthError) needSignIn = true; else if (err.code === "NO_ACCESS") noAccess = err.message; }
  } while (again); };
  syncing = (navigator.locks ? navigator.locks.request("sb-sync", run) : run()).finally(() => { syncing = null; refresh(); });
  net(); return syncing;
}
addEventListener("online", () => { online = true; sync(); }); addEventListener("offline", () => { online = false; net(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") sync(); });
setInterval(() => { if (document.visibilityState === "visible") sync(); }, 15000);

// a change that needs the server now (edit, delete, presets, sections, users)
async function act(fn, p) {
  if (busy) return null; busy = true; document.body.classList.add("busy");
  try { const r = await rpc(fn, p); online = true; if (r.boot) setBoot(r.boot); return r; }
  catch (err) {
    if (err instanceof AuthError) { needSignIn = true; route(); } else if (err.code === "NO_ACCESS") { noAccess = err.message; route(); }
    toast(err instanceof NetError ? "මේකට ඉන්ටර්නෙට් ඕනේ. ආයෙ බලන්න / This needs internet, try again" : err.message, { bad: 1 }); return null;
  } finally { busy = false; document.body.classList.remove("busy"); net(); }
}

function net() {
  const n = $("net"), q = session() && B ? mine() : [], p = q.filter((e) => e.state !== "attention").length, a = q.length - p;
  if (!session()) { n.className = ""; return; }
  if (!navigator.onLine || !online) { n.className = "off"; n.textContent = `ඉන්ටර්නෙට් නැහැ${p ? ` · බිල් ${p}ක් ෆෝන් එකේ තියෙනවා, ඉන්ටර්නෙට් ආවම යනවා` : " · අලුත් බිල් හදන්න පුළුවන්"} / Offline${p ? `, ${p} waiting to be sent` : ""}`; }
  else if (a) { n.className = "bad"; n.textContent = `බිල් ${a}ක් බලන්න ඕනේ / ${a} bill${a > 1 ? "s need" : " needs"} attention`; }
  else if (p) { n.className = "wait"; n.textContent = `බිල් ${p}ක් යවනවා… / Sending ${p}…`; }
  else { n.className = ""; n.textContent = ""; }
}

// ================================================================ sign-in
function vLogin() {
  app.innerHTML = `<div class="login"><img src="logo.jpg" alt="New Monis Bakery" width="210" height="113"><form id="login" class="bill"><h1>${bi("ඇතුල් වෙන්න", "Sign in")}</h1>
    ${needSignIn && mineCount() ? `<p class="demo small">බිල් ${mineCount()}ක් ෆෝන් එකේ තියෙනවා. ඇතුල් වුණාම යනවා. / Bills on this phone are sent after you sign in.</p>` : ""}
    <div><label for="lu">Username</label><input id="lu" autocomplete="username" autocapitalize="none" spellcheck="false" required></div>
    <div><label for="lp">Password</label><input id="lp" type="password" autocomplete="current-password" required></div>
    <p id="lerr" class="err" role="alert"></p><button style="width:100%">${bi("ඇතුල් වෙන්න", "Sign in")}</button>
    <p class="small muted">Username එකක් නැත්නම් Admin ගෙන් ඉල්ලන්න. Stock ඇප් එකේ username එක තියෙන අයට ඒකම පාවිච්චි කරන්න පුළුවන්. / Ask the Admin for a username. Your Stock app username also works once the Admin adds you.</p></form></div>`;
  $("login").onsubmit = async (e) => {
    e.preventDefault(); const b = e.target.querySelector("button"); b.disabled = true; $("lerr").textContent = "";
    try { await signIn($("lu").value, $("lp").value); needSignIn = false; noAccess = null; if (B && B.me.id !== session().user_id) { B = null; LS.del("boot"); D = blank(); held = null; saveDraft(); }
      try { setBoot(await rpc("sb_boot", {})); online = true; } catch (err) { if (err.code !== "NO_ACCESS") throw err; noAccess = err.message; }
      history.replaceState(null, "", location.pathname); route(); sync();
    } catch (err) { $("lerr").textContent = err.message; b.disabled = false; }
  };
}
const mineCount = () => mine().length;
async function signOut() {
  const n = mineCount();
  if (n && !(await ask({ si: `බිල් ${n}ක් තාම යැවුණේ නැහැ. අයින් වෙනවද?`, en: `${n} bill${n > 1 ? "s are" : " is"} not sent yet. They stay on this phone and go when you sign in again. Sign out?`, ok: ["අයින් වෙන්න", "Sign out"] }))) return;
  const s = session(); if (s && navigator.onLine) http("/auth/v1/logout?scope=local", { method: "POST", headers: { Authorization: "Bearer " + s.access_token } }).catch(() => {});
  LS.del("session"); LS.del("boot"); B = null; D = blank(); held = null; saveDraft(); seen.clear(); needSignIn = false; noAccess = null; $("whoDlg").close(); history.replaceState(null, "", location.pathname); route();
}
function vNoAccess() {
  app.innerHTML = `<div class="login bill stack"><h1>${bi("තාම අවසර නැහැ", "No access yet")}</h1><p>${esc(noAccess)}</p><div class="acts"><button data-act="recheck">${bi("ආයෙ බලන්න", "Check again")}</button><button class="soft" data-act="out">${bi("අයින් වෙන්න", "Sign out")}</button></div></div>`;
}

// ================================================================ the table for the day (also used to make a preset)
const pill = (b) => ({ issued: `<span class="pill issued">දුන්නා ✓ Issued</span>`, waiting: `<span class="pill">ස්ටෝර්ස් එකට / Waiting</span>`, unsent: `<span class="pill unsent">යැවුණේ නැහැ / Not sent</span>`, attention: `<span class="pill attention">බලන්න ඕනේ / Problem</span>` }[b.status]);
function vEditor() {
  const isPre = D.kind === "preset"; if (!isPre && !D.editing && !hasQty()) D.day = today();
  app.innerHTML = `<div class="stack">
    <div class="headrow"><h1 style="font-size:23px">${isPre ? bi(D.editing ? "ප්‍රීසෙට් එක වෙනස් කරන්න" : "අලුත් ප්‍රීසෙට් එකක්", D.editing ? "Edit preset" : "New preset") : D.editing ? bi("බිල වෙනස් කරන්න", "Edit bill " + D.editing) : bi("දවසේ බිල", "Bill for the day")}</h1>
      ${isPre ? "" : `<input type="date" id="day" value="${esc(D.day)}" min="${addD(today(), -60)}" max="${addD(today(), 60)}" aria-label="Date / දිනය">`}</div>
    ${isPre ? `<div><label for="pname">ප්‍රීසෙට් එකේ නම / Preset name</label><input id="pname" maxlength="60" value="${esc(D.name)}" placeholder="උදා: සතියේ දවස / e.g. Weekday"></div>` : `
    <h2>ප්‍රීසෙට් එකක් තෝරන්න<span class="en">${B.presets.length ? "Choose a preset: all its items come at once" : can("preset") ? "No presets yet. Fill the table once, then save it as a preset" : "No presets yet"}</span></h2>
    <div class="pre" style="margin-top:8px" tabindex="0" aria-label="Presets">${B.presets.map((p) => `<button data-act="usePreset" data-id="${esc(p.id)}">${esc(p.name)}<span class="en">බඩු ${linesOf(p.q).length} items</span></button>`).join("")}
      ${can("preset") ? `<button class="save" data-act="savePreset">+ මේ ටේබල් එක තියාගන්න<span class="en">Save this table as a preset</span></button>` : ""}</div>`}
    <div class="jump" id="jump"></div>
    <div class="sheet"><table><thead><tr><th>භාණ්ඩය / Item</th><th>Unit</th><th>ප්‍රමාණය / Qty</th></tr></thead>
    ${B.sections.map((s) => `<tbody id="sec-${esc(s.id)}"><tr class="sec"><th colspan="3"><div><span>${esc(s.si)}<span class="en">${esc(s.en)}</span></span><button class="mini" data-act="pick" data-sec="${esc(s.id)}">+ බඩු / Add</button></div></th></tr>
      ${rowsOf(s).map((k) => { const v = (D.q[s.id] || {})[k] ?? "", i = byId[k]; return `<tr class="${parse(v, i.u) > 0 ? "on" : ""}"><td class="name">${nm(i)}</td><td class="u">${esc(i.u)}</td>
        <td class="q"><input id="q-${esc(s.id)}-${esc(k)}" data-sec="${esc(s.id)}" data-sid="${esc(k)}" inputmode="${whole(i.u) ? "numeric" : "decimal"}" enterkeyhint="next" autocomplete="off" maxlength="10" value="${esc(v)}" aria-label="${esc(s.en + ": " + i.en + ", " + i.u)}" aria-invalid="${Number.isNaN(parse(v, i.u))}"></td></tr>`; }).join("")}</tbody>`).join("")}
    </table></div>
    <p class="small muted">ප්‍රමාණයක් ගහපු බඩු විතරයි බිලට එන්නේ. හිස් ඒවා එන්නේ නැහැ. / Only items with a quantity go on the bill.</p>
    <div class="acts"><button class="soft" data-act="clear">${bi("ටේබල් එක හිස් කරන්න", "Clear the table")}</button>${isPre || D.editing ? `<button class="soft" data-act="dropDraft">${bi("අත්හරින්න", "Cancel")}</button>` : ""}</div>
  </div>
  <div class="bar"><div><span id="sum"></span><button data-act="${isPre ? "storePreset" : "review"}">${isPre ? bi("ප්‍රීසෙට් එක තියාගන්න", "Save preset") : bi("බිල බලන්න", "Review bill")}</button></div></div>`;
  totals();
}
function totals() {
  const lines = linesOf(D.q, D.extra), g = groups(lines);
  $("jump").innerHTML = B.sections.map((s) => { const n = lines.filter((l) => l.sec === s.id).length; return `<button class="${n ? "has" : ""}" data-act="jump" data-sec="${esc(s.id)}">${esc(s.si)} ${n || ""}</button>`; }).join("");
  $("sum").innerHTML = `<b>බඩු ${lines.length}</b><span class="en">${lines.length} items · ${g.length} sections</span>`;
}
function vReview() {
  const lines = linesOf(D.q, D.extra); if (D.kind !== "bill" || !lines.length) return go("new");
  app.innerHTML = `<div class="stack"><h1>${bi("බිල හරිද බලන්න", "Check the bill")}</h1><p>දිනය / Date: <b>${esc(D.day)}</b></p>
    <div><label for="by">ඇණවුම් කරන කෙනාගේ නම / Ordered by</label><input id="by" maxlength="60" autocomplete="off" value="${esc(D.by || me().name)}"><p class="small muted" style="margin-top:6px">වෙලාවයි දිනයයි ඉබේම වැටෙනවා. / The time and date are saved automatically.</p></div>
    ${billTable({ lines, status: "waiting" })}
    <div><label for="note">සටහන / Note</label><textarea id="note" maxlength="200">${esc(D.note)}</textarea></div>
  </div><div class="bar"><div><button class="soft" data-act="back">${bi("වෙනස් කරන්න", "Go back")}</button><button data-act="confirm">${D.editing ? bi("හරි, වෙනස් කරන්න", "Confirm the change") : bi("හරි, බිල හදන්න", "Confirm and save")}</button></div></div>`;
}
function billTable(b) {
  const done = b.status === "issued";
  return `<div class="sheet view"><table><thead><tr><th>භාණ්ඩය / Item</th><th class="n">ඉල්ලූ<span class="en">Requested</span></th>${done ? `<th class="n">දුන්<span class="en">Issued</span></th>` : ""}</tr></thead>
  ${groups(b.lines).map((g) => `<tbody><tr class="sec"><th colspan="${done ? 3 : 2}">${esc(g[0].secSi)}<span class="en">${esc(g[0].secEn)}</span></th></tr>${g.map((l) => { const more = done && !b.total ? [l.batch && "Batch " + l.batch, l.mfg && "MFG " + l.mfg, l.exp && "EXP " + l.exp, l.remarks].filter(Boolean).join(" · ") : "";
    return `<tr><td class="name">${nm(l)}${more ? `<span class="en">${esc(more)}</span>` : ""}</td><td class="n">${num(l.qty)} ${esc(l.unit)}</td>${done ? `<td class="n ${!b.total && l.issued !== l.qty ? "diff" : ""}">${num(l.issued || 0)} ${esc(l.unit)}</td>` : ""}</tr>`; }).join("")}</tbody>`).join("")}</table></div>`;
}

// ================================================================ bills
let other = null; // another day chosen on the Bills screen
const billBtn = (b) => `<button data-go="bill-${esc(b.id)}"><span>${esc(b.id)}<span class="en"><b>${esc(b.by)}</b> · ${esc(b.at.slice(b.at.slice(0, 10) === b.day ? 11 : 0))}<br>${groups(b.lines).map((g) => esc(g[0].secSi)).join(", ")} · බඩු ${b.lines.length}</span></span>${pill(b)}</button>`;
function vBills() {
  const all = allBills(), days = [...new Set(all.map((b) => b.day))].sort().reverse();
  app.innerHTML = `<div class="stack"><h1>${bi("බිල්පත්", "Bills")}</h1>
    ${days.map((day) => `<section class="list"><h2>${day === today() ? "අද / Today" : esc(day)}</h2>${all.filter((b) => b.day === day).sort((a, b) => (a.at < b.at ? 1 : -1)).map(billBtn).join("")}</section>`).join("") || `<p class="bill">මේ සතියේ බිල් නැහැ. / No bills this week.</p>`}
    ${can("make") ? `<button data-go="new">${bi("+ අලුත් බිලක්", "New bill")}</button>` : ""}
    <div class="bill stack"><label for="oday" style="margin:0">පරණ දවසක බිල් / Bills of an older day</label><input type="date" id="oday" max="${addD(today(), 60)}" value="${esc(other || "")}"><div id="olist" class="list"></div></div></div>`;
  if (other) loadDay();
}
async function loadDay() {
  const day = other, box = $("olist"); if (!box || !day) return; box.innerHTML = `<p class="small muted">Loading…</p>`;
  try { const L = await rpc("sb_bills", { day }); if (day !== other || !box.isConnected) return; L.forEach((b) => seen.set(b.id, b)); box.innerHTML = L.map(billBtn).join("") || `<p>ඒ දවසේ බිල් නැහැ. / No bills on that day.</p>`; }
  catch (err) { if (box.isConnected) box.innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}
let printing = null, paper = null;
const sizes = (id = "") => `<div class="acts">${["A4", "B5"].map((z) => `<button data-act="print" data-id="${esc(id)}" data-size="${z}">${id ? `${z} බිල print` : `${z} වාර්තාව print`}<span class="en">Print on ${z}</span></button>`).join("")}</div><div id="paper"></div>`;
let back = null; // the report a bill was opened from
function stepsTable(b) {
  const role = ROLE[b.role] ? ROLE[b.role][1] : "", row = (si, en, who, sub, at) => `<tr><th scope="row">${bi(si, en)}</th><td class="name">${who}${sub ? `<span class="en">${esc(sub)}</span>` : ""}</td><td class="nb">${at ? `${esc(at.slice(0, 10))}<span class="en">${esc(at.slice(11))}</span>` : ""}</td></tr>`;
  return `<div class="sheet rb steps"><table><thead><tr><th scope="col">${bi("වැඩේ", "Step")}</th><th scope="col">${bi("කවුද", "Who")}</th><th scope="col">${bi("කවදද, කීයටද", "Date, time")}</th></tr></thead><tbody>
    ${row("ඉල්ලුවේ", "Ordered by", esc(b.by), b.by === b.user ? role : "", b.at)}
    ${b.user !== b.by ? row("ඇප් එකට දැම්මේ", "Entered by", esc(b.user), role, b.at) : ""}
    ${b.version > 1 ? row("වෙනස් කළේ", "Edited by", esc(b.editBy), `v${b.version}`, b.editAt) : ""}
    ${b.status === "issued" ? row("දුන්නේ", "Issued by", esc(b.issuedBy), "Main Stores", b.issuedAt) : row("දුන්නේ", "Issued by", `<span class="pill">තාම නැහැ</span>`, "Not yet", "")}</tbody></table></div>`;
}
function vBill(id) {
  const b = findBill(id);
  if (!b) { app.innerHTML = `<p>Loading…</p>`; rpc("sb_bills", { id }).then((L) => { if (location.hash !== "#bill-" + id) return; if (!L.length) { toast("ඒ බිල නැහැ / That bill is not there", { bad: 1 }); return go("bills"); } seen.set(id, L[0]); route(); }).catch((err) => { toast(err.message, { bad: 1 }); if (location.hash === "#bill-" + id) go("bills"); }); return; }
  const mineOnly = b.status === "unsent" || b.status === "attention", own = mineOnly || can("change");
  app.innerHTML = `<div class="stack">
    ${back && back.id === id && can("report") ? `<button class="soft mini" data-go="${esc(back.to)}">‹ වාර්තාවට / Back to report</button>` : ""}
    <div class="headrow"><h1>${bi("බඩු බිල", "Store bill")}</h1>${pill(b)}</div>
    ${b.status === "attention" ? `<div class="warn">${esc(b.message)}<p class="small" style="font-weight:500">වෙනස් කරලා ආයෙ save කරන්න, නැත්නම් අයින් කරන්න. / Edit and save it again, or remove it.</p></div>` : ""}
    ${b.status === "unsent" ? `<p class="demo small">මේ බිල තාම ෆෝන් එකේ විතරයි. ඉන්ටර්නෙට් ආවම ඉබේම යනවා. ඊට කලින් Main Stores එකට scan කරන්න බැහැ. / Only on this phone so far. Main Stores can scan it after it is sent.</p>` : ""}
    <div class="bill code">${code128(b.id)}<b>${esc(b.id)}</b><p class="small">බිලේ දිනය / Bill date: <b class="nb">${esc(b.day)}</b></p></div>
    ${stepsTable(b)}
    ${b.note ? `<p>සටහන / Note: <b>${esc(b.note)}</b></p>` : ""}
    ${billTable(b)}
    ${sizes(b.id)}
    ${b.status === "waiting" ? `<p class="demo small">ඊළඟට Main Stores එකෙන් මේ barcode එක scan කරලා බඩු දෙනවා. එතකොට මෙතන "දුන්නා" කියලා වැටෙනවා. / Next, Main Stores scans this barcode and issues the items. This page then shows Issued.</p>` : ""}
    <div class="acts">${can("make") ? `<button class="soft" data-act="copy" data-id="${esc(b.id)}">${bi("මේකෙන් අලුත් බිලක්", "Copy to a new bill")}</button>` : ""}
    ${b.status === "issued" || !own ? "" : `<button class="soft" data-act="edit" data-id="${esc(b.id)}">${bi("වෙනස් කරන්න", "Edit")}</button><button class="bad" data-act="del" data-id="${esc(b.id)}">${bi("මකන්න", "Delete")}</button>`}</div>
  </div>`;
}

// ================================================================ presets and setup
function vPresets() {
  app.innerHTML = `<div class="stack"><h1>${bi("ප්‍රීසෙට්", "Presets")}</h1><p>නිතර ඉල්ලන බඩු ලිස්ට් එක එක පාරක් හදලා තියාගන්න. / Save the lists you ask for often.</p>
    ${B.presets.map((p) => { const L = linesOf(p.q); return `<div class="bill stack"><h2>${esc(p.name)}</h2><p class="small">${groups(L).map((g) => `<b>${esc(g[0].secSi)}</b>: ${g.map((l) => esc(l.si || l.en) + " " + num(l.qty) + " " + esc(l.unit)).join(", ")}`).join("<br>")}</p>
      <div class="acts three">${can("make") ? `<button data-act="usePreset" data-id="${esc(p.id)}">${bi("බිලට දාන්න", "Use")}</button>` : ""}<button class="soft" data-act="editPreset" data-id="${esc(p.id)}">${bi("වෙනස් කරන්න", "Edit")}</button><button class="bad" data-act="delPreset" data-id="${esc(p.id)}">${bi("මකන්න", "Delete")}</button></div></div>`; }).join("")}
    <button data-act="newPreset">${bi("+ අලුත් ප්‍රීසෙට් එකක්", "New preset")}</button></div>`;
}
function vSections() {
  app.innerHTML = `<div class="stack"><h1>${bi("සෙක්ෂන්", "Sections")}</h1><p>එක එක සෙක්ෂන් එකට නිතර යන බඩු මෙතන තෝරන්න. / Choose the usual items of each section.</p>
    <div class="list">${B.sections.map((s) => `<button data-go="section-${esc(s.id)}"><span>${esc(s.si)}<span class="en">${esc(s.en)}</span></span><span class="muted">බඩු ${s.items.length}</span></button>`).join("")}</div>
    <div class="acts"><button data-act="newSection">${bi("+ අලුත් සෙක්ෂන් එකක්", "New section")}</button><button class="soft" data-go="manage">${bi("ආපසු", "Back")}</button></div></div>`;
}
function vSection(id) {
  const s = B.sections.find((x) => x.id === id); if (!s) return go("sections"); const at = B.sections.indexOf(s);
  app.innerHTML = `<div class="stack"><h1>${bi(s.si, s.en)}</h1>
    <div class="acts"><div><label for="s-si">නම සිංහලෙන්</label><input id="s-si" data-name="si" data-id="${esc(id)}" maxlength="40" value="${esc(s.si)}"></div><div><label for="s-en">Name in English</label><input id="s-en" data-name="en" data-id="${esc(id)}" maxlength="40" value="${esc(s.en)}"></div></div>
    <button data-act="pickSec" data-sec="${esc(id)}">${bi("+ බඩු එකතු කරන්න", "Add items from Main Stores")}</button>
    <ul class="items">${s.items.filter((k) => byId[k]).map((k) => `<li><span>${nm(byId[k])}${byId[k].on ? "" : ` <span class="err small">Main Stores එකේ off / off in Main Stores</span>`}</span><button class="mini bad" data-act="unitem" data-sec="${esc(id)}" data-sid="${esc(k)}" aria-label="Remove ${esc(byId[k].en)}">අයින් / Remove</button></li>`).join("")}</ul>
    <div class="acts"><button class="soft" data-act="up" data-id="${esc(id)}" ${at ? "" : "disabled"}>${bi("උඩට ගන්න", "Move up in the table")}</button><button class="soft" data-go="sections">${bi("ආපසු", "Back")}</button><button class="bad" data-act="delSection" data-id="${esc(id)}" ${B.sections.length > 1 ? "" : "disabled"}>${bi("සෙක්ෂන් එක මකන්න", "Delete section")}</button></div></div>`;
}
function vManage() {
  const card = (to, si, en, n) => `<button data-go="${to}"><span>${esc(si)}<span class="en">${esc(en)}</span></span><span class="muted">${n}</span></button>`;
  app.innerHTML = `<div class="stack"><h1>${bi("සැකසුම්", "Setup")}</h1>
    ${isAdmin() && B.linked === false ? `<p class="warn">Main Stores scan එක සම්බන්ධ වෙලා නැහැ. Claude ට කියන්න. / The Main Stores scan is not connected. Tell Claude.</p>` : ""}
    <div class="list">${can("section") ? card("sections", "සෙක්ෂන් සහ බඩු", "Sections and their items", B.sections.length) : ""}
    ${isAdmin() ? card("users", "පාවිච්චි කරන අය සහ අවසර", "Users and permissions", B.users.length) + card("reset", "Master reset", "Clear all trial bills", `බිල් ${B.n_bills}`) : ""}</div>
    ${isAdmin() ? "" : `<p class="small muted">Users, permissions සහ Master reset පේන්නේ Admin ට විතරයි. / Only the Admin sees users, permissions and master reset.</p>`}
    <button class="soft" data-act="who">${bi("මගේ ගිණුම / අයින් වෙන්න", "My account / sign out")}</button>
    <p class="small muted">Version ${APP_VERSION}</p></div>`;
}
const permBoxes = (id, list, extra = "") => `<div class="keeps">${Object.entries(PERM).map(([k, v]) => `<label class="keep"><input type="checkbox" id="up-${esc(id)}-${k}" data-user="${esc(id)}" data-perm="${k}" ${list.includes(k) ? "checked" : ""}><span>${bi(v[0], v[1])}</span></label>`).join("")}${extra}</div>`;
const roleSelect = (id, role, off) => `<select id="ur-${esc(id)}" data-user="${esc(id)}" data-f="role" ${off ? "disabled" : ""}>${Object.entries(ROLE).map(([k, v]) => `<option value="${k}" ${role === k ? "selected" : ""}>${v[1]} / ${v[0]}</option>`).join("")}</select>`;
function vUsers() {
  app.innerHTML = `<div class="stack"><h1>${bi("පාවිච්චි කරන අය", "Users and permissions")}</h1>
    ${B.users.map((u) => { const lone = u.role === "ADMIN" && u.active && B.users.filter((x) => x.role === "ADMIN" && x.active).length < 2, self = u.id === me().id; return `<div class="bill stack ${u.active ? "" : "off-user"}"><p class="small muted">Username: <b>${esc(u.username)}</b>${u.active ? "" : " · off"}</p><div class="acts"><div><label for="un-${esc(u.id)}">නම / Name</label><input id="un-${esc(u.id)}" data-user="${esc(u.id)}" data-f="name" maxlength="60" value="${esc(u.name)}"></div>
      <div><label for="ur-${esc(u.id)}">තනතුර / Role</label>${roleSelect(u.id, u.role, lone)}</div></div>
      ${u.role === "ADMIN" ? `<p class="small">Admin ට ඔක්කොම පුළුවන්. Users සහ Master reset පුළුවන් Admin ට විතරයි. / The Admin can do everything; only the Admin has users and master reset.</p>` : permBoxes(u.id, u.perms)}
      ${self ? "" : `<div class="acts">${u.own ? `<button class="mini soft" data-act="password" data-id="${esc(u.id)}">Password වෙනස් කරන්න / New password</button>` : ""}<button class="mini soft" data-act="onoff" data-id="${esc(u.id)}">${u.active ? "Off කරන්න / Switch off" : "On කරන්න / Switch on"}</button><button class="mini bad" data-act="delUser" data-id="${esc(u.id)}">අයින් කරන්න / Remove</button></div>`}</div>`; }).join("")}
    <form id="addUser" class="bill stack"><h2>${bi("+ අලුත් කෙනෙක්", "Add a user")}</h2>
      <div class="acts"><div><label for="nu-name">නම / Name</label><input id="nu-name" maxlength="60" required autocomplete="off"></div><div><label for="ur-new">තනතුර / Role</label>${roleSelect("new", "CASHIER")}</div></div>
      <div class="acts"><div><label for="nu-user">Username</label><input id="nu-user" pattern="[A-Za-z0-9._\\-]{3,30}" title="3 to 30 letters or numbers, no spaces" autocapitalize="none" spellcheck="false" autocomplete="off" required></div><div><label for="nu-pw">Password (6+)</label><input id="nu-pw" minlength="6" maxlength="72" autocomplete="off" required></div></div>
      <p class="small muted">Stock ඇප් එකේ ඉන්න කෙනෙක් නම් ඒ username එකම ගහන්න. එයාගේ Stock password එක එහෙමම වැඩ කරනවා. / For somebody who already uses the Stock app, type the same username; their Stock password keeps working.</p>
      <button>${bi("එකතු කරන්න", "Add")}</button></form>
    <button class="soft" data-go="manage">${bi("ආපසු", "Back")}</button></div>`;
  $("addUser").onsubmit = async (e) => {
    e.preventDefault(); if (busy) return; const name = $("nu-name").value.trim(), un = $("nu-user").value.trim().toLowerCase(), role = $("ur-new").value; let had;
    busy = true; document.body.classList.add("busy");
    try { had = await makeLogin(un, $("nu-pw").value, name); } catch (err) { return toast(err.message, { bad: 1 }); } finally { busy = false; document.body.classList.remove("busy"); }
    if (await act("sb_save_user", { username: un, name, role, perms: USUAL[role] })) { route(); toast(had ? `${name}: මේ username එක කලින්ම තියෙනවා, ඒ නිසා පරණ password එකම පාවිච්චි කරන්න / This username existed already, so the old password stays` : `${name} එකතු කළා. දැන් username එකෙන් ඇතුල් වෙන්න පුළුවන් / added, can sign in now`, { ms: 9000 }); }
  };
}
function vReset() {
  const last = B.last_reset;
  app.innerHTML = `<div class="stack"><h1>${bi("Master reset", "Clear all trial bills")}</h1>
    <p>බිල් <b>${B.n_bills}</b>ක් සහ වාර්තා මැකෙනවා. සෙක්ෂන්, ප්‍රීසෙට්, users එහෙමම තියෙනවා.<span class="en">All ${B.n_bills} bills and the reports are cleared on every phone. Sections, presets and users stay.</span></p>
    <p class="demo small">Main Stores එකෙන් දැනටමත් දීපු බඩු මේකෙන් ආපසු තොගයට එකතු වෙන්නේ නැහැ. ඒකට Main Stores ඇප් එකේ Admin ඒ බිල cancel කරන්න ඕනේ. / Items already issued do not go back into Main Stores stock; for that, the Main Stores Admin cancels the bill there.</p>
    <div><label for="sure">හරි නම් RESET කියලා type කරන්න / Type RESET</label><input id="sure" autocomplete="off" autocapitalize="characters" maxlength="5"></div>
    <div class="acts"><button class="bad" id="doReset" data-act="reset" disabled>${bi("ඔක්කොම බිල් මකන්න", "Clear all bills")}</button><button class="soft" data-go="manage">${bi("ආපසු", "Back")}</button></div>
    ${last ? `<p class="small muted">අන්තිමට / Last reset: ${esc(last.by)} · ${esc(last.at)} · ${last.n} bills</p>` : ""}</div>`;
}

// ================================================================ reports: day, week, month, year (added up by the server)
const KIND = { day: ["දවස", "Day"], week: ["සතිය", "Week"], month: ["මාසය", "Month"], year: ["අවුරුද්ද", "Year"] };
const DAYS = [["ඉරිදා", "Sunday"], ["සඳුදා", "Monday"], ["අඟහරුවාදා", "Tuesday"], ["බදාදා", "Wednesday"], ["බ්‍රහස්පතින්දා", "Thursday"], ["සිකුරාදා", "Friday"], ["සෙනසුරාදා", "Saturday"]];
const MONTHS = [["ජනවාරි", "January"], ["පෙබරවාරි", "February"], ["මාර්තු", "March"], ["අප්‍රේල්", "April"], ["මැයි", "May"], ["ජූනි", "June"], ["ජූලි", "July"], ["අගෝස්තු", "August"], ["සැප්තැම්බර්", "September"], ["ඔක්තෝබර්", "October"], ["නොවැම්බර්", "November"], ["දෙසැම්බර්", "December"]];
const wday = (d) => new Date(d + "T12:00:00Z").getUTCDay(), mon = (d) => MONTHS[+d.slice(5, 7) - 1];
const monthAt = (d, n) => { const t = new Date(d.slice(0, 7) + "-01T12:00:00Z"); t.setUTCMonth(t.getUTCMonth() + n); return t.toISOString().slice(0, 10); };
const span = (k, d) => { if (k === "day") return [d, d]; if (k === "week") { const a = addD(d, -((wday(d) + 6) % 7)); return [a, addD(a, 6)]; } if (k === "month") return [monthAt(d, 0), addD(monthAt(d, 1), -1)]; return [d.slice(0, 4) + "-01-01", d.slice(0, 4) + "-12-31"]; };
const shift = (k, d, n) => (k === "day" ? addD(d, n) : k === "week" ? addD(d, 7 * n) : k === "month" ? monthAt(d, n) : `${+d.slice(0, 4) + n}-01-01`);
const title = (k, d) => { const [a, b] = span(k, d); return k === "day" ? [`${d} ${DAYS[wday(d)][0]}`, DAYS[wday(d)][1]] : k === "week" ? [`${a} – ${b}`, "Monday to Sunday"] : k === "month" ? [`${d.slice(0, 4)} ${mon(d)[0]}`, `${mon(d)[1]} ${d.slice(0, 4)}`] : [d.slice(0, 4), "January to December"]; };
let rep = { k: "day", d: null, R: null, at: null };
async function vReport(id) {
  const k0 = id.split("-")[0], d0 = id.slice(id.indexOf("-") + 1), k = KIND[k0] ? k0 : "day", d = /^\d{4}-\d{2}-\d{2}$/.test(d0) && !Number.isNaN(Date.parse(d0)) ? d0 : today(), [a, b] = span(k, d);
  const key = `rep-${me().id}-${a}-${b}`, old = LS.get(key, null), mark = (rep = { k, d, a, b, R: old && old.R, at: old && old.at }), next = shift(k, d, 1), t = title(k, d);
  app.innerHTML = `<div class="stack"><h1>${bi("වාර්තා", "Reports")}</h1>
    <div class="seg">${Object.entries(KIND).map(([x, v]) => `<button data-go="report-${x}-${d > today() ? today() : d}" aria-pressed="${x === k}">${bi(v[0], v[1])}</button>`).join("")}</div>
    <div class="step"><button class="soft" data-go="report-${k}-${shift(k, d, -1)}" aria-label="Previous / කලින්">‹</button><b>${bi(t[0], t[1]).replace(/\d{4}-\d\d-\d\d/g, `<span style="white-space:nowrap">$&</span>`)}</b><button class="soft" data-go="report-${k}-${next}" aria-label="Next / ඊළඟ" ${span(k, next)[0] > today() ? "disabled" : ""}>›</button></div>
    <div id="rep" class="stack"></div></div>`;
  drawReport(false);
  try {
    const R = await rpc("sb_report", { from: a, to: b, by: k === "year" ? "month" : "day" }); if (rep !== mark || !$("rep")) return;
    const same = old && JSON.stringify(old.R) === JSON.stringify(R); (R.bills || []).forEach((b) => seen.delete(b.id)); /* so an older bill is fetched again, as it is now */ rep.R = R; rep.at = lk(); LS.set(key, { R: R.bills && R.bills.length > 200 ? { ...R, bills: R.bills.slice(0, 200) } : R, at: rep.at });
    const keys = LS.get("reps", []).filter((x) => x !== key); keys.push(key); while (keys.length > 12) LS.del(keys.shift()); LS.set("reps", keys);
    if (!same || !$("paper")) drawReport(true); else $("rep-at").textContent = "";
  } catch (err) { if (rep === mark && $("rep")) { if (rep.R) $("rep-at").textContent = `${rep.at} වෙනකොට / as of ${rep.at}`; else $("rep").innerHTML = `<p class="warn">${esc(err.message)}</p>`; if (err instanceof AuthError) { needSignIn = true; route(); } } }
}
// the bills of the report: number, who ordered, who issued, with the date and time; a number that is not in the period is looked up in all bills
const plain = (t) => String(t ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const when = (t) => esc(t.slice(0, 10)) + " · " + esc(t.slice(11));
const billRow = (b) => `<tr><td><button class="num" data-go="bill-${esc(b.id)}"><u>${esc(b.id)}</u><span class="en">${when(b.at)}</span>${b.day !== b.at.slice(0, 10) ? `<span class="en">බිලේ දිනය / For ${esc(b.day)}</span>` : ""}</button></td>
  <td class="name">${esc(b.by)}</td><td class="name">${b.status === "issued" ? `<span class="gave">${esc(b.issuedBy)}</span><span class="en nb">${when(b.issuedAt).slice(5)}</span>` : `<span class="pill">තාම නැහැ</span>`}</td></tr>`;
function drawBills() {
  const box = $("rep-bills"); if (!box) return;
  const q = plain(rep.q), all = rep.R.bills || [], hit = q ? all.filter((b) => plain(b.id).includes(q)) : all, far = !hit.length && rep.far && rep.far.q === q ? rep.far : null, L = far && far.L ? far.L : hit, some = rep.all || q ? L : L.slice(0, 30);
  const say = (si, en, c = "small") => `<p class="${c}">${si} / ${en}</p>`;
  box.innerHTML = `${far && L.length ? say("මේක වෙන දවසක බිලක්.", "From another period.", "demo small") : ""}${some.length ? `<div class="sheet rb"><table><thead><tr><th scope="col">${bi("බිල් නම්බර් එක", "Bill no. · date, time")}</th><th scope="col">${bi("ඉල්ලුවේ", "Ordered by")}</th><th scope="col">${bi("දුන්නේ", "Issued by")}</th></tr></thead><tbody>${some.map(billRow).join("")}</tbody></table></div>`
      : !q ? "" : far && far.err ? `<p class="err small">${esc(far.err)}</p>` : far ? say("ඒ නම්බර් එකෙන් බිලක් නැහැ.", "No bill with that number.") : q.length < 4 ? say("මේ කාලේ ඒ නම්බර් එක නැහැ. වෙන දවස්වලත් හොයන්න අකුරු 4ක්වත් ගහන්න.", "Not in this period. Type at least 4 characters to look in all bills.") : say("හොයනවා…", "Searching…")}
    ${some.length < L.length ? `<button class="soft" data-act="allBills">${bi(`බිල් ${L.length}ම පෙන්නන්න`, `Show all ${L.length} bills`)}</button>` : !q && rep.R.n > all.length && all.length ? say(`අලුත්ම බිල් ${all.length} විතරයි.`, `Only the newest ${all.length} bills are listed.`) : ""}`;
}
let findT = 0;
function findBills(v) {
  rep.q = v; clearTimeout(findT); drawBills(); const q = plain(v), mark = rep; if (q.length < 4 || (rep.R.bills || []).some((b) => plain(b.id).includes(q)) || (rep.far && rep.far.q === q && rep.far.L)) return;
  findT = setTimeout(async () => { let far; try { const L = await rpc("sb_bills", { find: q }); L.forEach((b) => seen.set(b.id, b)); far = { q, L }; } catch (err) { far = { q, err: err.message }; } if (rep === mark && plain(rep.q) === q) { rep.far = far; drawBills(); } }, 400);
}
function drawReport(fresh) {
  const R = rep.R, k = rep.k; if (!R) { $("rep").innerHTML = `<p>Loading… / පූරණය වෙමින්…</p>`; return; }
  const wait = mine().filter((e) => e.day >= rep.a && e.day <= rep.b).length, typing = document.activeElement && document.activeElement.id === "bq";
  $("rep").innerHTML = `<p id="rep-at" class="small muted">${fresh ? "" : `${esc(rep.at)} වෙනකොට / as of ${esc(rep.at)}`}</p>
    ${wait ? `<p class="demo small">තාම නොයවපු බිල් ${wait}ක් මේකේ නැහැ. / ${wait} bill${wait > 1 ? "s" : ""} not sent yet ${wait > 1 ? "are" : "is"} not counted here.</p>` : ""}
    <div class="stats"><p><b>${R.n}</b>බිල් / Bills</p><p><b>${R.issued}</b>දුන්නා / Issued</p><p><b>${R.n - R.issued}</b>තාම නැහැ / Waiting</p></div>
    <section class="stack"><h2>${bi("බිල් ලැයිස්තුව", "Bill list")}</h2>
      <div><label for="bq">බිල් නම්බර් එකෙන් හොයන්න / Find by bill number</label><input id="bq" type="search" maxlength="20" autocomplete="off" autocapitalize="characters" enterkeyhint="search" placeholder="උදා: GB5D" value="${esc(rep.q || "")}"></div>
      <div id="rep-bills" class="stack"></div></section>
    ${R.n ? `<h2>${bi("බඩු එකතුව", "Item totals")}</h2>${billTable({ lines: R.lines, status: "issued", total: true })}${sizes()}
    ${k === "day" ? "" : `<section class="list"><h2>${k === "year" ? bi("මාසෙන් මාසෙට", "Month by month") : bi("දවසෙන් දවස", "Day by day")}</h2><div id="parts">${R.parts.map((p) => `<button data-go="report-${k === "year" ? "month" : "day"}-${p.d}"><span>${k === "year" ? bi(mon(p.d)[0], mon(p.d)[1]) : `${esc(p.d)}<span class="en">${DAYS[wday(p.d)].join(" / ")} · ${p.who.map(esc).join(", ")}</span>`}</span><b>බිල් ${p.n}</b></button>`).join("")}</div></section>`}
    <section><h2>${bi("ඇණවුම් කළ අය", "Who ordered")}</h2><ul class="items">${R.who.map(([n, c]) => `<li><span>${esc(n)}</span><b>බිල් ${c}</b></li>`).join("")}</ul></section>` : `<p class="bill">මේ කාලෙට බිල් නැහැ. / No bills in this period.</p>`}`;
  drawBills(); if (typing) { const i = $("bq"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
}

// ================================================================ item picker: tick as many as needed, add them together
const fold = (t) => String(t).normalize("NFC").replace(/[\u200c\u200d\s]/g, "").toLowerCase().replace(/ළ/g, "ල").replace(/ණ/g, "න").replace(/ඟ/g, "ග").replace(/[ශෂ]/g, "ස");
let P = null;
function openPicker(sec, forSection) {
  P = { sec, forSection, have: new Set(forSection ? sec.items : rowsOf(sec)), sel: new Set() };
  $("pick-title").innerHTML = `${esc(sec.si)} – බඩු තෝරන්න<span class="en">${esc(sec.en)}: tick the items to add</span>`;
  $("pick-search").value = ""; drawPicker(); $("picker").showModal(); $("pick-list").scrollTop = 0;
}
function drawPicker() {
  const f = fold($("pick-search").value), list = Object.values(byId).filter((i) => i.on && !P.have.has(i.id) && (!f || fold(i.si).includes(f) || fold(i.en).includes(f)));
  $("pick-list").innerHTML = list.map((i) => `<li><label><input type="checkbox" id="pk-${esc(i.id)}" value="${esc(i.id)}" ${P.sel.has(i.id) ? "checked" : ""}><span>${nm(i)}</span><span class="muted small">${esc(i.u)}</span></label></li>`).join("") || `<li><p style="padding:18px 0">හම්බ වුණේ නැහැ / Nothing found</p></li>`;
  pickCount();
}
const pickCount = () => { $("pick-ok").innerHTML = bi(`බඩු ${P.sel.size}ක් එකතු කරන්න`, `Add ${P.sel.size} items`); $("pick-ok").disabled = !P.sel.size; };
$("pick-search").oninput = drawPicker;
$("pick-list").onchange = (e) => { if (e.target.checked) P.sel.add(e.target.value); else P.sel.delete(e.target.value); pickCount(); };
$("pick-cancel").onclick = () => $("picker").close();
$("pick-ok").onclick = async () => {
  const ids = [...P.sel], { sec, forSection } = P; $("picker").close();
  if (forSection) { if (await act("sb_save_section", { ...sec, items: [...sec.items, ...ids] })) route(); return; }
  (D.extra[sec.id] ||= []).push(...ids); saveDraft(); route(); $(`q-${sec.id}-${ids[0]}`)?.focus();
};

// ================================================================ actions
function hold() { if (D.kind === "bill" && !D.editing) held = D; }
function release() { D = held || blank(); held = null; }
const withUndo = (text, change) => { const a = JSON.stringify(D), h = JSON.stringify(held); change(); saveDraft(); toast(text, { undo: () => { D = JSON.parse(a); held = JSON.parse(h); saveDraft(); go("new"); } }); };
const go = (h) => { if (location.hash.slice(1) === h) route(); else location.hash = h; };
function checkDraft() {
  for (const s of B.sections) for (const k of rowsOf(s)) if (Number.isNaN(parse((D.q[s.id] || {})[k], byId[k].u))) {
    const el = $(`q-${s.id}-${k}`), i = byId[k]; el?.scrollIntoView({ block: "center" }); el?.focus(); toast(`${i.si || i.en}: ${whole(i.u) ? "සම්පූර්ණ අංකයක් ගහන්න / whole number only" : "අංකය හරි නැහැ / not a valid quantity"}`, { bad: 1 }); return false; }
  if (!linesOf(D.q, D.extra).length) { toast("ප්‍රමාණයක් ගහන්න / Enter at least one quantity", { bad: 1 }); return false; }
  return true;
}
const A = {
  jump: (d) => $("sec-" + d.sec).scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" }),
  pick: (d) => openPicker(B.sections.find((s) => s.id === d.sec)),
  pickSec: (d) => openPicker(B.sections.find((s) => s.id === d.sec), true),
  usePreset({ id }) {
    const p = B.presets.find((x) => x.id === id); let added = 0, kept = 0; const a = JSON.stringify(D), h = JSON.stringify(held);
    if (D.kind !== "bill") release();
    for (const l of linesOf(p.q)) { const q = (D.q[l.sec] ||= {}); if (String(q[l.sid] ?? "").trim()) kept++; else { q[l.sid] = String(l.qty); added++; } }
    saveDraft(); const y = scrollY, same = (location.hash.slice(1) || "new") === "new"; go("new"); if (same) scrollTo(0, y);
    toast(`බඩු ${added}ක් ආවා / ${added} items added${kept ? ` · ${kept} දැනටමත් තියෙනවා / already there` : ""}`, { undo: () => { D = JSON.parse(a); held = JSON.parse(h); saveDraft(); go("new"); } });
  },
  savePreset() { if (!checkDraft()) return; const q = qOf(linesOf(D.q, D.extra)); hold(); D = { ...blank("preset"), q }; saveDraft(); route(); scrollTo(0, 0); $("pname").focus(); },
  newPreset() { hold(); D = blank("preset"); saveDraft(); go("new"); },
  editPreset({ id }) { const p = B.presets.find((x) => x.id === id); hold(); D = { ...blank("preset"), editing: id, name: p.name, q: take(p.q) }; saveDraft(); go("new"); },
  async storePreset() {
    if (!D.name.trim()) { toast("නමක් දෙන්න / Give the preset a name", { bad: 1 }); return $("pname").focus(); }
    if (!checkDraft()) return; D.rid ||= D.editing || uuid(); saveDraft();
    if (await act("sb_save_preset", { id: D.rid, name: D.name.trim(), lines: slim(linesOf(D.q, D.extra)) })) { release(); saveDraft(); go("presets"); toast("ප්‍රීසෙට් එක තියාගත්තා / Preset saved"); }
  },
  async delPreset({ id }) { const p = B.presets.find((x) => x.id === id); if (await ask({ si: `"${p.name}" මකන්නද?`, en: "Delete this preset?", ok: ["මකන්න", "Delete"], danger: 1 })) if (await act("sb_delete_preset", { id })) { route(); toast("ප්‍රීසෙට් එක මැකුවා / Preset deleted"); } },
  clear() { withUndo("හිස් කළා / Cleared", () => { D.q = {}; D.extra = {}; }); route(); },
  dropDraft() { const pre = D.kind === "preset", ed = D.editing; release(); saveDraft(); go(pre ? "presets" : "bill-" + ed); },
  review() { if (checkDraft()) go("review"); },
  back: () => go("new"),
  async confirm() {
    const lines = linesOf(D.q, D.extra), by = $("by").value.trim(); if (!by) { $("by").focus(); return toast("ඇණවුම් කරන කෙනාගේ නම ගහන්න / Enter who is ordering", { bad: 1 }); }
    if (busy || !lines.length) return; let id = D.editing;
    if (id && syncing) { busy = true; document.body.classList.add("busy"); try { await syncing; } catch (_) {} busy = false; document.body.classList.remove("busy"); }
    const e = id && Q.find((x) => x.id === id), body = { day: D.day, by, note: D.note.trim(), lines };
    if (e) { // still only on this phone; a number that was refused gets a new one
      if (e.code === "NUMBER_USED") { e.id = id = newId(); e.rid = uuid(); } Object.assign(e, body, { state: "pending", message: "", code: null }); saveQueue();
    } else if (id) {
      D.rid ||= uuid(); saveDraft(); const b = findBill(id);
      if (!(await act("sb_save_bill", { ...body, lines: slim(lines), request_id: D.rid, id, edit: true, version: D.version ?? (b && b.version) }))) return;
    } else {
      id = newId(); while (findBill(id)) id = newId();
      Q.push({ rid: uuid(), id, ...body, user: me().name, role: me().role, user_id: session().user_id, saved_at: Date.now(), offline: !navigator.onLine || !online, version: 1, state: "pending" }); saveQueue();
    }
    if (D.editing) release(); else D = blank(); saveDraft(); go("bill-" + id); toast("බිල save කළා ✓ / Bill saved"); sync();
  },
  copy({ id }) { const b = findBill(id); withUndo("අලුත් බිලකට ගත්තා / Copied to a new bill", () => { D = { ...blank(), q: qOf(b.lines) }; }); go("new"); },
  edit({ id }) { const b = findBill(id); hold(); D = { ...blank(), day: b.day, note: b.note, by: b.by, q: qOf(b.lines), editing: id, version: b.version }; saveDraft(); go("new"); },
  async del({ id }) {
    if (Q.some((x) => x.id === id)) { if (!(await ask({ si: "මේ බිල මකන්නද?", en: "Delete this bill? It was never sent.", ok: ["මකන්න", "Delete"], danger: 1 }))) return; if (syncing) await syncing.catch(() => {});
      if (Q.some((x) => x.id === id)) { Q = Q.filter((x) => x.id !== id); saveQueue(); go("bills"); return net(); } }
    const reason = await ask({ si: `${id} මකන්නද?`, en: "Delete this bill?", input: "හේතුව / Reason", ok: ["මකන්න", "Delete"], danger: 1 }); if (reason === null) return;
    if (!reason) return toast("හේතුව ගහන්න / Enter a reason", { bad: 1 });
    if (await act("sb_delete_bill", { id, reason })) { seen.delete(id); go("bills"); toast("බිල මැකුවා / Bill deleted"); }
  },
  async print({ id, size }) {
    const doc = id ? billDoc(findBill(id)) : reportDoc(), job = (printing = {}), pages = await drawSheet(doc, size); if (printing !== job) return;
    const pics = await Promise.all(pages.map(async (c, n) => { const i = new Image(); i.src = URL.createObjectURL(await new Promise((r) => c.toBlob(r, "image/png"))); i.className = "a4"; i.alt = `${size} sheet ${n + 1} / ${pages.length}`; await i.decode().catch(() => {}); return i; }));
    if (printing !== job) return; (paper || { urls: [] }).urls.forEach((u) => URL.revokeObjectURL(u)); paper = { urls: pics.map((i) => i.src), pages, doc, size };
    $("printArea").replaceChildren(...pics.map((i) => i.cloneNode())); $("printArea").childNodes.forEach((i) => (i.className = ""));
    let st = $("pageSize"); if (!st) { st = document.createElement("style"); st.id = "pageSize"; document.head.append(st); } st.textContent = `@page{size:${PAPER[size].w}mm ${PAPER[size].h}mm;margin:0}`;
    $("paper").innerHTML = `<div class="acts" style="margin-top:12px"><button data-act="again">${bi(`${size} print කරන්න`, `Print again on ${size}`)}</button><button class="soft" data-act="pdf">${bi("PDF එක ගන්න", "Save as PDF")}</button></div>`; $("paper").append(...pics);
    A.again();
  },
  async again() { await Promise.all([...$("printArea").children].map((i) => i.decode().catch(() => {}))); window.print(); },
  async pdf() { const a = document.createElement("a"), u = URL.createObjectURL(await toPdf(paper.pages)); a.href = u; a.download = `${paper.doc.file}-${paper.size}.pdf`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); },
  who() { $("whoDlg").innerHTML = `<h2>${esc(me().name)}<span class="en">${ROLE[me().role].join(" / ")} · ${esc(me().username)}</span></h2><button class="soft" data-act="out">${bi("අයින් වෙන්න", "Sign out")}</button><button class="line" data-act="shut">${bi("වහන්න", "Close")}</button><p class="small muted" style="margin-top:12px">Version ${APP_VERSION}</p>`; $("whoDlg").showModal(); },
  shut: () => $("whoDlg").close(),
  allBills() { rep.all = true; drawBills(); },
  out: () => signOut(),
  async recheck() { noAccess = null; await sync(); route(); },
  async unitem({ sec, sid }) { const s = B.sections.find((x) => x.id === sec), was = s.items; if (await act("sb_save_section", { ...s, items: s.items.filter((k) => k !== sid) })) { route(); toast("අයින් කළා / Removed", { undo: async () => { if (await act("sb_save_section", { ...s, items: was })) route(); } }); } },
  async up({ id }) { const o = B.sections.map((s) => s.id), k = o.indexOf(id); [o[k - 1], o[k]] = [o[k], o[k - 1]]; if (await act("sb_save_section", { order: o })) route(); },
  async newSection() { const si = await ask({ si: "අලුත් සෙක්ෂන් එක", en: "New section", input: "නම සිංහලෙන් / Name in Sinhala", ok: ["ඊළඟ", "Next"] }); if (!si) return; const en = await ask({ si, en: "New section", input: "Name in English", ok: ["හදන්න", "Make"] }); if (!en) return;
    const id = "s" + uuid().replaceAll("-", "").slice(0, 10); if (await act("sb_save_section", { id, si, en, items: [] })) go("section-" + id); },
  async delSection({ id }) { const s = B.sections.find((x) => x.id === id); if (await ask({ si: `"${s.si}" මකන්නද?`, en: `Delete the section ${s.en}? Old bills and reports keep it.`, ok: ["මකන්න", "Delete"], danger: 1 })) if (await act("sb_delete_section", { id })) go("sections"); },
  async onoff({ id }) { const u = B.users.find((x) => x.id === id); if (await act("sb_save_user", { ...u, active: !u.active })) route(); },
  async password({ id }) { const u = B.users.find((x) => x.id === id), pw = await ask({ si: `${u.name}: අලුත් password`, en: "New password, at least 6 characters", input: "Password", ok: ["වෙනස් කරන්න", "Change"] }); if (pw && (await act("sb_set_password", { id, password: pw }))) toast("Password එක වෙනස් කළා / Password changed"); },
  async delUser({ id }) { const u = B.users.find((x) => x.id === id); if (await ask({ si: `${u.name} අයින් කරන්නද?`, en: "Remove this user? Their bills stay.", ok: ["අයින් කරන්න", "Remove"], danger: 1 })) if (await act("sb_remove_user", { id })) { route(); toast("අයින් කළා / User removed"); } },
  async reset() { if ($("sure").value.trim().toUpperCase() !== "RESET") return; if (syncing) await syncing.catch(() => {}); A.rid ||= uuid();
    if (await act("sb_reset", { request_id: A.rid, confirm: "RESET" })) { A.rid = null; Q = Q.filter((e) => e.user_id !== me().id); saveQueue(); seen.clear(); LS.get("reps", []).forEach(LS.del); LS.del("reps"); route(); toast("බිල් ඔක්කොම මැකුවා / All bills cleared"); } },
};
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act],[data-go]"); if (!b || b.disabled) return;
  if (b.dataset.go) { if (b.dataset.go === "new" && b.closest("nav") && D.kind === "preset") { release(); saveDraft(); } if (b.dataset.go.startsWith("bill-")) back = screen()[0] === "report" ? { id: b.dataset.go.slice(5), to: location.hash.slice(1) } : null; return go(b.dataset.go); }
  A[b.dataset.act](b.dataset);
});
app.addEventListener("input", (e) => {
  const t = e.target;
  if (t.dataset.sid && t.dataset.sec) { const v = parse(t.value, byId[t.dataset.sid].u); (D.q[t.dataset.sec] ||= {})[t.dataset.sid] = t.value; t.setAttribute("aria-invalid", Number.isNaN(v)); t.closest("tr").className = v > 0 ? "on" : ""; totals(); }
  else if (t.id === "bq") return findBills(t.value); else if (t.id === "note") D.note = t.value; else if (t.id === "by") D.by = t.value; else if (t.id === "pname") D.name = t.value; else if (t.id === "day") D.day = t.value || today();
  else if (t.id === "sure") { $("doReset").disabled = t.value.trim().toUpperCase() !== "RESET"; return; } else return; saveDraft();
});
app.addEventListener("change", async (e) => { // names, roles and permissions are saved when the field is left
  const t = e.target;
  if (t.id === "oday") { other = t.value || null; if (other) loadDay(); else $("olist").innerHTML = ""; return; }
  if (t.dataset.name) { const s = B.sections.find((x) => x.id === t.dataset.id), v = t.value.trim(); if (!v) { t.value = s[t.dataset.name]; return; } if (v !== s[t.dataset.name]) { await act("sb_save_section", { ...s, [t.dataset.name]: v }); route(); } return; }
  if (t.dataset.user && t.dataset.user !== "new") { const u = { ...B.users.find((x) => x.id === t.dataset.user) };
    if (t.dataset.perm) u.perms = t.checked ? [...u.perms, t.dataset.perm] : u.perms.filter((p) => p !== t.dataset.perm); else if (t.dataset.f === "role") { u.role = t.value; u.perms = USUAL[u.role]; } else if (t.value.trim()) u.name = t.value.trim();
    await act("sb_save_user", u); const y = scrollY; route(); scrollTo(0, y); }
});
app.addEventListener("keydown", (e) => { // Enter goes to the next quantity; in the bill search it opens the only bill found
  if (e.key === "Enter" && e.target.id === "bq") { e.preventDefault(); const L = app.querySelectorAll("#rep-bills .num"); if (L.length === 1) L[0].click(); else e.target.blur(); return; }
  if (e.key !== "Enter" || !e.target.matches(".q input")) return; e.preventDefault();
  const all = [...app.querySelectorAll(".q input")], n = all[all.indexOf(e.target) + 1]; if (n) { n.focus(); n.select(); } else e.target.blur();
});

// ================================================================ barcode (Code 128 B)
const C128 = "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112".split(" ");
function bars(text) { // [x, width] of every black bar, and the total width in modules
  const c = [104]; let sum = 104, x = 10; const out = [];
  [...text].forEach((ch, i) => { const v = ch.charCodeAt(0) - 32; c.push(v); sum += v * (i + 1); }); c.push(sum % 103, 106);
  c.forEach((v) => [...C128[v]].forEach((w, i) => { if (i % 2 === 0) out.push([x, +w]); x += +w; }));
  return { out, w: x + 10 };
}
const code128 = (t) => { const b = bars(t); return `<svg viewBox="0 0 ${b.w} 60" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="Barcode ${esc(t)}"><rect width="${b.w}" height="60" fill="#fff"/>${b.out.map(([x, w]) => `<rect x="${x}" width="${w}" height="60"/>`).join("")}</svg>`; };

// ================================================================ the printed sheet (A4 or B5), drawn once for the screen and for the PDF
const MM = 10, PAPER = { A4: { w: 210, h: 297, L: 12, k: 1 }, B5: { w: 182, h: 257, L: 10, k: 0.9 } }; // 10 dots per mm; B5 as the Canon prints it, 182 x 257 mm
const itemName = (l) => (l.si && l.si !== l.en ? `${l.si} / ${l.en}` : l.en);
const sheetRows = (lines, last) => { let n = 0; return groups(lines).flatMap((g) => [{ head: `${g[0].secSi} / ${g[0].secEn}`, n: g.length }, ...g.map((l) => [++n, itemName(l), l.unit, num(l.qty), l.issued == null ? "" : num(l.issued), ...(last ? [l.remarks || ""] : [])])]); };
const billDoc = (b) => ({ file: `Store-Bill-${b.id}`, title: "Request Items from Main Stores", si: "ප්‍රධාන ගබඩාවෙන් බඩු ඉල්ලීම", code: b.id, note: b.note,
  lines: [`Bill No: ${b.id}${b.version > 1 ? ` (edited, v${b.version})` : ""} · Date: ${b.day}`, `Ordered by / ඇණවුම් කළේ: ${b.by}${b.user && b.user !== b.by ? ` · Entered by: ${b.user}` : ROLE[b.role] ? ` (${ROLE[b.role][1]})` : ""}`, `Time / වෙලාව: ${b.at}`, ...(b.issuedAt ? [`Issued by Main Stores: ${b.issuedBy} · ${b.issuedAt}`] : [])],
  cols: [[9, "#", 1], [68, "භාණ්ඩය / Item"], [13, "Unit"], [34, "ඉල්ලූ / Requested", 1], [28, "දුන් / Issued", 1], [34, "Remarks"]], rows: sheetRows(b.lines, true), signs: ["Checked by / පරීක්ෂා කළේ", "Manager / කළමනාකරු", "Collected by / රැගෙන ගියේ"] });
function reportDoc() {
  const R = rep.R, t = title(rep.k, rep.d), per = rep.a === rep.b ? rep.a : `${rep.a} – ${rep.b}`;
  return { file: `Store-Report-${rep.k}-${rep.a}`, title: `Store Bill Report · ${KIND[rep.k][1]}`, si: `බඩු ඉල්ලීම් වාර්තාව · ${t[0]}`, lines: [`Period / කාලය: ${per}`, `Bills / බිල්: ${R.n} · Issued / දුන්නා: ${R.issued} · Waiting: ${R.n - R.issued}`, `Ordered by / ඇණවුම් කළේ: ${R.who.map(([n, c]) => `${n} (${c})`).join(", ")}`],
    cols: [[9, "#", 1], [93, "භාණ්ඩය / Item"], [14, "Unit"], [35, "ඉල්ලූ / Requested", 1], [35, "දුන් / Issued", 1]], rows: sheetRows(R.lines, false), signs: ["Prepared by / සකස් කළේ", "Checked by / පරීක්ෂා කළේ", "Approved by / අනුමත කළේ"] };
}
async function drawSheet(doc, size) {
  const { w: W, h: H, L, k } = PAPER[size] || PAPER.A4, R = W - L, ROW = 7.4 * k, base = "#000", logo = $("logo");
  const F = (w, mm) => `${w} ${mm * MM}px system-ui,"Noto Sans Sinhala",Roboto,sans-serif`;
  try { await logo.decode(); } catch (_) {}
  const unit = (R - L) / doc.cols.reduce((a, c) => a + c[0], 0); let cx = L; const cols = doc.cols.map(([w, label, right]) => { const c = { x: cx, w: w * unit, label, right }; cx += c.w; return c; });
  const pages = []; let c, y;
  // text is made a little smaller when it does not fit, and cut only after that
  const text = (t, x, yy, w, mm, { right, center, max } = {}) => { t = String(t); c.fillStyle = base; c.textAlign = right ? "right" : center ? "center" : "left"; c.font = F(w, mm);
    if (max) { const m = c.measureText(t).width / MM; if (m > max) c.font = F(w, mm * Math.max(0.72, max / m)); if (c.measureText(t).width > max * MM + 1) { let a = [...t]; while (a.length && c.measureText(a.join("") + "…").width > max * MM) a.pop(); t = a.join("") + "…"; } } c.fillText(t, x * MM, yy * MM); };
  const line = (x1, y1, x2, y2, w = 0.25) => { c.fillStyle = base; c.fillRect(x1 * MM, y1 * MM, Math.max((x2 - x1) * MM, w * MM), Math.max((y2 - y1) * MM, w * MM)); };
  const fill = (tone, yy) => { c.fillStyle = tone; c.fillRect(L * MM, yy * MM, (R - L) * MM, ROW * MM); };
  const box = (yy, plain) => { line(L, yy, R, yy); line(L, yy + ROW, R, yy + ROW); (plain ? [L, R] : [...cols.map((q) => q.x), R]).forEach((x) => line(x, yy, x, yy + ROW)); };
  const page = () => {
    const cv = document.createElement("canvas"); cv.width = W * MM; cv.height = H * MM; c = cv.getContext("2d"); c.fillStyle = "#fff"; c.fillRect(0, 0, cv.width, cv.height); c.textBaseline = "alphabetic"; pages.push(cv);
    const lw = 36 * k, lh = (lw * 300) / 560, tx = L + lw + 4; cv.mm = [W, H]; cv.logo = [L, 9, lw, lh]; try { c.drawImage(logo, L * MM, 9 * MM, lw * MM, lh * MM); } catch (_) {}
    let max = R - tx;
    if (doc.code) { const bc = bars(doc.code), m = 3, w = bc.w * m, x0 = R * MM - w; c.fillStyle = base; bc.out.forEach(([x, bw]) => c.fillRect(x0 + x * m, 9 * MM, bw * m, 16 * MM)); text(doc.code, (x0 + w / 2) / MM, 30, 700, 4, { center: 1 }); max = x0 / MM - tx - 2; }
    text(doc.title, tx, 14.5, 800, 4.4 * k, { max }); text(doc.si, tx, 21, 700, 4 * k, { max });
    y = Math.max(32, 9 + lh + 5); doc.lines.forEach((t, n) => { text(t, L, y, n === 3 ? 700 : 400, 3.6 * k, { max: doc.code && y < 34 ? x0max() : R - L }); y += 5.2 * k; }); y += 0.5;
    fill("#e9e9e9", y); cols.forEach((q) => text(q.label, q.right ? q.x + q.w - 1.5 : q.x + 1.5, y + ROW * 0.67, 700, 3.1 * k, { right: q.right, max: q.w - 2.5 })); box(y); y += ROW;
  };
  const x0max = () => (R * MM - bars(doc.code).w * 3) / MM - L - 2;
  page();
  for (const r of doc.rows) {
    if (y + ROW * (r.head ? 2 : 1) > H - 25) page();
    if (r.head) { fill("#d4d4d4", y); text(r.head, L + 2, y + ROW * 0.7, 800, 3.9 * k); text(`${r.n} item${r.n > 1 ? "s" : ""}`, R - 2, y + ROW * 0.68, 400, 3.2 * k, { right: 1 }); box(y, true); }
    else { r.forEach((t, n) => { const q = cols[n], big = n === 3 || n === 4; text(t, q.right ? q.x + q.w - 2 : q.x + 1.5, y + ROW * 0.69, big ? 800 : n === 1 ? 600 : 400, (big ? 4 : 3.45) * k, { right: q.right, max: q.w - 3 }); }); box(y); }
    y += ROW;
  }
  if (doc.note) { if (y > H - 57) page(); y += 6; text("සටහන / Note: " + doc.note, L, y, 400, 3.7 * k, { max: R - L }); }
  if (y > H - 36) page();
  const sy = Math.min(y + 19, H - 18), gap = 8, sw = (R - L - 2 * gap) / 3; doc.signs.forEach((t, n) => { const x = L + n * (sw + gap); line(x, sy, x + sw, sy, 0.3); text(t, x, sy + 5, 400, 3.4 * k, { max: sw }); });
  pages.forEach((cv, n) => { c = cv.getContext("2d"); text(`Printed: ${lk()} · ${me().name}`, L, H - 6, 400, 3 * k); text(`Page ${n + 1} / ${pages.length}`, R, H - 6, 400, 3 * k, { right: 1 }); });
  return pages;
}
async function toPdf(pages) { // black and white page pictures with the colour logo on top; no quality loss, no library
  const enc = new TextEncoder(), parts = [], off = []; let len = 0; const put = (x) => { x = typeof x === "string" ? enc.encode(x) : x; parts.push(x); len += x.length; };
  const obj = (n, dict, data) => { off[n] = len; put(`${n} 0 obj\n${dict}\n`); if (data) { put("stream\n"); put(data); put("\nendstream\n"); } put("endobj\n"); };
  const pt = (mm) => ((mm * 72) / 25.4).toFixed(2), jpg = new Uint8Array(await (await fetch("logo.jpg")).arrayBuffer());
  put("%PDF-1.4\n"); obj(1, "<</Type/Catalog/Pages 2 0 R>>"); obj(2, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${4 + i * 3} 0 R`).join(" ")}]>>`);
  obj(3, `<</Type/XObject/Subtype/Image/Width ${$("logo").naturalWidth}/Height ${$("logo").naturalHeight}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpg.length}>>`, jpg);
  for (let i = 0; i < pages.length; i++) {
    const cv = pages[i], [W, H] = cv.mm, [lx, ly, lw, lh] = cv.logo, px = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data, g = new Uint8Array(cv.width * cv.height); for (let k = 0; k < g.length; k++) g[k] = px[k * 4 + 1];
    const z = new Uint8Array(await new Response(new Blob([g]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
    const n = 4 + i * 3, cs = `q ${pt(W)} 0 0 ${pt(H)} 0 0 cm /I Do Q q ${pt(lw)} 0 0 ${pt(lh)} ${pt(lx)} ${pt(H - ly - lh)} cm /J Do Q`;
    obj(n, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${pt(W)} ${pt(H)}]/Resources<</XObject<</I ${n + 2} 0 R/J 3 0 R>>>>/Contents ${n + 1} 0 R>>`); obj(n + 1, `<</Length ${cs.length}>>`, cs);
    obj(n + 2, `<</Type/XObject/Subtype/Image/Width ${cv.width}/Height ${cv.height}/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode/Length ${z.length}>>`, z);
  }
  const x = len; put(`xref\n0 ${off.length}\n0000000000 65535 f \n${off.slice(1).map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<</Size ${off.length}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`);
  return new Blob(parts, { type: "application/pdf" });
}

// ================================================================ which screen, by permission
const NEED = { new: () => (D.kind === "preset" ? can("preset") : D.editing ? can("change") || Q.some((x) => x.id === D.editing) : can("make")), review: () => can("make") || can("change"), presets: () => can("preset"), report: () => can("report"), sections: () => can("section"), section: () => can("section"), users: isAdminSafe, reset: isAdminSafe };
function isAdminSafe() { return isAdmin(); }
// what the open screen shows; when a sync changes it, the screen is drawn again (never while something is being typed)
const SHOWS = { bills: () => allBills().map((b) => b.id + b.status + b.version + b.by), bill: (id) => findBill(id), presets: () => B.presets, sections: () => [B.sections, B.items.length], section: () => [B.sections, B.items.length], manage: () => [B.sections.length, B.users && B.users.length, B.n_bills, B.linked], users: () => B.users, reset: () => [B.n_bills, B.last_reset], new: () => (D.kind === "bill" && !hasQty() ? [B.sections, B.presets, B.items.length] : 0) };
let shown = null;
const screen = () => { const h = location.hash.slice(1) || (can("make") ? "new" : "bills"), a = h.split("-")[0]; return [a, h.slice(a.length + 1)]; };
const picture = () => { if (!B || !session() || needSignIn || noAccess) return `x${!!B}${!!session()}${needSignIn}${noAccess}`; const [a, id] = screen(); return location.hash + JSON.stringify([me(), SHOWS[a] ? SHOWS[a](id) : 0]); };
function refresh() {
  net(); if (picture() === shown) return;
  const el = document.activeElement; if (B && !needSignIn && !noAccess && (document.querySelector("dialog[open]") || (el && app.contains(el) && /INPUT|TEXTAREA|SELECT/.test(el.tagName)))) return;
  const y = scrollY; route(); scrollTo(0, y);
}
function route() {
  printing = null; net(); const inside = session() && B && !needSignIn && !noAccess; $("nav").hidden = $("who").hidden = !inside;
  if (!session() || needSignIn) { vLogin(); shown = picture(); return; }
  if (noAccess) { vNoAccess(); shown = picture(); return; }
  if (!B) { app.innerHTML = `<p>Loading… / පූරණය වෙමින්…</p>`; shown = picture(); return; }
  $("who").innerHTML = `${esc(me().name)}<span class="en">${ROLE[me().role][1]}</span>`; $("nav-new").hidden = !can("make"); $("nav-presets").hidden = !can("preset"); $("nav-report").hidden = !can("report");
  let [a, id] = screen(); if (NEED[a] && !NEED[a]()) { if (a === "new" && D.kind === "preset") { release(); saveDraft(); } location.hash = "bills"; if (a !== "bills") return; }
  const tab = { review: "new", bill: "bills", sections: "manage", section: "manage", users: "manage", reset: "manage" }[a] || a;
  document.querySelectorAll("nav button").forEach((b) => (b.dataset.go === tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
  ({ review: vReview, bills: vBills, bill: () => vBill(id), presets: vPresets, report: () => vReport(id), manage: vManage, users: vUsers, reset: vReset, sections: vSections, section: () => vSection(id) }[a] || vEditor)();
  shown = picture();
}
addEventListener("hashchange", () => { $("printArea").replaceChildren(); route(); scrollTo(0, 0); });

// ================================================================ start; a new version installs by itself, never in the middle of work
if ("serviceWorker" in navigator) {
  const had = !!navigator.serviceWorker.controller; let done = false;
  navigator.serviceWorker.register("sw.js").then((r) => { const check = () => r.update().catch(() => {}); document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); }); setInterval(check, 300000); }).catch(() => {});
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!had || done) return; done = true; const el = () => document.activeElement;
    (function later() { if (syncing || busy || document.querySelector("dialog[open]") || (el() && /INPUT|TEXTAREA|SELECT/.test(el().tagName))) return setTimeout(later, 2000); location.reload(); })(); });
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
route(); sync();
