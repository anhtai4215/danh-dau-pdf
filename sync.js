/* Làm việc nhóm (v2.6) – đồng bộ dự án qua Firebase.
   - Đăng nhập bằng tài khoản Google; người quản lý mời thành viên bằng email, 4 mức quyền.
   - Dữ liệu vẫn lưu đầy đủ trong máy (IndexedDB) để làm việc khi mất mạng; thay đổi chờ trong "hộp thư đi"
     (outbox) và được gửi khi có mạng, thay đổi của người khác được nhận về tự động.
   - Mã điểm do máy chủ cấp (giao dịch trên bộ đếm của dự án) nên không bao giờ trùng giữa các máy.
   - Mỗi ngày có thay đổi, dự án được tự lưu một phiên bản; người quản lý khôi phục được cả dự án về một ngày. */
import { t } from './i18n.js';

export const ROLES = { manager: 'Quản lý', editor: 'Biên tập', contrib: 'Đóng góp', viewer: 'Chỉ xem' };
export const ROLE_HINT = {
  manager: 'Mời/xóa thành viên, khôi phục phiên bản, sửa mọi thứ',
  editor: 'Thêm bản vẽ, tạo và sửa mọi điểm',
  contrib: 'Tạo điểm, chỉ sửa điểm do mình tạo',
  viewer: 'Chỉ xem và xuất báo cáo',
};
const SHARED_P = ['name', 'code', 'loc', 'owner', 'to', 'company', 'author', 'signers', 'prefix', 'logo', 'works', 'teams', 'groups', 'dsort'];
const MANAGER_ONLY_P = ['works', 'teams', 'groups', 'dsort']; // v2.8: danh sách công tác thi công; v2.13: đội thi công; v2.15: nhóm bản vẽ; v2.19: thứ tự bản vẽ – chỉ Quản lý dự án được sửa
const COLLS = ['drawings', 'markers', 'photos'];
const KEEP_DAYS = 90, DAY = 864e5;
const pad2 = n => String(n).padStart(2, '0');
const isoDay = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => { const e = new Error(what + ' timeout'); e.code = 'unavailable'; rej(e); }, ms))]);
const isNet = e => ['unavailable', 'deadline-exceeded', 'network-request-failed', 'retry-limit-exceeded', 'cancelled', 'unknown'].includes(e?.code) || /network|offline|fetch|timeout/i.test(e?.message || '');
/* v2.6.1: mã lỗi Firebase → câu tiếng Việt dễ hiểu (câu tiếng Anh gốc vẫn ghi ở console, trong e.raw) */
const friendlyMsgs = () => ({
  'storage/retry-limit-exceeded': t("Không tải được file từ máy chủ (quá thời gian chờ). Kiểm tra mạng rồi thử lại. Nếu mạng vẫn tốt mà lần nào cũng lỗi, báo người quản trị app kiểm tra cài đặt CORS của kho lưu trữ (Bước 6 trong hướng dẫn làm việc nhóm)."),
  'storage/object-not-found': t("File này chưa có trên máy chủ: người thêm bản vẽ/ảnh cần mở app khi có mạng để app gửi file lên. Thử lại sau ít phút."),
  'storage/unauthorized': t("Tài khoản của bạn không có quyền với file này. Nhờ người quản lý dự án kiểm tra quyền thành viên."),
  'storage/unauthenticated': t("Phiên đăng nhập đã hết hạn. Chạm dòng trạng thái đồng bộ để đăng nhập lại – không cần đăng xuất, dữ liệu trên máy được giữ nguyên."),
  'storage/quota-exceeded': t("Kho lưu trữ trên máy chủ đã vượt hạn mức. Báo người quản trị app."),
  'storage/bucket-not-found': t("Chưa tạo kho lưu trữ (Storage) trên Firebase. Báo người quản trị app."),
  'storage/no-default-bucket': t("Chưa tạo kho lưu trữ (Storage) trên Firebase. Báo người quản trị app."),
  'auth/network-request-failed': t("Không có mạng hoặc mạng chập chờn. Kiểm tra kết nối rồi thử lại."),
  'auth/unauthorized-domain': t("Địa chỉ app này chưa được phép đăng nhập. Báo người quản trị app thêm tên miền vào Firebase → Authentication → Settings → Authorized domains."),
  'auth/too-many-requests': t("Thử đăng nhập quá nhiều lần. Đợi vài phút rồi thử lại."),
  'auth/user-disabled': t("Tài khoản này đã bị khóa trên máy chủ."),
  'permission-denied': t("Bạn không có quyền thực hiện thao tác này (có thể quyền vừa bị đổi hoặc bạn đã bị gỡ khỏi dự án)."),
});
const friendly = code => friendlyMsgs()[code]
  || (/^storage\//.test(code) && code !== 'storage/canceled' ? t("Lỗi kho lưu trữ ({0}). Thử lại sau; nếu vẫn lỗi, chụp màn hình gửi người quản trị app.", [code]) : '');
const isPerm = e => ['permission-denied', 'unauthorized'].includes(e?.code);   // máy chủ từ chối quyền
const isAuth = e => e?.code === 'unauthenticated';                             // v2.17: hết phiên đăng nhập – KHÁC với bị từ chối quyền

/* stable JSON → 32-bit FNV-1a: lets us skip writes that change nothing shared (page viewed, backup date…) */
const stable = v => v === null || typeof v !== 'object' ? JSON.stringify(v ?? null) : Array.isArray(v) ? '[' + v.map(stable).join(',') + ']'
  : '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
const hash = o => { const s = stable(o); let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
const pick = (o, ks) => { const r = {}; ks.forEach(k => { r[k] = o?.[k] ?? ''; }); return r; };

/* ---------- paths of files in Cloud Storage ---------- */
const P = {
  pdf: (pid, id) => `p/${pid}/d/${id}.pdf`, dthumb: (pid, id) => `p/${pid}/d/${id}_t.jpg`,
  photo: (pid, id, rev) => `p/${pid}/ph/${id}_${rev}.jpg`, pthumb: (pid, id, rev) => `p/${pid}/ph/${id}_${rev}_t.jpg`,
  orig: (pid, id) => `p/${pid}/ph/${id}_o.jpg`, snap: (pid, id) => `p/${pid}/snap/${id}.json`,
};

/* ---------- local record ⇄ cloud document ---------- */
function toRemote(store, r) {
  if (store === 'drawings') return { name: r.name, pages: r.pages, created: r.created, updated: r.updated, by: r.by || '', grp: r.grp || '', pdf: P.pdf(r.projectId, r.id), thumb: P.dthumb(r.projectId, r.id) };
  if (store === 'photos') {
    const rev = r.rev || '1';
    return { markerId: r.markerId, w: r.w || 0, h: r.h || 0, name: r.name || '', created: r.created || 0, cap: r.cap || '', by: r.by || '', rev,
      blob: P.photo(r.projectId, r.id, rev), thumb: P.pthumb(r.projectId, r.id, rev), orig: r.orig ? P.orig(r.projectId, r.id) : null };
  }
  if (store === 'markers') {
    const o = {};
    for (const k in r) if (!/^_|^(id|projectId)$/.test(k) && r[k] !== undefined) o[k] = r[k];
    o.photoIds = r.photoIds || []; o.extra = r.extra || {}; o.n = r.n ?? null;
    return o;
  }
  return null;
}
const strip = d => { const o = { ...d }; delete o.sv; delete o.deleted; delete o.deletedBy; return o; };
/* ---------- v2.16: GỬI THEO TRƯỜNG (sửa lỗi L1 – người gửi sau ghi đè cả điểm) ----------
   Mỗi bản ghi điểm / bản vẽ nhớ "bản gốc" = trạng thái trên máy chủ lần đồng bộ gần nhất, dưới dạng mã băm từng trường (_bh)
   và nguyên giá trị các mảng ảnh / báo cáo (_ba). Khi gửi, chỉ các trường khác bản gốc được cập nhật (updateDoc), nên:
   - 2 người sửa 2 trường khác nhau của cùng một điểm → giữ cả hai;
   - bước thi công gửi theo từng bước (steps.<id>) → 2 người tick 2 bước khác nhau không đè nhau;
   - ảnh / báo cáo thêm mới gửi bằng arrayUnion → 2 máy cùng thêm ảnh không mất ảnh của nhau;
   - cùng sửa ĐÚNG một trường → người gửi sau thắng, máy người gửi sau có thông báo chuông "đã ghi đè" (onConflict).
   Bản ghi chưa có bản gốc (dữ liệu từ bản cũ) → cập nhật mọi trường cấp 1, KHÔNG xóa các trường khác trên máy chủ (vd nhóm bản vẽ, đội). */
const DEL = { __del: 1 };
const ARR_KEYS = ['photoIds', 'reps'];
const NEST = { markers: ['steps', 'extra'] };
const META_K = new Set(['updated', 'eby', 'sv']);
/** dữ liệu gửi lên → các trường phẳng (steps.<id>, extra.<khóa>) */
function flat(store, d) {
  const o = {}, nest = NEST[store] || [];
  for (const k in d) {
    const v = d[k]; if (v === undefined) continue;
    if (nest.includes(k) && v && typeof v === 'object' && !Array.isArray(v)) { for (const s in v) if (v[s] !== undefined) o[k + '.' + s] = v[s]; }
    else o[k] = v;
  }
  return o;
}
/** bản gốc của dữ liệu d: { bh: {trường: mã băm}, ba: {photoIds: [...], reps: [...]} } */
function baseOf(store, d) {
  const f = flat(store, d), bh = {}, ba = {};
  for (const k in f) { bh[k] = hash(f[k]); if (ARR_KEYS.includes(k) && Array.isArray(f[k])) ba[k] = f[k]; }
  return { _bh: bh, _ba: ba };
}
const sameArr = (a, b) => a.length === b.length && a.every((x, i) => stable(x) === stable(b[i]));
/** các trường cần gửi (so với bản gốc); null = không có gì đổi. Không có bản gốc → mọi trường cấp 1 */
function patchOf(store, data, rec) {
  if (!rec._bh) return { ...data };
  const cur = flat(store, data), bh = rec._bh, ba = rec._ba || {}, p = {};
  for (const k in cur) {
    if (hash(cur[k]) === bh[k]) continue;
    if (ARR_KEYS.includes(k) && Array.isArray(cur[k]) && Array.isArray(ba[k])) {
      const b = ba[k], bs = new Set(b.map(stable)), cs = new Set(cur[k].map(stable));
      const add = cur[k].filter(x => !bs.has(stable(x))), rm = b.filter(x => !cs.has(stable(x)));
      const keepOrder = sameArr(cur[k].filter(x => bs.has(stable(x))), b.filter(x => cs.has(stable(x))));
      if (keepOrder && add.length && !rm.length && sameArr(cur[k].slice(0, cur[k].length - add.length), b)) { p[k] = { __au: add }; continue; }
      if (keepOrder && rm.length && !add.length) { p[k] = { __ar: rm }; continue; }
    }
    p[k] = cur[k];
  }
  for (const k in bh) if (!(k in cur)) p[k] = DEL;
  const real = Object.keys(p).filter(k => !META_K.has(k));
  if (!real.length) return null;
  if (data.eby) p.eby = data.eby; // luôn ghi người sửa (luật máy chủ kiểm eby = người đang đăng nhập)
  return p;
}
/** trường máy khác vừa sửa mà máy này cũng đang sửa (chưa gửi) với giá trị khác → sẽ bị ghi đè */
function clashes(store, remote, local) {
  if (!local?._bh) return [];
  const r = flat(store, strip(remote)), l = flat(store, toRemote(store, local)), bh = local._bh, out = [];
  const hv = (o, k) => k in o ? hash(o[k]) : undefined;
  for (const k of new Set([...Object.keys(r), ...Object.keys(l), ...Object.keys(bh)])) {
    if (META_K.has(k) || k === 'by' || k === 'byName') continue;
    const hr = hv(r, k), hl = hv(l, k);
    if (hr !== bh[k] && hl !== bh[k] && hr !== hl) out.push(k);
  }
  return out;
}
function fromRemote(store, pid, id, d, local) {
  if (store === 'markers') { const r = { ...strip(d), id, projectId: pid }; r.photoIds = r.photoIds || []; r.extra = r.extra || {}; return r; }
  if (store === 'drawings') return { id, projectId: pid, name: d.name, pages: d.pages, created: d.created, updated: d.updated, by: d.by || '', grp: typeof d.grp === 'string' ? d.grp : '',
    lastPage: local?.lastPage || 1, thumb: local?.thumb || null, _up: true };
  if (store === 'photos') {
    const r = { ...(local || {}), id, projectId: pid, markerId: d.markerId, w: d.w, h: d.h, name: d.name, created: d.created, cap: d.cap || '', by: d.by || '',
      rev: d.rev, _up: d.rev, _origPath: d.orig || null };
    if (!local) { r.blob = null; r.thumb = null; }
    if (d.orig) r._upO = true; else { delete r.orig; delete r._upO; }
    return r;
  }
}

/* =================================================================== */
const C = {
  enabled: false, A: null, user: null, H: {}, raw: null,
  pids: new Set(), roles: new Map(), watch: new Map(), caught: new Map(),
  gone: new Set(), skip: new Map(), flushing: false, flushTimer: null, flushAt: 0, again: false, backoff: 0, lastErr: '', dlBusy: false, dlAgain: false, fg: 0, projUnsub: null, started: false, waiters: [],
  // v2.17
  denied: new Set(), netFail: false, authErr: false, authTry: false, explicitOut: false, ups: new Set(), bw: 0, sent: 0, hidAt: 0, statusT: 0, statusTimer: null,
};
export const Cloud = {
  /** deps: { raw: {get, put, del, all, byIdx, delByIdx}, hooks: {onRemote, onChanges, onProjects, onGone, onStatus, toast} } */
  async init(deps) {
    C.raw = deps.raw; C.H = deps.hooks;
    let cfg = null;
    try { cfg = (await import('./firebase-config.js')).default; } catch {}
    if (!(cfg && cfg.apiKey && cfg.projectId)) { C.H.onStatus?.(); return false; }
    C.enabled = true;
    for (const p of await C.raw.all('projects')) if (p.cloud) { C.pids.add(p.id); C.roles.set(p.id, p.role); }
    try { C.A = await firebaseAdapter(cfg); }
    catch (e) { console.warn('cloud init', e); C.enabled = false; C.lastErr = e.message; C.H.onStatus?.(); return false; }
    C.A.onAuth(u => onUser(u));
    window.addEventListener('online', () => { C.backoff = 0; restartWatches(); schedule(300); fetchNeeds(); C.H.onStatus?.(); });
    window.addEventListener('offline', () => C.H.onStatus?.());
    document.addEventListener('visibilitychange', onVisible); // v2.17: mở lại app → gửi tiếp ngay
    setInterval(() => { C.pids.forEach(pid => autoSnap(pid).catch(e => console.warn('autosnap', e))); }, 30 * 60e3);
    C.H.onStatus?.();
    return true;
  },
  get enabled() { return C.enabled; },
  get user() { return C.user; },
  isCloud: pid => C.pids.has(pid),
  /** a team project just removed from this phone: late writes from open screens must not bring it back */
  isGone: pid => C.gone.has(pid),
  role: pid => C.pids.has(pid) ? (C.roles.get(pid) || 'viewer') : null,
  /** may this user create marks / edit drawings / edit this mark? (local projects: always) */
  canCreate: pid => !C.pids.has(pid) || ['manager', 'editor', 'contrib'].includes(C.roles.get(pid)),
  canManageDwg: pid => !C.pids.has(pid) || ['manager', 'editor'].includes(C.roles.get(pid)),
  canEditMark(m) {
    if (!C.pids.has(m.projectId)) return true;
    const r = C.roles.get(m.projectId);
    return r === 'manager' || r === 'editor' || (r === 'contrib' && !!C.user && (m.by || '') === C.user.email);
  },
  isManager: pid => C.pids.has(pid) && C.roles.get(pid) === 'manager',
  /** v2.8: tick bước thi công (điểm Hiện trạng) – mọi thành viên trừ Chỉ xem, trên mọi điểm */
  canTick: pid => !C.pids.has(pid) || ['manager', 'editor', 'contrib'].includes(C.roles.get(pid)),
  /** v2.8: sửa danh sách công tác thi công – dự án cá nhân, hoặc Quản lý dự án nhóm */
  canEditWorks: pid => !C.pids.has(pid) || C.roles.get(pid) === 'manager',
  async signIn() { if (!C.A) throw new Error(t("Chưa cài đặt máy chủ Firebase")); await C.A.signIn(); },
  async signOut() { C.explicitOut = true; try { await C.A?.signOut(); } finally { C.explicitOut = false; } },
  /** v2.17: hết phiên → đăng nhập lại đúng tài khoản đang dùng, không gỡ dữ liệu trên máy */
  async reLogin() { await C.A.reLogin(); C.authErr = C.authTry = false; C.lastErr = ''; await retryAll(); },
  /** v2.16: gọi TRƯỚC khi app ghi điểm / bản vẽ của dự án nhóm: giữ bản gốc (_bh) – bản ghi từ bản cũ chưa có thì lấy bản trên máy nếu đang khớp máy chủ */
  async prep(store, rec) {
    if (!C.enabled || !rec || !(store === 'markers' || store === 'drawings') || !C.pids.has(rec.projectId)) return;
    const old = await C.raw.get(store, rec.id); if (!old) return;
    if (old._bh) { if (stable(rec._bh) !== stable(old._bh)) { rec._bh = old._bh; rec._ba = old._ba; } return; }
    if (!rec._bh && old._sh && old._sh === hash(toRemote(store, old))) Object.assign(rec, baseOf(store, toRemote(store, old)));
  },
  /** called by the app after every local write of a synced store */
  local(store, rec, op) {
    if (!C.enabled || !rec) return;
    if (store === 'projects') { if (rec.cloud && op !== 'del') queue('projects', rec.id, rec.id, false); return; }
    if (!COLLS.includes(store) || !C.pids.has(rec.projectId)) return;
    if (op !== 'del' && rec._sh && rec._sh === hash(toRemote(store, rec)) && !(store === 'markers' && rec.n == null)) return;
    queue(store, rec.id, rec.projectId, op === 'del', op === 'del' ? { by: rec.by || '', drawingId: rec.drawingId, markerId: rec.markerId } : null);
  },
  pending: async pid => (await C.raw.all('outbox')).filter(o => !pid || o.pid === pid).length,
  /** v2.17: chi tiết hộp thư đi: tổng, số bị máy chủ từ chối, số theo loại */
  async pendingInfo(pid) {
    const r = { n: 0, blocked: 0, projects: 0, markers: 0, drawings: 0, photos: 0 };
    for (const o of await C.raw.all('outbox')) { if (pid && o.pid !== pid) continue; r.n++; if (o.blocked) r.blocked++; if (o.store in r) r[o.store]++; }
    return r;
  },
  retry: () => retryAll(), discardBlocked,
  status() {
    if (!C.enabled) return { state: 'off' };
    if (!C.user) return { state: 'signedout' };
    if (!navigator.onLine) return { state: 'offline' };
    if (C.authErr) return { state: 'auth' };
    if (C.lastErr) return { state: 'error', msg: C.lastErr };
    if (C.flushing) return { state: 'syncing', sent: C.sent };
    return { state: C.netFail ? 'weak' : 'ok' };
  },
  flush: () => schedule(0),
  shareProject, deleteProject, setMember, members, listSnapshots, makeSnapshot: (pid) => makeSnapshot(pid, 'manual'), restoreSnapshot,
  fetchPdf: (id, pid) => fgPdf(id, pid), ensurePhotos, numberedMax,
  setCounters: (pid, cnt) => C.A.updateProject(pid, () => ({ cnt })),
  /** v2.16 (L4): xin số báo cáo từ máy chủ (dự án nhóm, có mạng); null = không xin được (mất mạng…) → app dùng số trên máy */
  async takeSeq(pid, local) {
    if (!C.pids.has(pid) || !C.user || !navigator.onLine) return null;
    try {
      const n = await withTimeout(C.A.takeSeq(pid, local), 15e3, 'seq');
      const p = await C.raw.get('projects', pid); if (p) await patchLocal('projects', pid, { seq: Math.max(p.seq || 1, n + 1) });
      return n;
    } catch (e) { console.warn('takeSeq', e); return null; }
  },
  /** wait until pushes for a project are done (used before restoring) */
  async settle(pid, ms = 15000) { const end = Date.now() + ms; schedule(0); while (Date.now() < end) { if (!(await Cloud.pending(pid)) && !C.flushing) return true; await sleep(400); } return false; },
};
window.__pmCloud = Cloud;

/* ---------- account ---------- */
async function onUser(u) {
  const prev = C.user?.email;
  if (u && prev !== u.email) { // v2.17: tài khoản khác đăng nhập khi máy còn thay đổi chưa gửi của tài khoản cũ → hỏi trước, không tự xóa
    const other = (await C.raw.all('projects')).filter(p => p.cloud && p.acct && p.acct !== u.email), ids = new Set(other.map(p => p.id));
    const n = ids.size ? (await C.raw.all('outbox')).filter(o => ids.has(o.pid)).length : 0;
    if (n && C.H.askSwitch && !(await C.H.askSwitch(other[0].acct, n, u.email))) { await C.A.signOut(); return; }
  }
  C.user = u;
  if (u) C.authErr = false;
  if (u) {
    // projects of another account that was signed in on this phone before: not ours to keep
    for (const p of await C.raw.all('projects')) if (p.cloud && p.acct && p.acct !== u.email) await removeLocal(p.id);
    if (prev !== u.email) startProjects();
  } else {
    C.projUnsub?.(); C.projUnsub = null; stopWatches();
    // v2.17: chỉ gỡ dự án khi người dùng TỰ bấm Đăng xuất. Máy chủ / trình duyệt tự kết thúc phiên → giữ nguyên dữ liệu, đăng nhập lại là gửi tiếp
    if (prev && C.explicitOut) for (const p of await C.raw.all('projects')) if (p.cloud) await removeLocal(p.id);
  }
  C.H.onStatus?.(); C.H.onProjects?.();
}
function startProjects() {
  C.projUnsub?.();
  C.projUnsub = C.A.watchProjects(C.user.email, ch => onProjectDocs(ch).catch(e => console.warn(e)), e => { console.warn('watchProjects', e); C.lastErr = e.message; C.H.onStatus?.(); });
}
async function onProjectDocs(changes) {
  const me = C.user?.email; if (!me) return;
  const touched = [];
  for (const { id, data } of changes) {
    if (!data || data.deleted || !data.roles?.[me]) { if (C.pids.has(id) || await C.raw.get('projects', id)) { await removeLocal(id); C.H.onGone?.(id, data?.deleted ? 'deleted' : 'removed'); } continue; }
    const local = await C.raw.get('projects', id);
    const pendingP = (await C.raw.get('outbox', 'projects/' + id)) != null;
    const rec = { rp: {}, seq: 1, created: data.created || Date.now(), updated: data.updated || Date.now(), ...(local || {}), id, cloud: true, acct: me,
      role: data.roles[me], ownerEmail: data.ownerEmail, roles: data.roles, cnt: data.cnt || {}, reported: !!data.reported || !!local?.reported, snapAt: data.snapAt || 0 };
    if (!pendingP) Object.assign(rec, pick(data, SHARED_P));
    C.H.clean?.('projects', rec); // v2.16
    if (local && local.role !== rec.role) unblock(id); // v2.17: vừa được đổi quyền → thử gửi lại các mục từng bị từ chối
    rec.seq = Math.max(local?.seq || 1, data.seq || 1);
    rec._sh = hash(pick(rec, SHARED_P));
    await C.raw.put('projects', rec);
    const isNew = !C.pids.has(id);
    C.pids.add(id); C.roles.set(id, rec.role); C.gone.delete(id);
    if (isNew || !C.watch.has(id)) startWatch(id);
    touched.push(id);
  }
  if (touched.length) C.H.onProjects?.(touched);
}
async function removeLocal(pid) {
  C.gone.add(pid); stopWatch(pid); C.pids.delete(pid); C.roles.delete(pid);
  for (const o of await C.raw.all('outbox')) if (o.pid === pid) await C.raw.del('outbox', o.k);
  for (const c of COLLS) await C.raw.del('sync', pid + ':' + c);
  try { await C.raw.delByIdx('notifs', 'pid', pid); } catch (e) { console.warn('notifs', e); } // v2.10: thông báo của dự án đã gỡ khỏi máy
  for (const d of await C.raw.byIdx('drawings', 'projectId', pid)) { await C.raw.del('pdfs', d.id); await C.raw.del('drawings', d.id); }
  for (const m of await C.raw.byIdx('markers', 'projectId', pid)) await C.raw.del('markers', m.id);
  for (const ph of await C.raw.byIdx('photos', 'projectId', pid)) await C.raw.del('photos', ph.id);
  for (const r of await C.raw.byIdx('reports', 'projectId', pid)) await C.raw.del('reports', r.id);
  await C.raw.del('projects', pid);
}

/* ---------- receiving changes ---------- */
function startWatch(pid) {
  stopWatch(pid);
  if (!C.user) return;
  const subs = []; C.watch.set(pid, subs); const cs = new Set(); cs.t0 = Date.now(); C.caught.set(pid, cs);
  for (const coll of COLLS) {
    (async () => {
      const cur = (await C.raw.get('sync', pid + ':' + coll))?.since || 0;
      if (C.watch.get(pid) !== subs) return;
      subs.push(C.A.watch(pid, coll, Math.max(0, cur - 120e3), (docs, fromServer) => applyRemote(pid, coll, docs, fromServer).catch(e => console.warn('apply', e)),
        e => { console.warn('watch', pid, coll, e.code); if (isPerm(e)) { checkAccess(pid); return; } C.lastErr = e.message; C.H.onStatus?.(); }));
    })();
  }
}
/** listening was refused: removed from the project (or it was deleted) – confirm with the server, then clear it from this phone */
async function checkAccess(pid) {
  if (!C.pids.has(pid) || checkAccess.busy?.has(pid)) return;
  (checkAccess.busy ||= new Set()).add(pid);
  try {
    let d = null, gone = false;
    try { d = await C.A.get(pid); gone = !d || d.deleted || !d.roles?.[C.user?.email]; } catch (e) {
      gone = isPerm(e);
      // v2.17: máy chủ từ chối (có thể do luật đặt sai) mà máy còn thay đổi chưa gửi → giữ lại, không gỡ dự án khỏi máy
      if (gone && await Cloud.pending(pid)) { gone = false; schedule(300); }
    }
    if (gone) { await removeLocal(pid); C.H.onGone?.(pid, d?.deleted ? 'deleted' : 'removed'); }
    else if (d) await onProjectDocs([{ id: pid, data: d }]);
  } finally { checkAccess.busy.delete(pid); }
}
function stopWatch(pid) { (C.watch.get(pid) || []).forEach(u => { try { u(); } catch {} }); C.watch.delete(pid); C.caught.delete(pid); }
function stopWatches() { [...C.watch.keys()].forEach(stopWatch); }
function restartWatches() { if (!C.user) return; [...C.pids].forEach(startWatch); }
async function applyRemote(pid, coll, docs, fromServer) {
  if (!C.pids.has(pid)) return;
  const recs = [], dels = [];
  let maxSv = (await C.raw.get('sync', pid + ':' + coll))?.since || 0;
  const first = !maxSv, evs = []; // v2.10: lần tải đầu của dự án trên máy này → không tạo thông báo
  const mine = docs.length > 3 ? new Set((await C.raw.all('outbox')).map(o => o.k)) : null; // v2.9: đọc hộp thư đi một lần cho cả loạt
  for (const { id, data } of docs) {
    maxSv = Math.max(maxSv, data.sv || 0);
    if (mine ? mine.has(coll + '/' + id) : await C.raw.get('outbox', coll + '/' + id)) { // our own unsent change wins; it is sent next
      // v2.16: nhớ lại để sau khi gửi xong thì tải bản đầy đủ từ máy chủ (vì chỉ gửi trường đã đổi); ghi nhận trường bị ghi đè
      const k = coll + '/' + id, prev = C.skip.get(k) || { pid, fields: new Set(), actor: '' };
      if (!data.deleted && coll === 'markers') { const loc = await C.raw.get(coll, id); clashes(coll, data, loc).forEach(f => prev.fields.add(f)); if (prev.fields.size) prev.actor = data.eby || data.by || prev.actor; }
      C.skip.set(k, prev); continue;
    }
    const local = await C.raw.get(coll, id);
    if (data.deleted) {
      if (local) { await C.raw.del(coll, id); if (coll === 'drawings') await C.raw.del('pdfs', id); dels.push(id); if (coll === 'markers') evs.push({ old: local, cur: null, actor: data.deletedBy || '', at: data.updated || Date.now() }); }
      continue;
    }
    const rec = fromRemote(coll, pid, id, data, local);
    if (C.H.clean && C.H.clean(coll, rec) === false) { console.warn('bỏ bản ghi hỏng', coll, id); continue; } // v2.16: chặn dữ liệu độc / sai kiểu
    rec._sh = hash(toRemote(coll, rec));
    if (coll !== 'photos') Object.assign(rec, baseOf(coll, toRemote(coll, rec))); // v2.16: bản gốc để lần sau chỉ gửi trường đã đổi
    if (local && hash(toRemote(coll, local)) === rec._sh && (coll !== 'photos' || local.rev === rec.rev)) {
      if (local._sh !== rec._sh || (coll !== 'photos' && stable(local._bh) !== stable(rec._bh))) { local._sh = rec._sh; if (coll !== 'photos') { local._bh = rec._bh; local._ba = rec._ba; } await C.raw.put(coll, local); }
      continue;
    }
    await C.raw.put(coll, rec); recs.push(rec);
    if (coll === 'markers') evs.push({ old: local || null, cur: rec, actor: data.eby || data.by || '', at: data.updated || Date.now() });
  }
  await C.raw.put('sync', { id: pid + ':' + coll, since: maxSv });
  if (evs.length && !first) { try { await C.H.onChanges?.(pid, evs, true); } catch (e) { console.warn('notify', e); } }
  if (recs.length || dels.length) C.H.onRemote?.(pid, coll, recs, dels);
  if (fromServer) {
    const s = C.caught.get(pid); if (s) { s.add(coll); if (s.size === COLLS.length && !s.done) { s.done = true; onCaughtUp(pid); } }
  }
  if (recs.length) fetchNeeds();
}
async function onCaughtUp(pid) {
  schedule(0); // v2.9: gửi ngay, không đợi lưu phiên bản trong ngày xong
  try { await autoSnap(pid); } catch (e) { console.warn('autosnap', e); }
  C.waiters = C.waiters.filter(w => { if (w.pid === pid) { w.res(); return false; } return true; });
}

/* ---------- sending changes (outbox) ---------- */
async function queue(store, id, pid, del, info) {
  await C.raw.put('outbox', { k: store + '/' + id, store, id, pid, del: !!del, info: info || null, ts: Date.now() + Math.random() });
  C.denied.delete(store + '/' + id);
  schedule(700); C.H.onStatus?.();
}
/** v2.9: hẹn gửi sau ms – không lùi một lần hẹn sớm hơn (trước đây mỗi lần sửa lại lùi giờ gửi, sửa liên tục thì chưa gửi được) */
function schedule(ms) {
  const at = Date.now() + ms;
  if (C.flushTimer && C.flushAt <= at) return;
  clearTimeout(C.flushTimer); C.flushAt = at;
  C.flushTimer = setTimeout(() => { C.flushTimer = null; flush(); }, ms);
}
/* v2.9: điểm (nhỏ) gửi trước bản vẽ và ảnh (nặng) – máy khác thấy điểm mới ngay, ảnh về sau */
const ORDER = { projects: 0, markers: 1, drawings: 2, photos: 3 };
const PHOTO_PAR = 3;  // số ảnh tải lên cùng lúc khi mạng tốt
const GOOD_BW = 100e3; // v2.17: từ 100 KB/giây trở lên mới gửi 3 ảnh cùng lúc; mạng yếu hoặc chưa biết → từng ảnh một
const STALL = 90e3;    // v2.17: file nặng chỉ bị coi là lỗi khi 90 giây liền không gửi thêm được byte nào (không giới hạn tổng thời gian)
const DOC_T = 45e3;    // thời gian chờ tối đa của một lần ghi Firestore
const MAX_BACKOFF = 30e3;
const BATCH_N = 200;  // số điểm gửi trong một lần ghi
const NUM_N = 100;    // số điểm mới được cấp số trong một giao dịch
async function flush() {
  if (!C.user || !navigator.onLine) return;
  if (C.flushing) { C.again = true; return; } // v2.9: có thay đổi mới trong lúc đang gửi → gửi tiếp ngay sau lượt này
  C.flushing = true; C.again = false; if (!C.netFail) C.sent = 0; C.H.onStatus?.();
  let retry = false, wait = false;
  try {
    const all = (await C.raw.all('outbox')).sort((a, b) => ORDER[a.store] - ORDER[b.store] || a.ts - b.ts), items = [];
    for (const it of all) {
      if (!C.pids.has(it.pid)) { await C.raw.del('outbox', it.k); continue; }
      if (it.blocked && C.denied.has(it.k)) continue; // v2.17: đã bị từ chối trong lần mở app này – giữ trên máy, chờ thử lại
      // wait until each project has caught up with the server once (so the daily version is taken before our own changes)
      const cs = C.caught.get(it.pid); if (cs && !cs.done && Date.now() - cs.t0 < 20e3) { wait = true; continue; }
      items.push(it);
    }
    const ok = async it => { C.lastErr = ''; C.backoff = 0; C.netFail = false; C.authErr = C.authTry = false; await done(it); statusSoon(); };
    /** one item failed: true = stop this round (network / signed-out session). v2.17: không lỗi nào làm mất thay đổi trên máy */
    const fail = async (it, e) => {
      if (isAuth(e)) { // hết phiên: xin mã đăng nhập mới; không được thì báo người dùng đăng nhập lại
        retry = true;
        if (C.authTry) { C.authErr = true; return true; } // đã xin mã mới mà vẫn bị từ chối
        try { await withTimeout(C.A.refresh(), 20e3, 'refresh'); C.authTry = true; } catch (x) { if (isNet(x)) C.netFail = true; else C.authErr = true; }
        return true;
      }
      if (isPerm(e)) { await block(it); return false; }
      if (isNet(e)) { retry = true; C.netFail = true; return true; }
      console.warn('push', it.k, e); C.lastErr = e.message || String(e); retry = true; return false;
    };
    const one = async it => {
      try {
        await withTimeout(C.A.token(), 20e3, 'token');
        // v2.17: ảnh và bản vẽ không cắt theo tổng thời gian (trước đây mạng yếu thì gửi lại từ đầu mãi) – xem STALL trong put()
        await (it.store === 'drawings' || it.store === 'photos' ? pushOne(it) : withTimeout(pushOne(it), 30e3, it.k));
        await ok(it); if (!it.del && it.store !== 'projects') await afterPush(it.store, it.id, it.pid); return false; }
      catch (e) { return fail(it, e); }
    };
    let stop = false;
    // v2.17: phiên đăng nhập hỏng thì dừng ngay từ đầu, để yêu cầu không có mã đăng nhập không bị hiểu nhầm là "không có quyền"
    if (items.length) { try { await withTimeout(C.A.token(), 20e3, 'token'); } catch (e) { stop = await fail(items[0], e); } }
    // 1. dự án
    for (const it of items.filter(i => i.store === 'projects')) if (stop = await one(it)) break;
    // 2. điểm: gom nhiều điểm vào một lần ghi; điểm mới cấp số cả loạt trong một giao dịch (v2.9)
    if (!stop) stop = await pushMarkers(items.filter(i => i.store === 'markers'), ok, fail, one);
    // 3. bản vẽ (PDF nặng) – lần lượt
    if (!stop) for (const it of items.filter(i => i.store === 'drawings')) if (stop = await one(it)) break;
    // 4. ảnh – vài ảnh cùng lúc
    if (!stop) {
      const q = items.filter(i => i.store === 'photos');
      // có điểm mới trong lúc đang gửi ảnh (C.again) → dừng lấy ảnh tiếp, lượt sau gửi điểm trước rồi gửi nốt ảnh
      // v2.17: bắt đầu 1 ảnh; đo thấy mạng tốt mới thêm 2 luồng nữa, mạng yếu đi thì luồng phụ tự nghỉ
      let extra = [];
      const more = () => { if (!extra.length && C.bw >= GOOD_BW) extra = Array.from({ length: PHOTO_PAR - 1 }, () => lane(false)); };
      const lane = async main => { while (q.length && !stop && !C.again && (main || C.bw >= GOOD_BW)) { if (await one(q.shift())) stop = true; if (main) more(); } };
      await lane(true); await Promise.all(extra);
    }
    // a project that never had a version (just shared): keep the first one as soon as its data is on the server
    for (const pid of new Set(items.map(i => i.pid))) if (C.pids.has(pid) && !(await Cloud.pending(pid))) {
      const p = await C.raw.get('projects', pid); if (p && !p.snapAt) autoSnap(pid, true).catch(e => console.warn('autosnap', e));
    }
  } finally {
    C.flushing = false; C.H.onStatus?.();
    if (retry) { C.backoff = Math.min(MAX_BACKOFF, (C.backoff || 2e3) * 2); schedule(C.backoff); }
    else if (wait) schedule(1500);   // chỉ đang đợi nhận xong dữ liệu từ máy chủ – thử lại sau 1,5 giây, không tăng dần
    else if (C.again) schedule(50);
  }
}
/* ---------- v2.17: mở lại app, bị từ chối, thử lại ---------- */
/** báo trạng thái, tối đa khoảng 2 lần mỗi giây (để số còn lại giảm dần trong lúc gửi) */
function statusSoon() {
  if (C.statusTimer) return;
  C.statusTimer = setTimeout(() => { C.statusTimer = null; C.H.onStatus?.(); }, 500);
}
function onVisible() {
  if (document.hidden) { C.hidAt = Date.now(); return; }
  if (!C.user) return;
  // app vừa ở nền: đường truyền cũ có thể đã chết mà không báo → chỉ chờ thêm 30 giây thay vì 90 giây
  if (Date.now() - C.hidAt > 10e3) for (const u of C.ups) u.last = Math.min(u.last, Date.now() - STALL + 30e3);
  C.backoff = 0; schedule(0); fetchNeeds();
}
/** máy chủ từ chối một mục: giữ nguyên trên máy, đánh dấu để người dùng biết; tự thử lại khi mở lại app hoặc được đổi quyền */
async function block(it) {
  C.denied.add(it.k);
  const now = await C.raw.get('outbox', it.k); if (!now || now.ts !== it.ts) { C.denied.delete(it.k); return; }
  if (!now.blocked) C.H.toast?.(t("Máy chủ từ chối một số thay đổi – vẫn giữ trên máy. Chạm dòng trạng thái để xem."), 5000);
  await C.raw.put('outbox', { ...now, blocked: Date.now() }); statusSoon();
}
function unblock(pid) { for (const k of [...C.denied]) C.raw.get('outbox', k).then(o => { if (!o || o.pid === pid) { C.denied.delete(k); schedule(300); } }); }
async function retryAll() { C.denied.clear(); C.backoff = 0; schedule(0); }
/** người dùng chọn bỏ các mục bị từ chối: lấy lại bản trên máy chủ. Đọc được máy chủ rồi mới xóa mục trên máy. Trả về số mục đã bỏ */
async function discardBlocked(pid) {
  let n = 0; const pids = new Set();
  for (const it of await C.raw.all('outbox')) {
    if (!it.blocked || (pid && it.pid !== pid)) continue;
    let d = null;
    try { d = await withTimeout(it.store === 'projects' ? C.A.get(it.pid) : C.A.get(it.pid, it.store, it.id), DOC_T, 'get'); }
    catch (e) { if (!isPerm(e)) throw e; } // không còn quyền đọc: bỏ mục này, checkAccess bên dưới sẽ xử lý cả dự án
    await C.raw.del('outbox', it.k); C.denied.delete(it.k); await revert(it, d); n++; pids.add(it.pid);
  }
  for (const p of pids) checkAccess(p);
  C.H.onStatus?.(); return n;
}
/** xóa mục khỏi hộp thư đi nếu không bị sửa thêm trong lúc gửi */
/** v2.16: sau khi gửi xong một bản ghi: nếu trong lúc chờ gửi đã bỏ qua bản từ máy chủ → tải lại bản đầy đủ; báo trường đã ghi đè */
async function afterPush(coll, id, pid) {
  const k = coll + '/' + id, sk = C.skip.get(k); if (!sk) return;
  if (await C.raw.get('outbox', k)) return; // vẫn còn thay đổi chưa gửi – để lần gửi sau
  C.skip.delete(k);
  if (sk.fields.size) { try { C.H.onConflict?.(pid, coll, id, [...sk.fields], sk.actor); } catch (e) { console.warn('conflict', e); } }
  try { const d = await withTimeout(C.A.get(pid, coll, id), DOC_T, 'get'); if (d) await applyRemote(pid, coll, [{ id, data: d }], false); } catch (e) { console.warn('refetch', e); }
}
async function done(it) { const now = await C.raw.get('outbox', it.k); if (now && now.ts === it.ts) await C.raw.del('outbox', it.k); }
/** v2.9: gửi các điểm theo lô. Lỗi một lô (VD có điểm không đủ quyền) → gửi lại từng điểm để xử lý riêng. Trả về true nếu mất mạng. */
async function pushMarkers(list, ok, fail, one) {
  const me = C.user, byPid = new Map();
  for (const it of list) { if (!byPid.has(it.pid)) byPid.set(it.pid, []); byPid.get(it.pid).push(it); }
  for (const [pid, its] of byPid) {
    const fresh = [], plain = [];
    for (const it of its) {
      if (it.del) { plain.push({ it, data: { deleted: true, deletedBy: me.email, updated: Date.now(), by: it.info?.by || '', drawingId: it.info?.drawingId || '' } }); continue; }
      const rec = await C.raw.get('markers', it.id); if (!rec) { await ok(it); continue; }
      if (!rec.by) { rec.by = me.email; rec.byName = me.name; }
      const data = toRemote('markers', rec); data.eby = me.email;
      if (rec.n == null) { fresh.push({ it, rec, data }); continue; }
      const patch = patchOf('markers', data, rec); // v2.16: chỉ gửi trường đã đổi
      if (!patch) { await patchLocal('markers', it.id, { _sh: hash(data) }); await ok(it); await afterPush('markers', it.id, pid); continue; }
      plain.push({ it, rec, data, patch });
    }
    for (let i = 0; i < plain.length; i += BATCH_N) {
      const part = plain.slice(i, i + BATCH_N);
      try {
        await withTimeout(C.A.batch(pid, part.map(x => x.patch ? { coll: 'markers', id: x.it.id, upd: x.patch } : { coll: 'markers', id: x.it.id, data: x.data })), 60e3, 'markers');
        for (const x of part) {
          if (x.rec) await patchLocal('markers', x.it.id, { by: x.rec.by, byName: x.rec.byName, _sh: hash(x.data), ...baseOf('markers', x.data) });
          await ok(x.it); if (x.rec) await afterPush('markers', x.it.id, pid);
        }
      } catch (e) {
        if (isNet(e)) { await fail(part[0].it, e); return true; }
        for (const x of part) if (await one(x.it)) return true; // từng điểm một: điểm lỗi quyền được lấy lại bản máy chủ, điểm khác vẫn gửi
      }
    }
    for (let i = 0; i < fresh.length; i += NUM_N) {
      const part = fresh.slice(i, i + NUM_N);
      try {
        const ns = await withTimeout(C.A.numberMarkers(pid, part.map(x => ({ id: x.it.id, data: x.data }))), 60e3, 'number');
        const recs = [];
        for (const x of part) {
          const n = ns[x.it.id];
          await patchLocal('markers', x.it.id, { n, by: x.rec.by, byName: x.rec.byName, _sh: hash({ ...x.data, n }), ...baseOf('markers', { ...x.data, n }) });
          await ok(x.it); const r = await C.raw.get('markers', x.it.id); if (r) recs.push(r);
        }
        if (recs.length) C.H.onRemote?.(pid, 'markers', recs, [], true);
      } catch (e) {
        if (isNet(e)) { await fail(part[0].it, e); return true; }
        for (const x of part) if (await one(x.it)) return true;
      }
    }
  }
  return false;
}
async function pushOne(it) {
  const { store, id, pid } = it, me = C.user;
  if (store === 'projects') return pushProject(pid);
  if (it.del) {
    const base = { deleted: true, deletedBy: me.email, updated: Date.now(), by: it.info?.by || '' };
    if (store === 'markers') base.drawingId = it.info?.drawingId || '';
    if (store === 'photos') base.markerId = it.info?.markerId || '';
    return C.A.set(pid, store, id, base);
  }
  const rec = await C.raw.get(store, id); if (!rec) return;
  if (store === 'drawings') {
    if (!rec._up) {
      const pdf = await C.raw.get('pdfs', id); if (!pdf?.blob) throw Object.assign(new Error('pdf missing'), { code: 'local' });
      if (!rec._upF) { await C.A.put(P.pdf(pid, id), pdf.blob); await patchLocal('drawings', id, { _upF: true }); } // v2.17: PDF đã lên rồi thì không gửi lại
      if (rec.thumb) await C.A.put(P.dthumb(pid, id), rec.thumb);
    }
    if (!rec.by) rec.by = me.email;
    const data = toRemote('drawings', rec);
    if (!rec._up) await withTimeout(C.A.set(pid, 'drawings', id, data), DOC_T, 'set'); // bản vẽ mới
    else { const patch = patchOf('drawings', data, rec); if (patch) await withTimeout(C.A.update(pid, 'drawings', id, patch, data), DOC_T, 'set'); } // v2.16: chỉ gửi trường đã đổi (đổi tên không mất nhóm)
    return patchLocal('drawings', id, { _up: true, by: rec.by, _sh: hash(data), ...baseOf('drawings', data) });
  }
  if (store === 'photos') {
    if (!rec.rev) { rec.rev = '1'; rec._have = '1'; }
    if (rec._up !== rec.rev) {
      if (rec._have !== rec.rev && rec._have != null) return; // file of this version not on this phone: someone else's, already uploaded
      if (!rec.blob) return;
      if (rec._upB !== rec.rev) { await C.A.put(P.photo(pid, id, rec.rev), rec.blob); await patchLocal('photos', id, { _upB: rec.rev }); } // v2.17: file đã lên thì không gửi lại
      if (rec.thumb) await C.A.put(P.pthumb(pid, id, rec.rev), rec.thumb);
    }
    if (rec.orig && !rec._upO) { await C.A.put(P.orig(pid, id), rec.orig); await patchLocal('photos', id, { _upO: true }); }
    if (!rec.by) rec.by = me.email;
    const data = toRemote('photos', rec);
    await withTimeout(C.A.set(pid, 'photos', id, data), DOC_T, 'set');
    return patchLocal('photos', id, { rev: rec.rev, _have: rec._have ?? rec.rev, _up: rec.rev, _upO: !!rec.orig, by: rec.by, _sh: hash(data) });
  }
  if (store === 'markers') {
    if (!rec.by) { rec.by = me.email; rec.byName = me.name; }
    const data = toRemote('markers', rec);
    data.eby = me.email;
    if (rec.n == null) {
      const n = await C.A.numberMarker(pid, id, data);
      const patch = { n, by: rec.by, byName: rec.byName, ...baseOf('markers', { ...data, n }) }; patch._sh = hash({ ...data, n });
      await patchLocal('markers', id, patch);
      C.H.onRemote?.(pid, 'markers', [await C.raw.get('markers', id)], [], true);
      return;
    }
    const patch = patchOf('markers', data, rec); // v2.16
    if (patch) await C.A.update(pid, 'markers', id, patch, data);
    return patchLocal('markers', id, { by: rec.by, byName: rec.byName, _sh: hash(data), ...baseOf('markers', data) });
  }
}
async function pushProject(pid) {
  const rec = await C.raw.get('projects', pid); if (!rec?.cloud) return;
  const role = C.roles.get(pid);
  const res = await C.A.updateProject(pid, srv => {
    const patch = {};
    if (role === 'manager' || role === 'editor') for (const k of SHARED_P) {
      if (MANAGER_ONLY_P.includes(k) && role !== 'manager') continue;
      if (k === 'dsort' && !rec[k]) continue; // v2.19: máy chưa biết thứ tự bản vẽ (vừa cập nhật app, đang mất mạng) thì không xóa thứ tự trên máy chủ
      if (stable(rec[k] ?? '') !== stable(srv[k] ?? '')) patch[k] = rec[k] ?? '';
    }
    if ((rec.seq || 1) > (srv.seq || 1)) patch.seq = rec.seq;
    if (rec.reported && !srv.reported) patch.reported = true;
    if (Object.keys(patch).length) patch.updated = Date.now();
    return Object.keys(patch).length ? patch : null;
  });
  await patchLocal('projects', pid, { seq: Math.max(rec.seq || 1, res.data.seq || 1), _sh: hash(pick(rec, SHARED_P)) });
}
/** write some fields into the local record (and the object the app holds in memory) without queueing a push */
async function patchLocal(store, id, patch) {
  const r = await C.raw.get(store, id); if (!r) return;
  Object.assign(r, patch); await C.raw.put(store, r);
  C.H.patch?.(store, id, patch);
}
/** đưa bản ghi trên máy về bản d của máy chủ (d = null: máy chủ chưa có → bỏ khỏi máy) */
async function revert(it, d) {
  try {
    if (it.store === 'projects') { if (d) await onProjectDocs([{ id: it.pid, data: d }]); return; }
    if (d) await applyRemote(it.pid, it.store, [{ id: it.id, data: d }], false);
    else { await C.raw.del(it.store, it.id); if (it.store === 'drawings') await C.raw.del('pdfs', it.id); C.H.onRemote?.(it.pid, it.store, [], [it.id]); }
  } catch (e) { console.warn('revert', e); }
}

/* ---------- downloading files (drawings, photos) ---------- */
/* v2.9: tải theo thứ tự ưu tiên – ảnh nhỏ (thumbnail) của bản vẽ và ảnh trước để màn hình hiện ngay, rồi PDF bản vẽ, rồi ảnh đầy đủ,
   cuối cùng ảnh gốc (chỉ có ở ảnh đã vẽ/sửa). Khi anh mở một bản vẽ / ảnh cần ngay (tải "tiền cảnh"), việc tải nền tạm dừng nhường mạng. */
async function fetchNeeds() {
  if (!C.user || !navigator.onLine) return;
  if (C.dlBusy) { C.dlAgain = true; return; }
  C.dlBusy = true;
  try {
    do {
      C.dlAgain = false;
      for (let pass = 0; pass < 4; pass++) {
        const jobs = [];
        for (const pid of C.pids) {
          if (pass === 0 || pass === 1) for (const d of await C.raw.byIdx('drawings', 'projectId', pid)) {
            if (!d._up) continue;
            if (pass === 0 && !d.thumb) jobs.push(() => dlDrawingThumb(pid, d.id));
            if (pass === 1 && !(await C.raw.get('pdfs', d.id))) jobs.push(() => fetchPdf(d.id, pid).catch(() => {}));
          }
          if (pass !== 1) for (const ph of await C.raw.byIdx('photos', 'projectId', pid)) {
            if (!ph._up || ph._up !== ph.rev) continue;
            if (pass === 0 && ph._have !== ph.rev && ph._th !== ph.rev) jobs.push(() => dlPhoto(pid, ph.id, ph.rev, false));
            if (pass === 2 && ph._have !== ph.rev) jobs.push(() => dlPhoto(pid, ph.id, ph.rev, true));
            if (pass === 3 && ph._origPath && !ph.orig) jobs.push(() => dlOrig(pid, ph.id));
          }
        }
        await pool(jobs, 4, true);
      }
    } while (C.dlAgain && navigator.onLine);
  } finally { C.dlBusy = false; }
}
/** bg = việc tải nền: nhường khi đang có tải tiền cảnh (C.fg > 0) */
async function pool(jobs, n, bg) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < jobs.length && navigator.onLine) {
      if (bg) while (C.fg > 0 && navigator.onLine) await sleep(150);
      const j = jobs[i++]; try { await j(); } catch (e) { console.warn('dl', e); }
    }
  }));
}
/** tải tiền cảnh: anh đang chờ trên màn hình */
async function fg(fn) { C.fg++; try { return await fn(); } finally { C.fg--; } }
const fgPdf = (id, pid) => fg(() => fetchPdf(id, pid));
async function dlDrawingThumb(pid, id) {
  const b = await C.A.fetch(P.dthumb(pid, id)).catch(() => null); if (!b) return;
  const r = await C.raw.get('drawings', id); if (!r) return;
  r.thumb = b; await C.raw.put('drawings', r); C.H.onRemote?.(pid, 'drawings', [r], []);
}
const pdfWait = new Map();
/** the PDF of a drawing, downloading it if it is not on this phone yet */
async function fetchPdf(id, pid) {
  const have = await C.raw.get('pdfs', id); if (have?.blob) return have.blob;
  if (pdfWait.has(id)) return pdfWait.get(id);
  const p = (async () => {
    const d = await C.raw.get('drawings', id); pid = pid || d?.projectId;
    if (!pid || !C.pids.has(pid)) throw new Error(t("Không tìm thấy dữ liệu bản vẽ"));
    if (!navigator.onLine) throw new Error(t("Bản vẽ chưa được tải về máy này – cần có mạng để tải lần đầu"));
    const b = await C.A.fetch(P.pdf(pid, id));
    await C.raw.put('pdfs', { id, blob: b.type === 'application/pdf' ? b : new Blob([b], { type: 'application/pdf' }) });
    return b;
  })().finally(() => pdfWait.delete(id));
  pdfWait.set(id, p); return p;
}
async function dlPhoto(pid, id, rev, full) {
  const cur = await C.raw.get('photos', id);
  const th = full && cur?._th === rev && cur.thumb ? null : await C.A.fetch(P.pthumb(pid, id, rev)).catch(() => null); // v2.9: không tải lại ảnh nhỏ đã có
  const big = full ? await C.A.fetch(P.photo(pid, id, rev)).catch(() => null) : null;
  if (!th && !big) return false;
  const r = await C.raw.get('photos', id); if (!r || r.rev !== rev) return false;
  if (th) { r.thumb = th; r._th = rev; }
  if (big) { r.blob = big; r._have = rev; }
  await C.raw.put('photos', r); C.H.onRemote?.(pid, 'photos', [r], []);
  return !!big;
}
async function dlOrig(pid, id) {
  const b = await C.A.fetch(P.orig(pid, id)).catch(() => null); if (!b) return;
  const r = await C.raw.get('photos', id); if (!r || !r._origPath) return;
  r.orig = b; await C.raw.put('photos', r);
}
/** make sure the full photos are on this phone (before a report / ZIP). Returns how many are still missing. */
async function ensurePhotos(pid, ids) {
  if (!C.pids.has(pid)) return 0;
  let miss = 0;
  const jobs = [];
  for (const id of ids) {
    const r = await C.raw.get('photos', id);
    if (!r || (r.blob && (r._have === r.rev || r._have == null))) continue;
    if (!navigator.onLine || !C.user) { miss++; continue; }
    jobs.push(async () => { if (!(await dlPhoto(pid, id, r.rev, true))) miss++; });
  }
  if (jobs.length) await fg(() => pool(jobs, 4));
  return miss;
}

/* ---------- projects: share, members, delete ---------- */
async function shareProject(pid, onStep) {
  const me = C.user; if (!me) throw new Error(t("Hãy đăng nhập Google trước"));
  if (!navigator.onLine) throw new Error(t("Cần có mạng để chia sẻ dự án"));
  const p = await C.raw.get('projects', pid);
  const dws = await C.raw.byIdx('drawings', 'projectId', pid), mks = await C.raw.byIdx('markers', 'projectId', pid), phs = await C.raw.byIdx('photos', 'projectId', pid);
  const cnt = {}; mks.forEach(m => { cnt[m.cat] = Math.max(cnt[m.cat] || 0, m.n || 0); });
  const now = Date.now();
  try {
    await C.A.createProject(pid, { ...pick(p, SHARED_P), seq: p.seq || 1, ownerEmail: me.email, roles: { [me.email]: 'manager' }, members: [me.email],
      cnt, reported: false, snapAt: 0, created: p.created || now, updated: now });
  } catch (e) { // v2.16 (B1): chỉ email trong danh sách được phép mới tạo được dự án nhóm
    if (isPerm(e)) throw Object.assign(new Error(t("Tài khoản {0} chưa được phép tạo dự án nhóm. Nhờ người quản trị app thêm email này vào danh sách được tạo dự án (Firebase → Firestore → config/creators).", [me.email])), { code: e.code });
    throw e;
  }
  for (const m of mks) if (!m.by) { m.by = me.email; m.byName = me.name; await C.raw.put('markers', m); }
  for (const ph of phs) if (!ph.rev) { ph.rev = '1'; ph._have = '1'; await C.raw.put('photos', ph); }
  Object.assign(p, { cloud: true, acct: me.email, role: 'manager', ownerEmail: me.email, roles: { [me.email]: 'manager' }, cnt, _sh: hash(pick(p, SHARED_P)) });
  await C.raw.put('projects', p);
  C.pids.add(pid); C.roles.set(pid, 'manager');
  let ts = Date.now();
  for (const [store, list] of [['drawings', dws], ['photos', phs], ['markers', mks]])
    for (const r of list) await C.raw.put('outbox', { k: store + '/' + r.id, store, id: r.id, pid, del: false, ts: ts++ });
  startWatch(pid);
  schedule(100);
  onStep?.();
  return p;
}
async function members(pid) { const d = await C.A.get(pid); return d ? { roles: d.roles || {}, ownerEmail: d.ownerEmail } : null; }
async function setMember(pid, email, role) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(t("Email không hợp lệ"));
  const res = await C.A.updateProject(pid, srv => {
    if (email === srv.ownerEmail) throw new Error(t("Không đổi được quyền của người tạo dự án"));
    const roles = { ...(srv.roles || {}) };
    if (role) roles[email] = role; else delete roles[email];
    return { roles, members: Object.keys(roles) };
  });
  await onProjectDocs([{ id: pid, data: res.data }]);
  return res.data.roles;
}
async function deleteProject(pid) {
  const d = await C.A.get(pid);
  if (d && d.ownerEmail !== C.user?.email) throw new Error(t("Chỉ người tạo dự án mới xóa được dự án nhóm"));
  if (d) await C.A.updateProject(pid, () => ({ deleted: true, updated: Date.now() }));
  await removeLocal(pid);
}
function numberedMax(pid) { return C.raw.get('projects', pid).then(p => p?.cnt || {}); }

/* ---------- versions (snapshots) ---------- */
const canWrite = pid => ['manager', 'editor', 'contrib'].includes(C.roles.get(pid));
async function gz(str) {
  if (!window.CompressionStream) return { blob: new Blob([str], { type: 'application/json' }), gz: false };
  const s = new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'));
  return { blob: new Blob([await new Response(s).arrayBuffer()], { type: 'application/gzip' }), gz: true };
}
async function ungz(blob, isGz) {
  if (!isGz) return blob.text();
  return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
}
/** Copy the project as it is on the server now into a version file. */
async function makeSnapshot(pid, reason, claimed) {
  if (!C.user || !canWrite(pid)) throw new Error(t("Không có quyền lưu phiên bản"));
  if (!navigator.onLine) throw new Error(t("Cần có mạng để lưu phiên bản"));
  const [proj, dws, mks, phs] = await Promise.all([C.A.get(pid), C.A.list(pid, 'drawings'), C.A.list(pid, 'markers'), C.A.list(pid, 'photos')]);
  if (!proj) throw new Error(t("Không tìm thấy dự án trên máy chủ"));
  const alive = l => l.filter(x => !x.data.deleted).map(x => ({ id: x.id, data: strip(x.data) }));
  const asOf = Math.max(0, ...[...dws, ...mks, ...phs].map(x => x.data.updated || 0));
  const body = { v: 1, at: Date.now(), project: { ...pick(proj, SHARED_P), seq: proj.seq || 1, cnt: proj.cnt || {} },
    drawings: alive(dws), markers: alive(mks), photos: alive(phs) };
  const id = isoDay(Date.now()).replace(/-/g, '') + '-' + rid();
  const { blob, gz: isGz } = await gz(JSON.stringify(body));
  await C.A.put(P.snap(pid, id), blob);
  const meta = { at: Date.now(), asOf, by: C.user.email, byName: C.user.name, reason, gz: isGz, size: blob.size,
    n: { d: body.drawings.length, m: body.markers.length, p: body.photos.length } };
  await C.A.set(pid, 'snapshots', id, meta);
  if (!claimed) await C.A.updateProject(pid, () => ({ snapAt: Date.now() })).catch(() => {});
  await patchLocal('projects', pid, { snapAt: Date.now() });
  return { id, ...meta };
}
/** First time anyone opens the project on a new day (and something changed since the last version): keep a version. */
async function autoSnap(pid, first) {
  if (!C.user || !navigator.onLine || !canWrite(pid)) return;
  const p = await C.raw.get('projects', pid); if (!p) return;
  const today = isoDay(Date.now());
  if (p.snapAt && isoDay(p.snapAt) === today) return;
  let last = 0; for (const c of COLLS) last = Math.max(last, (await C.raw.get('sync', pid + ':' + c))?.since || 0);
  if (!first && (!last || last <= (p.snapAt || 0))) return;
  const res = await C.A.updateProject(pid, srv => (srv.snapAt && isoDay(srv.snapAt) === today) ? null : { snapAt: Date.now() });
  if (!res.changed) { await patchLocal('projects', pid, { snapAt: res.data.snapAt }); return; }
  await makeSnapshot(pid, 'auto', true);
  if (C.roles.get(pid) === 'manager') pruneSnapshots(pid).catch(e => console.warn('prune', e));
}
async function listSnapshots(pid) {
  const l = await C.A.list(pid, 'snapshots');
  return l.map(x => ({ id: x.id, ...x.data })).sort((a, b) => b.at - a.at);
}
async function pruneSnapshots(pid) {
  const l = await listSnapshots(pid), limit = Date.now() - KEEP_DAYS * DAY;
  for (const s of l.slice(1)) if (s.at < limit) { await C.A.remove(P.snap(pid, s.id)); await C.A.del(pid, 'snapshots', s.id); }
}
/** Put the whole project back to a version. A version of the current state is kept first, so this can be undone. */
async function restoreSnapshot(pid, snapId, onStep) {
  if (C.roles.get(pid) !== 'manager') throw new Error(t("Chỉ người quản lý được khôi phục phiên bản"));
  if (!navigator.onLine) throw new Error(t("Cần có mạng để khôi phục phiên bản"));
  if (!(await Cloud.settle(pid))) throw new Error(t("Còn thay đổi chưa gửi được lên máy chủ – hãy thử lại khi mạng ổn định"));
  const meta = await C.A.get(pid, 'snapshots', snapId); if (!meta) throw new Error(t("Không tìm thấy phiên bản"));
  onStep?.(t("Đang đọc phiên bản…"));
  const body = JSON.parse(await ungz(await C.A.fetch(P.snap(pid, snapId)), meta.gz));
  onStep?.(t("Đang lưu lại bản hiện tại…"));
  const before = await makeSnapshot(pid, 'before-restore');
  onStep?.(t("Đang khôi phục…"));
  const now = Date.now(), me = C.user.email, ops = [];
  for (const coll of COLLS) {
    const cur = new Map((await C.A.list(pid, coll)).map(x => [x.id, x.data]));
    const want = new Map(body[coll].map(x => [x.id, x.data]));
    for (const [id, d] of cur) if (!d.deleted && !want.has(id)) ops.push({ coll, id, data: { ...strip(d), deleted: true, deletedBy: me, updated: now } });
    for (const [id, d] of want) {
      const c = cur.get(id);
      if (c && !c.deleted && stable(strip(c)) === stable(d)) continue;
      ops.push({ coll, id, data: { ...d, updated: now, eby: me } });
    }
  }
  await C.A.batch(pid, ops);
  const maxN = {}; body.markers.forEach(x => { maxN[x.data.cat] = Math.max(maxN[x.data.cat] || 0, x.data.n || 0); });
  await C.A.updateProject(pid, srv => {
    const cnt = { ...(srv.cnt || {}) }; for (const c in maxN) cnt[c] = Math.max(cnt[c] || 0, maxN[c]);
    return { ...pick(body.project, SHARED_P), cnt, updated: now };
  });
  return { changed: ops.length, before };
}

/* =================================================================== */
/* Firebase adapter – the only part that talks to Google. Loaded only when firebase-config.js is filled in. */
async function firebaseAdapter(cfg) {
  const F = await import('./firebase.js');
  const app = F.initializeApp(cfg);
  const auth = F.initializeAuth(app, { persistence: [F.indexedDBLocalPersistence, F.browserLocalPersistence], popupRedirectResolver: F.browserPopupRedirectResolver });
  const db = F.initializeFirestore(app, { localCache: F.memoryLocalCache(), ignoreUndefinedProperties: true });
  const st = F.getStorage(app); st.maxUploadRetryTime = 60e3; st.maxOperationRetryTime = 60e3;
  if (cfg.emulator) {
    F.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    F.connectFirestoreEmulator(db, '127.0.0.1', 8080); F.connectStorageEmulator(st, '127.0.0.1', 9199);
  }
  const E = e => { const raw = String(e?.code || ''), c = raw.replace(/^(firestore|storage|auth)\//, ''); const x = new Error(friendly(raw) || e?.message || c); x.code = c === 'retry-limit-exceeded' ? 'unavailable' : c; x.raw = e?.message; if (x.raw && x.raw !== x.message) console.warn(raw, x.raw); return x; };
  const wrap = f => async (...a) => { try { return await f(...a); } catch (e) { throw e?.code ? E(e) : e; } };
  const ms = v => v?.toMillis ? v.toMillis() : typeof v === 'number' ? v : 0;
  const out = s => { const d = s.data(); if (d) d.sv = ms(d.sv); return d; };
  const pref = pid => F.doc(db, 'projects', pid);
  const dref = (pid, c, id) => F.doc(db, 'projects', pid, c, id);
  /** v2.16: bản vá theo trường → giá trị Firestore (xóa trường, thêm/bớt phần tử mảng) */
  const conv = p => { const o = {}; for (const k in p) { const v = p[k]; o[k] = v === DEL ? F.deleteField() : v && v.__au ? F.arrayUnion(...v.__au) : v && v.__ar ? F.arrayRemove(...v.__ar) : v; } return o; };
  try { await F.getRedirectResult(auth); } catch (e) { console.warn('redirect', e); }
  return {
    onAuth: cb => F.onAuthStateChanged(auth, u => cb(u && u.email ? { uid: u.uid, email: u.email.toLowerCase(), name: u.displayName || u.email.split('@')[0] } : null)),
    signIn: wrap(async () => {
      const pr = new F.GoogleAuthProvider(); pr.setCustomParameters({ prompt: 'select_account' });
      if (cfg.emulator && window.__pmTestUser) { const u = window.__pmTestUser; await F.signInWithCredential(auth, F.GoogleAuthProvider.credential(JSON.stringify({ sub: u.email, email: u.email, email_verified: true, name: u.name }))); return; }
      try { await F.signInWithPopup(auth, pr); }
      catch (e) {
        // v2.6.1: không chuyển sang signInWithRedirect nữa – app chạy ở GitHub Pages, khác tên miền với trang đăng nhập
        // (firebaseapp.com) nên trình duyệt chặn bộ nhớ chéo → trang trắng / "missing initial state". Báo người dùng mở bằng Chrome/Safari.
        if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/web-storage-unsupported', 'auth/internal-error'].includes(e.code)) {
          console.warn('popup', e.code, e.message);
          const x = new Error(t("Trình duyệt này không mở được cửa sổ đăng nhập Google.")); x.code = 'need-browser'; throw x;
        }
        throw e;
      }
    }),
    signOut: wrap(() => F.signOut(auth)),
    /** v2.17: xin mã đăng nhập mới / đăng nhập lại đúng tài khoản đang dùng (chọn nhầm tài khoản khác → báo lỗi, không đổi gì) */
    //   token(): mã đăng nhập còn hạn; hết hạn thì gia hạn. Gia hạn bị từ chối (hết phiên, khóa API cấu hình sai…) = 'unauthenticated': lỗi tạm, không đụng dữ liệu trên máy
    token: async () => {
      try { await auth.currentUser?.getIdToken(); }
      catch (e) { const x = E(e); if (!isNet(x)) x.code = 'unauthenticated'; throw x; }
    },
    refresh: wrap(async () => { await auth.currentUser?.getIdToken(true); }),
    reLogin: wrap(async () => { const pr = new F.GoogleAuthProvider(); pr.setCustomParameters({ login_hint: auth.currentUser?.email || '' }); await F.reauthenticateWithPopup(auth.currentUser, pr); }),
    watchProjects: (email, cb, onErr) => F.onSnapshot(F.query(F.collection(db, 'projects'), F.where('members', 'array-contains', email)),
      s => { const ch = s.docChanges().filter(c => !c.doc.metadata.hasPendingWrites).map(c => ({ id: c.doc.id, data: c.type === 'removed' ? null : out(c.doc) })); if (ch.length) cb(ch); }, e => onErr(E(e))),
    watch: (pid, coll, since, cb, onErr) => {
      let srv = false; // metadata changes are needed to learn when the server has answered (fromCache → false)
      return F.onSnapshot(F.query(F.collection(db, 'projects', pid, coll), F.where('sv', '>', F.Timestamp.fromMillis(since))), { includeMetadataChanges: true }, s => {
        const docs = s.docChanges().filter(c => c.type !== 'removed' && !c.doc.metadata.hasPendingWrites).map(c => ({ id: c.doc.id, data: out(c.doc) }));
        const now = !s.metadata.fromCache, first = now && !srv; srv = srv || now;
        if (docs.length || first) cb(docs, first || now);
      }, e => onErr(E(e)));
    },
    get: wrap(async (pid, coll, id) => { const s = await F.getDocFromServer(coll ? dref(pid, coll, id) : pref(pid)); return s.exists() ? out(s) : null; }),
    list: wrap(async (pid, coll) => (await F.getDocs(F.collection(db, 'projects', pid, coll))).docs.map(d => ({ id: d.id, data: out(d) }))),
    set: wrap((pid, coll, id, data) => F.setDoc(dref(pid, coll, id), { ...data, sv: F.serverTimestamp() })),
    /** v2.16: cập nhật theo trường; tài liệu chưa có trên máy chủ → ghi cả bản (full) */
    update: wrap(async (pid, coll, id, patch, full) => {
      try { await F.updateDoc(dref(pid, coll, id), { ...conv(patch), sv: F.serverTimestamp() }); }
      catch (e) { if (String(e?.code || '').replace(/^firestore\//, '') === 'not-found' && full) await F.setDoc(dref(pid, coll, id), { ...full, sv: F.serverTimestamp() }); else throw e; }
    }),
    del: wrap((pid, coll, id) => F.deleteDoc(dref(pid, coll, id))),
    createProject: wrap((pid, data) => F.setDoc(pref(pid), { ...data, sv: F.serverTimestamp() })),
    updateProject: wrap((pid, fn) => F.runTransaction(db, async tx => {
      const s = await tx.get(pref(pid)); if (!s.exists()) throw Object.assign(new Error('not found'), { code: 'not-found' });
      const cur = s.data(), patch = fn(cur);
      if (patch) tx.update(pref(pid), { ...patch, sv: F.serverTimestamp() });
      return { data: { ...cur, ...(patch || {}) }, changed: !!patch };
    })),
    /** v2.16 (L4): cấp số báo cáo trên máy chủ – trả về số được dùng, máy chủ tăng lên số kế tiếp */
    takeSeq: wrap((pid, local) => F.runTransaction(db, async tx => {
      const s = await tx.get(pref(pid)); const n = Math.max(s.data()?.seq || 1, local || 1);
      tx.update(pref(pid), { seq: n + 1, updated: Date.now(), sv: F.serverTimestamp() });
      return n;
    })),
    numberMarker: wrap((pid, mid, data) => F.runTransaction(db, async tx => {
      const s = await tx.get(pref(pid)); const cnt = { ...(s.data()?.cnt || {}) };
      // v2.16 (L3): lần gửi trước đã ghi xong nhưng mất phản hồi → điểm đã có số trên máy chủ: dùng lại, không cấp số mới
      const ex = await tx.get(dref(pid, 'markers', mid)), ed = ex.exists() ? ex.data() : null;
      if (ed && !ed.deleted && Number.isInteger(ed.n) && ed.cat === data.cat) return ed.n;
      const n = (cnt[data.cat] || 0) + 1; cnt[data.cat] = n;
      tx.update(pref(pid), { cnt });
      tx.set(dref(pid, 'markers', mid), { ...data, n, sv: F.serverTimestamp() });
      return n;
    })),
    /** v2.9: cấp số cho nhiều điểm mới trong MỘT giao dịch (trước đây mỗi điểm một giao dịch) → { id: n } */
    numberMarkers: wrap((pid, list) => F.runTransaction(db, async tx => {
      const s = await tx.get(pref(pid)); const cnt = { ...(s.data()?.cnt || {}) }, out = {};
      const exs = await Promise.all(list.map(({ id }) => tx.get(dref(pid, 'markers', id)))); // v2.16 (L3): điểm đã có số thì giữ số cũ
      const todo = [];
      list.forEach(({ id, data }, i) => { const ed = exs[i].exists() ? exs[i].data() : null; if (ed && !ed.deleted && Number.isInteger(ed.n) && ed.cat === data.cat) out[id] = ed.n; else todo.push({ id, data }); });
      for (const { id, data } of todo) { const n = (cnt[data.cat] || 0) + 1; cnt[data.cat] = n; out[id] = n; }
      if (todo.length) tx.update(pref(pid), { cnt });
      for (const { id, data } of todo) tx.set(dref(pid, 'markers', id), { ...data, n: out[id], sv: F.serverTimestamp() });
      return out;
    })),
    batch: wrap(async (pid, ops) => {
      for (let i = 0; i < ops.length; i += 400) {
        const b = F.writeBatch(db);
        ops.slice(i, i + 400).forEach(o => o.upd ? b.update(dref(pid, o.coll, o.id), { ...conv(o.upd), sv: F.serverTimestamp() }) : b.set(dref(pid, o.coll, o.id), { ...o.data, sv: F.serverTimestamp() }));
        await b.commit();
      }
    }),
    // v2.16: kiểu file theo đuôi (luật Storage kiểm kiểu file) + ghi người tải lên (customMetadata.by) để chỉ người đó được ghi lại đúng file của mình
    // v2.17: gửi theo từng phần (uploadBytesResumable) – rớt mạng ngắn thì gửi tiếp phần còn lại; đứng yên quá STALL → HỦY hẳn rồi mới báo lỗi mạng
    //   (trước đây lần gửi cũ vẫn chạy ngầm, chiếm đường truyền của lần gửi lại)
    put: wrap((path, blob) => new Promise((res, rej) => {
      const task = F.uploadBytesResumable(F.ref(st, path), blob, { contentType: /\.pdf$/.test(path) ? 'application/pdf' : /\.jpg$/.test(path) ? 'image/jpeg' : (blob.type || 'application/octet-stream'),
        customMetadata: { by: auth.currentUser?.email?.toLowerCase() || '' } });
      const u = { last: Date.now(), at: 0 }, t0 = Date.now(); C.ups.add(u);
      const end = () => { clearInterval(iv); C.ups.delete(u); };
      const iv = setInterval(() => {
        if (Date.now() - u.last < STALL) return;
        end(); try { task.cancel(); } catch {}
        C.bw = 0; rej(Object.assign(new Error('upload stalled'), { code: 'unavailable' }));
      }, 3e3);
      task.on('state_changed', s => {
        const n = s.bytesTransferred || 0; if (n <= u.at) return;
        C.sent += n - u.at; u.at = n; u.last = Date.now(); C.netFail = false; statusSoon();
      }, e => { end(); if (isNet(E(e))) C.bw = 0; rej(e); }, () => {
        // tốc độ cả đường truyền ≈ tốc độ file này × số file đang gửi cùng lúc
        if (blob.size > 50e3) C.bw = blob.size / Math.max(1, Date.now() - t0) * 1000 * C.ups.size;
        end(); res();
      });
    })),
    fetch: wrap(path => F.getBlob(F.ref(st, path))),
    remove: wrap(async path => { try { await F.deleteObject(F.ref(st, path)); } catch (e) { if (e.code !== 'storage/object-not-found') throw e; } }),
  };
}
