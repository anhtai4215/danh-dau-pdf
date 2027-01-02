/* Đánh dấu PDF v2 – ghi nhận hiện trường trên bản vẽ PDF (Dự án → Bản vẽ → Điểm ghi nhận).
   Dữ liệu lưu cục bộ trên điện thoại (IndexedDB). Dự án cá nhân không gửi dữ liệu đi đâu; dự án nhóm (v2.6)
   được đồng bộ qua Firebase của chủ app – xem sync.js. */
import * as pdfjsLib from './pdf.min.js';
import { t, tl, getLang, setLang, saveLang, LANGS, translateDOM } from './i18n.js';
import { Cloud, ROLES, ROLE_HINT } from './sync.js';
translateDOM(); document.title = t("Đánh dấu PDF");
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.js', import.meta.url).href;

const APP_VERSION = '2.20.0';
const $ = (s, r = document) => r.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad2 = n => String(n).padStart(2, '0');
const fmtDate = t => { const d = new Date(t); return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const fmtSize = b => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1e3) + ' KB';
const safeName = s => (s || 'file').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80) || 'file';
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const fmtISO = s => s ? s.split('-').reverse().join('/') : '';

/* ======================= CATEGORIES / STATUS / SYMBOLS ======================= */
const CATS = {
  VM: { name: 'Vướng mắc', shape: 'circle', glyph: '?', cloud: true, title: 'BÁO CÁO VƯỚNG MẮC HIỆN TRƯỜNG',
        fields: [['proposal', 'Đề xuất xử lý'], ['reply', 'Phản hồi của các bên']] },
  PS: { name: 'Phát sinh', shape: 'diamond', glyph: '+', title: 'BÁO CÁO GHI NHẬN PHÁT SINH',
        fields: [['basis', 'Căn cứ / lý do phát sinh']] },
  TD: { code: 'TĐ', name: 'Thay đổi thiết kế', shape: 'triangle', glyph: 'Δ', cloud: true, title: 'BÁO CÁO THAY ĐỔI THIẾT KẾ',
        fields: [['basis', 'Căn cứ (văn bản, chỉ thị, bản vẽ sửa đổi)']] },
  KK: { name: 'Lỗi / khiếm khuyết', shape: 'square', glyph: '×', title: 'BÁO CÁO LỖI / KHIẾM KHUYẾT',
        fields: [['fix', 'Yêu cầu khắc phục']] },
  AT: { name: 'An toàn', shape: 'octagon', glyph: '!', title: 'BÁO CÁO AN TOÀN LAO ĐỘNG',
        fields: [['fix', 'Biện pháp khắc phục']] },
  NT: { name: 'Nghiệm thu', shape: 'dcircle', glyph: '✓', title: 'BÁO CÁO KIỂM TRA / NGHIỆM THU', fields: [] },
  HT: { name: 'Hiện trạng', shape: 'hexagon', glyph: 'H', title: 'BIÊN BẢN GHI NHẬN HIỆN TRẠNG', fields: [] },
  GC: { name: 'Ghi chú', shape: 'rsquare', glyph: 'i', title: 'BÁO CÁO GHI NHẬN HIỆN TRƯỜNG', fields: [] },
};
const CAT_KEYS = Object.keys(CATS);
const catCode = c => CATS[c]?.code || c;
const markCode = m => `${catCode(m.cat)}-${m.n == null ? '?' : pad2(m.n)}`;
const nLabel = m => m.n == null ? '?' : String(m.n);
const ST = {
  todo: { label: 'Cần xử lý', color: '#e5484d' }, doing: { label: 'Đang xử lý', color: '#f59e0b' }, done: { label: 'Đã xong', color: '#16a34a', closed: true },
  vm_new: { label: 'Mới ghi nhận', color: '#e5484d' }, vm_sent: { label: 'Đã gửi', color: '#f59e0b' },
  vm_ans: { label: 'Đã phản hồi', color: '#2563eb' }, vm_closed: { label: 'Đã đóng', color: '#16a34a', closed: true },
  ps_new: { label: 'Ghi nhận', color: '#e5484d' }, ps_sub: { label: 'Đã trình', color: '#f59e0b' },
  ps_ok: { label: 'Đã duyệt', color: '#16a34a', closed: true }, ps_rej: { label: 'Từ chối', color: '#64748b', closed: true },
};
const FLOW = { VM: ['vm_new', 'vm_sent', 'vm_ans', 'vm_closed'], PS: ['ps_new', 'ps_sub', 'ps_ok', 'ps_rej'], _: ['todo', 'doing', 'done'] };
const flowOf = c => FLOW[c] || FLOW._;
const stOf = m => ST[m.status] || ST[flowOf(m.cat)[0]];
const isClosed = m => !!stOf(m).closed;
const isOverdue = m => !!m.due && !isClosed(m) && m.due < todayISO();
/* ---------- v2.11: xuất báo cáo PDF → chuyển trạng thái + ghi báo cáo lên điểm ----------
   - Điểm đang ở bước đầu: VM → Đã gửi, PS → Đã trình, các loại khác → Đang xử lý. Hiện trạng (HT) không đổi (trạng thái tự tính theo công tác).
     Điểm đã ở bước sau / đã đóng: giữ nguyên, không kéo lùi.
   - Mỗi điểm có m.reps = [{ id, no, t, d, at, by, bn }] (id báo cáo, số, tiêu đề, ngày lập, lúc xuất, email + tên người xuất) – đồng bộ cho cả nhóm.
     Báo cáo hết thì để m.reps = [] (không xóa trường) để máy khác ghi đè được.
   - Dự án nhóm: chỉ Quản lý / Biên tập; Đóng góp, Chỉ xem xuất là báo cáo nội bộ (không đổi gì trên điểm). Rules Firestore giữ nguyên.
   - Xóa báo cáo → gỡ khỏi các điểm, KHÔNG trả trạng thái. */
const RP_NEXT = { VM: 'vm_sent', PS: 'ps_sub', _: 'doing' };
/** trạng thái sẽ chuyển sang khi xuất báo cáo (null = giữ nguyên) */
function rpNextSt(m) {
  if (m.cat === 'HT') return null;
  const fl = flowOf(m.cat), cur = fl.includes(m.status) ? m.status : fl[0];
  return cur === fl[0] ? (RP_NEXT[m.cat] || RP_NEXT._) : null;
}
/** người dùng có được đổi trạng thái / ghi báo cáo lên điểm của dự án này không (dự án cá nhân: luôn được) */
const rpCanMark = pid => Cloud.canManageDwg(pid);
const repsOf = m => Array.isArray(m?.reps) ? m.reps : [];
const rpRefLabel = r => [r.no ? t("Số {0}", [r.no]) : (r.t || t("Báo cáo")), r.d ? fmtISO(r.d) : ''].filter(Boolean).join(' · ');
/* ---------- v2.8: hạng mục thi công – chỉ cho loại Hiện trạng ----------
   Dự án có danh sách "công tác" (project.works = [{ id, name, steps: [{ id, name }], off }]) – chỉ Quản lý sửa.
   Điểm Hiện trạng chọn một công tác (m.work) và tick lần lượt từng bước: m.steps = { stepId: { d: 'YYYY-MM-DD', by: email, name } }.
   Trạng thái tự tính: chưa bước nào = Cần xử lý, có bước = Đang xử lý, đủ bước = Đã xong. */
const WORK_CAT = 'HT';
const worksOf = p => Array.isArray(p?.works) ? p.works : [];
const activeWorks = p => worksOf(p).filter(w => !w.off && w.steps?.length);
const workOf = m => m?.cat === WORK_CAT && m.work ? worksOf(S.project).find(w => w.id === m.work) || null : null;
/* v2.20: BƯỚC "NẾU CÓ" – step.opt = true: có làm thì tick, không làm thì bỏ qua. Vẫn giữ vị trí trong trình tự nhưng không tính vào tiến độ x/y,
   không chặn bước sau, không tự tick khi tick bước sau; tick được cả khi các bước sau đã xong. Công tác phải có ít nhất 1 bước bắt buộc
   (dữ liệu lỗi: mọi bước đều "nếu có" → coi như tất cả bắt buộc). */
const reqSteps = w => { const a = w?.steps || [], q = a.filter(s => !s.opt); return q.length ? q : a; };
const isOptStep = (w, s) => !!s?.opt && !reqSteps(w).includes(s);
/** bước sid của công tác wid là bước "nếu có" */
const optStepId = (wid, sid) => { const w = worksOf(S.project).find(x => x.id === wid), s = w?.steps.find(x => x.id === sid); return !!s && isOptStep(w, s); };
/** "5 bước" hoặc "5 bước + 1 nếu có" */
const stepsTxt = w => { const q = reqSteps(w).length, o = (w.steps || []).length - q; return t("{0} bước", [q]) + (o ? ' + ' + t("{0} nếu có", [o]) : ''); };
function workProg(m) {
  const w = workOf(m); if (!w) return null;
  const st = m.steps || {}, steps = w.steps || [], req = reqSteps(w);
  const done = req.filter(s => st[s.id]).length;
  return { w, done, total: req.length, next: req.find(s => !st[s.id]) || null, last: [...steps].reverse().find(s => st[s.id]) || null,
    shown: steps.filter(s => st[s.id] || !isOptStep(w, s)) };
}
const progTxt = m => { const p = workProg(m); return p ? `${p.done}/${p.total}` : ''; };
/** cập nhật m.status theo số bước đã xong; trả về true nếu trạng thái đổi */
function stepStatus(m) {
  const p = workProg(m); if (!p) return false;
  const fl = flowOf(m.cat), old = m.status;
  m.status = p.total && p.done >= p.total ? fl[fl.length - 1] : p.last ? fl[1] : fl[0];
  return old !== m.status;
}
const lastWorkKey = () => 'pm.lastWork.' + (S.project?.id || '');
/* ---------- v2.13: đội thi công theo màu – chỉ cho loại Hiện trạng ----------
   project.teams = [{ id, name, color, off }] – chỉ Quản lý dự án sửa (đồng bộ như works).
   m.team = id đội phụ trách điểm ('' = chưa giao; không xóa trường để máy khác ghi đè được).
   m.steps[sid].team = đội làm bước đó, ghi lúc tick (mặc định = đội phụ trách). Bước cũ chưa ghi đội → coi là đội phụ trách.
   Điểm có bước do đội khác (≠ đội phụ trách) làm → chấm cam, dòng nhắc vàng, bộ lọc "Có đội khác làm". */
const TEAM_COLORS = ['#2563eb', '#9333ea', '#ea580c', '#0d9488', '#db2777', '#854d0e', '#0891b2', '#65a30d', '#475569', '#be123c'];
const OTHER_COL = '#f97316', NOTEAM_COL = '#94a3b8';
const teamsOf = p => Array.isArray(p?.teams) ? p.teams : [];
/* v2.15: NHÓM BẢN VẼ – project.groups = [{id, name}] (thứ tự = thứ tự hiển thị; dự án nhóm chỉ Quản lý sửa), bản vẽ d.grp.
   d.grp trống / không có / trỏ tới nhóm đã xóa = "Chưa phân nhóm" → xóa nhóm không phải sửa bản vẽ nào. */
const groupsOf = p => Array.isArray(p?.groups) ? p.groups : [];
const grpOf = d => (d?.grp && groupsOf(S.project).some(g => g.id === d.grp)) ? d.grp : '';
const grpName = id => id ? groupsOf(S.project).find(g => g.id === id)?.name || '' : '';
const dwgGrpName = did => grpName(grpOf(S.drawings.find(d => d.id === did)));
/* v2.19: THỨ TỰ BẢN VẼ – project.dsort = { by, ids } (dự án nhóm chỉ Quản lý sửa, cả nhóm thấy như nhau).
   by: 'old' thêm trước ở trên (mặc định, như các bản cũ) | 'new' mới thêm ở trên | 'name' theo tên (số trong tên xếp theo giá trị: Tầng 2 trước Tầng 10) | 'man' tự sắp xếp theo ids.
   ids được giữ lại khi đổi sang kiểu khác. Bản vẽ chưa có trong ids (mới thêm) nằm cuối. Dự án có nhóm: xếp trong từng nhóm. */
const DSORTS = ['name', 'old', 'new', 'man'];
const dsortBy = p => DSORTS.includes(p?.dsort?.by) ? p.dsort.by : 'old';
const dsortIds = p => Array.isArray(p?.dsort?.ids) ? p.dsort.ids : [];
const nameColl = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
const cmpDwgName = (a, b) => nameColl.compare(a.name.normalize('NFC'), b.name.normalize('NFC'));
/** hàm so sánh hai bản vẽ theo kiểu xếp */
function dwgCmp(by, ids = []) {
  const old = (a, b) => a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (by === 'new') return (a, b) => old(b, a);
  if (by === 'name') return (a, b) => cmpDwgName(a, b) || old(a, b);
  if (by === 'man') { const at = new Map(ids.map((id, i) => [id, i])), pos = d => at.get(d.id) ?? ids.length; return (a, b) => pos(a) - pos(b) || old(a, b); }
  return old;
}
/** S.drawings theo thứ tự nhóm (nhóm 1, nhóm 2…, Chưa phân nhóm), trong nhóm theo kiểu xếp của dự án – Bảng quản lý, báo cáo dùng chung thứ tự này */
function sortDrawings() {
  const gs = groupsOf(S.project).map(g => g.id), gi = d => { const i = gs.indexOf(grpOf(d)); return i < 0 ? gs.length : i; };
  const cmp = dwgCmp(dsortBy(S.project), dsortIds(S.project));
  S.drawings.sort((a, b) => gi(a) - gi(b) || cmp(a, b));
}
const canEditGroups = pid => Cloud.canEditWorks(pid); // dự án cá nhân hoặc Quản lý dự án nhóm
/** nhóm đang thu gọn trên màn hình dự án (nhớ trên máy, theo dự án) */
const dgShutGet = pid => { try { return new Set(JSON.parse(localStorage.getItem('pm.dgShut') || '{}')[pid] || []); } catch { return new Set(); } };
function dgShutSet(pid, set) {
  let o = {}; try { o = JSON.parse(localStorage.getItem('pm.dgShut') || '{}') || {}; } catch {}
  if (set.size) o[pid] = [...set]; else delete o[pid];
  try { localStorage.setItem('pm.dgShut', JSON.stringify(o)); } catch {}
}
const activeTeams = p => teamsOf(p).filter(x => !x.off);
const teamById = id => id ? teamsOf(S.project).find(x => x.id === id) || null : null;
const teamName = id => id ? teamById(id)?.name || '?' : '';
const teamColor = id => teamById(id)?.color || NOTEAM_COL;
const markTeam = m => m?.cat === WORK_CAT && m.team ? m.team : '';
/** đội làm bước sid ('' = chưa rõ); bước chưa tick → '' */
const stepTeam = (m, sid) => { const d = m?.steps?.[sid]; return !d ? '' : (d.team ?? markTeam(m)) || ''; };
/** các bước đã tick do đội khác đội phụ trách làm (chỉ tính khi điểm đã giao đội) */
function otherSteps(m) {
  const p = workProg(m), mt = markTeam(m); if (!p || !mt) return [];
  return p.w.steps.filter(s => { const x = stepTeam(m, s.id); return x && x !== mt; });
}
const hasOther = m => otherSteps(m).length > 0;
/** mọi đội liên quan tới điểm: phụ trách + đội làm từng bước */
function teamsIn(m) {
  const set = new Set(), mt = markTeam(m); if (mt) set.add(mt);
  const p = workProg(m); if (p) p.w.steps.forEach(s => { const x = stepTeam(m, s.id); if (x) set.add(x); });
  return [...set];
}
/* v2.18: tìm bản vẽ theo TÊN – không phân biệt hoa/thường, có dấu/không dấu, dấu gạch và khoảng trắng ("a101" = "A-101");
   gõ nhiều từ thì tên phải có đủ các từ, thứ tự nào cũng được. */
const findKey = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
const findSquash = s => findKey(s).replace(/[^\p{L}\p{N}]+/gu, '');
const findWords = q => String(q || '').split(/\s+/).map(findSquash).filter(Boolean);
/** các từ đang tìm ở màn hình dự án ([] = không tìm) */
const dwgFindWords = () => S.drawings.length > 1 ? findWords($('#dwgFind').value) : [];
const dwgFound = (ws = dwgFindWords()) => ws.length ? S.drawings.filter(d => { const k = findSquash(d.name); return ws.every(w => k.includes(w)); }) : S.drawings;
const lastTeamKey = () => 'pm.lastTeam.' + (S.project?.id || '');
const teamDot = (id, sz = 10) => `<i class="tm-dot" style="width:${sz}px;height:${sz}px;background:${id ? teamColor(id) : '#fff'};${id ? '' : 'border:1.5px dashed #64748b;'}"></i>`;
/** chip tên đội (html) */
const teamPill = (id, cls = '') => `<span class="tm-pill ${cls}">${teamDot(id, 9)}${esc(id ? teamName(id) : t("Chưa giao đội"))}</span>`;
/** chuẩn hóa tên để so khớp "Đội 1" (không phân biệt hoa thường, khoảng trắng thừa) */
const normName = s => String(s || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
function mapStatus(oldSt, newCat) {
  const fl = flowOf(newCat);
  if (fl.includes(oldSt)) return oldSt;
  if (ST[oldSt]?.closed) return fl.find(s => ST[s].closed);
  const oldFl = Object.values(FLOW).find(f => f.includes(oldSt)) || FLOW._;
  const i = Math.max(0, oldFl.indexOf(oldSt));
  const open = fl.filter(s => !ST[s].closed);
  return open[Math.min(i, open.length - 1)];
}
const KINDS = { point: 'Điểm', rect: 'Vùng', cloud: 'Vùng mây', arrow: 'Mũi tên', tick: 'Dấu tick' };
/* ---------- v2.16: CHUẨN HÓA DỮ LIỆU NHẬN VỀ (chặn mã độc XSS + dữ liệu sai làm vỡ màn hình) ----------
   Dữ liệu từ máy chủ (máy khác gửi lên) và từ file sao lưu .pmk KHÔNG được tin: một máy đã bị sửa có thể gửi số trang là đoạn HTML,
   mã điểm chứa dấu ", màu đội chứa mã… Mọi bản ghi đi qua các hàm dưới đây trước khi lưu vào máy / hiện lên màn hình:
   - mã (id) chỉ gồm chữ, số, '_' '-' (tối đa 64 ký tự) – sai thì BỎ bản ghi;
   - số trang, số thứ tự, tọa độ phải là số; loại / kiểu / trạng thái phải nằm trong danh sách; ngày dạng YYYY-MM-DD;
   - chữ (tiêu đề, ghi chú…) giữ nguyên nhưng ép về kiểu chuỗi (vẫn được esc() khi hiện);
   - màu đội phải đúng dạng #rrggbb, sai thì dùng màu xám. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/, HEX_COL = /^#[0-9a-fA-F]{6}$/, ISO_D = /^\d{4}-\d{2}-\d{2}$/;
const okId = v => typeof v === 'string' && SAFE_ID.test(v);
const cStr = (v, max = 20000) => typeof v === 'string' ? (v.length > max ? v.slice(0, max) : v) : typeof v === 'number' && isFinite(v) ? String(v) : '';
const cNum = (v, def = 0) => typeof v === 'number' && isFinite(v) ? v : def;
const cInt = (v, def = null) => Number.isInteger(v) ? v : def;
const cDate = v => typeof v === 'string' && ISO_D.test(v) ? v : '';
const cObj = v => v && typeof v === 'object' && !Array.isArray(v) ? v : null;
const cIdOr = (v, def = '') => okId(v) ? v : def;
/** điểm: sửa tại chỗ; trả về false nếu phải bỏ (mã hỏng) */
function cleanMark(m) {
  if (!cObj(m) || !okId(m.id)) return false;
  m.drawingId = cIdOr(m.drawingId);
  if (!CATS[m.cat]) m.cat = 'GC';
  if (!KINDS[m.kind]) m.kind = 'point';
  if (typeof m.status !== 'string' || !ST[m.status]) m.status = flowOf(m.cat)[0];
  m.page = Math.max(1, cInt(m.page, 1));
  m.n = cInt(m.n, null);
  m.x = cNum(m.x); m.y = cNum(m.y);
  for (const k of ['x2', 'y2']) m[k] = m[k] == null ? null : cNum(m[k], null);
  for (const k of ['title', 'note', 'owner', 'by', 'byName', 'eby']) if (m[k] != null) m[k] = cStr(m[k]);
  m.due = cDate(m.due);
  for (const k of ['created', 'updated']) if (m[k] != null) m[k] = cNum(m[k]);
  m.photoIds = Array.isArray(m.photoIds) ? m.photoIds.filter(okId) : [];
  const ex = cObj(m.extra) || {}; m.extra = {};
  for (const k in ex) if (okId(k)) m.extra[k] = cStr(ex[k]);
  if (m.work != null) m.work = cIdOr(m.work);
  if (m.team != null) m.team = cIdOr(m.team);
  if (m.steps != null) {
    const st = cObj(m.steps) || {}; m.steps = {};
    for (const k in st) {
      const d = cObj(st[k]); if (!okId(k) || !d) continue;
      const o = { d: cDate(d.d), by: cStr(d.by, 320), name: cStr(d.name, 200) };
      if (d.team != null) o.team = cIdOr(d.team);
      if (d.at != null) o.at = cNum(d.at);
      m.steps[k] = o;
    }
  }
  if (m.reps != null) m.reps = (Array.isArray(m.reps) ? m.reps : []).filter(r => cObj(r) && okId(r.id)).map(r => ({
    id: r.id, no: typeof r.no === 'number' && isFinite(r.no) ? r.no : cStr(r.no, 100), t: cStr(r.t, 500), d: cDate(r.d), at: cNum(r.at), by: cStr(r.by, 320), bn: cStr(r.bn, 200) }));
  return true;
}
/** bản vẽ */
function cleanDwg(d) {
  if (!cObj(d) || !okId(d.id)) return false;
  d.name = cStr(d.name, 500); d.pages = Math.max(1, cInt(d.pages, 1)); d.grp = cIdOr(d.grp); d.by = cStr(d.by, 320);
  for (const k of ['created', 'updated']) d[k] = cNum(d[k]);
  if (d.lastPage != null) d.lastPage = Math.max(1, cInt(d.lastPage, 1));
  return true;
}
/** ảnh */
function cleanPhoto(p) {
  if (!cObj(p) || !okId(p.id)) return false;
  p.markerId = cIdOr(p.markerId); p.w = cNum(p.w); p.h = cNum(p.h); p.name = cStr(p.name, 500); p.cap = cStr(p.cap, 2000); p.by = cStr(p.by, 320);
  p.created = cNum(p.created);
  if (p.rev != null) p.rev = /^[0-9a-z]{1,20}$/.test(String(p.rev)) ? String(p.rev) : '1';
  return true;
}
/** dự án: danh sách công tác, đội, nhóm bản vẽ (chỉ Quản lý sửa nhưng vẫn kiểm – dự án có thể có nhiều Quản lý) */
function cleanProject(p) {
  if (!cObj(p)) return p;
  for (const k of ['name', 'code', 'loc', 'owner', 'to', 'company', 'author', 'signers', 'prefix']) if (p[k] != null) p[k] = cStr(p[k], 2000);
  if (p.logo != null && !(typeof p.logo === 'string' && /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]*$/.test(p.logo))) p.logo = '';
  if (p.works != null) p.works = (Array.isArray(p.works) ? p.works : []).filter(w => cObj(w) && okId(w.id)).map(w => ({ ...w, name: cStr(w.name, 300), off: !!w.off,
    steps: (Array.isArray(w.steps) ? w.steps : []).filter(s => cObj(s) && okId(s.id)).map(s => ({ ...s, name: cStr(s.name, 300), opt: !!s.opt })) }));
  if (p.teams != null) p.teams = (Array.isArray(p.teams) ? p.teams : []).filter(x => cObj(x) && okId(x.id)).map(x => ({ ...x, name: cStr(x.name, 200),
    color: typeof x.color === 'string' && HEX_COL.test(x.color) ? x.color : NOTEAM_COL, off: !!x.off }));
  if (p.groups != null) p.groups = (Array.isArray(p.groups) ? p.groups : []).filter(g => cObj(g) && okId(g.id)).map(g => ({ ...g, name: cStr(g.name, 300) }));
  if (p.dsort != null) p.dsort = cObj(p.dsort) && DSORTS.includes(p.dsort.by) ? { by: p.dsort.by, ids: (Array.isArray(p.dsort.ids) ? p.dsort.ids : []).filter(okId) } : ''; // v2.19
  return p;
}
/** dùng chung cho sync.js (hook clean) và nhập .pmk */
function cleanRec(store, r) {
  if (store === 'markers') return cleanMark(r);
  if (store === 'drawings') return cleanDwg(r);
  if (store === 'photos') return cleanPhoto(r);
  if (store === 'projects') { cleanProject(r); return true; }
  return true;
}
/* v2.7: dấu tick ✓ – lưu như một khung (x,y)–(x2,y2); nét tick vẽ trong khung, to/nhỏ theo khung (khớp ô bảng trên bản vẽ) */
const tickPts = poly => { const [x0, y0] = poly[0], w = poly[2][0] - x0, h = poly[2][1] - y0; return [[x0 + 0.12 * w, y0 + 0.55 * h], [x0 + 0.40 * w, y0 + 0.84 * h], [x0 + 0.90 * w, y0 + 0.14 * h]]; };
const tickD = poly => 'M ' + tickPts(poly).map(q => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join(' L ');

/* SVG path of a category shape centred at 0,0 (y down) with nominal radius r. */
function shapeD(shape, r) {
  const f = v => +v.toFixed(2);
  const P = pts => 'M ' + pts.map(p => `${f(p[0])} ${f(p[1])}`).join(' L ') + ' Z';
  const reg = (n, R, a0) => Array.from({ length: n }, (_, i) => { const a = a0 + i * 2 * Math.PI / n; return [R * Math.cos(a), R * Math.sin(a)]; });
  const k = 0.5523 * r;
  switch (shape) {
    case 'diamond': return P([[0, -1.22 * r], [1.22 * r, 0], [0, 1.22 * r], [-1.22 * r, 0]]);
    case 'triangle': return P([[0, -1.3 * r], [1.2 * r, 0.85 * r], [-1.2 * r, 0.85 * r]]);
    case 'square': return P([[-0.92 * r, -0.92 * r], [0.92 * r, -0.92 * r], [0.92 * r, 0.92 * r], [-0.92 * r, 0.92 * r]]);
    case 'octagon': return P(reg(8, 1.06 * r, Math.PI / 8));
    case 'hexagon': return P(reg(6, 1.1 * r, 0));
    case 'rsquare': { const s = 0.92 * r, c = 0.42 * r;
      return `M ${f(-s + c)} ${f(-s)} L ${f(s - c)} ${f(-s)} Q ${f(s)} ${f(-s)} ${f(s)} ${f(-s + c)} L ${f(s)} ${f(s - c)} Q ${f(s)} ${f(s)} ${f(s - c)} ${f(s)} L ${f(-s + c)} ${f(s)} Q ${f(-s)} ${f(s)} ${f(-s)} ${f(s - c)} L ${f(-s)} ${f(-s + c)} Q ${f(-s)} ${f(-s)} ${f(-s + c)} ${f(-s)} Z`; }
    default: return `M ${f(r)} 0 C ${f(r)} ${f(k)} ${f(k)} ${f(r)} 0 ${f(r)} C ${f(-k)} ${f(r)} ${f(-r)} ${f(k)} ${f(-r)} 0 C ${f(-r)} ${f(-k)} ${f(-k)} ${f(-r)} 0 ${f(-r)} C ${f(k)} ${f(-r)} ${f(r)} ${f(-k)} ${f(r)} 0 Z`;
  }
}
const glyphDy = shape => shape === 'triangle' ? 0.22 : 0;
/** Inline SVG body (no <svg>) for a symbol centred at cx,cy. */
function symbolInner(cat, color, label, r = 13, cx = 0, cy = 0) {
  const shp = CATS[cat].shape;
  const fs = label.length > 2 ? r * 0.74 : label.length > 1 ? r * 0.9 : r * 1.0;
  return `<g transform="translate(${cx} ${cy})"><path d="${shapeD(shp, r)}" fill="${color}" stroke="#fff" stroke-width="${(r * 0.19).toFixed(1)}" stroke-linejoin="round"/>` +
    (shp === 'dcircle' ? `<circle r="${r * 0.7}" fill="none" stroke="#fff" stroke-width="${(r * 0.12).toFixed(1)}"/>` : '') +
    `<text y="${r * glyphDy(shp)}" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif" font-size="${fs.toFixed(1)}" font-weight="800" fill="#fff">${esc(label)}</text></g>`;
}
/** v2.13: ký hiệu Hiện trạng khi tô theo đội – lõi lục giác màu đội phụ trách (chưa giao: trắng viền đứt),
    vòng ngoài chia đoạn theo bước, mỗi đoạn màu đội đã làm (xám = chưa làm), chấm cam = có bước do đội khác làm. */
function teamSymbol(m, label, r = 13, cx = 0, cy = 0) {
  const mt = markTeam(m), p = workProg(m), f = v => +v.toFixed(2);
  let ring = '';
  if (p && p.total) {
    const R = r * 1.42, sw = r * 0.36, n = p.shown.length, gap = n > 1 ? Math.min(0.35, Math.PI / n * 0.5) : 0;
    ring += `<circle r="${f(R)}" fill="none" stroke="#fff" stroke-width="${f(sw + r * 0.22)}"/>`;
    p.shown.forEach((s, i) => {
      const tm = stepTeam(m, s.id), col = m.steps?.[s.id] ? (tm ? teamColor(tm) : '#334155') : '#cbd5e1';
      if (n === 1) { ring += `<circle r="${f(R)}" fill="none" stroke="${col}" stroke-width="${f(sw)}"/>`; return; }
      const a0 = -Math.PI / 2 + i * 2 * Math.PI / n + gap / 2, a1 = -Math.PI / 2 + (i + 1) * 2 * Math.PI / n - gap / 2;
      ring += `<path d="M ${f(R * Math.cos(a0))} ${f(R * Math.sin(a0))} A ${f(R)} ${f(R)} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${f(R * Math.cos(a1))} ${f(R * Math.sin(a1))}" fill="none" stroke="${col}" stroke-width="${f(sw)}"/>`;
    });
  }
  const fs = label.length > 2 ? r * 0.74 : label.length > 1 ? r * 0.9 : r * 1.0;
  const core = `<path d="${shapeD('hexagon', r)}" fill="${mt ? teamColor(mt) : '#fff'}" stroke="${mt ? '#fff' : '#64748b'}" stroke-width="${(r * (mt ? 0.19 : 0.13)).toFixed(1)}" ${mt ? '' : `stroke-dasharray="${f(r * 0.3)} ${f(r * 0.2)}"`} stroke-linejoin="round"/>` +
    `<text text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif" font-size="${fs.toFixed(1)}" font-weight="800" fill="${mt ? '#fff' : '#334155'}">${esc(label)}</text>`;
  const dot = hasOther(m) ? `<circle cx="${f(r * 1.12)}" cy="${f(-r * 1.12)}" r="${f(r * 0.42)}" fill="${OTHER_COL}" stroke="#fff" stroke-width="${f(r * 0.14)}"/>` : '';
  return `<g transform="translate(${cx} ${cy})">${ring}${core}${dot}</g>`;
}
const catIcon = (cat, color = '#64748b', cls = 'cat-ic') => `<svg class="${cls}" viewBox="-17 -17 34 34">${symbolInner(cat, color, CATS[cat].glyph, 12.5)}</svg>`;

/** Revision-cloud segments around a polygon (any coordinate system). Returns [[start],[ctrl,end]...]. */
function cloudSegs(poly, bump) {
  const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length, cy = poly.reduce((a, p) => a + p[1], 0) / poly.length;
  const segs = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.max(2, Math.round(L / bump));
    for (let j = 0; j < n; j++) {
      const a = [p[0] + (q[0] - p[0]) * j / n, p[1] + (q[1] - p[1]) * j / n], b = [p[0] + (q[0] - p[0]) * (j + 1) / n, p[1] + (q[1] - p[1]) * (j + 1) / n];
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, sl = L / n;
      let nx = -(b[1] - a[1]) / sl, ny = (b[0] - a[0]) / sl;
      if (nx * (mx - cx) + ny * (my - cy) < 0) { nx = -nx; ny = -ny; }
      segs.push([a, [mx + nx * sl * 0.45, my + ny * sl * 0.45], b]);
    }
  }
  return segs;
}
const segsToD = (segs, fy = 1) => 'M ' + segs[0][0][0].toFixed(2) + ' ' + (fy * segs[0][0][1]).toFixed(2) + ' ' +
  segs.map(s => `Q ${s[1][0].toFixed(2)} ${(fy * s[1][1]).toFixed(2)} ${s[2][0].toFixed(2)} ${(fy * s[2][1]).toFixed(2)}`).join(' ') + ' Z';
const rectPoly = (a, b) => { const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]); return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; };

/* ======================= IndexedDB (v2) ======================= */
let _db;
function idb() {
  if (!_db) _db = new Promise((res, rej) => {
    const r = indexedDB.open('pdfmark', 5);
    r.onupgradeneeded = e => {
      const d = r.result, tx = r.transaction, old = e.oldVersion;
      if (old < 1) {
        d.createObjectStore('projects', { keyPath: 'id' });
        d.createObjectStore('pdfs', { keyPath: 'id' });
        d.createObjectStore('markers', { keyPath: 'id' }).createIndex('projectId', 'projectId');
        const p = d.createObjectStore('photos', { keyPath: 'id' });
        p.createIndex('projectId', 'projectId'); p.createIndex('markerId', 'markerId');
      }
      if (old < 2) {
        d.createObjectStore('drawings', { keyPath: 'id' }).createIndex('projectId', 'projectId');
        tx.objectStore('markers').createIndex('drawingId', 'drawingId');
        if (old >= 1) migrateV1(tx);
      }
      if (old < 3) d.createObjectStore('reports', { keyPath: 'id' }).createIndex('projectId', 'projectId');
      if (old < 4) { d.createObjectStore('outbox', { keyPath: 'k' }); d.createObjectStore('sync', { keyPath: 'id' }); }
      if (old < 5) d.createObjectStore('notifs', { keyPath: 'id' }).createIndex('pid', 'pid'); // v2.10: thông báo thay đổi
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => toast(t("Hãy đóng các cửa sổ khác của app để cập nhật dữ liệu"));
  });
  return _db;
}
/* v1: each "project" was one PDF. Turn it into a project with one drawing (same id) and convert markers. */
function migrateV1(tx) {
  let def = {}; try { def = JSON.parse(localStorage.getItem('pm.rpDefaults') || '{}'); } catch {}
  const ps = tx.objectStore('projects'), ds = tx.objectStore('drawings'), ms = tx.objectStore('markers');
  ps.openCursor().onsuccess = e => {
    const c = e.target.result; if (!c) return;
    const p = c.value, r = p.report || {};
    ds.put({ id: p.id, projectId: p.id, name: p.name, pages: p.pages, thumb: p.thumb, lastPage: p.lastPage || 1, created: p.created, updated: p.updated });
    c.update({ id: p.id, name: r.project || p.name, code: '', loc: '', owner: '', to: r.to || def.to || '',
      company: def.company || '', logo: def.logo || '', author: def.author || '', signers: def.signers || '',
      prefix: '', seq: 1, created: p.created, updated: p.updated, rp: { summary: r.summary || '' } });
    c.continue();
  };
  const smap = { todo: 'vm_new', doing: 'vm_sent', done: 'vm_closed' };
  ms.openCursor().onsuccess = e => {
    const c = e.target.result; if (!c) return;
    const m = c.value;
    if (!m.cat) { m.cat = 'VM'; m.kind = 'point'; m.drawingId = m.projectId; m.status = smap[m.status] || 'vm_new'; m.extra = {}; c.update(m); }
    c.continue();
  };
}
async function op(stores, mode, fn) {
  const d = await idb();
  return new Promise((res, rej) => {
    const tx = d.transaction(stores, mode);
    let out; const r = fn(tx);
    if (r && 'onsuccess' in r) r.onsuccess = () => { out = r.result; };
    tx.oncomplete = () => res(out);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error(t("Giao dịch bị hủy (có thể do hết dung lượng)")));
  });
}
/** RAW: plain IndexedDB access (also used by the sync layer to write what it receives without sending it back). */
const RAW = {
  get: (s, k) => op(s, 'readonly', t => t.objectStore(s).get(k)),
  put: (s, v) => op(s, 'readwrite', t => t.objectStore(s).put(v)),
  del: (s, k) => op(s, 'readwrite', t => t.objectStore(s).delete(k)),
  all: s => op(s, 'readonly', t => t.objectStore(s).getAll()),
  byIdx: (s, i, v) => op(s, 'readonly', t => t.objectStore(s).index(i).getAll(v)),
  delByIdx: (s, i, v) => op(s, 'readwrite', t => {
    const st = t.objectStore(s);
    st.index(i).openKeyCursor(IDBKeyRange.only(v)).onsuccess = e => { const c = e.target.result; if (c) { st.delete(c.primaryKey); c.continue(); } };
  }),
};
const SYNCED = new Set(['projects', 'drawings', 'markers', 'photos']);
/** DB: what the app uses – same as RAW, and every change of a team project is handed to the sync layer. */
const DB = {
  ...RAW,
  put: async (s, v) => {
    if (SYNCED.has(s) && Cloud.isGone(s === 'projects' ? v.id : v.projectId)) return;
    const old = s === 'markers' && ntWatch(v.projectId) ? (await RAW.get(s, v.id)) || null : undefined; // v2.10: bản cũ để so sánh, tạo thông báo
    if (s === 'markers' || s === 'drawings') await Cloud.prep(s, v); // v2.16: giữ bản gốc để chỉ gửi trường đã đổi
    const r = await RAW.put(s, v); if (SYNCED.has(s)) Cloud.local(s, v, 'put');
    if (old !== undefined) ntLocal(v.projectId, old, v);
    return r;
  },
  del: async (s, k) => {
    const rec = SYNCED.has(s) && s !== 'projects' ? await RAW.get(s, k) : null; await RAW.del(s, k); if (rec) Cloud.local(s, rec, 'del');
    if (rec && s === 'markers' && ntWatch(rec.projectId)) ntLocal(rec.projectId, rec, null);
  },
};
async function deleteDrawingData(did) {
  const ms = await DB.byIdx('markers', 'drawingId', did);
  for (const m of ms) { for (const pid of m.photoIds || []) await DB.del('photos', pid); await DB.del('markers', m.id); }
  await DB.del('pdfs', did); await DB.del('drawings', did);
}
async function deleteProjectData(pid) {
  for (const d of await DB.byIdx('drawings', 'projectId', pid)) await DB.del('pdfs', d.id);
  await DB.delByIdx('drawings', 'projectId', pid); await DB.delByIdx('markers', 'projectId', pid);
  await DB.delByIdx('photos', 'projectId', pid); await DB.delByIdx('reports', 'projectId', pid); await DB.del('projects', pid);
}
let pdfLibP = null;
/** pdf-lib + fontkit are only needed for exports: load them on demand (cached offline by the service worker). */
function loadPdfLib() {
  if (window.PDFLib && window.fontkit) return Promise.resolve();
  if (!pdfLibP) pdfLibP = Promise.all(['pdf-lib.min.js', 'fontkit.umd.min.js'].map(src => new Promise((res, rej) => {
    const sc = document.createElement('script'); sc.src = src; sc.async = true;
    sc.onload = res; sc.onerror = () => { pdfLibP = null; rej(new Error(t("Không tải được thư viện ") + src + t(" – hãy mở app khi có mạng một lần."))); };
    document.head.appendChild(sc);
  })));
  return pdfLibP;
}
function requestPersist() { try { navigator.storage?.persist?.(); } catch {} }

/* ======================= UI helpers ======================= */
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function busy(text) { $('#busyText').textContent = text || t("Đang xử lý…"); $('#busy').hidden = false; }
function unbusy() { $('#busy').hidden = true; }
function modal({ title, html = '', buttons = [{ label: 'OK', value: true, cls: 'primary' }], onOpen, cls = '' }) {
  return new Promise(resolve => {
    const m = $('#modal');
    m.querySelector('.modal-box').className = 'modal-box ' + cls;
    $('#mTitle').textContent = title || '';
    $('#mBody').innerHTML = html;
    const act = $('#mActions'); act.innerHTML = '';
    let done = false;
    const finish = v => { if (done) return; done = true; m.hidden = true; resolve(v); };
    buttons.forEach(b => {
      const el = document.createElement('button');
      el.className = 'btn ' + (b.cls || ''); el.textContent = b.label;
      el.onclick = () => finish(typeof b.value === 'function' ? b.value() : b.value);
      act.appendChild(el);
    });
    m.onclick = e => { if (e.target === m) finish(undefined); };
    m.hidden = false;
    onOpen && onOpen($('#mBody'), finish);
  });
}
const confirmBox = (title, html, okLabel = t("Đồng ý"), danger = false) =>
  modal({ title, html, buttons: [{ label: t("Hủy"), value: false }, { label: okLabel, value: true, cls: danger ? 'primary danger-bg' : 'primary' }] });
async function promptBox(title, value = '', placeholder = '') {
  return modal({
    title, html: `<input type="text" id="pbIn" value="${esc(value)}" placeholder="${esc(placeholder)}">`,
    buttons: [{ label: t("Hủy"), value: null }, { label: t("Lưu"), value: () => $('#pbIn').value.trim(), cls: 'primary' }],
    onOpen: (b, finish) => { const i = $('#pbIn', b); setTimeout(() => { i.focus(); i.select(); }, 50); i.onkeydown = e => { if (e.key === 'Enter') finish(i.value.trim()); }; },
  });
}
function menu(items) {
  const bd = $('#menuBackdrop'), mn = $('#menu');
  mn.innerHTML = '';
  items.forEach(it => {
    if (it === '-') { mn.appendChild(document.createElement('hr')); return; }
    if (it.info) { const p = document.createElement('p'); p.className = 'menu-info'; p.textContent = it.info; mn.appendChild(p); return; } // v2.11: dòng chữ giải thích, không bấm được
    const b = document.createElement('button');
    if (it.danger) b.className = 'danger';
    b.innerHTML = (it.icon ? `<svg><use href="#${it.icon}"/></svg>` : '') + `<span>${esc(it.label)}</span>`;
    b.onclick = () => { bd.hidden = true; it.action(); };
    mn.appendChild(b);
  });
  bd.onclick = e => { if (e.target === bd) bd.hidden = true; };
  bd.hidden = false;
}
/** v2.7: hàng chip cuộn ngang – trên máy tính kéo bằng chuột hoặc lăn chuột để xem hết (trên điện thoại vẫn vuốt như cũ). */
function dragScroll(el) {
  let st = null;
  el.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse' && e.button === 0 && el.scrollWidth > el.clientWidth + 1) st = { x: e.clientX, sl: el.scrollLeft, moved: false, id: e.pointerId }; });
  el.addEventListener('pointermove', e => {
    if (!st || e.pointerId !== st.id) return;
    const dx = e.clientX - st.x;
    if (!st.moved && Math.abs(dx) > 5) { st.moved = true; try { el.setPointerCapture(st.id); } catch {} el.classList.add('dragging'); }
    if (st.moved) el.scrollLeft = st.sl - dx;
  });
  const end = () => {
    if (st?.moved) { // nhả chuột sau khi kéo: không tính là bấm vào chip
      el.classList.remove('dragging');
      const stop = ev => { ev.stopPropagation(); ev.preventDefault(); };
      el.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => el.removeEventListener('click', stop, { capture: true }), 60);
    }
    st = null;
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', () => { st = null; el.classList.remove('dragging'); });
  el.addEventListener('wheel', e => {
    if (el.scrollWidth <= el.clientWidth + 1) return;
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY; if (!d) return;
    e.preventDefault(); el.scrollLeft += d;
  }, { passive: false });
}
['#shCats', '#tbCats', '#tbKinds'].forEach(sel => dragScroll($(sel)));
/* Back-button stack: Android back gesture closes the top layer. */
const layers = [];
function pushLayer(name, close) { layers.push({ name, close }); history.pushState({ layer: name, n: layers.length }, ''); }
function closeLayer(name) {
  if (!layers.length) return;
  let idx = layers.length - 1;
  if (name) { idx = layers.map(l => l.name).lastIndexOf(name); if (idx < 0) return; }
  history.go(-(layers.length - idx));
}
const hasLayer = n => layers.some(l => l.name === n);
window.addEventListener('popstate', e => {
  const depth = e.state?.n || 0;
  while (layers.length > depth) layers.pop().close();
});
const asciiName = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
  .replace(/[^\w.\-]+/g, '_').replace(/_+/g, '_').replace(/^_|_(?=\.)/g, '');
const canShareFile = file => { try { return !!(navigator.canShare && navigator.canShare({ files: [file] })); } catch { return false; } };
async function shareFile(file) {
  try { await navigator.share({ files: [file] }); return true; }
  catch (e) {
    if (e.name === 'AbortError') return false;
    try { await navigator.share({ files: [file], title: file.name }); return true; } catch (e2) { if (e2.name === 'AbortError') return false; }
    toast(t("Không mở được bảng chia sẻ – chuyển sang lưu file")); await saveFile(file); return false;
  }
}
async function saveFile(file) {
  if (window.showSaveFilePicker && !/Android|iPhone|iPad/i.test(navigator.userAgent)) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: file.name, types: [{ description: 'File', accept: { [file.type || 'application/octet-stream']: ['.' + file.name.split('.').pop()] } }] });
      const w = await h.createWritable(); await w.write(file); await w.close(); toast(t("Đã lưu file")); return;
    } catch (e) { if (e.name === 'AbortError') return; }
  }
  downloadBlob(file, file.name);
  toast(t("Đã tải về – xem trong thư mục Tải xuống (Downloads)"), 4000);
}
/** Show a dialog so share/save happens inside a real tap (required by iOS / Android). */
async function deliverFile(blob, filename, title = t("File đã sẵn sàng"), note = '') {
  const file = new File([blob], asciiName(filename), { type: blob.type || 'application/octet-stream' });
  const share = canShareFile(file), ios = isIOS(), iosApp = ios && isStandalone();
  const btns = [{ label: t("Đóng"), value: 'close' }];
  if (!iosApp || !share) btns.push({ label: t("Lưu về máy"), value: 'save', cls: share ? '' : 'primary' });
  if (share) btns.push({ label: t("Chia sẻ…"), value: 'share', cls: 'primary' });
  return modal({
    title, cls: 'deliver',
    html: `<div class="dl-file"><svg><use href="#i-doc"/></svg><div><b>${esc(file.name)}</b><small>${fmtSize(blob.size)}</small></div></div>
      ${share ? t("<p class=\"dl-tip\"><b>Chia sẻ</b> để gửi thẳng sang Zalo, Email, Messenger, Google Drive, OneDrive…{0}</p>", [ios ? (file.type.startsWith('image/') ? t(" hoặc chọn <b>“Lưu hình ảnh”</b> để lưu vào thư viện Ảnh.") : t(" hoặc chọn <b>“Lưu vào Tệp”</b> để lưu trên iPhone.")) : '']) :
        t("<p class=\"dl-tip\">Thiết bị này không hỗ trợ chia sẻ trực tiếp – bấm <b>Lưu về máy</b> rồi gửi file từ thư mục Tải xuống.</p>")}
      ${note ? `<p class="dl-tip">${note}</p>` : ''}`,
    buttons: btns.map(b => ({ ...b, value: () => {
      if (b.value === 'share') shareFile(file);
      if (b.value === 'save') saveFile(file);
      return b.value; } })),
  });
}
function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 60000);
}
function loadImage(src) {
  return new Promise((res, rej) => {
    const url = src instanceof Blob ? URL.createObjectURL(src) : src;
    const img = new Image();
    img.onload = () => { res(img); if (src instanceof Blob) setTimeout(() => URL.revokeObjectURL(url), 0); };
    img.onerror = () => rej(new Error(t("Không đọc được ảnh")));
    img.src = url;
  });
}
const canvasToBlob = (c, type = 'image/jpeg', q = 0.85) => new Promise(r => c.toBlob(r, type, q));
async function compressImage(blob, maxSide, q) {
  const img = await loadImage(blob);
  const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
  return { blob: await canvasToBlob(c, 'image/jpeg', q), w, h };
}
const urlCache = new Map();
function blobURL(key, blob) {
  if (!blob) return '';
  let u = urlCache.get(key);
  if (!u) { u = URL.createObjectURL(blob); urlCache.set(key, u); }
  return u;
}
function clearURLCache() { urlCache.forEach(u => URL.revokeObjectURL(u)); urlCache.clear(); }
function showScreen(id) { document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id)); }

/* ======================= STATE ======================= */
const MK_SIZES_KEYS = ['s', 'm', 'l'];
const S = {
  project: null, drawings: [], markers: [], photos: new Map(),
  drawing: null, pdfBlob: null, doc: null, pageNum: 1, page: null, base: null, baseRes: 1,
  view: { s: 1, tx: 0, ty: 0 },
  addMode: false, tool: { cat: 'VM', kind: 'point' }, moveId: null, cur: null, showThumbs: false,
  filter: { cats: [], st: 'all', sts: [], owners: [], by: '', due: '', rep: '', photo: '', dmode: 'all', dby: 'c', dfrom: '', dto: '', dwgs: [], grps: [], work: '', step: '', teams: [], tmode: 'main', toth: '' },
  sel: null, // v2.7: Set id bản vẽ đang chọn ở màn hình dự án (null = không ở chế độ chọn)
};
S.mkSize = 'm';
try { S.mkSize = MK_SIZES_KEYS.includes(localStorage.getItem('pm.mksize')) ? localStorage.getItem('pm.mksize') : 'm'; } catch {}
try { S.colorBy = localStorage.getItem('pm.colorBy') === 'team' ? 'team' : 'st'; S.legMin = localStorage.getItem('pm.legMin') === '1'; } catch {}
S.teamSolo = null;
try { S.showThumbs = localStorage.getItem('pm.thumbs') === '1'; const t = JSON.parse(localStorage.getItem('pm.tool') || 'null'); if (t && CATS[t.cat] && KINDS[t.kind]) S.tool = t; } catch {}
const dwgName = id => S.drawings.find(d => d.id === id)?.name || '';
/** display name of whoever created marks (email in the data; the name they had in Google) */
const creatorName = email => { if (!email) return ''; const m = S.markers.find(x => x.by === email && x.byName); return m?.byName || email.split('@')[0]; };

/* ======================= DATA SAFETY: persistent storage + backup reminders ======================= */
const DAY = 864e5;
/** How much of a project is not in any backup yet. due = time to remind. */
function backupState(p, markers) {
  const since = p.lastBackup || 0;
  const changed = markers.filter(m => (m.updated || m.created) > since);
  if (!changed.length) return { due: false, changes: 0 };
  const ref = p.lastBackup || Math.min(...changed.map(m => m.created || m.updated));
  const days = Math.floor((Date.now() - ref) / DAY);
  const due = (p.lastBackup ? (days >= 7 || changed.length >= 20) : (days >= 3 || changed.length >= 10)) && !((p.backupSnooze || 0) > Date.now());
  return { due, changes: changed.length, days };
}
function backupText(p, st) {
  return p.lastBackup ? t("{0} điểm mới/sửa chưa sao lưu · lần cuối {1}", [st.changes, fmtDate(p.lastBackup)]) : t("{0} điểm chưa từng được sao lưu", [st.changes]);
}
async function setProjectField(pid, patch) {
  const p = await DB.get('projects', pid); if (!p) return;
  Object.assign(p, patch); await DB.put('projects', p);
  if (S.project?.id === pid) Object.assign(S.project, patch);
}
async function askPersist(explain = false) {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    const ok = await navigator.storage.persist();
    if (!ok && explain) modal({ title: t("Dữ liệu chưa được bảo vệ"),
      html: t("Trình duyệt chưa đồng ý giữ dữ liệu lâu dài, nên khi máy đầy bộ nhớ dữ liệu app có thể bị xóa.<br><br>Để an toàn hơn:<br>• <b>Cài app vào màn hình chính</b> (menu ⋮ → Cài app) rồi mở app từ biểu tượng.<br>• <b>Sao lưu (.pmk)</b> định kỳ và gửi lên Drive/Zalo.") });
    return ok;
  } catch { return false; }
}
async function renderStorageInfo() {
  const box = $('#storageInfo'); if (!box) return;
  let used = '', prot = null;
  try { const est = await navigator.storage?.estimate?.(); if (est) used = fmtSize(est.usage || 0); } catch {}
  try { prot = navigator.storage?.persisted ? await navigator.storage.persisted() : null; } catch {}
  box.innerHTML = esc(t("Đã dùng {0} bộ nhớ app · Phiên bản {1}", [used || '—', APP_VERSION])) +
    (prot === true ? `<br><span class="prot ok">✓ ${esc(t("Dữ liệu được bảo vệ, không bị trình duyệt tự xóa"))}</span>` :
     prot === false ? `<br><button class="prot warn" id="btnPersist">⚠ ${esc(t("Dữ liệu chưa được bảo vệ – bấm để xem cách khắc phục"))}</button>` : '');
  const b = $('#btnPersist'); if (b) b.onclick = async () => { await askPersist(true); renderStorageInfo(); };
}

/* ======================= HOME (projects) ======================= */
async function renderHome() {
  clearURLCache();
  const [ps, ds, ms] = await Promise.all([DB.all('projects'), DB.all('drawings'), DB.all('markers')]);
  ps.sort((a, b) => b.updated - a.updated);
  $('#emptyHome').hidden = ps.length > 0;
  const list = $('#projList'); list.innerHTML = '';
  for (const p of ps) {
    const dws = ds.filter(d => d.projectId === p.id).sort((a, b) => a.created - b.created);
    const mk = ms.filter(m => m.projectId === p.id);
    const open = mk.filter(m => !isClosed(m)).length, over = mk.filter(isOverdue).length;
    const el = document.createElement('div'); el.className = 'proj'; el.setAttribute('role', 'button');
    el.innerHTML = t("<div class=\"th\" style=\"background-image:url('{0}')\"></div>\n      <div class=\"info\"><div class=\"name\">{1}</div>\n        <div class=\"meta\">{2}{3} bản vẽ · {4} điểm</div>\n        <div class=\"dots\">{5}{6}<span class=\"dot\">{7}</span></div></div>\n      <button class=\"icon-btn dark more\" aria-label=\"Tùy chọn\"><svg><use href=\"#i-more\"/></svg></button>", [dws[0]?.thumb ? blobURL('dt' + dws[0].id, dws[0].thumb) : '', esc(p.name), p.code ? esc(p.code) + ' · ' : '', dws.length, mk.length, mk.length ? t("<span class=\"dot\"><i style=\"background:{0}\"></i>{1} chưa xong</span>", [open ? '#e5484d' : '#16a34a', open]) : '', over ? t("<span class=\"dot\" style=\"color:#dc2626\"><i style=\"background:#dc2626\"></i>{0} quá hạn</span>", [over]) : '', fmtDate(p.updated)]);
    const role = Cloud.role(p.id);
    if (role) el.querySelector('.meta').insertAdjacentHTML('afterbegin', `<span class="team-tag"><svg><use href="#i-users"/></svg>${esc(t(ROLES[role]))}</span>`);
    const bk = role ? { due: false } : backupState(p, mk);
    if (bk.due) el.querySelector('.info').insertAdjacentHTML('beforeend', `<button class="bk-warn">⚠ ${esc(backupText(p, bk))} – ${esc(t("Sao lưu"))}</button>`);
    el.onclick = e => { if (e.target.closest('.more')) projectMenu(p); else if (e.target.closest('.bk-warn')) backupProject(p.id); else openProject(p.id); };
    list.appendChild(el);
  }
  renderStorageInfo(); renderAcct();
}
function projectMenu(p) {
  menu([
    { label: t("Mở dự án"), icon: 'i-folder', action: () => openProject(p.id) },
    ...(Cloud.canManageDwg(p.id) ? [{ label: t("Sửa thông tin dự án"), icon: 'i-edit', action: async () => { await openProject(p.id); openProjPanel(S.project); } }] : []),
    { label: t("Sao lưu dự án (.pmk)") + (p.lastBackup ? ' · ' + fmtDate(p.lastBackup) : ''), icon: 'i-export', action: () => backupProject(p.id) },
    '-',
    { label: t("Xóa dự án"), icon: 'i-trash', danger: true, action: () => deleteProjectAsk(p) },
  ]);
}
async function deleteProjectAsk(p) {
  if (Cloud.isCloud(p.id)) return deleteTeamProject(p);
  if (!await confirmBox(t("Xóa dự án?"), t("Xóa <b>{0}</b> cùng toàn bộ bản vẽ, điểm ghi nhận và ảnh. Không thể hoàn tác.<br><br>Nên <b>sao lưu (.pmk)</b> trước khi xóa.", [esc(p.name)]), t("Xóa"), true)) return false;
  busy(t("Đang xóa…")); await deleteProjectData(p.id); unbusy(); toast(t("Đã xóa dự án")); return true;
}

/* ======================= PROJECT INFO PANEL ======================= */
let ppLogo = '', ppEditing = null;
const lastDefaults = () => { try { return JSON.parse(localStorage.getItem('pm.projDefaults') || '{}'); } catch { return {}; } };
function openProjPanel(p) {
  ppEditing = p || null;
  const d = p || { ...lastDefaults(), name: '', code: '', loc: '', owner: '', prefix: '', seq: 1 };
  $('#ppTitle').textContent = p ? t("Thông tin dự án") : t("Dự án mới");
  $('#ppSave').textContent = p ? t("Lưu thông tin dự án") : t("Tạo dự án");
  const v = (id, val) => { $(id).value = val ?? ''; };
  v('#ppName', d.name); v('#ppCode', d.code); v('#ppLoc', d.loc); v('#ppOwner', d.owner); v('#ppTo', d.to);
  v('#ppCompany', d.company); v('#ppAuthor', d.author);
  v('#ppSigners', d.signers || t("Đại diện đơn vị lập\nĐại diện Tư vấn giám sát\nĐại diện Chủ đầu tư"));
  v('#ppPrefix', d.prefix); v('#ppSeq', d.seq || 1);
  ppLogo = d.logo || ''; paintPpLogo();
  $('#projPanel').hidden = false;
  pushLayer('proj', () => { $('#projPanel').hidden = true; });
  if (!p) setTimeout(() => $('#ppName').focus(), 100);
}
function paintPpLogo() {
  $('#ppLogoImg').hidden = !ppLogo; $('#ppLogoNone').hidden = !!ppLogo; $('#ppLogoDel').hidden = !ppLogo;
  if (ppLogo) $('#ppLogoImg').src = ppLogo;
}
$('#ppClose').onclick = () => closeLayer('proj');
$('#ppLogoPick').onclick = () => $('#inLogo').click();
$('#ppLogoDel').onclick = () => { ppLogo = ''; paintPpLogo(); };
$('#inLogo').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const img = await loadImage(f);
    const k = Math.min(1, 600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    ppLogo = c.toDataURL('image/png'); paintPpLogo();
  } catch { toast(t("Không đọc được ảnh logo")); }
});
$('#ppSave').onclick = async () => {
  const name = $('#ppName').value.trim();
  if (!name) { toast(t("Hãy nhập tên dự án")); $('#ppName').focus(); return; }
  const data = { name, code: $('#ppCode').value.trim(), loc: $('#ppLoc').value.trim(), owner: $('#ppOwner').value.trim(),
    to: $('#ppTo').value.trim(), company: $('#ppCompany').value.trim(), author: $('#ppAuthor').value.trim(),
    signers: $('#ppSigners').value, prefix: $('#ppPrefix').value.trim(), seq: Math.max(1, parseInt($('#ppSeq').value, 10) || 1), logo: ppLogo };
  try { localStorage.setItem('pm.projDefaults', JSON.stringify({ company: data.company, author: data.author, signers: data.signers, logo: data.logo, to: data.to })); } catch {}
  const now = Date.now();
  if (ppEditing) {
    Object.assign(ppEditing, data, { updated: now });
    await DB.put('projects', ppEditing);
    closeLayer('proj'); renderProject(); toast(t("Đã lưu thông tin dự án"));
    if (hasLayer('report')) fillReportProjectHint();
  } else {
    const p = { id: uid(), ...data, created: now, updated: now, rp: {} };
    await DB.put('projects', p); requestPersist();
    closeLayer('proj'); await sleep(80); await openProject(p.id);
    toast(t("Đã tạo dự án – thêm bản vẽ PDF để bắt đầu"));
  }
};

/* ======================= PROJECT SCREEN ======================= */
async function openProject(pid) {
  busy(t("Đang mở dự án…"));
  try {
    const p = await DB.get('projects', pid); if (!p) throw new Error(t("Không tìm thấy dự án"));
    S.project = cleanProject(p);
    S.drawings = (await DB.byIdx('drawings', 'projectId', pid)).filter(cleanDwg).sort((a, b) => a.created - b.created); sortDrawings();
    S.markers = (await DB.byIdx('markers', 'projectId', pid)).filter(cleanMark); // v2.16: dữ liệu cũ đã lưu trên máy cũng được kiểm lại
    S.photos = new Map((await DB.byIdx('photos', 'projectId', pid)).filter(cleanPhoto).map(ph => [ph.id, ph]));
    S.filter = emptyFilter(); S.sel = null; $('#dwgFind').value = ''; dfShut.clear();
    showScreen('project');
    if (!hasLayer('project')) pushLayer('project', closeProject);
    renderProject(); renderReports();
  } catch (e) { console.error(e); modal({ title: t("Lỗi"), html: esc(e.message || e) }); }
  finally { unbusy(); }
}
function closeProject() { S.sel = null; S.project = null; S.drawings = []; S.markers = []; S.photos = new Map(); showScreen('home'); renderHome(); ntBadge(); }
function renderProject() {
  const p = S.project; if (!p) return;
  $('#pjName').textContent = p.name; $('#pjCode').textContent = [p.code, p.loc].filter(Boolean).join(' · ');
  const row = (k, v) => v ? `<div class="r"><span>${k}</span><b>${esc(v)}</b></div>` : '';
  $('#pjInfo').innerHTML = row(t("Chủ đầu tư"), p.owner) + row(t("Đơn vị lập"), p.company) + row(t("Người lập"), p.author) +
    row(t("Số BC tiếp theo"), (p.prefix || '') + pad2(p.seq || 1)) +
    (!(p.owner || p.company || p.author) ? t("<div class=\"r\"><span style=\"min-width:0\">Chưa khai báo chủ đầu tư, đơn vị lập, logo…</span></div>") : '') +
    t("<button class=\"btn ghost edit\" id=\"pjEdit\"><svg><use href=\"#i-edit\"/></svg> Sửa thông tin dự án</button>");
  $('#pjEdit').onclick = () => openProjPanel(S.project);
  const team = Cloud.isCloud(p.id);
  $('#pjEdit').hidden = !Cloud.canManageDwg(p.id); $('#pjAddDwg').hidden = !Cloud.canManageDwg(p.id);
  ntBadge();
  if (team) $('#pjInfo').insertAdjacentHTML('afterbegin', `<div class="r"><span>${esc(t("Làm việc nhóm"))}</span><b>${esc(t("{0} thành viên · quyền của bạn: {1}", [Object.keys(p.roles || {}).length || 1, t(ROLES[Cloud.role(p.id)])]))}</b></div>`);
  renderSync();
  const bk = team ? { due: false } : backupState(p, S.markers), bb = $('#pjBackup');
  bb.hidden = !bk.due;
  if (bk.due) {
    bb.innerHTML = `<div class="bk-txt"><b>⚠ ${esc(t("Nên sao lưu dự án"))}</b><span>${esc(backupText(p, bk))}. ${esc(t("Mất hoặc hỏng điện thoại là mất dữ liệu nếu chưa sao lưu."))}</span></div>
      <div class="bk-act"><button class="btn ghost" id="bkLater">${esc(t("Để sau"))}</button><button class="btn primary" id="bkNow">${esc(t("Sao lưu ngay"))}</button></div>`;
    $('#bkNow').onclick = () => backupProject(p.id);
    $('#bkLater').onclick = async () => { await setProjectField(p.id, { backupSnooze: Date.now() + DAY }); renderProject(); };
  }
  // v2.7: thống kê theo bộ lọc của dự án; bấm vào một loại → danh sách các điểm của loại đó trong toàn dự án
  if (S.filter.dwgs?.length) S.filter.dwgs = S.filter.dwgs.filter(id => S.drawings.some(d => d.id === id));
  if (S.filter.grps?.length) S.filter.grps = S.filter.grps.filter(g => !g || groupsOf(p).some(x => x.id === g)); // nhóm đã bị xóa
  sortDrawings();
  const fOn = filterActive(true), pool = fOn ? S.markers.filter(passProj) : S.markers;
  $('#pjFilterDot').hidden = !fOn;
  const fb = $('#pjFilterBar'); fb.hidden = !fOn;
  if (fOn) {
    fb.innerHTML = `<svg style="width:18px;height:18px;flex:none"><use href="#i-filter"/></svg><span>${esc(t("Lọc: {0} — {1}/{2} điểm", [filterSummary(true), pool.length, S.markers.length]))}</span><button id="pjfEdit">${esc(t("Sửa"))}</button><button id="pjfClear">${esc(t("Bỏ lọc"))}</button>`;
    $('#pjfEdit').onclick = () => openFilter(true); $('#pjfClear').onclick = () => { S.filter = emptyFilter(); afterFilter(); };
  }
  $('#pjStats').innerHTML = CAT_KEYS.map(c => {
    const ms = pool.filter(m => m.cat === c), open = ms.filter(m => !isClosed(m)).length, all = S.markers.filter(m => m.cat === c).length;
    return `<button class="cat-stat ${ms.length ? '' : 'zero'}" data-c="${c}">${catIcon(c, ms.length ? (open ? '#e5484d' : '#16a34a') : '#94a3b8')}<div><b>${ms.length}${fOn && all !== ms.length ? `<small style="display:inline">/${all}</small>` : ''}</b> ${esc(t(CATS[c].name))}<small>${ms.length ? open + t(" chưa xong") : '—'}</small></div>${ms.length ? '<svg class="go"><use href="#i-right"/></svg>' : ''}</button>`;
  }).join('');
  $('#pjStats').querySelectorAll('button').forEach(b => b.onclick = () => {
    const c = b.dataset.c;
    if (!pool.some(m => m.cat === c)) { toast(fOn ? t("Không có điểm {0} nào theo bộ lọc", [t(CATS[c].name)]) : t("Chưa có điểm {0} nào", [t(CATS[c].name)])); return; }
    openProjList(c);
  });
  renderDwgList();
}
const dfShut = new Set(); // v2.18: nhóm người dùng tự thu gọn trong lúc đang tìm (không lưu; bình thường tìm là mở hết nhóm)
/** danh sách bản vẽ của dự án, theo ô tìm tên (v2.18) */
function renderDwgList() {
  const p = S.project, ws = dwgFindWords(), finding = ws.length > 0, shown = dwgFound(ws);
  $('#dwgFindBox').hidden = S.drawings.length < 2; $('#dwgFindClear').hidden = !$('#dwgFind').value;
  $('#pjDwgCount').textContent = S.drawings.length ? `(${finding ? shown.length + '/' : ''}${S.drawings.length})` : '';
  $('#emptyDwg').hidden = S.drawings.length > 0;
  if (S.sel) for (const id of [...S.sel]) if (!S.drawings.some(d => d.id === id)) S.sel.delete(id);
  $('#pjSelect').hidden = !S.drawings.length && !S.sel;
  $('#pjSelect span').textContent = S.sel ? t("Xong") : t("Chọn");
  renderSelBar();
  const list = $('#dwgList'); list.innerHTML = '';
  $('#dwgNoFind').hidden = !finding || shown.length > 0;
  const card = d => {
    const mk = S.markers.filter(m => m.drawingId === d.id), open = mk.filter(m => !isClosed(m)).length;
    const el = document.createElement('div'); el.className = 'proj'; el.setAttribute('role', 'button');
    el.innerHTML = t("<div class=\"th\" style=\"background-image:url('{0}')\"></div>\n      <div class=\"info\"><div class=\"name\">{1}</div><div class=\"meta\">{2} trang · {3} điểm{4}</div>\n      <div class=\"dots\">{5}</div></div>\n      <button class=\"icon-btn dark more\" aria-label=\"Tùy chọn\"><svg><use href=\"#i-more\"/></svg></button>", [blobURL('dt' + d.id, d.thumb), esc(d.name), d.pages, mk.length, mk.length ? t(" · {0} chưa xong", [open]) : '', CAT_KEYS.map(c => { const n = mk.filter(m => m.cat === c).length; return n ? `<span class="dot">${catIcon(c, '#64748b', 'cat-ic sm')}${n}</span>` : ''; }).join('')]);
    if (S.sel) {
      el.classList.add('selectable'); el.classList.toggle('picked', S.sel.has(d.id));
      el.insertAdjacentHTML('afterbegin', '<span class="sel-ck"><svg><use href="#i-check"/></svg></span>');
      el.onclick = () => { if (S.sel.has(d.id)) S.sel.delete(d.id); else S.sel.add(d.id); el.classList.toggle('picked', S.sel.has(d.id)); renderSelBar(); };
    } else el.onclick = e => { if (e.target.closest('.more')) drawingMenu(d); else openDrawing(d.id); };
    return el;
  };
  // v2.15: có nhóm → mỗi nhóm một khối thu gọn / mở được; "Chưa phân nhóm" ở cuối
  const gs = groupsOf(p), useG = gs.length > 0;
  list.classList.toggle('grouped', useG);
  $('#pjGroups').hidden = !(useG || canEditGroups(p.id)) || !!S.sel;
  $('#pjSort').hidden = S.drawings.length < 2 || !canEditGroups(p.id) || !!S.sel; // v2.19
  if (!useG) { shown.forEach(d => list.appendChild(card(d))); return; }
  const shut = finding ? dfShut : dgShutGet(p.id);
  for (const g of [...gs, { id: '', name: t("Chưa phân nhóm") }]) {
    const ds = shown.filter(d => grpOf(d) === g.id);
    if ((finding || !g.id) && !ds.length) continue;
    const ids = new Set(ds.map(d => d.id)), mk = S.markers.filter(m => ids.has(m.drawingId)), open = mk.filter(m => !isClosed(m)).length;
    const key = g.id || '_', isShut = shut.has(key) && ds.length > 0;
    const nSel = S.sel ? ds.filter(d => S.sel.has(d.id)).length : 0;
    const h = document.createElement('div'); h.className = 'dg-head' + (isShut ? '' : ' open') + (g.id ? '' : ' none'); h.dataset.g = key;
    h.innerHTML = (S.sel && ds.length ? `<button class="dg-ck ${nSel === ds.length ? 'on' : nSel ? 'part' : ''}" aria-label="${esc(t("Chọn cả nhóm"))}"><svg><use href="#i-check"/></svg></button>` : '') +
      `<button class="dg-tog" aria-expanded="${!isShut}"><svg class="chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <b>${esc(g.name)}</b><span class="dg-n">${esc(t("{0} bản vẽ", [ds.length]))}${mk.length ? ' · ' + esc(t("{0} điểm", [mk.length])) : ''}${open ? ` · <em>${esc(t("{0} chưa xong", [open]))}</em>` : ''}</span></button>`;
    h.querySelector('.dg-tog').onclick = () => { if (!ds.length) return; if (finding) { if (!dfShut.delete(key)) dfShut.add(key); renderDwgList(); return; } const s2 = dgShutGet(p.id); if (s2.has(key)) s2.delete(key); else s2.add(key); dgShutSet(p.id, s2); renderProject(); };
    const ck = h.querySelector('.dg-ck');
    if (ck) ck.onclick = () => { const all = ds.every(d => S.sel.has(d.id)); ds.forEach(d => all ? S.sel.delete(d.id) : S.sel.add(d.id)); renderProject(); };
    list.appendChild(h);
    if (!ds.length) { const e = document.createElement('div'); e.className = 'dg-empty'; e.textContent = t("Chưa có bản vẽ nào trong nhóm này"); list.appendChild(e); continue; }
    if (isShut) continue;
    const box = document.createElement('div'); box.className = 'proj-list dg-box';
    ds.forEach(d => box.appendChild(card(d))); list.appendChild(box);
  }
}
function dwgFindClear() { $('#dwgFind').value = ''; dfShut.clear(); if (S.project) renderDwgList(); }
$('#dwgFind').addEventListener('input', () => { dfShut.clear(); if (S.project) renderDwgList(); });
$('#dwgFind').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) e.target.blur(); }); // Enter / Tìm → cất bàn phím
// điện thoại: bàn phím che nửa dưới màn hình → đưa ô tìm lên sát đầu trang để thấy kết quả (chừa sẵn khoảng trống khi danh sách ngắn lại)
$('#dwgFind').addEventListener('focus', () => { if (innerWidth >= 900) return; $('#project').classList.add('finding'); setTimeout(() => $('#dwgFindBox').scrollIntoView({ block: 'start' }), 60); });
$('#dwgFind').addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== $('#dwgFind')) $('#project').classList.remove('finding'); }, 250)); // trễ một nhịp để không lệch chỗ đang chạm
$('#dwgFindClear').onclick = () => { dwgFindClear(); $('#dwgFind').focus(); };
$('#dwgNoFindClear').onclick = dwgFindClear;
/* ---------- v2.7: chọn nhiều bản vẽ → báo cáo / nhân bản / sao chép sang dự án khác ---------- */
function enterSel(firstId) {
  if (S.sel) return;
  S.sel = new Set(firstId ? [firstId] : []);
  pushLayer('select', () => { S.sel = null; if (S.project) renderProject(); });
  renderProject();
}
function renderSelBar() {
  const on = !!S.sel;
  $('#pjSelBar').hidden = !on; $('#pjActions').hidden = on;
  if (!on) return;
  const n = S.sel.size, all = S.drawings.length;
  $('#pjSelCount').textContent = t("Đã chọn {0}/{1} bản vẽ", [n, all]);
  const vis = dwgFound(); // v2.18: đang tìm → "Chọn tất cả" chỉ gồm các bản vẽ đang hiện
  $('#pjSelAll').textContent = vis.length && vis.every(d => S.sel.has(d.id)) ? t("Bỏ chọn tất cả") : t("Chọn tất cả");
  ['#pjSelReport', '#pjSelDup', '#pjSelCopy', '#pjSelGrp'].forEach(sel => { $(sel).disabled = !n; });
  $('#pjSelDup').hidden = !Cloud.canManageDwg(S.project.id);
  $('#pjSelGrp').hidden = !canMoveGrp(S.project.id); // v2.15
}
const selIds = () => S.drawings.filter(d => S.sel?.has(d.id)).map(d => d.id); // giữ thứ tự bản vẽ trong dự án
$('#pjSelect').onclick = () => S.sel ? closeLayer('select') : enterSel();
$('#pjSelDone').onclick = () => closeLayer('select');
$('#pjSelAll').onclick = () => { const vis = dwgFound(), on = vis.every(d => S.sel.has(d.id)); vis.forEach(d => on ? S.sel.delete(d.id) : S.sel.add(d.id)); renderProject(); };
$('#pjSelReport').onclick = () => openReport(selIds());
$('#pjSelDup').onclick = () => copyDialog(selIds(), true);
$('#pjSelCopy').onclick = () => copyDialog(selIds(), false);
$('#pjSelGrp').onclick = () => moveToGroup(selIds());
$('#pjGroups').onclick = () => groupsDialog();
$('#pjSort').onclick = () => sortDialog();
async function renderReports() {
  const box = $('#rptList'); if (!box || !S.project) return;
  const rs = (await DB.byIdx('reports', 'projectId', S.project.id)).sort((a, b) => b.created - a.created);
  S.repIds = new Set(rs.map(r => r.id)); // v2.11: báo cáo có trên máy này (thẻ điểm dùng để biết mở được hay không)
  $('#rptTitle').hidden = !rs.length; box.innerHTML = '';
  rs.forEach(r => {
    const el = document.createElement('div'); el.className = 'rpt'; el.setAttribute('role', 'button');
    el.innerHTML = t("<svg class=\"rpt-ic\"><use href=\"#i-doc\"/></svg><div class=\"info\"><div class=\"name\">{0}</div>\n      <div class=\"meta\">{1}{2} điểm · {3} · {4}</div></div>\n      <button class=\"btn primary sm-btn share\">Chia sẻ</button><button class=\"icon-btn dark more\" aria-label=\"Tùy chọn\"><svg><use href=\"#i-more\"/></svg></button>", [esc(r.title || r.name), r.no ? t("Số ") + esc(r.no) + ' · ' : '', r.count || 0, fmtSize(r.size), fmtDate(r.created)]);
    const file = () => new File([r.blob], r.name, { type: 'application/pdf' });
    el.querySelector('.share').onclick = e => { e.stopPropagation(); const f = file(); if (canShareFile(f)) shareFile(f); else saveFile(f); };
    el.onclick = e => {
      if (e.target.closest('.share')) return;
      menu([
        { label: t("Chia sẻ sang ứng dụng khác"), icon: 'i-export', action: () => { const f = file(); if (canShareFile(f)) shareFile(f); else saveFile(f); } },
        ...(isIOS() && isStandalone() ? [] : [{ label: t("Lưu về máy"), icon: 'i-doc', action: () => saveFile(file()) }]),
        ...(rpLinked(r).length ? [{ label: t("Xem các điểm trong báo cáo ({0})", [rpLinked(r).length]), icon: 'i-list', action: () => rpShowMarks(r.id, r.no, r.title) }] : []),
        '-',
        { label: t("Xóa báo cáo này"), icon: 'i-trash', danger: true, action: () => rpDelete(r) },
      ]);
    };
    box.appendChild(el);
  });
}
/* ---------- v2.11: báo cáo ↔ điểm ---------- */
/** các điểm (còn trong dự án) thuộc báo cáo r: theo danh sách lưu trong báo cáo hoặc theo m.reps */
const rpLinked = r => { const ids = new Set(r.markIds || []); return S.markers.filter(m => ids.has(m.id) || repsOf(m).some(x => x.id === r.id)); };
/** mở danh sách các điểm của một báo cáo */
async function rpShowMarks(rid, no, title) {
  const rec = await DB.get('reports', rid);
  const ms = rec ? rpLinked(rec) : S.markers.filter(m => repsOf(m).some(x => x.id === rid));
  if (!ms.length) { toast(t("Các điểm của báo cáo này không còn trong dự án")); return; }
  openProjList(null, { ids: new Set(ms.map(m => m.id)), title: no ? t("Báo cáo số {0}", [no]) : title || t("Báo cáo") });
}
/** gỡ báo cáo rid khỏi các điểm (không đổi trạng thái). Trả về số điểm không gỡ được vì không có quyền. */
async function rpUnlink(rid, list) {
  let skip = 0;
  for (const m of list) {
    if (!repsOf(m).some(x => x.id === rid)) continue;
    if (!Cloud.canEditMark(m)) { skip++; continue; }
    m.reps = repsOf(m).filter(x => x.id !== rid); // để [] chứ không xóa trường – máy khác nhận bản mới sẽ ghi đè được
    await saveMarker(m);
  }
  if (S.cur) paintReps(S.cur);
  return skip;
}
async function rpDelete(r) {
  const linked = S.markers.filter(m => repsOf(m).some(x => x.id === r.id));
  const msg = esc(r.name) + (linked.length ? '<br><br>' + t("Số báo cáo sẽ được gỡ khỏi <b>{0} điểm</b>. Trạng thái các điểm giữ nguyên.", [linked.length]) : '');
  if (!await confirmBox(t("Xóa báo cáo?"), msg, t("Xóa"), true)) return;
  await DB.del('reports', r.id);
  const skip = await rpUnlink(r.id, linked);
  renderReports();
  if (skip) toast(t("Không gỡ được khỏi {0} điểm (không có quyền sửa) – nhờ Quản lý gỡ trong thẻ điểm", [skip]), 4500);
}
function drawingMenu(d) {
  const can = Cloud.canManageDwg(S.project.id);
  const common = [
    { label: t("Lập báo cáo bản vẽ này"), icon: 'i-export', action: () => openReport([d.id]) },
    ...(can ? [{ label: t("Nhân bản bản vẽ"), icon: 'i-dup', action: () => copyDialog([d.id], true) }] : []),
    { label: t("Sao chép sang dự án khác…"), icon: 'i-copy', action: () => copyDialog([d.id], false) },
    { label: t("Chọn nhiều bản vẽ"), icon: 'i-check', action: () => enterSel(d.id) },
  ];
  if (!can) { menu([{ label: t("Mở bản vẽ"), icon: 'i-doc', action: () => openDrawing(d.id) }, ...common]); return; }
  menu([
    { label: t("Mở bản vẽ"), icon: 'i-doc', action: () => openDrawing(d.id) },
    { label: t("Đổi tên bản vẽ"), icon: 'i-edit', action: () => renameDrawing(d) },
    ...common,
    ...(canMoveGrp(S.project.id) ? [{ label: grpOf(d) ? t("Chuyển nhóm (đang ở: {0})", [grpName(grpOf(d))]) : t("Chuyển vào nhóm…"), icon: 'i-folder', action: () => moveToGroup([d.id]) }] : []),
    '-',
    { label: t("Xóa bản vẽ"), icon: 'i-trash', danger: true, action: async () => {
      const n = S.markers.filter(m => m.drawingId === d.id).length;
      if (!await confirmBox(t("Xóa bản vẽ?"), t("Xóa <b>{0}</b> cùng {1} điểm ghi nhận và ảnh kèm theo.", [esc(d.name), n]), t("Xóa"), true)) return;
      busy(t("Đang xóa…")); await deleteDrawingData(d.id); unbusy();
      S.drawings = S.drawings.filter(x => x.id !== d.id); S.markers = S.markers.filter(m => m.drawingId !== d.id);
      touchProject(); renderProject(); toast(t("Đã xóa bản vẽ")); } },
  ]);
}
async function renameDrawing(d) {
  if (!Cloud.canManageDwg(d.projectId)) return;
  const n = await promptBox(t("Đổi tên bản vẽ"), d.name); if (!n) return;
  d.name = n; d.updated = Date.now(); await DB.put('drawings', d);
  if (S.drawing?.id === d.id) $('#vTitle').textContent = n;
  renderProject();
}
/* ======================= v2.15: NHÓM BẢN VẼ ======================= */
/** chuyển bản vẽ vào nhóm: dự án cá nhân, Quản lý, Biên tập (ai sửa được bản vẽ) – khi dự án đã có nhóm hoặc được tạo nhóm */
const canMoveGrp = pid => Cloud.canManageDwg(pid) && (groupsOf(S.project).length > 0 || canEditGroups(pid));
/** hộp chọn nhóm. Trả về id nhóm, '' (chưa phân nhóm) hoặc null (hủy). Ai sửa được nhóm thì gõ tên để tạo nhóm mới ngay tại đây. */
async function pickGroup({ title, cur = '', ok }) {
  const P = S.project, can = canEditGroups(P.id);
  let sel = groupsOf(P).some(g => g.id === cur) ? cur : '';
  const cnt = id => S.drawings.filter(d => grpOf(d) === id).length;
  const opts = () => [...groupsOf(P).map(g => [g.id, g.name]), ['', t("Chưa phân nhóm")]];
  const render = box => {
    box.innerHTML = `<div class="dg-opts">${opts().map(([id, nm]) => `<button class="dg-opt ${sel === id ? 'on' : ''} ${id ? '' : 'none'}" data-g="${esc(id)}"><i></i><span>${esc(nm)}</span><small>${esc(t("{0} bản vẽ", [cnt(id)]))}</small></button>`).join('')}</div>` +
      (can ? `<div class="dg-new ${sel === '+' ? 'on' : ''}"><i></i><input type="text" id="dgNew" placeholder="${esc(t("+ Tạo nhóm mới (VD: Tầng 1, Block A)"))}" maxlength="60"></div>` : '');
    box.querySelectorAll('.dg-opt').forEach(b => b.onclick = () => { sel = b.dataset.g; box.querySelectorAll('.dg-opt').forEach(x => x.classList.toggle('on', x === b)); $('.dg-new', box)?.classList.remove('on'); });
    const inp = $('#dgNew', box);
    if (inp) {
      const pickNew = () => { if (!inp.value.trim()) return; sel = '+'; box.querySelectorAll('.dg-opt').forEach(x => x.classList.remove('on')); $('.dg-new', box).classList.add('on'); };
      inp.oninput = pickNew; inp.onfocus = pickNew;
    }
  };
  const res = await modal({ title, cls: 'dg-dlg', html: '', onOpen: b => render(b),
    buttons: [{ label: t("Hủy"), value: null }, { label: ok || t("Chọn"), cls: 'primary', value: () => sel === '+' ? { name: $('#dgNew').value.trim() } : sel }] });
  if (res === null || res === undefined) return null;
  if (typeof res === 'object') {
    if (!res.name) return '';
    const same = groupsOf(S.project).find(g => normName(g.name) === normName(res.name));
    if (same) return same.id;
    const g = { id: uid(), name: res.name.replace(/\s+/g, ' ') };
    await setProjectField(P.id, { groups: [...groupsOf(S.project), g], updated: Date.now() });
    return g.id;
  }
  return res;
}
async function moveToGroup(ids) {
  const P = S.project; if (!P || !ids?.length || !canMoveGrp(P.id)) return;
  const ds = S.drawings.filter(d => ids.includes(d.id)), gs0 = [...new Set(ds.map(grpOf))];
  const r = await pickGroup({ title: ds.length > 1 ? t("Chuyển {0} bản vẽ vào nhóm", [ds.length]) : t("Chuyển “{0}” vào nhóm", [ds[0].name]), cur: gs0.length === 1 ? gs0[0] : '', ok: t("Chuyển") });
  if (r === null) return;
  let n = 0;
  for (const d of ds) { if (grpOf(d) === r && (d.grp || '') === r) continue; d.grp = r; d.updated = Date.now(); await DB.put('drawings', d); n++; }
  if (S.sel) closeLayer('select');
  touchProject(); renderProject(); if (mgOpen()) renderMgr();
  toast(r ? t("Đã chuyển {0} bản vẽ vào nhóm “{1}”", [n, grpName(r)]) : t("Đã chuyển {0} bản vẽ về Chưa phân nhóm", [n]));
}
/** khai báo nhóm: thêm, đổi tên, đổi thứ tự, xóa (bản vẽ của nhóm bị xóa về "Chưa phân nhóm") */
async function groupsDialog() {
  const P = S.project; if (!P) return;
  const can = canEditGroups(P.id);
  const list = JSON.parse(JSON.stringify(groupsOf(P)));
  if (!can && !list.length) { toast(t("Dự án chưa có nhóm bản vẽ nào – nhờ Quản lý dự án tạo nhóm")); return; }
  const cnt = id => S.drawings.filter(d => grpOf(d) === id).length;
  const render = box => {
    box.innerHTML = `<p class="hint-txt">${esc(can ? t("Gom bản vẽ theo tầng, khu vực hoặc bộ môn. Mỗi bản vẽ thuộc một nhóm; xóa nhóm thì bản vẽ chuyển về “Chưa phân nhóm”, không mất dữ liệu.") : t("Chỉ Quản lý dự án được sửa danh sách này."))}</p>` +
      list.map((g, i) => `<div class="tm-card dg-card" data-i="${i}">
        ${can ? `<input type="text" class="dg-name" value="${esc(g.name)}" placeholder="${esc(t("Tên nhóm"))}" maxlength="60">` : `<span class="ro-name">${esc(g.name)}</span>`}
        <span class="wk-use">${esc(t("{0} bản vẽ", [cnt(g.id)]))}</span>
        ${can ? `<button class="wk-ib" data-act="up" ${i ? '' : 'disabled'} aria-label="${esc(t("Lên"))}">↑</button><button class="wk-ib" data-act="down" ${i < list.length - 1 ? '' : 'disabled'} aria-label="${esc(t("Xuống"))}">↓</button><button class="wk-ib del" data-act="del" aria-label="${esc(t("Xóa nhóm"))}">✕</button>` : ''}
      </div>`).join('') + (can ? `<button class="wk-add" data-act="add">${esc(t("+ Thêm nhóm"))}</button>` : '');
    box.querySelectorAll('.dg-name').forEach(i => i.oninput = () => { list[+i.closest('.dg-card').dataset.i].name = i.value; });
    box.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
      const i = +(b.closest('.dg-card')?.dataset.i ?? -1); let focus = null;
      switch (b.dataset.act) {
        case 'add': list.push({ id: uid(), name: '' }); focus = `.dg-card[data-i="${list.length - 1}"] .dg-name`; break;
        case 'up': [list[i - 1], list[i]] = [list[i], list[i - 1]]; break;
        case 'down': [list[i + 1], list[i]] = [list[i], list[i + 1]]; break;
        case 'del': list.splice(i, 1); break;
      }
      render(box); if (focus) $(focus, box)?.focus();
    });
  };
  const res = await modal({ title: t("Nhóm bản vẽ"), cls: 'wk-dlg', html: '', onOpen: b => render(b),
    buttons: can ? [{ label: t("Hủy"), value: null }, { label: t("Lưu"), cls: 'primary', value: 'save' }] : [{ label: t("Đóng"), value: null }] });
  if (res !== 'save' || !can) return;
  const clean = [];
  list.forEach((g, i) => {
    const name = (g.name || '').trim().replace(/\s+/g, ' ');
    if (!name && !cnt(g.id)) return;
    clean.push({ id: g.id, name: name || t("Nhóm {0}", [i + 1]) });
  });
  const gone = groupsOf(P).filter(g => !clean.some(x => x.id === g.id)).reduce((a, g) => a + cnt(g.id), 0);
  await setProjectField(P.id, { groups: clean, updated: Date.now() });
  toast(gone ? t("Đã lưu {0} nhóm – {1} bản vẽ về Chưa phân nhóm", [clean.length, gone]) : t("Đã lưu {0} nhóm", [clean.length]));
  renderProject(); if (mgOpen()) renderMgr();
}
/* ======================= v2.19: SẮP XẾP BẢN VẼ ======================= */
/** kéo hàng [data-id] bằng nút .ds-grip trong khối .ds-sec. Chỉ dời các hàng BÊN CẠNH, không gỡ hàng đang kéo khỏi trang (gỡ ra thì điện thoại ngắt cử chỉ kéo). */
function dragRows(list, onDrop) {
  list.addEventListener('pointerdown', e => {
    const grip = e.target.closest('.ds-grip'); if (!grip || e.button) return;
    e.preventDefault();
    const row = grip.closest('.ds-row'), pid = e.pointerId; let y = e.clientY, raf = 0;
    row.classList.add('drag');
    const place = () => {
      const mid = el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
      let s;
      while ((s = row.previousElementSibling)?.classList.contains('ds-row') && y < mid(s)) row.after(s);
      while ((s = row.nextElementSibling)?.classList.contains('ds-row') && y > mid(s)) row.before(s);
    };
    const tick = () => { // giữ gần mép trên / dưới → danh sách tự cuộn
      const r = list.getBoundingClientRect(), d = y < r.top + 36 ? -1 : y > r.bottom - 36 ? 1 : 0;
      if (d) { list.scrollTop += d * 7; place(); }
      raf = requestAnimationFrame(tick);
    };
    const move = ev => { if (ev.pointerId !== pid) return; y = ev.clientY; place(); };
    const end = ev => {
      if (ev.pointerId !== pid) return;
      cancelAnimationFrame(raf); row.classList.remove('drag');
      removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
      onDrop();
    };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
    raf = requestAnimationFrame(tick);
  });
}
/** chọn kiểu xếp; "Tự sắp xếp" thì kéo hàng hoặc bấm ↑ ↓ (trong từng nhóm) */
async function sortDialog() {
  const P = S.project; if (!P || !canEditGroups(P.id)) return;
  const by0 = dsortBy(P), ids0 = dsortIds(P), all = [...S.drawings], gs = groupsOf(P);
  let by = by0, ids = ids0.length ? [...ids0] : null; // null: chưa từng tự xếp → lấy thứ tự của kiểu đang chọn làm gốc
  const OPTS = [['name', t("Theo tên (A–Z)")], ['old', t("Thêm trước ở trên")], ['new', t("Mới thêm ở trên")], ['man', t("Tự sắp xếp")]];
  const secs = () => {
    const ds = [...all].sort(dwgCmp('man', ids));
    return (gs.length ? [...gs, { id: '', name: t("Chưa phân nhóm") }] : [{ id: '', name: '' }]).map(g => ({ g, ds: ds.filter(d => grpOf(d) === g.id) })).filter(x => x.ds.length);
  };
  const render = box => {
    box.innerHTML = `<div class="ds-opts">${OPTS.map(([k, nm]) => `<button class="dg-opt ${by === k ? 'on' : ''}" data-by="${k}" aria-pressed="${by === k}"><i></i><span>${esc(nm)}</span></button>`).join('')}</div>` +
      (by === 'man' ? `<div class="ds-tip"><span>${esc(t("Kéo ≡ hoặc bấm ↑ ↓ để đổi chỗ."))}</span><button class="link-btn" data-reset>${esc(t("Xếp lại theo tên"))}</button></div>
        <div class="ds-list">${secs().map(({ g, ds }) => `<div class="ds-sec">${g.name ? `<b class="ds-g">${esc(g.name)}</b>` : ''}${ds.map(d => `<div class="ds-row" data-id="${esc(d.id)}">
          <span class="ds-grip" aria-hidden="true">≡</span><span class="ds-nm">${esc(d.name)}</span>
          <button class="wk-ib" data-mv="-1" aria-label="${esc(t("Lên"))}">↑</button><button class="wk-ib" data-mv="1" aria-label="${esc(t("Xuống"))}">↓</button></div>`).join('')}</div>`).join('')}</div>`
      : `<p class="hint-txt">${esc((gs.length ? t("Áp dụng trong từng nhóm bản vẽ.") + ' ' : '') + t("Bản vẽ thêm sau này tự vào đúng chỗ."))}</p>`);
    box.querySelectorAll('[data-by]').forEach(b => b.onclick = () => {
      if (b.dataset.by === 'man' && !ids) ids = [...all].sort(dwgCmp(by)).map(d => d.id);
      by = b.dataset.by; render(box);
    });
    const list = $('.ds-list', box); if (!list) return;
    const sync = () => {
      ids = [...list.querySelectorAll('.ds-row')].map(r => r.dataset.id);
      list.querySelectorAll('.ds-row').forEach(r => {
        $('[data-mv="-1"]', r).disabled = !r.previousElementSibling?.classList.contains('ds-row');
        $('[data-mv="1"]', r).disabled = !r.nextElementSibling;
      });
    };
    list.querySelectorAll('[data-mv]').forEach(b => b.onclick = () => {
      const r = b.closest('.ds-row');
      if (b.dataset.mv === '1') r.nextElementSibling?.after(r); else r.previousElementSibling?.before(r);
      sync(); r.scrollIntoView({ block: 'nearest' });
      list.querySelectorAll('.moved').forEach(x => x.classList.remove('moved')); r.classList.add('moved');
    });
    $('[data-reset]', box).onclick = () => { ids = [...all].sort(dwgCmp('name')).map(d => d.id); render(box); };
    dragRows(list, sync); sync();
  };
  const res = await modal({ title: t("Sắp xếp bản vẽ"), cls: 'ds-dlg', html: '', onOpen: b => render(b), buttons: [{ label: t("Hủy"), value: null }, { label: t("Lưu"), cls: 'primary', value: 'save' }] });
  if (res !== 'save' || S.project?.id !== P.id || !canEditGroups(P.id)) return;
  const next = { by, ids: by === 'man' ? ids : ids0 };
  if (by === by0 && JSON.stringify(next.ids) === JSON.stringify(ids0)) return;
  await setProjectField(P.id, { dsort: next, updated: Date.now() });
  renderProject(); if (mgOpen()) renderMgr();
  toast(t("Đã lưu thứ tự bản vẽ"));
}
/* ======================= v2.8: CÔNG TÁC THI CÔNG (danh sách bước – chỉ Quản lý sửa) ======================= */
async function worksDialog() {
  const P = S.project; if (!P) return;
  const can = Cloud.canEditWorks(P.id);
  const list = JSON.parse(JSON.stringify(worksOf(P)));
  if (!can && !list.length) { toast(t("Dự án chưa có công tác nào – nhờ Quản lý dự án khai báo")); return; }
  const usedBy = wid => S.markers.filter(m => m.cat === WORK_CAT && m.work === wid).length;
  const tickedOn = (wid, sid) => S.markers.filter(m => m.cat === WORK_CAT && m.work === wid && m.steps?.[sid]).length;
  let ask = null; // { w, s }: đang hỏi xóa một bước đã có tick
  const render = box => {
    box.innerHTML = `<p class="hint-txt">${esc(can ? t("Mỗi công tác là một chuỗi bước làm theo thứ tự (VD: Lắp khung → Vào kính → Bơm keo). Khi ghi nhận Hiện trạng, chọn công tác rồi tick từng bước.") + ' ' + t("Bước không phải lúc nào cũng làm (VD: Sửa khung) thì tick “Nếu có”: có làm thì tick, không làm thì bỏ qua.") : t("Chỉ Quản lý dự án được sửa danh sách này."))}</p>` +
      list.map((w, wi) => {
        const n = usedBy(w.id);
        return `<div class="wk-card ${w.off ? 'off' : ''}" data-w="${wi}">
        <div class="wk-head">${can ? `<input type="text" class="wk-name" value="${esc(w.name)}" placeholder="${esc(t("Tên công tác"))}">` : `<span class="ro-name">${esc(w.name)}</span>`}
          <span class="wk-use">${esc(n ? t("{0} vị trí", [n]) : t("chưa dùng"))}</span>
          ${can ? (n ? `<button class="wk-sm" data-act="off">${esc(w.off ? t("Dùng lại") : t("Ngừng dùng"))}</button>` : `<button class="wk-ib del" data-act="delw" aria-label="${esc(t("Xóa công tác"))}">✕</button>`) : ''}</div>
        ${w.off ? `<div class="wk-use">${esc(t("Đã ngừng dùng: không hiện khi chọn công tác cho điểm mới; dữ liệu cũ giữ nguyên."))}</div>` : ''}
        ${w.steps.map((st, si) => `<div class="wk-step ${st.opt ? 'opt' : ''}" data-s="${si}"><span class="num">${si + 1}</span>${can ? `<input type="text" class="wk-sname" value="${esc(st.name)}" placeholder="${esc(t("Tên bước"))}"><label class="wk-opt"><input type="checkbox" data-opt ${st.opt ? 'checked' : ''}>${esc(t("Nếu có"))}</label>
          <button class="wk-ib" data-act="up" ${si ? '' : 'disabled'} aria-label="${esc(t("Lên"))}">↑</button><button class="wk-ib" data-act="down" ${si < w.steps.length - 1 ? '' : 'disabled'} aria-label="${esc(t("Xuống"))}">↓</button><button class="wk-ib del" data-act="dels" aria-label="${esc(t("Xóa bước"))}">✕</button>` : `<span class="ro-s">${esc(st.name)}</span>${st.opt ? `<span class="opt-tag">${esc(t("Nếu có"))}</span>` : ''}`}</div>
          ${ask && ask.w === wi && ask.s === si ? `<div class="work-none"><span>${esc(t("{0} vị trí đã tick bước này – xóa bước sẽ mất các tick đó.", [tickedOn(w.id, st.id)]))}</span><button class="wk-sm" data-act="dels-no">${esc(t("Giữ"))}</button><button class="wk-sm" style="background:#dc2626;color:#fff" data-act="dels-ok">${esc(t("Xóa"))}</button></div>` : ''}`).join('')}
        ${can ? `<button class="wk-add-step" data-act="adds">${esc(t("+ Thêm bước"))}</button>` : ''}</div>`;
      }).join('') + (can ? `<button class="wk-add" data-act="addw">${esc(t("+ Thêm công tác"))}</button>` : '');
    box.querySelectorAll('.wk-name').forEach(i => i.oninput = () => { list[+i.closest('.wk-card').dataset.w].name = i.value; });
    box.querySelectorAll('.wk-sname').forEach(i => i.oninput = () => { list[+i.closest('.wk-card').dataset.w].steps[+i.closest('.wk-step').dataset.s].name = i.value; });
    box.querySelectorAll('[data-opt]').forEach(i => i.onchange = () => {
      const row = i.closest('.wk-step'), w = list[+row.closest('.wk-card').dataset.w], st = w.steps[+row.dataset.s];
      if (i.checked && !w.steps.some(s => s !== st && !s.opt)) { i.checked = false; toast(t("Mỗi công tác cần ít nhất 1 bước bắt buộc")); return; }
      if (i.checked) st.opt = true; else delete st.opt;
      row.classList.toggle('opt', i.checked);
    });
    box.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
      const card = b.closest('.wk-card'), wi = card ? +card.dataset.w : -1, w = list[wi];
      const sEl = b.closest('.wk-step') || b.closest('.work-none')?.previousElementSibling, si = sEl ? +sEl.dataset.s : -1;
      let focus = null;
      switch (b.dataset.act) {
        case 'addw': list.push({ id: uid(), name: '', steps: [{ id: uid(), name: '' }] }); focus = `.wk-card[data-w="${list.length - 1}"] .wk-name`; break;
        case 'adds': w.steps.push({ id: uid(), name: '' }); focus = `.wk-card[data-w="${wi}"] .wk-step[data-s="${w.steps.length - 1}"] input`; break;
        case 'up': [w.steps[si - 1], w.steps[si]] = [w.steps[si], w.steps[si - 1]]; break;
        case 'down': [w.steps[si + 1], w.steps[si]] = [w.steps[si], w.steps[si + 1]]; break;
        case 'dels': if (tickedOn(w.id, w.steps[si].id)) { ask = { w: wi, s: si }; break; } ask = null; w.steps.splice(si, 1); break;
        case 'dels-ok': w.steps.splice(si, 1); ask = null; break;
        case 'dels-no': ask = null; break;
        case 'delw': list.splice(wi, 1); break;
        case 'off': w.off = !w.off; break;
      }
      if (!['dels', 'dels-ok', 'dels-no'].includes(b.dataset.act)) ask = null;
      render(box);
      if (focus) $(focus, box)?.focus();
    });
  };
  const res = await modal({ title: t("Công tác thi công"), cls: 'wk-dlg', html: '', onOpen: b => render(b),
    buttons: can ? [{ label: t("Hủy"), value: null }, { label: t("Lưu"), cls: 'primary', value: 'save' }] : [{ label: t("Đóng"), value: null }] });
  if (res !== 'save' || !can) return;
  // làm sạch: tên trống → tên mặc định; bước trống bỏ đi (trừ bước đã có tick); công tác trống chưa dùng bỏ đi
  const clean = [];
  list.forEach((w, i) => {
    const steps = w.steps.map((s, k) => ({ id: s.id, name: (s.name || '').trim() || (tickedOn(w.id, s.id) ? t("Bước {0}", [k + 1]) : ''), ...(s.opt ? { opt: true } : {}) })).filter(s => s.name);
    if (steps.every(s => s.opt)) steps.forEach(s => delete s.opt); // phải còn ít nhất 1 bước bắt buộc
    const name = (w.name || '').trim();
    if (!steps.length && !usedBy(w.id)) return;
    const o = { id: w.id, name: name || t("Công tác {0}", [i + 1]), steps };
    if (w.off) o.off = true;
    clean.push(o);
  });
  P.works = clean; P.updated = Date.now();
  await DB.put('projects', P);
  // trạng thái các điểm theo công tác mới (thêm/bớt bước) – bỏ tick của bước đã xóa
  const byId = new Map(clean.map(w => [w.id, w]));
  for (const m of S.markers) {
    if (m.cat !== WORK_CAT || !m.work) continue;
    const w = byId.get(m.work); let ch = false;
    if (!w) { delete m.work; delete m.steps; ch = true; }
    else {
      const keep = new Set(w.steps.map(s => s.id));
      for (const k of Object.keys(m.steps || {})) if (!keep.has(k)) { m.steps = { ...m.steps }; delete m.steps[k]; ch = true; }
      if (stepStatus(m)) ch = true;
    }
    if (ch) await saveMarker(m);
  }
  toast(t("Đã lưu {0} công tác", [clean.length]));
  updateQuickBtn();
  if (S.cur && !sheet.hidden) paintSheet();
  if (S.base) { renderMarks(); updateCounts(); }
  if ($('#project').classList.contains('active')) renderProject();
}
/* ---------- v2.13: khai báo đội thi công (chỉ Quản lý dự án) ---------- */
const TITLE_TEAM_RE = /^(đội|tổ)\s+\S.{0,24}$/iu;
async function teamsDialog() {
  const P = S.project; if (!P) return;
  const can = Cloud.canEditWorks(P.id);
  const list = JSON.parse(JSON.stringify(teamsOf(P)));
  if (!can && !list.length) { toast(t("Dự án chưa có đội thi công nào – nhờ Quản lý dự án khai báo")); return; }
  const usedBy = id => S.markers.filter(m => m.cat === WORK_CAT && (markTeam(m) === id || teamsIn(m).includes(id))).length;
  // điểm Hiện trạng có tiêu đề kiểu "Đội 1", "Tổ kính" mà chưa giao đội → đề nghị chuyển thành đội (giữ nguyên tiêu đề)
  const titleGroups = () => {
    const g = new Map();
    for (const m of S.markers) {
      if (m.cat !== WORK_CAT || markTeam(m) || !TITLE_TEAM_RE.test((m.title || '').trim())) continue;
      const k = normName(m.title); if (!g.has(k)) g.set(k, { name: m.title.trim().replace(/\s+/g, ' '), ms: [] }); g.get(k).ms.push(m);
    }
    return [...g.values()];
  };
  const groups = can ? titleGroups() : [];
  let conv = false, pick = -1; // pick: đang chọn màu cho đội thứ pick
  const nextColor = () => TEAM_COLORS.find(c => !list.some(x => x.color === c)) || TEAM_COLORS[list.length % TEAM_COLORS.length];
  const render = box => {
    box.innerHTML = `<p class="hint-txt">${esc(can ? t("Giao đội cho từng điểm Hiện trạng. Khi tick bước, app tự ghi đội làm bước đó (mặc định là đội phụ trách). Trên bản vẽ bấm nút bảng màu để tô theo đội.") : t("Chỉ Quản lý dự án được sửa danh sách này."))}</p>` +
      (groups.length ? `<div class="tm-conv"><label><input type="checkbox" id="tmConv" ${conv ? 'checked' : ''}> ${esc(t("Chuyển tiêu đề thành đội: {0}", [groups.map(g => `${g.name} (${g.ms.length})`).join(', ')]))}</label><small>${esc(t("Các điểm có tiêu đề đó được giao đúng đội; tiêu đề giữ nguyên."))}</small></div>` : '') +
      list.map((x, i) => {
        const n = usedBy(x.id);
        return `<div class="tm-card ${x.off ? 'off' : ''}" data-i="${i}">
          <button class="tm-sw" data-act="color" style="background:${x.color}" aria-label="${esc(t("Đổi màu"))}" ${can ? '' : 'disabled'}></button>
          ${can ? `<input type="text" class="tm-name" value="${esc(x.name)}" placeholder="${esc(t("Tên đội"))}">` : `<span class="ro-name">${esc(x.name)}</span>`}
          <span class="wk-use">${esc(n ? t("{0} vị trí", [n]) : t("chưa dùng"))}</span>
          ${can ? (n ? `<button class="wk-sm" data-act="off">${esc(x.off ? t("Dùng lại") : t("Ngừng dùng"))}</button>` : `<button class="wk-ib del" data-act="del" aria-label="${esc(t("Xóa đội"))}">✕</button>`) : ''}
        </div>` + (pick === i ? `<div class="tm-pal">${TEAM_COLORS.map(c => `<button data-c="${c}" style="background:${c}" class="${c === x.color ? 'on' : ''}" aria-label="${c}"></button>`).join('')}</div>` : '');
      }).join('') + (can ? `<button class="wk-add" data-act="add">${esc(t("+ Thêm đội"))}</button>` : '');
    $('#tmConv', box)?.addEventListener('change', e => { conv = e.target.checked; });
    box.querySelectorAll('.tm-name').forEach(i => i.oninput = () => { list[+i.closest('.tm-card').dataset.i].name = i.value; });
    box.querySelectorAll('.tm-pal button').forEach(b => b.onclick = () => { list[pick].color = b.dataset.c; pick = -1; render(box); });
    box.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
      const i = +(b.closest('.tm-card')?.dataset.i ?? -1); let focus = null;
      switch (b.dataset.act) {
        case 'add': list.push({ id: uid(), name: '', color: nextColor() }); focus = `.tm-card[data-i="${list.length - 1}"] .tm-name`; pick = -1; break;
        case 'color': pick = pick === i ? -1 : i; break;
        case 'off': list[i].off = !list[i].off; break;
        case 'del': list.splice(i, 1); pick = -1; break;
      }
      render(box); if (focus) $(focus, box)?.focus();
    });
  };
  const res = await modal({ title: t("Đội thi công"), cls: 'wk-dlg', html: '', onOpen: b => render(b),
    buttons: can ? [{ label: t("Hủy"), value: null }, { label: t("Lưu"), cls: 'primary', value: 'save' }] : [{ label: t("Đóng"), value: null }] });
  if (res !== 'save' || !can) return;
  const clean = [];
  list.forEach((x, i) => {
    const name = (x.name || '').trim().replace(/\s+/g, ' ');
    if (!name && !usedBy(x.id)) return;
    const o = { id: x.id, name: name || t("Đội {0}", [i + 1]), color: x.color || TEAM_COLORS[i % TEAM_COLORS.length] };
    if (x.off) o.off = true;
    clean.push(o);
  });
  let nConv = 0;
  if (conv) for (const g of groups) {
    let tm = clean.find(x => normName(x.name) === normName(g.name));
    if (!tm) { tm = { id: uid(), name: g.name, color: TEAM_COLORS.find(c => !clean.some(x => x.color === c)) || TEAM_COLORS[clean.length % TEAM_COLORS.length] }; clean.push(tm); }
    g.tm = tm;
  }
  P.teams = clean; P.updated = Date.now();
  await DB.put('projects', P);
  if (conv) for (const g of groups) for (const m of g.ms) { if (await assignTeam(m, g.tm.id)) nConv++; }
  toast(t("Đã lưu {0} đội", [clean.length]) + (nConv ? ' · ' + t("giao đội cho {0} điểm", [nConv]) : ''));
  afterTeams();
}
function afterTeams() {
  updateColorBtn();
  if (S.cur && !sheet.hidden) paintSheet();
  if (S.base) { renderMarks(); updateCounts(); }
  if (mgOpen()) renderMgr();
  if ($('#project').classList.contains('active')) renderProject();
}
/** Giao đội phụ trách cho điểm. Bước đã tick mà chưa ghi đội → giữ đội phụ trách cũ (nếu có) để không bị tính nhầm cho đội mới. */
async function assignTeam(m, id) {
  if (m.cat !== WORK_CAT || (m.team || '') === id) return false;
  const old = m.team || '';
  if (old && m.steps) {
    const steps = { ...m.steps }; let ch = false;
    for (const k in steps) if (steps[k] && steps[k].team === undefined) { steps[k] = { ...steps[k], team: old }; ch = true; }
    if (ch) m.steps = steps;
  }
  m.team = id;
  await saveMarker(m);
  return true;
}
async function setMarkTeam(m, id) {
  if (!Cloud.canEditMark(m)) return;
  flushSheet();
  if (!await assignTeam(m, id)) return;
  try { localStorage.setItem(lastTeamKey(), id); } catch {}
  touchProject(); paintSheet(); renderMarks(); updateCounts();
}
/** Hộp chọn đội (cho một bước, hoặc giao hàng loạt). Trả về id đội, '' = chưa giao/không rõ, null = hủy. */
function pickTeam(title, cur, note = '') {
  const items = activeTeams(S.project).concat(teamsOf(S.project).filter(x => x.off && x.id === cur));
  return modal({ title, cls: 'tm-pick',
    html: (note ? `<p class="hint-txt">${esc(note)}</p>` : '') + `<div class="tm-list">${items.map(x => `<button class="tm-opt ${x.id === cur ? 'on' : ''}" data-t="${x.id}">${teamDot(x.id, 14)}<b>${esc(x.name)}</b>${x.id === cur ? '<svg><use href="#i-check"/></svg>' : ''}</button>`).join('')}
      <button class="tm-opt ${!cur ? 'on' : ''}" data-t="">${teamDot('', 14)}<b>${esc(t("Chưa giao đội"))}</b>${!cur ? '<svg><use href="#i-check"/></svg>' : ''}</button></div>`,
    buttons: [{ label: t("Hủy"), value: null }],
    onOpen: (box, finish) => box.querySelectorAll('.tm-opt').forEach(b => b.onclick = () => finish(b.dataset.t)) }).then(v => v == null ? null : v);
}
/* ======================= v2.7: NHÂN BẢN / SAO CHÉP BẢN VẼ ======================= */
/** Hộp chọn: chép tới đâu (dup = nhân bản trong dự án này), chép gì (chỉ bản vẽ / kèm điểm, ảnh, đặt lại trạng thái). */
async function copyDialog(dids, dup) {
  const src = S.project; if (!src || !dids.length) return;
  if (dup && !Cloud.canManageDwg(src.id)) { toast(t("Bạn không có quyền thêm bản vẽ trong dự án này")); return; }
  const ms = S.markers.filter(m => dids.includes(m.drawingId)), nPh = ms.reduce((a, m) => a + m.photoIds.length, 0);
  let targets = [];
  if (!dup) {
    targets = (await DB.all('projects')).filter(p => p.id !== src.id && Cloud.canManageDwg(p.id) && !Cloud.isGone(p.id)).sort((a, b) => b.updated - a.updated);
  }
  let last = ''; try { last = localStorage.getItem('pm.copyTo') || ''; } catch {}
  const opt = p => `<option value="${p.id}" ${p.id === last ? 'selected' : ''}>${esc(p.name)}${Cloud.isCloud(p.id) ? ' · ' + esc(t("nhóm")) : ''}</option>`;
  const hasM = ms.length > 0;
  const res = await modal({
    title: dup ? t("Nhân bản bản vẽ") : t("Sao chép bản vẽ sang dự án khác"),
    html: `<p class="cp-sum">${esc(t("{0} bản vẽ · {1} điểm đánh dấu · {2} ảnh", [dids.length, ms.length, nPh]))}</p>
      ${dup ? '' : `<label class="fld"><span>${esc(t("Chép tới dự án"))}</span><select id="cpTo">${targets.map(opt).join('')}<option value="__new" ${targets.length ? '' : 'selected'}>${esc(t("＋ Dự án mới…"))}</option></select></label>`}
      <label class="ck"><input type="radio" name="cpMode" value="dwg" ${dup || !hasM ? 'checked' : ''}><span>${t("<b>Chỉ bản vẽ</b> – không kèm điểm đánh dấu")}</span></label>
      <label class="ck"><input type="radio" name="cpMode" value="marks" ${!dup && hasM ? 'checked' : ''} ${hasM ? '' : 'disabled'}><span>${t("<b>Bản vẽ + toàn bộ điểm đánh dấu</b>")}</span></label>
      <div class="cp-sub" id="cpSub">
        <label class="ck"><input type="checkbox" id="cpPh" ${nPh ? 'checked' : 'disabled'}><span>${esc(t("Kèm ảnh hiện trường ({0} ảnh)", [nPh]))}</span></label>
        <label class="ck"><input type="checkbox" id="cpReset"><span>${esc(t("Đặt lại trạng thái về ban đầu (dùng làm bản theo dõi mới)"))}</span></label>
      </div>
      <p class="cp-note">${esc(t("Mã điểm được đánh số tiếp theo trong dự án đích (VD: dự án đã có VM-05 thì điểm chép sang bắt đầu từ VM-06)."))}</p>`,
    buttons: [{ label: t("Hủy"), value: null }, { label: dup ? t("Nhân bản") : t("Sao chép"), cls: 'primary', value: () => ({
      to: dup ? src.id : $('#cpTo').value, marks: $('input[name=cpMode]:checked').value === 'marks', photos: $('#cpPh').checked, reset: $('#cpReset').checked }) }],
    onOpen: b => {
      const sync = () => { const on = $('input[name=cpMode]:checked', b).value === 'marks'; $('#cpSub', b).style.opacity = on ? 1 : .4; $('#cpSub', b).querySelectorAll('input').forEach(i => { i.disabled = !on || (i.id === 'cpPh' && !nPh); }); };
      b.querySelectorAll('input[name=cpMode]').forEach(r => r.onchange = sync); sync();
    },
  });
  if (!res) return;
  let dst = res.to;
  if (dst === '__new') {
    const name = await promptBox(t("Tên dự án mới"), src.name + t(" (bản sao)"));
    if (!name) return;
    const now = Date.now(), np = { id: uid(), name, code: '', loc: src.loc || '', owner: src.owner || '', to: src.to || '', company: src.company || '', logo: src.logo || '',
      author: src.author || '', signers: src.signers || '', prefix: '', seq: 1, created: now, updated: now, rp: {} };
    await DB.put('projects', np); dst = np.id;
  }
  try { if (!dup) localStorage.setItem('pm.copyTo', dst); } catch {}
  let r;
  try { r = await copyDrawings({ srcPid: src.id, dids, dstPid: dst, marks: res.marks, photos: res.marks && res.photos, reset: res.marks && res.reset, dup }); }
  catch (e) { unbusy(); console.error(e); modal({ title: t("Không sao chép được"), html: esc(e.message || e) }); return; }
  unbusy();
  if (hasLayer('select')) { closeLayer('select'); await sleep(60); }
  if (dup) { await reloadProject(); renderProject(); }
  const dp = await DB.get('projects', dst);
  const team = Cloud.isCloud(dst);
  const msg = [t("Đã chép <b>{0} bản vẽ</b>, <b>{1} điểm</b>, <b>{2} ảnh</b> vào dự án <b>{3}</b>.", [r.dws, r.ms, r.phs, esc(dp?.name || '')]),
    r.miss ? t("<b>{0} ảnh</b> chưa có trên máy này (chưa tải từ máy chủ) nên không chép được.", [r.miss]) : '',
    team ? t("Dự án nhóm: dữ liệu được gửi lên máy chủ khi có mạng; mã điểm do máy chủ cấp (tạm hiện dạng VM-?).") : ''].filter(Boolean).join('<br><br>');
  if (dup) { modal({ title: t("Đã nhân bản"), html: msg }); return; }
  const go = await modal({ title: t("Đã sao chép"), html: msg, buttons: [{ label: t("Ở lại"), value: false }, { label: t("Mở dự án đích"), value: true, cls: 'primary' }] });
  if (go) await openProject(dst);
}
/** Chép bản vẽ (PDF + ảnh thu nhỏ) và – nếu chọn – các điểm, ảnh của chúng sang dự án dstPid với id mới. */
async function copyDrawings({ srcPid, dids, dstPid, marks, photos, reset, dup }) {
  const srcTeam = Cloud.isCloud(srcPid), dstTeam = Cloud.isCloud(dstPid);
  const srcD = (await DB.byIdx('drawings', 'projectId', srcPid)).filter(d => dids.includes(d.id)).sort((a, b) => dids.indexOf(a.id) - dids.indexOf(b.id));
  const srcM = marks ? (await DB.byIdx('markers', 'projectId', srcPid)).filter(m => dids.includes(m.drawingId)) : [];
  // 1) lấy đủ file PDF trước (dự án nhóm: có thể phải tải từ máy chủ) – thiếu thì dừng, chưa ghi gì
  const pdfs = new Map();
  for (const [i, d] of srcD.entries()) {
    busy(t("Đang đọc bản vẽ {0}/{1}…", [i + 1, srcD.length]));
    let blob = (await DB.get('pdfs', d.id))?.blob;
    if (!blob && srcTeam) blob = await Cloud.fetchPdf(d.id, srcPid);
    if (!blob) throw new Error(t("Không tìm thấy file PDF của bản vẽ “{0}”", [d.name]));
    pdfs.set(d.id, blob);
  }
  // ảnh chưa tải về máy này (dự án nhóm) thì tải trước; ảnh nào vẫn thiếu sẽ được đếm ở bước chép
  if (photos && srcTeam) { busy(t("Đang tải ảnh từ máy chủ…")); await Cloud.ensurePhotos(srcPid, srcM.flatMap(m => m.photoIds)); }
  // 2) số tiếp theo của từng loại trong dự án đích (dự án nhóm: để trống, máy chủ cấp khi gửi lên)
  const cnt = {};
  for (const m of await DB.byIdx('markers', 'projectId', dstPid)) cnt[m.cat] = Math.max(cnt[m.cat] || 0, m.n || 0);
  const names = new Set((await DB.byIdx('drawings', 'projectId', dstPid)).map(d => d.name));
  // v2.8: công tác thi công của các điểm Hiện trạng – thêm định nghĩa vào dự án đích nếu chưa có (cần quyền sửa công tác ở đó)
  const srcWorks = worksOf(await DB.get('projects', srcPid)), dstWorks = [...worksOf(await DB.get('projects', dstPid))];
  const canWorks = Cloud.canEditWorks(dstPid); let worksAdded = false;
  const mapWork = wid => {
    if (!wid) return null;
    if (dstWorks.some(w => w.id === wid)) return wid;
    const w = srcWorks.find(x => x.id === wid); if (!w || !canWorks) return null;
    dstWorks.push(JSON.parse(JSON.stringify(w))); worksAdded = true; return wid;
  };
  // v2.13: đội thi công – thêm vào dự án đích nếu chưa có (cùng id, hoặc cùng tên thì dùng đội sẵn có)
  const srcTeams = teamsOf(await DB.get('projects', srcPid)), dstTeams = [...teamsOf(await DB.get('projects', dstPid))];
  let teamsAdded = false; const teamMap = new Map();
  const mapTeam = id => {
    if (!id) return '';
    if (teamMap.has(id)) return teamMap.get(id);
    let r = '';
    if (dstTeams.some(x => x.id === id)) r = id;
    else { const x = srcTeams.find(y => y.id === id), same = x && dstTeams.find(y => normName(y.name) === normName(x.name));
      if (same) r = same.id; else if (x && canWorks) { dstTeams.push({ ...x }); teamsAdded = true; r = id; } }
    teamMap.set(id, r); return r;
  };
  // v2.15: nhóm bản vẽ – nhân bản giữ nhóm; sang dự án khác: nhóm cùng tên, chưa có thì thêm (nếu có quyền sửa nhóm ở đó)
  const srcGroups = groupsOf(await DB.get('projects', srcPid)), dstGroups = [...groupsOf(await DB.get('projects', dstPid))];
  const canGrp = canEditGroups(dstPid); let groupsAdded = false;
  const mapGrp = id => {
    const g = id && srcGroups.find(x => x.id === id); if (!g) return '';
    if (dstGroups.some(x => x.id === id)) return id;
    const same = dstGroups.find(x => normName(x.name) === normName(g.name)); if (same) return same.id;
    if (!canGrp) return '';
    dstGroups.push({ id: g.id, name: g.name }); groupsAdded = true; return g.id;
  };
  const uniq = n => { if (!names.has(n)) { names.add(n); return n; } let i = 2; while (names.has(`${n} (${i})`)) i++; names.add(`${n} (${i})`); return `${n} (${i})`; };
  const out = { dws: 0, ms: 0, phs: 0, miss: 0 };
  let now = Date.now();
  for (const [i, d] of srcD.entries()) {
    busy(t("Đang sao chép bản vẽ {0}/{1}…", [i + 1, srcD.length]));
    let thumb = d.thumb;
    if (!thumb) { const doc = await pdfjsLib.getDocument({ isEvalSupported: false, data: new Uint8Array(await pdfs.get(d.id).arrayBuffer()) }).promise; thumb = await renderPdfThumb(doc); doc.destroy(); }
    const nd = { id: uid(), projectId: dstPid, name: uniq(dup ? d.name + t(" (bản sao)") : d.name), pages: d.pages, thumb, lastPage: 1, created: now++, updated: now, grp: mapGrp(d.grp) };
    await DB.put('pdfs', { id: nd.id, blob: pdfs.get(d.id) });
    await DB.put('drawings', nd); out.dws++;
    for (const m of sortMarks(srcM.filter(x => x.drawingId === d.id))) {
      const nid = uid(), phIds = [];
      if (photos) for (const phId of m.photoIds || []) {
        const ph = await DB.get('photos', phId);
        if (!ph?.blob) { out.miss++; continue; }
        const v = uid();
        const np = { id: uid(), projectId: dstPid, markerId: nid, blob: ph.blob, thumb: ph.thumb || (await compressImage(ph.blob, 360, 0.72)).blob, w: ph.w || 0, h: ph.h || 0,
          name: ph.name || '', created: ph.created || now, cap: ph.cap || '', rev: v, _have: v };
        if (ph.orig) np.orig = ph.orig;
        if (Cloud.user) np.by = Cloud.user.email; else if (ph.by) np.by = ph.by;
        await DB.put('photos', np); phIds.push(np.id); out.phs++;
      }
      const nm = {};
      for (const k in m) if (!/^_/.test(k) && !['id', 'projectId', 'drawingId', 'n', 'photoIds', 'eby', 'sv', 'reps'].includes(k)) nm[k] = m[k]; // v2.11: không mang theo báo cáo đã xuất
      Object.assign(nm, { id: nid, projectId: dstPid, drawingId: nd.id, extra: { ...(m.extra || {}) }, photoIds: phIds, updated: now,
        n: dstTeam ? null : (cnt[m.cat] = (cnt[m.cat] || 0) + 1) });
      if (nm.work) { const w2 = mapWork(nm.work); if (w2) nm.steps = { ...(nm.steps || {}) }; else { delete nm.work; delete nm.steps; } }
      if (reset) { nm.status = flowOf(m.cat)[0]; nm.created = now; if (nm.work) nm.steps = {}; }
      if (nm.team) nm.team = mapTeam(nm.team);
      if (nm.steps) for (const k in nm.steps) if (nm.steps[k]?.team !== undefined) nm.steps[k] = { ...nm.steps[k], team: mapTeam(nm.steps[k].team) };
      if (!nm.by && Cloud.user) { nm.by = Cloud.user.email; nm.byName = Cloud.user.name; }
      await DB.put('markers', nm); out.ms++;
    }
  }
  await setProjectField(dstPid, { updated: Date.now(), ...(worksAdded ? { works: dstWorks } : {}), ...(teamsAdded ? { teams: dstTeams } : {}), ...(groupsAdded ? { groups: dstGroups } : {}) });
  requestPersist();
  return out;
}
$('#pjBack').onclick = () => closeLayer('project');
$('#pjAddDwg').onclick = () => $('#inPdf').click();
$('#pjReport').onclick = () => { const ids = projDwgIds(); if (ids && !ids.length) { toast(t("Không có bản vẽ nào theo bộ lọc")); return; } openReport(ids); };
$('#pjMenu').onclick = () => { const pid = S.project.id, team = Cloud.isCloud(pid); menu([
  ...(Cloud.enabled ? [team ? { label: t("Thành viên & phân quyền"), icon: 'i-users', action: membersDialog } : { label: t("Làm việc nhóm (chia sẻ dự án)…"), icon: 'i-users', action: shareDialog }] : []),
  ...(team && Cloud.canCreate(pid) ? [{ label: t("Phiên bản & khôi phục"), icon: 'i-history', action: versionsDialog }] : []),
  ...(Cloud.canManageDwg(pid) ? [{ label: t("Sửa thông tin dự án"), icon: 'i-edit', action: () => openProjPanel(S.project) }] : []),
  { label: t("Bảng quản lý ghi chú"), icon: 'i-list', action: () => openMgr() },
  { label: t("Công tác thi công ({0})", [worksOf(S.project).length]), icon: 'k-tick', action: worksDialog },
  { label: t("Lập báo cáo PDF"), icon: 'i-export', action: () => openReport() },
  { label: t("Xuất danh sách Excel (.xlsx)"), icon: 'i-list', action: exportXlsx },
  { label: t("Tải ảnh hiện trường"), icon: 'i-dl', action: () => photosDialog(false) },
  { label: t("Sao lưu dự án (.pmk)"), icon: 'i-doc', action: () => backupProject(S.project.id) },
  ...(!team || Cloud.isManager(pid) ? [{ label: t("Đánh số lại các điểm"), icon: 'i-pin', action: renumber }] : []),
  '-',
  { label: t("Xóa dự án"), icon: 'i-trash', danger: true, action: async () => { if (await deleteProjectAsk(S.project)) closeLayer('project'); } },
]); };

async function renderPdfThumb(doc) {
  const page = await doc.getPage(1);
  const vp1 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: 260 / Math.max(vp1.width, vp1.height) });
  const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return canvasToBlob(c, 'image/jpeg', 0.8);
}
async function addDrawings(files) {
  if (!S.project) return;
  let last = null, grp = '';
  // v2.15: dự án đã có nhóm → hỏi nhóm cho các bản vẽ sắp thêm (mặc định nhóm lần trước)
  if (groupsOf(S.project).length) {
    const r = await pickGroup({ title: files.length > 1 ? t("Thêm {0} bản vẽ vào nhóm", [files.length]) : t("Thêm bản vẽ vào nhóm"), cur: S.lastGrp?.[S.project.id] ?? '', ok: t("Thêm bản vẽ") });
    if (r === null) return;
    grp = r; S.lastGrp = { ...(S.lastGrp || {}), [S.project.id]: r };
  }
  for (const [i, file] of files.entries()) {
    busy(t("Đang thêm bản vẽ {0}/{1}…", [i + 1, files.length]));
    try {
      const buf = await file.arrayBuffer();
      const doc = await pdfjsLib.getDocument({ isEvalSupported: false, data: new Uint8Array(buf.slice(0)) }).promise;
      const thumb = await renderPdfThumb(doc);
      const id = uid(), now = Date.now() + i;
      await DB.put('pdfs', { id, blob: new Blob([buf], { type: 'application/pdf' }) });
      const d = { id, projectId: S.project.id, name: file.name.replace(/\.pdf$/i, ''), pages: doc.numPages, thumb, lastPage: 1, created: now, updated: now, grp };
      await DB.put('drawings', d); S.drawings.push(d); last = d;
      doc.destroy();
    } catch (err) {
      console.error(err);
      await modal({ title: t("Không mở được PDF"), html: `<b>${esc(file.name)}</b><br>` + esc(err?.name === 'PasswordException' ? t("File PDF có mật khẩu – hãy gỡ mật khẩu trước.") : (err?.message || err)) });
    }
  }
  $('#dwgFind').value = ''; // v2.18: bỏ ô tìm để thấy bản vẽ vừa thêm
  unbusy(); touchProject(); renderProject(); requestPersist();
  if (files.length === 1 && last) openDrawing(last.id);
}
$('#inPdf').addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) addDrawings(fs); });

let touchTimer;
function touchProject() {
  clearTimeout(touchTimer);
  touchTimer = setTimeout(() => { if (S.project) { S.project.updated = Date.now(); DB.put('projects', S.project); } }, 400);
}

/* ======================= VIEWER ======================= */
const stage = $('#stage'), content = $('#content'), cvBase = $('#cvBase'), cvDetail = $('#cvDetail'), mkLayer = $('#mkLayer'), geo = $('#geoLayer');
const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
const dwgMarkers = () => S.markers.filter(m => m.drawingId === S.drawing?.id);

async function openDrawing(did, page) {
  busy(t("Đang tải bản vẽ…"));
  try {
    const d = S.drawings.find(x => x.id === did); let rec = await DB.get('pdfs', did);
    if (d && !rec && Cloud.isCloud(S.project.id)) { busy(t("Đang tải bản vẽ từ máy chủ…")); rec = { blob: await Cloud.fetchPdf(did, S.project.id) }; }
    if (!d || !rec) throw new Error(t("Không tìm thấy dữ liệu bản vẽ"));
    if (S.doc && S.drawing?.id !== did) { try { S.doc.destroy(); } catch {} S.doc = null; }
    S.drawing = d; S.pdfBlob = rec.blob;
    if (!S.doc) S.doc = await pdfjsLib.getDocument({ isEvalSupported: false, data: new Uint8Array(await rec.blob.arrayBuffer()) }).promise;
    S.addMode = false; S.moveId = null; S.cur = null; S.quick = null; $('#btnQuick').classList.remove('on');
    $('#vTitle').textContent = d.name; $('#vSub').textContent = S.project.name;
    $('#btnThumbs').classList.toggle('on', S.showThumbs);
    showScreen('viewer');
    if (!hasLayer('viewer')) pushLayer('viewer', closeViewer);
    setAddMode(false); updateCounts(); updateFilterUI();
    $('#btnAdd').hidden = !Cloud.canCreate(S.project.id);
    updateQuickBtn();
    await gotoPage(clamp(page || d.lastPage || 1, 1, S.doc.numPages));
  } catch (err) { console.error(err); modal({ title: t("Lỗi"), html: esc(err.message || err) }); }
  finally { unbusy(); }
}
function closeViewer() {
  if (S.quick) setQuick(null);
  $('#snack').hidden = true;
  setAddMode(false); setMoveMode(null); cancelRenders();
  try { S.doc?.destroy(); } catch {}
  S.doc = null; S.page = null; S.drawing = null; S.base = null;
  showScreen('project'); renderProject();
  if (MG.back) { MG.back = false; setTimeout(() => openMgr(true), 30); } // v2.9: mở từ Bảng quản lý → quay lại bảng
}

let renderGen = 0, baseTask = null, detailTask = null, detailTimer = null;
function cancelRenders() {
  renderGen++;
  try { baseTask?.cancel(); } catch {} try { detailTask?.cancel(); } catch {}
  baseTask = detailTask = null; clearTimeout(detailTimer);
}
async function gotoPage(n, opts = {}) {
  if (!S.doc) return;
  n = clamp(n, 1, S.doc.numPages);
  cancelRenders();
  const gen = renderGen;
  S.pageNum = n; $('#pageLoading').hidden = false;
  const page = await S.doc.getPage(n);
  if (gen !== renderGen) return;
  S.page = page; S.baseRes = 0; layoutBase();
  if (!opts.keepView) fitView();
  cvDetail.style.display = 'none';
  if (n === 1 && S.drawing.thumb) paintThumbPlaceholder(gen);
  else { const ctx = cvBase.getContext('2d'); cvBase.width = 8; cvBase.height = 8; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 8, 8); }
  renderMarks(); updatePager();
  if (S.drawing.lastPage !== n) { S.drawing.lastPage = n; DB.put('drawings', S.drawing); }
  await renderBase(gen);
  scheduleDetail(250);
}
async function paintThumbPlaceholder(gen) {
  try {
    const img = await loadImage(S.drawing.thumb);
    if (gen !== renderGen || S.baseRes > 0.01) return;
    cvBase.width = img.naturalWidth; cvBase.height = img.naturalHeight; cvBase.getContext('2d').drawImage(img, 0, 0);
  } catch {}
}
function layoutBase() {
  const W = stage.clientWidth, H = stage.clientHeight;
  const vp1 = S.page.getViewport({ scale: 1 });
  const fit = Math.min((W - 20) / vp1.width, (H - 20) / vp1.height);
  S.base = { fit, w: vp1.width * fit, h: vp1.height * fit, vp: S.page.getViewport({ scale: fit }) };
  content.style.width = S.base.w + 'px'; content.style.height = S.base.h + 'px';
  cvBase.style.width = S.base.w + 'px'; cvBase.style.height = S.base.h + 'px';
  geo.setAttribute('width', S.base.w); geo.setAttribute('height', S.base.h);
  geo.style.width = S.base.w + 'px'; geo.style.height = S.base.h + 'px';
  geo.setAttribute('viewBox', `0 0 ${S.base.w} ${S.base.h}`);
}
/** Two passes: a quick low-res draw so the drawing appears at once, then a sharper one. */
async function renderBase(gen) {
  const page = S.page, b = S.base, area = b.w * b.h;
  const passes = [Math.min(1, Math.sqrt(1.2e6 / area)), Math.min(DPR() * 1.25, 4096 / Math.max(b.w, b.h), Math.sqrt(4e6 / area))];
  for (const [i, k] of passes.entries()) {
    if (i === 1 && k <= passes[0] * 1.05) break;
    const vp = page.getViewport({ scale: b.fit * k });
    const off = document.createElement('canvas'); off.width = Math.floor(vp.width); off.height = Math.floor(vp.height);
    const ctx = off.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, off.width, off.height);
    try { baseTask = page.render({ canvasContext: ctx, viewport: vp }); await baseTask.promise; }
    catch (e) { if (e?.name !== 'RenderingCancelledException') console.warn(e); return; }
    finally { baseTask = null; }
    if (gen !== renderGen) return;
    cvBase.width = off.width; cvBase.height = off.height; cvBase.getContext('2d').drawImage(off, 0, 0);
    S.baseRes = k;
    if (i === 0) { $('#pageLoading').hidden = false; }
  }
  $('#pageLoading').hidden = true;
}
function scheduleDetail(ms = 260) { clearTimeout(detailTimer); detailTimer = setTimeout(renderDetail, ms); }
async function renderDetail() {
  if (!S.page || !S.base) return;
  const { s, tx, ty } = S.view, b = S.base, eff = s * DPR();
  if (eff <= S.baseRes * 1.15) { cvDetail.style.display = 'none'; return; }
  const W = stage.clientWidth, H = stage.clientHeight;
  const x0 = clamp(-tx / s, 0, b.w), y0 = clamp(-ty / s, 0, b.h), x1 = clamp((W - tx) / s, 0, b.w), y1 = clamp((H - ty) / s, 0, b.h);
  if (x1 - x0 < 1 || y1 - y0 < 1) return;
  let k = eff;
  if ((x1 - x0) * (y1 - y0) * k * k > 4.5e6) k = Math.sqrt(4.5e6 / ((x1 - x0) * (y1 - y0)));
  try { detailTask?.cancel(); } catch {}
  const gen = renderGen, page = S.page, vp = page.getViewport({ scale: b.fit * k });
  const off = document.createElement('canvas'); off.width = Math.ceil((x1 - x0) * k); off.height = Math.ceil((y1 - y0) * k);
  const ctx = off.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, off.width, off.height);
  const task = page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -x0 * k, -y0 * k] });
  detailTask = task;
  try { await task.promise; } catch { return; }
  if (detailTask === task) detailTask = null;
  if (gen !== renderGen || page !== S.page) return;
  cvDetail.width = off.width; cvDetail.height = off.height; cvDetail.getContext('2d').drawImage(off, 0, 0);
  Object.assign(cvDetail.style, { display: 'block', left: x0 + 'px', top: y0 + 'px', width: (x1 - x0) + 'px', height: (y1 - y0) + 'px' });
}

/* ---------- view transform ---------- */
const MIN_S = 0.5, MAX_S = 40;
function applyView() {
  const { s, tx, ty } = S.view;
  content.style.transform = `translate(${tx}px,${ty}px) scale(${s})`;
  content.style.setProperty('--inv', 1 / s);
  // v2.13: ký hiệu to/nhỏ theo mức phóng (căn bậc hai) – thu nhỏ bản vẽ thì ký hiệu nhỏ lại, phóng to thì lớn dần, có giới hạn
  const f = mkFactor(s);
  content.style.setProperty('--mk', f / s);
  content.style.setProperty('--mkr', 1 / f);
}
const MK_SIZES = { s: 0.8, m: 1, l: 1.25 };
function mkFactor(s) {
  const b = S.base; if (!b) return 1;
  return clamp(Math.sqrt(Math.max(b.w, b.h) * s / 1500), 0.55, 1.3) * (MK_SIZES[S.mkSize] || 1);
}
function clampView() {
  const W = stage.clientWidth, H = stage.clientHeight, v = S.view, b = S.base, cw = b.w * v.s, ch = b.h * v.s, m = 60;
  v.tx = cw <= W ? (W - cw) / 2 : clamp(v.tx, W - cw - m, m);
  v.ty = ch <= H ? (H - ch) / 2 : clamp(v.ty, H - ch - m, m);
}
const fitTarget = () => { const W = stage.clientWidth, H = stage.clientHeight; return { s: 1, tx: (W - S.base.w) / 2, ty: (H - S.base.h) / 2 }; };
function fitView() { S.view = fitTarget(); applyView(); }
function zoomAt(sx, sy, ns) {
  const v = S.view; ns = clamp(ns, MIN_S, MAX_S);
  const bx = (sx - v.tx) / v.s, by = (sy - v.ty) / v.s;
  v.s = ns; v.tx = sx - bx * ns; v.ty = sy - by * ns; clampView(); applyView();
}
let animId = 0;
function animateView(target, ms = 260) {
  const from = { ...S.view }, t0 = performance.now(), id = ++animId;
  return new Promise(res => {
    const step = now => {
      if (id !== animId) return res();
      const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      S.view.s = from.s + (target.s - from.s) * e; S.view.tx = from.tx + (target.tx - from.tx) * e; S.view.ty = from.ty + (target.ty - from.ty) * e;
      applyView();
      if (k < 1) requestAnimationFrame(step); else { scheduleDetail(0); res(); }
    };
    requestAnimationFrame(step);
  });
}
function focusBase(bx, by, s, fx = 0.5, fy = 0.5) {
  const W = stage.clientWidth, H = stage.clientHeight;
  return animateView({ s, tx: W * fx - bx * s, ty: H * fy - by * s });
}

/* ---------- gestures (pan / pinch / tap / draw) ---------- */
const ptrs = new Map();
let gest = null, lastTap = { t: 0, x: 0, y: 0 };
const stagePt = e => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY }; };
const screenToBase = p => { const v = S.view; return { x: (p.x - v.tx) / v.s, y: (p.y - v.ty) / v.s }; };
const clampBase = bp => ({ x: clamp(bp.x, 0, S.base.w), y: clamp(bp.y, 0, S.base.h) });
const insideBase = bp => bp.x >= 0 && bp.y >= 0 && bp.x <= S.base.w && bp.y <= S.base.h;
function drawKind() {
  if (S.moveId) { const m = S.markers.find(x => x.id === S.moveId); return m?.kind || 'point'; }
  return S.addMode ? S.tool.kind : null;
}
function startPan(p) { gest = { type: 'pan', sx: p.x, sy: p.y, tx0: S.view.tx, ty0: S.view.ty, t: Date.now(), moved: false, p }; }
stage.addEventListener('pointerdown', e => {
  if (!S.base || e.target.closest('.hint,.filter-bar,.tm-leg')) return;
  stage.setPointerCapture(e.pointerId);
  const p = stagePt(e); ptrs.set(e.pointerId, p);
  const dk = drawKind();
  if (ptrs.size === 1) {
    if (dk && dk !== 'point') {
      const bp = screenToBase(p);
      if (!insideBase(bp)) { toast(t("Hãy bắt đầu kéo trong trang bản vẽ")); ptrs.delete(e.pointerId); return; }
      gest = { type: 'draw', a: bp, b: bp, p0: p };
      drawDraft(dk, bp, bp);
    } else startPan(p);
  } else if (ptrs.size === 2) {
    clearDraft();
    const [a, b] = [...ptrs.values()];
    gest = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, v0: { ...S.view } };
  }
});
stage.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId) || !gest) return;
  const p = stagePt(e); ptrs.set(e.pointerId, p);
  if (gest.type === 'draw' && ptrs.size === 1) {
    gest.b = clampBase(screenToBase(p)); drawDraft(drawKind(), gest.a, gest.b);
  } else if (gest.type === 'pan' && ptrs.size === 1) {
    const dx = p.x - gest.sx, dy = p.y - gest.sy;
    if (!gest.moved && Math.hypot(dx, dy) > 8) gest.moved = true;
    if (gest.moved) { S.view.tx = gest.tx0 + dx; S.view.ty = gest.ty0 + dy; clampView(); applyView(); }
  } else if (gest.type === 'pinch' && ptrs.size >= 2) {
    const [a, b] = [...ptrs.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, v0 = gest.v0;
    const ns = clamp(v0.s * d / gest.d0, MIN_S, MAX_S), bx = (gest.mx - v0.tx) / v0.s, by = (gest.my - v0.ty) / v0.s;
    S.view.s = ns; S.view.tx = mx - bx * ns; S.view.ty = my - by * ns; clampView(); applyView();
  }
});
function endPointer(e) {
  if (!ptrs.has(e.pointerId)) return;
  const p = ptrs.get(e.pointerId); ptrs.delete(e.pointerId);
  if (gest?.type === 'draw' && ptrs.size === 0) {
    const g = gest; gest = null; clearDraft();
    if (e.type === 'pointerup') finishDraw(g, p);
  } else if (gest?.type === 'pan' && ptrs.size === 0) {
    if (!gest.moved && Date.now() - gest.t < 600 && e.type === 'pointerup') handleTap(p);
    gest = null; scheduleDetail();
  } else if (gest?.type === 'pinch') {
    if (ptrs.size === 1) { startPan([...ptrs.values()][0]); gest.moved = true; }
    else if (ptrs.size === 0) gest = null;
    if (S.view.s < 1) animateView(fitTarget());
    scheduleDetail();
  }
}
stage.addEventListener('pointerup', endPointer);
stage.addEventListener('pointercancel', endPointer);
stage.addEventListener('wheel', e => {
  if (!S.base) return; e.preventDefault();
  const p = stagePt(e); zoomAt(p.x, p.y, S.view.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022))); scheduleDetail();
}, { passive: false });
stage.addEventListener('contextmenu', e => e.preventDefault());

const toPdf = bp => S.base.vp.convertToPdfPoint(bp.x, bp.y);
function finishDraw(g, p) {
  const kind = drawKind(), dist = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y) * S.view.s;
  let a = g.a, b = g.b, box = null;
  if (dist < 14) {
    if (kind === 'arrow') { toast(t("Kéo từ chỗ đặt ký hiệu đến vị trí cần chỉ")); return; }
    if (kind === 'tick') box = tickBoxAt(g.a);
    else { const h = 40 / S.view.s; a = clampBase({ x: g.a.x - h, y: g.a.y - h * 0.7 }); b = clampBase({ x: g.a.x + h, y: g.a.y + h * 0.7 }); }
  }
  // arrow: drag start = tail (symbol) → end = tip (target). Stored as x,y = tip; x2,y2 = tail.
  const [px, py] = box ? box[0] : toPdf(kind === 'arrow' ? b : a), [qx, qy] = box ? box[1] : toPdf(kind === 'arrow' ? a : b);
  if (kind === 'tick' && !box) { try { localStorage.setItem('pm.tickSz', JSON.stringify([Math.abs(qx - px), Math.abs(qy - py)])); } catch {} }
  if (S.moveId) {
    const m = S.markers.find(x => x.id === S.moveId);
    Object.assign(m, { x: px, y: py, x2: qx, y2: qy, page: S.pageNum });
    saveMarker(m); setMoveMode(null); renderMarks(); openSheet(m); toast(t("Đã vẽ lại {0}", [markCode(m)]));
  } else createMark({ kind, x: px, y: py, x2: qx, y2: qy });
}
/** v2.7: chạm (không kéo) với dấu tick: khung cùng cỡ dấu tick vẽ gần nhất (đang dời thì giữ cỡ của nó), tâm tại chỗ chạm. Đơn vị PDF. */
function tickBoxAt(bp) {
  const [cx, cy] = toPdf(bp);
  let w, h;
  const mv = S.moveId && S.markers.find(x => x.id === S.moveId);
  if (mv && mv.x2 != null) { w = Math.abs(mv.x2 - mv.x); h = Math.abs(mv.y2 - mv.y); }
  else { try { [w, h] = JSON.parse(localStorage.getItem('pm.tickSz') || 'null') || []; } catch {} }
  if (!(w > 0 && h > 0)) w = h = 30 / S.view.s / S.base.fit; // ~30 px trên màn hình
  return [[cx - w / 2, cy - h / 2], [cx + w / 2, cy + h / 2]];
}
function handleTap(p) {
  const hit = document.elementFromPoint(p.cx, p.cy)?.closest?.('.mk,.mk-hit');
  const bp = screenToBase(p);
  if (S.moveId) {
    if (!insideBase(bp)) { toast(t("Hãy chạm vào trong trang bản vẽ")); return; }
    const m = S.markers.find(x => x.id === S.moveId);
    const [px, py] = toPdf(bp);
    Object.assign(m, { x: px, y: py, page: S.pageNum });
    saveMarker(m); setMoveMode(null); renderMarks(); openSheet(m); toast(t("Đã chuyển {0} tới vị trí mới", [markCode(m)]));
    return;
  }
  if (S.addMode) {
    if (!insideBase(bp)) { toast(t("Hãy chạm vào trong trang bản vẽ")); return; }
    const [px, py] = toPdf(bp); createMark({ kind: 'point', x: px, y: py }); return;
  }
  if (S.quick && hit) { const m = S.markers.find(x => x.id === hit.dataset.id); if (m) quickTick(m); return; }
  if (hit) { const m = S.markers.find(x => x.id === hit.dataset.id); if (m) openSheet(m); return; }
  const now = Date.now();
  if (now - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30) {
    lastTap.t = 0;
    const W = stage.clientWidth, H = stage.clientHeight;
    if (S.view.s >= 6) animateView(fitTarget()); else focusBase(bp.x, bp.y, S.view.s * 2.5, p.x / W, p.y / H);
    return;
  }
  lastTap = { t: now, x: p.x, y: p.y };
  if (S.cur) closeLayer('sheet');
}

/* ---------- v2.8: Tick nhanh – chạm ký hiệu Hiện trạng để xong bước kế tiếp của công tác đang chọn ---------- */
function updateQuickBtn() {
  const b = $('#btnQuick'); if (!b || !S.project) return;
  b.hidden = !activeWorks(S.project).length || !Cloud.canTick(S.project.id);
  if (b.hidden && S.quick) setQuick(null);
}
function setQuick(wid) {
  S.quick = wid || null;
  $('#btnQuick').classList.toggle('on', !!S.quick);
  if (S.quick) {
    if (S.addMode) setAddMode(false);
    if (S.moveId) setMoveMode(null);
    if (S.cur && !sheet.hidden) closeLayer('sheet');
    const w = worksOf(S.project).find(x => x.id === S.quick), many = activeWorks(S.project).length > 1;
    setHint(t("<b>Tick nhanh</b> · {0}", [esc(w?.name || '')]) + `<small>${esc(t("Chạm ký hiệu Hiện trạng để xong bước kế tiếp"))}</small>`,
      [...(many ? [{ label: t("Đổi"), action: pickQuick }] : []), { label: t("Tắt"), action: () => setQuick(null) }]);
    $('#hint').classList.add('quick');
  } else { setHint(null); $('#hint').classList.remove('quick'); }
  renderMarks();
}
function pickQuick() {
  const ws = activeWorks(S.project);
  if (ws.length === 1) { setQuick(ws[0].id); return; }
  menu(ws.map(w => ({ label: `${w.name} (${stepsTxt(w)})`, icon: 'k-tick', action: () => setQuick(w.id) })));
}
$('#btnQuick').onclick = () => S.quick ? setQuick(null) : pickQuick();
async function quickTick(m) {
  const w = worksOf(S.project).find(x => x.id === S.quick);
  if (!(m.cat === WORK_CAT && m.work === S.quick)) { toast(t("{0} không thuộc công tác “{1}”", [markCode(m), w?.name || ''])); return; }
  const p = workProg(m);
  if (!p?.next) { toast(t("{0} đã xong đủ {1} bước", [markCode(m), p?.total || 0])); return; }
  const before = { steps: { ...(m.steps || {}) }, status: m.status }, stepName = p.next.name;
  if (!await tickStep(m, p.next.id, todayISO())) return;
  renderMarks(); updateCounts();
  mkLayer.querySelector(`.mk[data-id="${m.id}"]`)?.classList.add('flash');
  snack(t("{0} xong “{1}” · {2}", [markCode(m), stepName, progTxt(m)]), t("Hoàn tác"), async () => {
    m.steps = before.steps; m.status = before.status; await saveMarker(m); renderMarks(); updateCounts(); toast(t("Đã hoàn tác {0}", [markCode(m)]));
  });
}
let snackTimer;
function snack(msg, label, action, ms = 6000) {
  const el = $('#snack'); $('#snackTxt').textContent = msg; $('#snackBtn').textContent = label;
  $('#snackBtn').onclick = () => { el.hidden = true; clearTimeout(snackTimer); action(); };
  el.hidden = false; clearTimeout(snackTimer); snackTimer = setTimeout(() => { el.hidden = true; }, ms);
}

/* ---------- marks: geometry & rendering ---------- */
const NS = 'http://www.w3.org/2000/svg';
const vpt = (x, y) => { const [a, b] = S.base.vp.convertToViewportPoint(x, y); return [a, b]; };
/** Display (base) geometry for a mark: anchor of symbol, and shape points. */
function markGeom(m, toDisp) {
  const a = toDisp(m.x, m.y);
  if (m.kind === 'rect' || m.kind === 'cloud' || m.kind === 'tick') {
    const b = toDisp(m.x2, m.y2), poly = rectPoly(a, b);
    return { poly, anchor: [poly[1][0], poly[1][1]], tick: m.kind === 'tick' };
  }
  if (m.kind === 'arrow') { const b = toDisp(m.x2, m.y2); return { tip: a, tail: b, anchor: b }; }
  return { anchor: a, point: a };
}
/* v2.12: bộ lọc thêm sts (bước trạng thái cụ thể), owners (nhiều người; '' = chưa giao), due ('over' quá hạn | 'soon' đến hạn trong 7 ngày | 'none' chưa đặt hạn),
   rep ('none' chưa xuất | 'any' đã xuất | 'r:<id báo cáo>'), photo ('yes' | 'no'). Thay cho owner (một người) và over (quá hạn) của bản cũ. */
const emptyFilter = () => ({ cats: [], st: 'all', sts: [], owners: [], by: '', due: '', rep: '', photo: '', dmode: 'all', dby: 'c', dfrom: '', dto: '', dwgs: [], grps: [], work: '', step: '', teams: [], tmode: 'main', toth: '' });
const stKey = m => ST[m.status] ? m.status : flowOf(m.cat)[0];
const isDueSoon = m => { if (!m.due || isClosed(m)) return false; const td = todayISO(); return m.due >= td && m.due <= isoDay(Date.now() + 7 * DAY); };
const dayStart = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const isoDay = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** [from, to) in ms for the "recorded date" filter, or null when not filtering by date. */
// v2.14: f.dby – 'c' = theo ngày tạo (m.created, như cũ) | 'u' = theo lần cập nhật gần nhất (m.updated – mọi lần sửa: nội dung, trạng thái, tick bước, ảnh, đội, xuất báo cáo…)
const dateOf = (m, f) => f.dby === 'u' ? (m.updated || m.created || 0) : (m.created || 0);
function dateRange(f) {
  const today = dayStart();
  switch (f.dmode) {
    case 'today': return [today, today + DAY];
    case 'yest': return [today - DAY, today];
    case '7': return [today - 6 * DAY, today + DAY];
    case '30': return [today - 29 * DAY, today + DAY];
    case 'range': {
      if (!f.dfrom && !f.dto) return null;
      let a = f.dfrom ? dayStart(new Date(f.dfrom + 'T00:00')) : -Infinity, b = f.dto ? dayStart(new Date(f.dto + 'T00:00')) + DAY : Infinity;
      if (a >= b) [a, b] = [b - DAY, a + DAY]; // dates entered the wrong way round
      return [a, b];
    }
    default: return null;
  }
}
const passFilter = m => {
  const f = S.filter;
  const dr = dateRange(f); if (dr) { const d = dateOf(m, f); if (!(d >= dr[0] && d < dr[1])) return false; }
  if (f.cats.length && !f.cats.includes(m.cat)) return false;
  if (f.st === 'open' && isClosed(m)) return false;
  if (f.st === 'closed' && !isClosed(m)) return false;
  if (f.sts?.length && !f.sts.includes(stKey(m))) return false;
  if (f.owners?.length && !f.owners.includes((m.owner || '').trim())) return false;
  if (f.by && (m.by || '') !== f.by) return false;
  if (f.due === 'over' && !isOverdue(m)) return false;
  if (f.due === 'soon' && !isDueSoon(m)) return false;
  if (f.due === 'none' && m.due) return false;
  if (f.photo === 'yes' && !m.photoIds?.length) return false;
  if (f.photo === 'no' && m.photoIds?.length) return false;
  if (f.rep) { const rs = repsOf(m); if (f.rep === 'none' ? rs.length : f.rep === 'any' ? !rs.length : !rs.some(x => 'r:' + x.id === f.rep)) return false; }
  if (f.work && !(m.cat === WORK_CAT && m.work === f.work)) return false; // v2.8: theo công tác thi công
  if (f.work && f.step && !!m.steps?.[f.step] !== optStepId(f.work, f.step)) return false; // … và chưa xong bước này (v2.20: bước “nếu có” → có làm bước này)
  // v2.13: đội thi công – teams: id đội ('' = chưa giao); tmode 'main' = đội phụ trách, 'any' = có tham gia làm; toth = có bước do đội khác làm
  if (f.teams?.length && !(m.cat === WORK_CAT && f.teams.some(x => x === '' ? !markTeam(m) : f.tmode === 'any' ? teamsIn(m).includes(x) : markTeam(m) === x))) return false;
  if (f.toth && !hasOther(m)) return false;
  return true;
};
/** proj = true: màn hình dự án (thống kê, danh sách toàn dự án) – thêm điều kiện "bản vẽ". Trong một bản vẽ thì bỏ qua điều kiện này. */
const filterActive = (proj = false) => { const f = S.filter; return !!(f.cats.length || f.st !== 'all' || f.sts?.length || f.owners?.length || f.by || f.due || f.rep || f.photo || dateRange(f) || f.work || f.teams?.length || f.toth || (proj && (f.dwgs?.length || f.grps?.length))); };
const passGrp = did => !S.filter.grps?.length || S.filter.grps.includes(grpOf(S.drawings.find(d => d.id === did))); // v2.15
const passProj = m => (!S.filter.dwgs?.length || S.filter.dwgs.includes(m.drawingId)) && passGrp(m.drawingId) && passFilter(m);
/** bản vẽ theo bộ lọc của dự án (bản vẽ + nhóm) – null = không lọc */
const projDwgIds = () => (S.filter.dwgs?.length || S.filter.grps?.length) ? S.drawings.filter(d => (!S.filter.dwgs?.length || S.filter.dwgs.includes(d.id)) && passGrp(d.id)).map(d => d.id) : null;
function svgEl(tag, attrs) { const el = document.createElementNS(NS, tag); for (const k in attrs) el.setAttribute(k, attrs[k]); return el; }
/** v2.13: chế độ tô màu trên bản vẽ – 'st' theo trạng thái (mặc định) | 'team' theo đội (chỉ khi dự án có đội) */
const teamMode = () => S.colorBy === 'team' && teamsOf(S.project).length > 0;
function updateColorBtn() {
  const b = $('#btnColorBy'); if (!b) return;
  b.hidden = !teamsOf(S.project).length; b.classList.toggle('on', teamMode());
}
/** điểm có bị làm mờ khi chọn một dòng trong chú giải không (solo: id đội, '' = chưa giao, '!o' = có đội khác làm) */
function soloDim(m) {
  const so = S.teamSolo; if (so == null) return false;
  if (m.cat !== WORK_CAT) return true;
  if (so === '!o') return !hasOther(m);
  if (so === '') return !!markTeam(m);
  return !teamsIn(m).includes(so);
}
function renderLegend(items) {
  const box = $('#teamLegend'); if (!box) return;
  if (!teamMode()) { box.hidden = true; return; }
  const ht = items.filter(m => m.cat === WORK_CAT), rows = [];
  for (const x of teamsOf(S.project)) {
    const main = ht.filter(m => markTeam(m) === x.id).length, part = ht.filter(m => markTeam(m) !== x.id && teamsIn(m).includes(x.id)).length;
    if (!main && !part && x.off) continue;
    rows.push(`<button class="tl-r ${S.teamSolo === x.id ? 'on' : ''}" data-s="${x.id}">${teamDot(x.id, 12)}<span>${esc(x.name)}</span><b>${main}</b>${part ? `<small>${esc(t("+{0} tham gia", [part]))}</small>` : ''}</button>`);
  }
  const none = ht.filter(m => !markTeam(m)).length, oth = ht.filter(hasOther).length;
  rows.push(`<button class="tl-r ${S.teamSolo === '' ? 'on' : ''}" data-s="">${teamDot('', 12)}<span>${esc(t("Chưa giao"))}</span><b>${none}</b></button>`);
  rows.push(`<button class="tl-r ${S.teamSolo === '!o' ? 'on' : ''}" data-s="!o"><i class="tm-dot" style="width:12px;height:12px;background:${OTHER_COL}"></i><span>${esc(t("Có đội khác làm"))}</span><b>${oth}</b></button>`);
  box.innerHTML = `<button class="tl-h" id="tlMin"><span>${esc(t("Theo đội · {0} điểm HT", [ht.length]))}</span><svg><use href="#i-${S.legMin ? 'down' : 'up'}"/></svg></button>` + (S.legMin ? '' : `<div class="tl-b">${rows.join('')}<small class="tl-n">${esc(t("Số đậm: phụ trách · +tham gia: làm một số bước"))}</small></div>`);
  box.hidden = false;
  $('#tlMin', box).onclick = () => { S.legMin = !S.legMin; try { localStorage.setItem('pm.legMin', S.legMin ? '1' : ''); } catch {} renderLegend(items); };
  box.querySelectorAll('.tl-r').forEach(b => b.onclick = () => { S.teamSolo = S.teamSolo === b.dataset.s ? null : b.dataset.s; renderMarks(); });
}
function toggleColorBy() {
  S.colorBy = teamMode() ? 'st' : 'team'; S.teamSolo = null;
  try { localStorage.setItem('pm.colorBy', S.colorBy); } catch {}
  renderMarks();
  toast(teamMode() ? t("Tô màu Hiện trạng theo đội") : t("Tô màu theo trạng thái"));
}
function renderMarks() {
  if (!S.base) return;
  mkLayer.innerHTML = ''; geo.innerHTML = '';
  updateColorBtn();
  const tmode = teamMode(); if (!tmode) S.teamSolo = null;
  const items = dwgMarkers().filter(m => m.page === S.pageNum && (passFilter(m) || m.id === S.cur?.id)).map(m => ({ m, g: markGeom(m, vpt) }))
    .sort((p, q) => p.g.anchor[1] - q.g.anchor[1]);
  const frag = document.createDocumentFragment();
  for (const { m, g } of items) {
    const tmHT = tmode && m.cat === WORK_CAT;
    const col = tmHT ? (markTeam(m) ? teamColor(markTeam(m)) : '#64748b') : stOf(m).color;
    if (g.tick) {
      const p0 = g.poly[0], w = g.poly[2][0] - p0[0], h = g.poly[2][1] - p0[1], sw = Math.max(0.6, Math.min(w, h) * 0.13), d = tickD(g.poly);
      if (S.cur?.id === m.id) geo.appendChild(svgEl('path', { d: `M ${g.poly.map(q => q.join(' ')).join(' L ')} Z`, class: 'tkbox' }));
      geo.appendChild(svgEl('path', { d, class: 'tkh', 'stroke-width': (sw + Math.max(0.8, sw * 0.7)).toFixed(2) }));
      geo.appendChild(svgEl('path', { d, class: 'tkl', stroke: col, 'stroke-width': sw.toFixed(2) }));
      const hit = document.createElement('div'); hit.className = 'mk-hit'; hit.dataset.id = m.id;
      Object.assign(hit.style, { left: p0[0] + 'px', top: p0[1] + 'px', width: w + 'px', height: h + 'px' });
      frag.appendChild(hit);
    } else if (g.poly) {
      const d = m.kind === 'cloud' ? segsToD(cloudSegs(g.poly, clamp(Math.min(g.poly[2][0] - g.poly[0][0], g.poly[2][1] - g.poly[0][1]) / 3.5, 3, 22)))
        : `M ${g.poly.map(p => p.join(' ')).join(' L ')} Z`;
      geo.appendChild(svgEl('path', { d, class: 'halo' }));
      geo.appendChild(svgEl('path', { d, class: 'g fillv', stroke: col, fill: col }));
    } else if (g.tip) {
      const d = `M ${g.tail.join(' ')} L ${g.tip.join(' ')}`;
      geo.appendChild(svgEl('path', { d, class: 'halo' }));
      geo.appendChild(svgEl('path', { d, class: 'g', stroke: col }));
      const ah = document.createElement('div'); ah.className = 'ah';
      ah.style.left = g.tip[0] + 'px'; ah.style.top = g.tip[1] + 'px';
      ah.style.setProperty('--a', Math.atan2(g.tip[1] - g.tail[1], g.tip[0] - g.tail[0]) + 'rad');
      ah.innerHTML = `<svg viewBox="-16 -9 18 18"><path d="M 2 0 L -14 -7.5 L -10 0 L -14 7.5 Z" fill="${col}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
      frag.appendChild(ah);
    }
    const el = document.createElement('div');
    el.className = 'mk ' + (m.kind === 'point' ? 'pt' : m.kind === 'tick' ? 'tk' : 'an') + (S.cur?.id === m.id ? ' sel' : '');
    el.dataset.id = m.id;
    el.style.left = g.anchor[0] + 'px'; el.style.top = g.anchor[1] + 'px';
    if (g.tick) el.style.setProperty('--tk', (Math.min(g.poly[2][0] - g.poly[0][0], g.poly[2][1] - g.poly[0][1]) * 0.55 / 20 * (MK_SIZES[S.mkSize] || 1)).toFixed(4));
    const lbl = nLabel(m);
    const sym = (r, cx, cy) => tmHT ? teamSymbol(m, lbl, r * (workProg(m) ? 0.8 : 1), cx, cy) : symbolInner(m.cat, col, lbl, r, cx, cy);
    el.innerHTML = m.kind === 'tick' ? `<svg class="sym" viewBox="0 0 20 20">${sym(7.4, 10, 10)}</svg>`
      : m.kind === 'point'
      ? `<svg class="sym" viewBox="0 0 36 54"><line x1="18" y1="30" x2="18" y2="47" stroke="#fff" stroke-width="5" stroke-linecap="round"/><line x1="18" y1="30" x2="18" y2="47" stroke="${col}" stroke-width="2.6" stroke-linecap="round"/><circle cx="18" cy="50" r="3.6" fill="${col}" stroke="#fff" stroke-width="1.6"/>${sym(13, 18, 17)}</svg>`
      : `<svg class="sym" viewBox="0 0 36 36">${sym(13, 18, 18)}</svg>`;
    const pgt = progTxt(m);
    if (S.cur?.id === m.id) el.insertAdjacentHTML('beforeend', `<span class="tag">${esc(markCode(m) + (pgt ? ' · ' + pgt : ''))}</span>`);
    else if (pgt) el.insertAdjacentHTML('beforeend', `<span class="pg" style="border-color:${col}">${pgt}</span>`);
    if (S.quick && !(m.cat === WORK_CAT && m.work === S.quick)) el.classList.add('dim');
    if (tmode && (m.cat !== WORK_CAT || soloDim(m)) && S.cur?.id !== m.id) el.classList.add('dim');
    if (S.showThumbs && m.photoIds.length) {
      const ph = S.photos.get(m.photoIds[0]);
      if (ph) el.insertAdjacentHTML('beforeend', `<img class="th" src="${blobURL('t' + ph.id, ph.thumb)}" alt="">`);
    }
    frag.appendChild(el);
  }
  mkLayer.appendChild(frag);
  renderLegend(items.map(x => x.m));
}
let draftEls = null;
function drawDraft(kind, a, b) {
  clearDraft();
  const col = '#2563eb';
  let d;
  if (kind === 'arrow') d = `M ${a.x} ${a.y} L ${b.x} ${b.y}`;
  else if (kind === 'tick') { const poly = rectPoly([a.x, a.y], [b.x, b.y]); d = `M ${poly.map(p => p.join(' ')).join(' L ')} Z ` + tickD(poly); }
  else { const poly = rectPoly([a.x, a.y], [b.x, b.y]); d = kind === 'cloud' && Math.abs(b.x - a.x) > 4 && Math.abs(b.y - a.y) > 4
    ? segsToD(cloudSegs(poly, clamp(Math.min(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) / 3.5, 3, 22))) : `M ${poly.map(p => p.join(' ')).join(' L ')} Z`; }
  draftEls = [svgEl('path', { d, class: 'halo' }), svgEl('path', { d, class: 'g draft', stroke: col })];
  draftEls.forEach(x => geo.appendChild(x));
}
function clearDraft() { draftEls?.forEach(x => x.remove()); draftEls = null; }

/** Next number of a category. Team projects: null – the server hands out the number when the mark is sent (never duplicated). */
function nextNumber(cat) { if (S.project && Cloud.isCloud(S.project.id)) return null; return S.markers.filter(m => m.cat === cat).reduce((a, m) => Math.max(a, m.n || 0), 0) + 1; }
async function createMark(geom) {
  const cat = S.tool.cat, now = Date.now();
  const m = { id: uid(), projectId: S.project.id, drawingId: S.drawing.id, cat, n: nextNumber(cat), kind: geom.kind, page: S.pageNum,
    x: geom.x, y: geom.y, x2: geom.x2 ?? null, y2: geom.y2 ?? null, title: '', note: '', extra: {}, owner: '', due: '',
    status: flowOf(cat)[0], photoIds: [], created: now, updated: now };
  if (Cloud.user) { m.by = Cloud.user.email; m.byName = Cloud.user.name; }
  if (cat === WORK_CAT) { // v2.8: dùng lại công tác đã chọn lần trước trong dự án này
    let lw = ''; try { lw = localStorage.getItem(lastWorkKey()) || ''; } catch {}
    if (lw && activeWorks(S.project).some(w => w.id === lw)) { m.work = lw; m.steps = {}; stepStatus(m); }
    let lt = ''; try { lt = localStorage.getItem(lastTeamKey()) || ''; } catch {}  // v2.13: đội dùng lần trước
    if (lt && activeTeams(S.project).some(x => x.id === lt)) m.team = lt;
  }
  requestPersist();
  S.markers.push(m);
  setAddMode(false);
  if (filterActive() && !passFilter(m)) { S.filter = emptyFilter(); updateFilterUI(); toast(t("Đã bỏ bộ lọc để hiện điểm mới")); }
  await saveMarker(m);
  renderMarks(); updateCounts(); openSheet(m);
}
async function saveMarker(m) { m.updated = Date.now(); await DB.put('markers', m); touchProject(); }
function updateCounts() {
  const ms = dwgMarkers(), open = ms.filter(m => !isClosed(m)).length;
  const lc = $('#listCount'); lc.textContent = ms.length; lc.hidden = !ms.length;
  lc.style.background = open ? 'var(--st-todo)' : 'var(--st-done)';
}
function updatePager() {
  const n = S.doc.numPages;
  $('#pgLabel').textContent = `${S.pageNum}/${n}`;
  $('#pgPrev').disabled = S.pageNum <= 1; $('#pgNext').disabled = S.pageNum >= n;
  $('#pager').style.opacity = n > 1 ? 1 : .55;
}

/* ---------- add mode toolbar ---------- */
function setHint(html, actions = []) {
  const h = $('#hint');
  if (!html) { h.hidden = true; return; }
  h.innerHTML = `<span>${html}</span>`;
  actions.forEach(a => { const b = document.createElement('button'); b.textContent = a.label; b.onclick = a.action; h.appendChild(b); });
  h.hidden = false;
}
const KIND_HINT = { point: t("Chạm vào vị trí cần ghi nhận"), tick: t("Chạm vào ô cần tick – kéo để chỉnh cỡ dấu tick (lần sau chạm sẽ dùng cỡ này)"), rect: t("Kéo 1 ngón để khoanh vùng (2 ngón để zoom)"), cloud: t("Kéo 1 ngón để khoanh vùng mây (2 ngón để zoom)"), arrow: t("Kéo từ chỗ đặt ký hiệu đến vị trí cần chỉ") };
function buildToolbar() {
  $('#tbCats').innerHTML = CAT_KEYS.map(c => `<button class="tb-chip ${S.tool.cat === c ? 'on' : ''}" data-c="${c}">${catIcon(c, S.tool.cat === c ? '#0f172a' : '#64748b', '')}${esc(t(CATS[c].name))}</button>`).join('');
  $('#tbKinds').innerHTML = Object.entries(KINDS).map(([k, l]) => `<button class="tb-chip ${S.tool.kind === k ? 'on' : ''}" data-k="${k}"><svg><use href="#k-${k}"/></svg>${t(l)}</button>`).join('');
  $('#tbCats').querySelectorAll('button').forEach(b => b.onclick = () => { S.tool.cat = b.dataset.c; saveTool(); buildToolbar(); });
  $('#tbKinds').querySelectorAll('button').forEach(b => b.onclick = () => { S.tool.kind = b.dataset.k; saveTool(); buildToolbar(); });
  if (S.addMode) setHint(`<b>${esc(t(CATS[S.tool.cat].name))}</b> · ${KIND_HINT[S.tool.kind]}`, [{ label: t("Hủy"), action: () => setAddMode(false) }]);
}
function saveTool() { try { localStorage.setItem('pm.tool', JSON.stringify(S.tool)); } catch {} }
function setAddMode(on) {
  if (on && S.quick) setQuick(null);
  S.addMode = on;
  $('#btnAdd').classList.toggle('on', on);
  $('#btnAdd span').textContent = on ? t("Hủy") : t("Đánh dấu");
  stage.classList.toggle('adding', on);
  $('#toolbar').hidden = !on;
  if (on) { setMoveMode(null); buildToolbar(); requestAnimationFrame(() => { if (S.page) { layoutKeepView(); } }); }
  else { if (!S.moveId) setHint(null); if (S.page) requestAnimationFrame(layoutKeepView); }
}
function layoutKeepView() { /* stage height changes when the toolbar shows/hides: keep zoom, just re-clamp */ if (!S.base) return; clampView(); applyView(); scheduleDetail(); }
function setMoveMode(id) {
  S.moveId = id;
  stage.classList.toggle('adding', !!id || S.addMode);
  if (id) {
    const m = S.markers.find(x => x.id === id);
    const txt = m.kind === 'point' ? t("Chạm vị trí mới cho <b>{0}</b>", [esc(markCode(m))]) : m.kind === 'tick' ? t("Chạm vị trí mới (hoặc kéo để vẽ lại) cho <b>{0}</b>", [esc(markCode(m))]) : `${m.kind === 'arrow' ? t("Kéo lại mũi tên") : t("Kéo lại vùng")} cho <b>${esc(markCode(m))}</b>`;
    setHint(txt + t(" (có thể đổi trang)"), [{ label: t("Hủy"), action: () => { setMoveMode(null); openSheet(m); } }]);
  } else if (!S.addMode) setHint(null);
}

/* ======================= MARKER SHEET ======================= */
const sheet = $('#sheet');
function paintSheet() {
  const m = S.cur; if (!m) return;
  const col = stOf(m).color;
  $('#shCode').textContent = markCode(m); $('#shCode').style.background = col;
  $('#shCats').innerHTML = CAT_KEYS.map(c => `<button class="cat-chip ${m.cat === c ? 'on' : ''}" data-c="${c}">${catIcon(c, m.cat === c ? col : '#94a3b8', '')}${esc(t(CATS[c].name))}</button>`).join('');
  $('#shCats').querySelectorAll('button').forEach(b => b.onclick = () => changeCat(b.dataset.c));
  const row = $('#shStatus'); row.innerHTML = '';
  flowOf(m.cat).forEach(k => {
    const s = ST[k], on = m.status === k, b = document.createElement('button');
    b.className = 'st-chip' + (on ? ' on' : ''); b.style.background = on ? s.color : '';
    b.innerHTML = `<i style="background:${s.color}"></i>${t(s.label)}`;
    b.onclick = () => { if (!Cloud.canEditMark(m)) return; m.status = k; paintSheet(); saveMarker(m); renderMarks(); };
    row.appendChild(b);
  });
  $('#shMove span').textContent = m.kind === 'point' || m.kind === 'tick' ? t("Di chuyển") : t("Vẽ lại");
  $('#shCode').textContent = markCode(m) + (progTxt(m) ? ' · ' + progTxt(m) : '');
  paintWork(m); paintTeam(m); paintReps(m);
  updateNav();
  $('#shMeta').textContent = t("{0} · {1} · Trang {2} · Tạo {3} · Sửa {4}", [t(CATS[m.cat].name), t(KINDS[m.kind]), m.page, fmtDate(m.created), fmtDate(m.updated)]) +
    (m.by ? ' · ' + t("Người tạo: {0}", [creatorName(m.by)]) : '') + (m.n == null && Cloud.isCloud(m.projectId) ? ' · ' + t("chờ máy chủ cấp số") : '');
  applySheetPerm(m);
}
/** Read-only card for marks this user may not edit (team projects: viewers, contributors on others' marks). */
function applySheetPerm(m) {
  const ed = Cloud.canEditMark(m);
  sheet.classList.toggle('ro', !ed);
  ['#shTitle', '#shNote', '#shOwner'].forEach(sel => { $(sel).readOnly = !ed; });
  $('#shDue').disabled = !ed;
  $('#shExtra').querySelectorAll('textarea').forEach(ta => { ta.readOnly = !ed; });
  ['#shMove', '#shDelete', '#btnCamera', '#btnGallery'].forEach(sel => { const el = $(sel); if (el) el.hidden = !ed; });
  $('#shCats').querySelectorAll('button').forEach(b => { b.disabled = !ed; });
  $('#shStatus').querySelectorAll('button').forEach(b => { b.disabled = !ed; });
  $('#shRo').hidden = ed;
  if (!ed) $('#shRo').textContent = Cloud.role(m.projectId) === 'viewer' ? t("Bạn có quyền Chỉ xem trong dự án này") : t("Điểm do {0} tạo – bạn chỉ xem được", [creatorName(m.by) || '?']);
}
/* ---------- v2.11: "Đã xuất trong báo cáo" trong thẻ điểm ---------- */
function paintReps(m) {
  const box = $('#shReps'); if (!box) return;
  const rs = [...repsOf(m)].sort((a, b) => (b.at || 0) - (a.at || 0));
  box.hidden = !rs.length;
  if (!rs.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="sec-label"><span>${esc(t("Đã xuất trong báo cáo"))} <small>(${rs.length})</small></span></div><div class="rep-chips">` +
    rs.map((r, i) => `<button class="rep-chip${S.repIds?.has(r.id) ? '' : ' away'}" data-i="${i}"><svg><use href="#i-doc"/></svg><span>${esc(rpRefLabel(r))}</span>` +
      `${r.bn || r.by ? `<small>${esc(r.bn || creatorName(r.by))}</small>` : ''}</button>`).join('') + '</div>';
  box.querySelectorAll('.rep-chip').forEach(b => b.onclick = () => repMenu(m, rs[+b.dataset.i]));
}
/** chạm một báo cáo trong thẻ điểm: có file trên máy → chia sẻ / lưu; không có → báo nằm trên máy người xuất, Quản lý / Biên tập gỡ được */
async function repMenu(m, r) {
  const rec = await DB.get('reports', r.id);
  const head = { info: [r.t, t("Xuất lúc {0}", [fmtDate(r.at)]) + (r.bn || r.by ? ' · ' + (r.bn || creatorName(r.by)) : '')].filter(Boolean).join('\n') };
  const linked = rec ? rpLinked(rec) : S.markers.filter(x => repsOf(x).some(y => y.id === r.id));
  const view = { label: t("Xem các điểm trong báo cáo ({0})", [linked.length]), icon: 'i-list', action: () => { if (hasLayer('sheet')) closeLayer('sheet'); setTimeout(() => rpShowMarks(r.id, r.no, r.t), 60); } };
  if (rec) {
    const file = () => new File([rec.blob], rec.name, { type: 'application/pdf' });
    menu([head, { label: t("Chia sẻ sang ứng dụng khác"), icon: 'i-export', action: () => { const f = file(); if (canShareFile(f)) shareFile(f); else saveFile(f); } },
      ...(isIOS() && isStandalone() ? [] : [{ label: t("Lưu về máy"), icon: 'i-doc', action: () => saveFile(file()) }]), view]);
    return;
  }
  const can = rpCanMark(m.projectId) && Cloud.canEditMark(m);
  menu([head, { info: t("File báo cáo không có trên máy này (nằm trên máy người xuất).") }, view,
    ...(can ? ['-', { label: t("Gỡ báo cáo khỏi điểm này"), icon: 'i-close', danger: true, action: () => rpUnlinkAsk(r, [m]) },
      ...(linked.length > 1 ? [{ label: t("Gỡ báo cáo khỏi cả {0} điểm", [linked.length]), icon: 'i-close', danger: true, action: () => rpUnlinkAsk(r, linked) }] : [])] : [])]);
}
async function rpUnlinkAsk(r, list) {
  if (!await confirmBox(t("Gỡ báo cáo?"), t("Gỡ <b>{0}</b> khỏi {1} điểm. Trạng thái các điểm giữ nguyên.", [esc(rpRefLabel(r)), list.length]), t("Gỡ"), true)) return;
  const skip = await rpUnlink(r.id, list);
  toast(skip ? t("Không gỡ được khỏi {0} điểm (không có quyền sửa) – nhờ Quản lý gỡ trong thẻ điểm", [skip]) : t("Đã gỡ báo cáo khỏi {0} điểm", [list.length - skip]), 4000);
}
/* ---------- v2.8: công tác + các bước thi công trong thẻ điểm Hiện trạng ---------- */
const svgCheck = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';
function paintWork(m) {
  const row = $('#shWorkRow'), box = $('#shSteps'), P = S.project, works = worksOf(P);
  const isHT = m.cat === WORK_CAT, p = workProg(m);
  row.hidden = !isHT || (!works.length && !Cloud.canEditWorks(P.id));
  $('#shStatus').hidden = !!p; box.hidden = !p;
  if (!isHT) { row.innerHTML = ''; box.innerHTML = ''; return; }
  if (!works.length) {
    row.innerHTML = `<div class="work-none"><span>${esc(t("Theo dõi hạng mục thi công: dự án chưa có công tác nào."))}</span><button class="link-btn" id="shWorkSetup">${esc(t("Khai báo"))}</button></div>`;
    $('#shWorkSetup').onclick = () => worksDialog();
  } else {
    const opts = works.filter(w => (!w.off && w.steps?.length) || w.id === m.work);
    row.innerHTML = `<label class="fld"><span>${esc(t("Công tác"))}</span><select id="shWork"><option value="">${esc(t("— Không theo dõi hạng mục —"))}</option>${opts.map(w =>
      `<option value="${w.id}" ${w.id === m.work ? 'selected' : ''}>${esc(w.name)} (${esc(stepsTxt(w))})${w.off ? esc(t(" – ngừng dùng")) : ''}</option>`).join('')}</select></label>`;
    $('#shWork').disabled = !Cloud.canEditMark(m);
    $('#shWork').onchange = e => setMarkWork(m, e.target.value);
  }
  if (!p) { box.innerHTML = ''; return; }
  const st = stOf(m), can = Cloud.canTick(m.projectId), steps = m.steps || {};
  const hasTeams = teamsOf(P).length > 0, mt = markTeam(m), canFix = Cloud.canManageDwg(m.projectId), oth = otherSteps(m);
  let html = (oth.length ? `<div class="sp-other"><i></i><span>${esc(t("Có bước do đội khác làm: {0}", [oth.map(s => `${s.name} – ${teamName(stepTeam(m, s.id))}`).join('; ')]))}</span></div>` : '') + `<div class="sp-head"><b>${esc(t("Tiến độ {0}/{1}", [p.done, p.total]))}</b><span class="pill" style="background:${st.color}">${esc(t(st.label))}</span><small>${esc(t("tự tính theo bước"))}</small></div>
    <div class="sp-bar"><i style="width:${p.total ? Math.round(p.done / p.total * 100) : 0}%;background:${st.color}"></i></div>`;
  let prevReq = 0, ready = true; // số thứ tự bước bắt buộc ngay trước; các bước bắt buộc phía trước đã xong hết chưa
  p.w.steps.forEach((s, i) => {
    const opt = isOptStep(p.w, s), d = steps[s.id], nm = `${i + 1}. ${esc(s.name)}${opt ? ` <span class="opt-tag">${esc(t("Nếu có"))}</span>` : ''}`;
    const tm = d ? stepTeam(m, s.id) : '', isOth = !!(d && mt && tm && tm !== mt);
    const tchip = d && hasTeams ? `<button class="sp-tm" data-tm="${s.id}" ${canFix ? '' : 'disabled'} aria-label="${esc(t("Đội làm bước này"))}">${teamDot(tm, 9)}${esc(tm ? teamName(tm) : t("Chưa rõ đội"))}</button>` : '';
    if (d) html += `<div class="sp-row done${isOth ? ' other' : ''}"><button class="sp-ck" data-un="${s.id}" ${can ? '' : 'disabled'} aria-label="${esc(t("Bỏ tick {0}", [s.name]))}">${svgCheck}</button><div><b>${nm}</b><small>${esc(fmtISO(d.d))}${d.name ? ' · ' + esc(d.name) : ''}</small></div>${tchip}</div>`;
    else if (p.next?.id === s.id) html += `<div class="sp-row next"><span class="sp-ck"></span><div><b>${nm}</b><small>${esc(t("Ngày:"))} <input type="date" id="spDate" value="${todayISO()}" max="${todayISO()}" ${can ? '' : 'disabled'}>${hasTeams ? ' · ' + esc(mt ? teamName(mt) : t("Chưa giao đội")) : ''}</small></div><button class="sp-go" id="spGo" ${can ? '' : 'disabled'}>${esc(t("Xong bước này"))}</button>${activeTeams(P).length ? `<button class="sp-alt" id="spAlt" ${can ? '' : 'disabled'} aria-label="${esc(t("Đội khác làm bước này"))}">▸</button>` : ''}</div>`;
    else if (opt && ready) html += `<div class="sp-row optn"><span class="sp-ck"></span><div><b>${nm}</b><small>${esc(t("Ngày:"))} <input type="date" data-od="${s.id}" value="${todayISO()}" max="${todayISO()}" ${can ? '' : 'disabled'}>${hasTeams ? ' · ' + esc(mt ? teamName(mt) : t("Chưa giao đội")) : ''}</small></div><button class="sp-go" data-og="${s.id}" ${can ? '' : 'disabled'}>${esc(t("Có làm"))}</button>${activeTeams(P).length ? `<button class="sp-alt" data-oa="${s.id}" ${can ? '' : 'disabled'} aria-label="${esc(t("Đội khác làm bước này"))}">▸</button>` : ''}</div>`;
    else html += `<div class="sp-row later"><span class="sp-ck"></span><div><b>${nm}</b><small>${esc(t("làm sau bước {0}", [prevReq]))}</small></div></div>`;
    if (!opt) { prevReq = i + 1; if (!d) ready = false; }
  });
  html += `<p class="sp-note">${esc(t("Bỏ tick một bước thì các bước sau cũng bỏ. Đủ {0}/{0} bước → tự chuyển Đã xong.", [p.total]))}${p.w.steps.some(s => isOptStep(p.w, s)) ? ' ' + esc(t("Bước “Nếu có”: có làm thì tick, không làm thì bỏ qua.")) : ''}</p>`;
  box.innerHTML = html;
  $('#spGo', box)?.addEventListener('click', async () => {
    const d = $('#spDate').value || todayISO();
    if (await tickStep(m, p.next.id, d)) afterTick(m, t("Đã xong bước “{0}” · {1}", [p.next.name, progTxt(m)]));
  });
  // v2.13: ▸ – chọn đội khác làm riêng bước này (không đổi đội phụ trách)
  const tickAlt = async (nx, d) => {
    const tm = await pickTeam(t("Đội làm bước này"), mt, t("Bước “{0}” – mặc định là đội phụ trách. Chọn đội khác nếu đội khác làm bước này.", [nx.name]));
    if (tm == null) return;
    if (await tickStep(m, nx.id, d, tm)) afterTick(m, t("Đã xong bước “{0}” · {1}", [nx.name, progTxt(m)]) + (tm ? ' · ' + teamName(tm) : ''));
  };
  $('#spAlt', box)?.addEventListener('click', () => tickAlt(p.next, $('#spDate').value || todayISO()));
  // v2.20: bước "nếu có" – có làm thì tick (kèm ngày, đội), không thì bỏ qua
  const optD = id => $(`[data-od="${id}"]`, box).value || todayISO(), optS = id => p.w.steps.find(s => s.id === id);
  box.querySelectorAll('[data-og]').forEach(b => b.onclick = async () => {
    const s = optS(b.dataset.og);
    if (await tickStep(m, s.id, optD(s.id))) afterTick(m, t("Đã xong bước “{0}” · {1}", [s.name, progTxt(m)]));
  });
  box.querySelectorAll('[data-oa]').forEach(b => b.onclick = () => tickAlt(optS(b.dataset.oa), optD(b.dataset.oa)));
  box.querySelectorAll('[data-tm]').forEach(b => b.onclick = async () => {
    const sid = b.dataset.tm, sn = p.w.steps.find(s => s.id === sid)?.name || '';
    const tm = await pickTeam(t("Đội làm bước này"), stepTeam(m, sid), t("Sửa đội đã làm bước “{0}”.", [sn]));
    if (tm == null) return;
    if (await setStepTeam(m, sid, tm)) afterTick(m, t("Đã sửa đội bước “{0}”", [sn]));
  });
  box.querySelectorAll('[data-un]').forEach(b => b.onclick = async () => {
    const sid = b.dataset.un, k = p.w.steps.findIndex(s => s.id === sid), later = isOptStep(p.w, p.w.steps[k]) ? [] : p.w.steps.slice(k + 1).filter(s => steps[s.id]);
    if (later.length && !await confirmBox(t("Bỏ tick “{0}”?", [p.w.steps[k].name]), t("Các bước sau đã tick cũng bị bỏ: <b>{0}</b>.", [esc(later.map(s => s.name).join(', '))]), t("Bỏ tick"), true)) return;
    if (await untickStep(m, sid)) afterTick(m, t("Đã bỏ tick “{0}”", [p.w.steps[k].name]));
  });
}
function afterTick(m, msg) {
  if (S.cur === m && !sheet.hidden) paintSheet();
  renderMarks(); updateCounts(); if (msg) toast(msg);
}
/** Tên ghi vào bước đã tick: dự án nhóm lấy tên tài khoản Google; dự án cá nhân dùng tên đặt một lần trong máy. null = người dùng hủy. */
async function tickName(pid) {
  if (Cloud.isCloud(pid) && Cloud.user) return Cloud.user.name || Cloud.user.email;
  let n = ''; try { n = localStorage.getItem('pm.myName') || ''; } catch {}
  if (n) return n;
  n = await promptBox(t("Tên của bạn (ghi vào các bước đã tick)"), '', t("VD: Nguyễn Văn A"));
  if (!n) return null;
  try { localStorage.setItem('pm.myName', n); } catch {}
  return n;
}
async function setMyName() {
  let n = ''; try { n = localStorage.getItem('pm.myName') || ''; } catch {}
  const v = await promptBox(t("Tên người tick (dự án cá nhân)"), n, t("VD: Nguyễn Văn A"));
  if (v == null) return;
  try { localStorage.setItem('pm.myName', v); } catch {}
  toast(v ? t("Đã lưu tên: {0}", [v]) : t("Đã xóa tên"));
}
/** Tick bước stepId (các bước bắt buộc phía trước chưa tick cũng được tick cùng ngày – làm theo thứ tự; bước “nếu có” thì không).
    v2.13: team = đội làm (mặc định đội phụ trách); điểm chưa giao đội và không chọn đội → không ghi, bước theo đội được giao sau. */
async function tickStep(m, stepId, dISO, team) {
  const p = workProg(m); if (!p || !Cloud.canTick(m.projectId)) return false;
  const name = await tickName(m.projectId); if (name == null) return false;
  const by = Cloud.isCloud(m.projectId) ? Cloud.user?.email || '' : '';
  const steps = { ...(m.steps || {}) };
  const tm = team === undefined ? markTeam(m) : team;
  for (const s of p.w.steps) {
    if (!steps[s.id] && (s.id === stepId || !isOptStep(p.w, s))) { steps[s.id] = { d: dISO || todayISO(), by, name }; if (tm || markTeam(m)) steps[s.id].team = tm; }
    if (s.id === stepId) break;
  }
  m.steps = steps; stepStatus(m);
  await saveMarker(m); return true;
}
/** v2.13: sửa đội đã làm một bước (Quản lý / Biên tập). */
async function setStepTeam(m, sid, id) {
  if (!Cloud.canManageDwg(m.projectId) || !m.steps?.[sid] || stepTeam(m, sid) === id) return false;
  m.steps = { ...m.steps, [sid]: { ...m.steps[sid], team: id } };
  await saveMarker(m); return true;
}
/** v2.13: hàng chọn đội phụ trách trong thẻ điểm (chỉ Hiện trạng, khi dự án đã có đội) */
function paintTeam(m) {
  const row = $('#shTeamRow'), P = S.project, all = teamsOf(P);
  row.hidden = m.cat !== WORK_CAT || !all.length;
  if (row.hidden) { row.innerHTML = ''; return; }
  const mt = markTeam(m), ed = Cloud.canEditMark(m);
  const items = all.filter(x => !x.off || x.id === mt);
  row.innerHTML = `<span class="tm-lbl">${esc(t("Đội phụ trách"))}</span><div class="tm-wrap"><button class="tm-arr l" aria-label="${esc(t("Lùi"))}">‹</button><div class="tm-chips">${items.map(x => `<button class="tm-chip ${x.id === mt ? 'on' : ''}" data-t="${x.id}" style="--c:${x.color}" ${ed ? '' : 'disabled'}>${teamDot(x.id, 10)}${esc(x.name)}</button>`).join('')}<button class="tm-chip none ${mt ? '' : 'on'}" data-t="" ${ed ? '' : 'disabled'}>${teamDot('', 10)}${esc(t("Chưa giao"))}</button></div><button class="tm-arr r" aria-label="${esc(t("Tới"))}">›</button></div><div class="tm-bar"><i></i></div>`;
  row.querySelectorAll('[data-t]').forEach(b => b.onclick = () => setMarkTeam(m, b.dataset.t));
  // v2.13.1: nhiều đội – có thanh cuộn ngang trên máy tính (kéo chuột / lăn chuột), giữ vị trí cuộn và đưa đội đang chọn vào tầm nhìn
  const box = $('.tm-chips', row); dragScroll(box);
  if (m.id === paintTeam.mid) box.scrollLeft = paintTeam.sl || 0;
  const on = $('.tm-chip.on', box);
  if (on && (on.offsetLeft < box.scrollLeft || on.offsetLeft + on.offsetWidth > box.scrollLeft + box.clientWidth)) box.scrollLeft = on.offsetLeft - 8;
  paintTeam.mid = m.id;
  // thanh trượt tự vẽ (hiện cả trên máy tính lẫn điện thoại khi có nhiều đội): kéo nút trượt, chạm rãnh hoặc bấm ‹ › để xem các đội
  const bar = $('.tm-bar', row), th = $('i', bar), wrap = $('.tm-wrap', row);
  const sync = () => {
    const over = box.scrollWidth > box.clientWidth + 1, max = box.scrollWidth - box.clientWidth;
    bar.hidden = !over; wrap.classList.toggle('over', over);
    if (!over) return;
    const w = Math.max(24, bar.clientWidth * box.clientWidth / box.scrollWidth);
    th.style.width = w + 'px'; th.style.left = ((bar.clientWidth - w) * box.scrollLeft / max) + 'px';
    $('.tm-arr.l', row).disabled = box.scrollLeft <= 1; $('.tm-arr.r', row).disabled = box.scrollLeft >= max - 1;
  };
  box.addEventListener('scroll', () => { paintTeam.sl = box.scrollLeft; sync(); });
  $('.tm-arr.l', row).onclick = () => box.scrollBy({ left: -box.clientWidth * 0.7, behavior: 'smooth' });
  $('.tm-arr.r', row).onclick = () => box.scrollBy({ left: box.clientWidth * 0.7, behavior: 'smooth' });
  bar.addEventListener('pointerdown', e => {
    e.preventDefault(); bar.setPointerCapture(e.pointerId);
    const r = bar.getBoundingClientRect(), w = th.offsetWidth, max = box.scrollWidth - box.clientWidth;
    const onTh = e.target === th, off = onTh ? e.clientX - r.left - th.offsetLeft : w / 2;
    const go = x => { box.scrollLeft = clamp((x - r.left - off) / Math.max(1, r.width - w), 0, 1) * max; };
    if (!onTh) go(e.clientX);
    const mv = ev => go(ev.clientX), up = () => { bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); };
    bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
  });
  requestAnimationFrame(sync);
}
/** Bỏ tick bước stepId và mọi bước sau nó (bước “nếu có”: chỉ bỏ chính nó). */
async function untickStep(m, stepId) {
  const p = workProg(m); if (!p || !Cloud.canTick(m.projectId)) return false;
  const k = p.w.steps.findIndex(s => s.id === stepId); if (k < 0) return false;
  const steps = { ...(m.steps || {}) };
  (isOptStep(p.w, p.w.steps[k]) ? [p.w.steps[k]] : p.w.steps.slice(k)).forEach(s => delete steps[s.id]);
  m.steps = steps; stepStatus(m);
  await saveMarker(m); return true;
}
async function setMarkWork(m, wid) {
  if (!Cloud.canEditMark(m) || (m.work || '') === wid) return;
  if (Object.keys(m.steps || {}).length && !await confirmBox(t("Đổi công tác?"), t("Các bước đã tick của công tác cũ sẽ bị xóa."), t("Đổi"), true)) { paintSheet(); return; }
  flushSheet();
  m.work = wid; m.steps = {};
  if (wid) stepStatus(m); else m.status = flowOf(m.cat)[0];
  try { localStorage.setItem(lastWorkKey(), wid); } catch {}
  await saveMarker(m); paintSheet(); renderMarks(); updateCounts();
}
function renderExtra() {
  const m = S.cur, box = $('#shExtra');
  box.innerHTML = CATS[m.cat].fields.map(([k, l]) => `<label class="fld extra-fld"><span>${esc(t(l))}</span><textarea data-k="${k}" rows="2">${esc(m.extra?.[k] || '')}</textarea></label>`).join('');
  box.querySelectorAll('textarea').forEach(t => t.addEventListener('input', () => { clearTimeout(sheetTimer); sheetTimer = setTimeout(flushSheet, 500); }));
  if (!Cloud.canEditMark(m)) box.querySelectorAll('textarea').forEach(ta => { ta.readOnly = true; });
}
async function changeCat(c) {
  const m = S.cur; if (!m || m.cat === c || !Cloud.canEditMark(m)) return;
  flushSheet();
  m.status = mapStatus(m.status, c); m.cat = c; m.n = nextNumber(c);
  if (c !== WORK_CAT && (m.work || m.steps)) { delete m.work; delete m.steps; }
  if (c !== WORK_CAT && m.team) m.team = ''; // v2.13: để trống (không xóa trường) cho máy khác ghi đè
  S.tool.cat = c; saveTool();
  paintSheet(); renderExtra(); await saveMarker(m); renderMarks();
  toast(t("Đổi thành {0} – mã mới {1}", [t(CATS[c].name), markCode(m)]));
}
function renderSheetPhotos() {
  const m = S.cur, g = $('#shPhotos'); g.innerHTML = '';
  $('#shPhotoCount').textContent = m.photoIds.length ? `(${m.photoIds.length})` : '';
  $('#shPhotoDl').hidden = !m.photoIds.length;
  if (!m.photoIds.length) { g.innerHTML = t("<div class=\"none\">Chưa có ảnh. Chụp hoặc chọn ảnh hiện trường tại vị trí này.</div>"); return; }
  m.photoIds.forEach((pid, i) => {
    const ph = S.photos.get(pid); if (!ph) return;
    const b = document.createElement('button');
    b.style.backgroundImage = `url('${blobURL('t' + pid, ph.thumb)}')`;
    b.innerHTML = (ph.cap ? `<span class="cap-dot">${esc(t("Chú thích"))}</span>` : '') + (ph.orig ? '<span class="ed-dot">✎</span>' : '');
    b.onclick = () => openPhotoViewer(m, i);
    g.appendChild(b);
  });
}
function fillOwnerList() {
  const names = new Set(S.markers.map(m => (m.owner || '').trim()).filter(Boolean));
  [t("Nhà thầu"), t("Tư vấn giám sát"), t("Tư vấn thiết kế"), t("Chủ đầu tư")].forEach(n => names.add(n));
  $('#ownerList').innerHTML = [...names].map(n => `<option value="${esc(n)}">`).join('');
}
function openSheet(m, opts = {}) {
  const already = S.cur && !sheet.hidden;
  if (already && S.cur.id !== m.id) flushSheet();
  S.cur = m;
  $('#shTitle').value = m.title || ''; $('#shNote').value = m.note || '';
  $('#shOwner').value = m.owner || ''; $('#shDue').value = m.due || '';
  fillOwnerList(); paintSheet(); renderExtra(); renderSheetPhotos();
  const show = opts.center ? centerMarker : revealMarker;
  if (m.page !== S.pageNum) gotoPage(m.page).then(() => { renderMarks(); show(m); }); else renderMarks();
  if (!already) {
    sheet.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => { sheet.classList.add('open'); if (m.page === S.pageNum) show(m); }));
    pushLayer('sheet', hideSheet);
  } else if (m.page === S.pageNum) show(m);
}
/* ---------- step through marks (‹ Trước / Sau ›) ---------- */
/** Same order as the list: by category, then number; respects the active filter (the open mark always stays in). */
function navList() { return sortMarks(dwgMarkers().filter(m => passFilter(m) || m.id === S.cur?.id)); }
function updateNav() {
  const l = navList(), i = l.findIndex(m => m.id === S.cur?.id);
  $('#shPos').textContent = `${i + 1} / ${l.length}${filterActive() ? t(" · đang lọc") : ''}`;
  $('#shPrev').disabled = i <= 0; $('#shNext').disabled = i < 0 || i >= l.length - 1;
}
function stepMark(d) {
  const l = navList(), i = l.findIndex(m => m.id === S.cur?.id), n = l[i + d];
  if (!n) { toast(d > 0 ? t("Đã tới điểm cuối") : t("Đã tới điểm đầu")); return; }
  flushSheet(); document.activeElement?.blur?.();
  openSheet(n, { center: true });
  setTimeout(() => mkLayer.querySelector(`[data-id="${n.id}"]`)?.classList.add('flash'), 320);
}
/** Bring a mark to the middle of the area above the sheet, zoomed in enough to check it. */
function centerMarker(m) {
  if (!S.base) return;
  const [x, y] = markGeom(m, vpt).anchor, H = stage.clientHeight;
  const sheetH = window.innerWidth >= 760 ? 0 : Math.max(0, (sheet.getBoundingClientRect().height || H * 0.6) - $('.bottombar').offsetHeight);
  const visH = Math.max(120, H - sheetH);
  focusBase(x, y, Math.max(S.view.s, 2.5), 0.5, clamp((visH * 0.5) / H, 0.18, 0.5));
}
$('#shPrev').onclick = () => stepMark(-1);
$('#shNext').onclick = () => stepMark(1);
document.addEventListener('keydown', e => {
  if (!S.cur || sheet.hidden || e.target.closest('input,textarea,select')) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); stepMark(1); }
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); stepMark(-1); }
});
/* Compact sheet: only nav + title + status, so more of the drawing stays visible while reviewing. */
function setCompact(on, silent) {
  sheet.classList.toggle('compact', on);
  try { localStorage.setItem('pm.compact', on ? '1' : '0'); } catch {}
  if (!silent) toast(on ? t("Đã thu gọn thẻ – chạm thanh ngang để mở rộng") : t("Đã mở rộng thẻ"));
  if (S.cur) setTimeout(() => centerMarker(S.cur), 240);
}
try { if (localStorage.getItem('pm.compact') === '1') sheet.classList.add('compact'); } catch {}
$('.sheet-grip').addEventListener('click', () => setCompact(!sheet.classList.contains('compact')));
(() => { // swipe left/right = previous/next mark; swipe down/up on the grip = compact/expand
  let sx = null, sy = 0;
  ['.sheet-nav', '.sheet-grip', '.sheet-head'].forEach(sel => {
    const el = $(sel);
    el.addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
    el.addEventListener('touchend', e => {
      if (sx === null) return; const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy; sx = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) stepMark(dx < 0 ? 1 : -1);
      else if (sel !== '.sheet-head' && Math.abs(dy) > 40 && Math.abs(dy) > Math.abs(dx) * 1.5) setCompact(dy > 0);
    });
  });
})();
function revealMarker(m) {
  if (!S.base) return;
  const [x, y] = markGeom(m, vpt).anchor, v = S.view;
  const sx = x * v.s + v.tx, sy = y * v.s + v.ty, W = stage.clientWidth, H = stage.clientHeight;
  const sheetH = window.innerWidth >= 760 ? 0 : sheet.getBoundingClientRect().height - $('.bottombar').offsetHeight;
  const visH = H - Math.max(0, sheetH);
  if (sx < 30 || sx > W - 30 || sy < 60 || sy > visH - 10) focusBase(x, y, Math.max(v.s, 1), 0.5, clamp((visH * 0.55) / H, 0.2, 0.6));
}
function hideSheet() {
  flushSheet();
  sheet.classList.remove('open');
  setTimeout(() => { if (!sheet.classList.contains('open')) sheet.hidden = true; }, 230);
  S.cur = null; renderMarks(); document.activeElement?.blur?.();
}
let sheetTimer;
function flushSheet() {
  clearTimeout(sheetTimer);
  const m = S.cur; if (!m || !Cloud.canEditMark(m)) return;
  const t = $('#shTitle').value, n = $('#shNote').value, o = $('#shOwner').value.trim(), d = $('#shDue').value;
  const ex = { ...(m.extra || {}) }; let exCh = false;
  $('#shExtra').querySelectorAll('textarea').forEach(ta => { if ((ex[ta.dataset.k] || '') !== ta.value) { ex[ta.dataset.k] = ta.value; exCh = true; } });
  if (exCh || t !== m.title || n !== m.note || o !== (m.owner || '') || d !== (m.due || '')) {
    Object.assign(m, { title: t, note: n, owner: o, due: d, extra: ex }); saveMarker(m);
  }
}
$('#shDue').addEventListener('change', () => flushSheet());
['#shTitle', '#shNote', '#shOwner'].forEach(sel => $(sel).addEventListener('input', () => { clearTimeout(sheetTimer); sheetTimer = setTimeout(flushSheet, 500); }));
$('#shTitle').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#shTitle').blur(); } });
$('#shClose').onclick = () => closeLayer('sheet');
$('#shDone').onclick = () => closeLayer('sheet');
$('#shMove').onclick = () => { const m = S.cur; closeLayer('sheet'); setTimeout(() => setMoveMode(m.id), 50); };
$('#shDelete').onclick = async () => {
  const m = S.cur; if (!m || !Cloud.canEditMark(m)) return;
  if (!await confirmBox(t("Xóa {0}?", [markCode(m)]), t("Điểm ghi nhận và <b>{0}</b> ảnh kèm theo sẽ bị xóa.", [m.photoIds.length]), t("Xóa"), true)) return;
  S.markers = S.markers.filter(x => x.id !== m.id);
  for (const pid of m.photoIds) { await DB.del('photos', pid); S.photos.delete(pid); }
  await DB.del('markers', m.id);
  touchProject(); updateCounts(); S.cur = null; closeLayer('sheet'); renderMarks(); toast(t("Đã xóa {0}", [markCode(m)]));
};
$('#btnCamera').onclick = () => openCamera();
$('#btnGallery').onclick = () => { photoTarget = S.cur?.id || null; $('#inGallery').click(); };
/* The item that photos go to is remembered when the picker/camera opens, so a photo still lands on the right item
   even if the card was closed in between. */
let photoTarget = null;
const targetMarker = () => S.markers.find(x => x.id === photoTarget) || S.cur;
async function savePhoto(m, f) {
  const big = await compressImage(f, 1920, 0.82), th = await compressImage(big.blob, 360, 0.72);
  const v = uid();
  const ph = { id: uid(), projectId: m.projectId, markerId: m.id, blob: big.blob, thumb: th.blob, w: big.w, h: big.h, name: f.name || '', created: f.lastModified || Date.now(), rev: v, _have: v };
  if (Cloud.user) ph.by = Cloud.user.email;
  await DB.put('photos', ph); S.photos.set(ph.id, ph); m.photoIds.push(ph.id);
  await saveMarker(m);
  return ph;
}
async function addPhotos(files) {
  const m = targetMarker(); if (!m || !files.length) return;
  busy(t("Đang lưu {0} ảnh…", [files.length]));
  try {
    let i = 0;
    for (const f of files) { i++; $('#busyText').textContent = t("Đang lưu ảnh {0}/{1}…", [i, files.length]); await savePhoto(m, f); }
    if (S.cur === m) renderSheetPhotos(); renderMarks(); mgRefreshRow(m, true);
    toast(t("Đã thêm {0} ảnh vào {1}", [files.length, markCode(m)]));
  } catch (e) { console.error(e); modal({ title: t("Không lưu được ảnh"), html: esc(e.message || e) }); }
  finally { unbusy(); }
}
['#inCamera', '#inGallery'].forEach(sel => $(sel).addEventListener('change', e => {
  const fs = [...e.target.files]; e.target.value = '';
  if (!fs.length) { if (sel === '#inCamera') toast(t("Không nhận được ảnh từ camera – hãy thử lại hoặc chọn ảnh từ Thư viện"), 4500); return; }
  addPhotos(fs);
}));

/* ---- In-app camera: the page never leaves the app, so Android cannot close it while the camera is open
   (which used to lose the photo just taken). Falls back to the phone's camera app if not available. ---- */
const CAM = { stream: null, track: null, facing: 'environment', saving: Promise.resolve(), n: 0, busy: false };
async function openCamera(m = S.cur) {
  if (!m || CAM.opening) return;
  CAM.opening = true; try { await openCamera0(m); } finally { CAM.opening = false; }
}
async function openCamera0(m) {
  photoTarget = m.id;
  if (!navigator.mediaDevices?.getUserMedia) { $('#inCamera').click(); return; }
  CAM.n = 0; CAM.saving = Promise.resolve();
  $('#camCount').textContent = ''; $('#camThumb').style.backgroundImage = ''; $('#camThumb').hidden = true;
  $('#camCode').textContent = markCode(m) + (m.title ? ' · ' + m.title : '');
  $('#camView').hidden = false;
  pushLayer('camera', closeCameraNow);
  if (!(await startStream())) {
    closeLayer('camera');
    toast(t("Không mở được camera trong app – chuyển sang ứng dụng camera của máy"), 4000);
    setTimeout(() => $('#inCamera').click(), 350);
  }
}
async function startStream() {
  stopStream();
  try {
    CAM.stream = await navigator.mediaDevices.getUserMedia({ audio: false,
      video: { facingMode: { ideal: CAM.facing }, width: { ideal: 2560 }, height: { ideal: 1920 } } });
  } catch (e) { console.warn('camera', e); return false; }
  CAM.track = CAM.stream.getVideoTracks()[0];
  const v = $('#camVideo'); v.srcObject = CAM.stream;
  try { await v.play(); } catch {}
  $('#camVideo').classList.toggle('mirror', CAM.facing === 'user');
  return true;
}
function stopStream() {
  if (CAM.stream) CAM.stream.getTracks().forEach(tr => tr.stop());
  CAM.stream = CAM.track = null; $('#camVideo').srcObject = null;
}
function closeCameraNow() {
  stopStream(); $('#camView').hidden = true;
  const m = targetMarker();
  CAM.saving.then(() => { if (m && S.cur === m) renderSheetPhotos(); renderMarks(); mgRefreshRow(m, !!CAM.n); if (CAM.n) toast(t("Đã thêm {0} ảnh vào {1}", [CAM.n, markCode(m)])); });
}
async function grabFrame() {
  // Full-resolution still where supported (Chrome Android), otherwise a frame of the live video.
  if (window.ImageCapture && CAM.track && CAM.facing === 'environment') {
    try { const b = await new ImageCapture(CAM.track).takePhoto(); if (b && b.size) return b; } catch (e) { console.warn('takePhoto', e); }
  }
  const v = $('#camVideo'); if (!v.videoWidth) throw new Error(t("Camera chưa sẵn sàng"));
  const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  return canvasToBlob(c, 'image/jpeg', 0.92);
}
async function shoot() {
  if (CAM.busy || !CAM.stream) return; CAM.busy = true;
  const m = targetMarker(); const fl = $('#camFlash');
  fl.classList.remove('go'); void fl.offsetWidth; fl.classList.add('go');
  try {
    const blob = await grabFrame(), now = Date.now();
    const file = new File([blob], `IMG_${stamp(now)}.jpg`, { type: 'image/jpeg', lastModified: now });
    $('#camThumb').style.backgroundImage = `url('${URL.createObjectURL(blob)}')`; $('#camThumb').hidden = false;
    CAM.n++; $('#camCount').textContent = CAM.n;
    CAM.saving = CAM.saving.then(() => savePhoto(m, file)).catch(e => { console.error(e); CAM.n--; $('#camCount').textContent = CAM.n || ''; toast(t("Không lưu được ảnh") + ': ' + (e.message || e), 4000); });
  } catch (e) { console.error(e); toast(t("Không chụp được ảnh") + ': ' + (e.message || e), 4000); }
  finally { CAM.busy = false; }
}
$('#camShot').onclick = shoot;
$('#camClose').onclick = () => closeLayer('camera');
$('#camDone').onclick = () => closeLayer('camera');
$('#camFlip').onclick = async () => { CAM.facing = CAM.facing === 'environment' ? 'user' : 'environment'; if (!(await startStream())) toast(t("Không mở được camera")); };
$('#camSystem').onclick = () => { closeLayer('camera'); setTimeout(() => $('#inCamera').click(), 350); };
document.addEventListener('visibilitychange', () => {
  if ($('#camView').hidden) return;
  if (document.hidden) stopStream(); else startStream();
});

/* ======================= PHOTO DOWNLOAD ======================= */
const stamp = t => { const d = new Date(t); return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`; };
/** Photo files of the given marks, named <code>_<n>_<date>.jpg, in list order. */
function photoItems(ms) {
  const out = [];
  for (const m of sortMarks(ms)) m.photoIds.forEach((pid, i) => {
    const ph = S.photos.get(pid); if (!ph?.blob) return;
    out.push({ m, ph, i, name: asciiName(`${markCode(m)}_${i + 1}_${stamp(ph.created)}.jpg`) });
  });
  return out;
}
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = u8 => { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
/** Minimal ZIP writer (stored, no compression – JPEGs do not shrink anyway). entries: [{name, blob}] */
async function buildZip(entries, onStep) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  const d = new Date(), dt = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dd = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const [k, e] of entries.entries()) {
    onStep && onStep(k + 1, entries.length);
    const data = new Uint8Array(await e.blob.arrayBuffer()), crc = crc32(data), nm = enc.encode(e.name), sz = data.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dt, true); lh.setUint16(12, dd, true); lh.setUint32(14, crc, true); lh.setUint32(18, sz, true); lh.setUint32(22, sz, true);
    lh.setUint16(26, nm.length, true); lh.setUint16(28, 0, true);
    parts.push(lh.buffer, nm, e.blob);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dt, true); ch.setUint16(14, dd, true); ch.setUint32(16, crc, true); ch.setUint32(20, sz, true); ch.setUint32(24, sz, true);
    ch.setUint16(28, nm.length, true); ch.setUint32(42, off, true);
    central.push(ch.buffer, nm);
    off += 30 + nm.length + sz;
  }
  const csize = central.reduce((a, p) => a + (p.byteLength ?? p.length), 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, csize, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}
/** Offer a set of photos: share the images directly (→ “Lưu hình ảnh”, Zalo…) or one ZIP sorted into a folder per mark. */
async function deliverPhotos(items, label, zipBase) {
  if (!items.length) { toast(t("Không có ảnh nào để tải")); return; }
  const files = items.map(it => new File([it.ph.blob], it.name, { type: 'image/jpeg' }));
  const total = items.reduce((a, it) => a + it.ph.blob.size, 0), marks = new Set(items.map(it => it.m.id)).size;
  let canShare = false; try { canShare = files.length <= 40 && !!navigator.canShare?.({ files }); } catch {}
  const ios = isIOS();
  const btns = [{ label: t("Đóng"), value: 'close' }, { label: files.length > 1 ? t("Tải file ZIP") : t("Lưu về máy"), value: 'zip', cls: canShare ? '' : 'primary' }];
  if (canShare) btns.push({ label: ios ? t("Chia sẻ / Lưu vào Ảnh") : t("Chia sẻ ảnh…"), value: 'share', cls: 'primary' });
  const thumbs = items.slice(0, 8).map(it => `<span style="background-image:url('${blobURL('t' + it.ph.id, it.ph.thumb)}')"></span>`).join('');
  const choice = await modal({
    title: t("Tải ảnh hiện trường"), cls: 'deliver',
    html: t("<div class=\"dl-photos\">{0}{1}</div>\n      <p class=\"dl-tip\"><b>{2} ảnh</b> của {3} điểm · {4} · {5}</p>\n      {6}\n      {7}\n      <p class=\"dl-tip\" style=\"font-size:12.5px\">Ảnh là bản đã lưu trong app (cạnh dài tối đa 1920 px). Ảnh gốc vẫn nằm trong thư viện ảnh của máy chụp.</p>", [thumbs, items.length > 8 ? `<b>+${items.length - 8}</b>` : '', items.length, marks, fmtSize(total), esc(label), canShare ? t("<p class=\"dl-tip\"><b>{0}</b>: gửi thẳng sang Zalo, Email, Drive…{1}</p>", [ios ? t("Chia sẻ / Lưu vào Ảnh") : t("Chia sẻ ảnh"), ios ? t(" hoặc chọn <b>“Lưu hình ảnh”</b> để lưu vào thư viện Ảnh.") : '']) : '', files.length > 1 ? t("<p class=\"dl-tip\"><b>File ZIP</b>: tất cả ảnh trong một file, chia thư mục theo mã điểm, kèm danh sách ảnh (mở bằng Excel).</p>") : '']),
    buttons: btns.map(b => ({ ...b, value: () => {
      if (b.value === 'share') navigator.share({ files }).catch(e => { if (e.name !== 'AbortError') toast(t("Không chia sẻ được – hãy dùng nút tải")); });
      return b.value; } })),
  });
  if (choice !== 'zip') return;
  if (files.length === 1) { await saveFile(files[0]); return; }
  busy(t("Đang đóng gói ảnh…"));
  try {
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const folder = m => asciiName(`${markCode(m)}_${(m.title || t(CATS[m.cat].name)).slice(0, 40)}`);
    const csv = [[t("Mã"), t("Loại"), t("Tiêu đề"), t("Bản vẽ"), t("Trang"), t("Trạng thái"), t("Tên file"), t("Thời điểm"), t("Chú thích")].map(q).join(',')];
    items.forEach(it => csv.push([markCode(it.m), t(CATS[it.m.cat].name), it.m.title, dwgName(it.m.drawingId), it.m.page, t(stOf(it.m).label), `${folder(it.m)}/${it.name}`, fmtDate(it.ph.created), it.ph.cap || ''].map(q).join(',')));
    const entries = [{ name: 'danh-sach-anh.csv', blob: new Blob(['\ufeff' + csv.join('\r\n')], { type: 'text/csv' }) },
      ...items.map(it => ({ name: `${folder(it.m)}/${it.name}`, blob: it.ph.blob }))];
    const zip = await buildZip(entries, (k, n) => { $('#busyText').textContent = t("Đang đóng gói ảnh {0}/{1}…", [k, n]); });
    unbusy();
    await deliverFile(zip, `${zipBase}_${stamp(Date.now()).slice(0, 8)}.zip`, t("File ảnh đã sẵn sàng"),
      t("Giải nén để xem ảnh theo từng thư mục mã điểm; file <b>danh-sach-anh.csv</b> liệt kê ảnh nào thuộc điểm nào."));
  } catch (e) { unbusy(); console.error(e); modal({ title: t("Đóng gói ảnh lỗi"), html: esc(e.message || e) }); }
}
async function photosDialog(fromViewer) {
  const projMs = S.markers.filter(m => m.photoIds.length);
  if (!projMs.length) { toast(t("Dự án chưa có ảnh hiện trường nào")); return; }
  const opts = [];
  if (fromViewer && S.drawing) {
    const dm = dwgMarkers().filter(m => m.photoIds.length);
    if (filterActive()) opts.push({ k: 'filter', l: t("Bản vẽ này – theo bộ lọc ({0})", [esc(filterSummary())]), ms: dm.filter(passFilter) });
    opts.push({ k: 'dwg', l: t("Bản vẽ “{0}”", [esc(S.drawing.name)]), ms: dm });
  }
  opts.push({ k: 'proj', l: t("Toàn bộ dự án ({0} bản vẽ)", [S.drawings.length]), ms: projMs });
  const n = ms => ms.reduce((a, m) => a + m.photoIds.length, 0);
  const pick = await modal({
    title: t("Tải ảnh hiện trường"),
    html: opts.map((o, i) => t("<label class=\"ck\"><input type=\"radio\" name=\"pScope\" value=\"{0}\" {1}><span>{2}<br><small style=\"color:#64748b\">{3} ảnh</small></span></label>", [i, i === 0 ? 'checked' : '', o.l, n(o.ms)])).join(''),
    buttons: [{ label: t("Hủy"), value: null }, { label: t("Tiếp tục"), cls: 'primary', value: () => +document.querySelector('input[name="pScope"]:checked').value }],
  });
  if (pick == null) return;
  const o = opts[pick];
  if (Cloud.isCloud(S.project.id) && !await teamReady(o.ms, [])) return;
  const base = asciiName(`AnhHienTruong_${S.project.code || S.project.name}${o.k !== 'proj' ? '_' + S.drawing.name : ''}`);
  deliverPhotos(photoItems(o.ms), o.k === 'proj' ? t("toàn dự án") : t("bản vẽ ") + S.drawing.name, base);
}
$('#shPhotoDl').onclick = async () => { const m = S.cur; if (m && Cloud.isCloud(m.projectId) && !await teamReady([m], [])) return; if (m) deliverPhotos(photoItems([m]), markCode(m) + (m.title ? ' – ' + m.title : ''), asciiName(`Anh_${markCode(m)}`)); };

/* ======================= PHOTO VIEWER ======================= */
const PV = { m: null, i: 0, z: 1, px: 0, py: 0 };
function openPhotoViewer(m, i) {
  PV.m = m; PV.i = i; $('#photoViewer').hidden = false;
  pushLayer('photo', () => { $('#photoViewer').hidden = true; $('#pvImg').src = ''; mgRefreshRow(PV.m); });
  showPV();
}
function showPV() {
  const ids = PV.m.photoIds;
  if (!ids.length) { closeLayer('photo'); return; }
  PV.i = clamp(PV.i, 0, ids.length - 1);
  const ph = S.photos.get(ids[PV.i]); if (!ph) { closeLayer('photo'); return; }
  PV.z = 1; PV.px = PV.py = 0; pvApply();
  $('#pvImg').src = blobURL('f' + ph.id, ph.blob);
  $('#pvCounter').textContent = `${markCode(PV.m)} · ${PV.i + 1}/${ids.length}`;
  $('#pvCaption').textContent = `${PV.m.title || markCode(PV.m)} · ${fmtDate(ph.created)}`;
  $('#pvCapIn').value = ph.cap || '';
  $('#pvPrev').hidden = PV.i === 0; $('#pvNext').hidden = PV.i === ids.length - 1;
  const ed = Cloud.canEditMark(PV.m); $('#pvEdit').hidden = $('#pvDelete').hidden = !ed; $('#pvCapIn').readOnly = !ed;
  if (!ph.blob) {
    $('#pvImg').src = blobURL('t' + ph.id, ph.thumb);
    // v2.9: ảnh đầy đủ chưa về máy (dự án nhóm) → tải ngay ảnh này, không chờ lượt tải nền
    if (Cloud.isCloud(PV.m.projectId)) { const id = ph.id; Cloud.ensurePhotos(PV.m.projectId, [id]).then(() => { if (!$('#photoViewer').hidden && PV.m?.photoIds[PV.i] === id && S.photos.get(id)?.blob) showPV(); }).catch(() => {}); }
  }
}
function pvApply() { $('#pvImg').style.transform = `translate(${PV.px}px,${PV.py}px) scale(${PV.z})`; }
$('#pvClose').onclick = () => closeLayer('photo');
async function savePvCaption() {
  const ph = PV.m && S.photos.get(PV.m.photoIds[PV.i]); if (!ph) return;
  const v = $('#pvCapIn').value.trim(); if ((ph.cap || '') === v || !Cloud.canEditMark(PV.m)) return;
  ph.cap = v; await DB.put('photos', ph); await saveMarker(PV.m);
  if (S.cur === PV.m) renderSheetPhotos();
}
$('#pvCapIn').addEventListener('change', savePvCaption);
$('#pvCapIn').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
['#pvPrev', '#pvNext', '#pvClose'].forEach(sel => $(sel).addEventListener('pointerdown', savePvCaption));
$('#pvEdit').onclick = async () => { await savePvCaption(); const ph = S.photos.get(PV.m.photoIds[PV.i]); if (ph) openPhotoEditor(ph); };
$('#pvPrev').onclick = () => { PV.i--; showPV(); };
$('#pvDownload').onclick = () => {
  const it = photoItems([PV.m]).find(x => x.ph.id === PV.m.photoIds[PV.i]); if (!it) return;
  deliverFile(new Blob([it.ph.blob], { type: 'image/jpeg' }), it.name, t("Ảnh hiện trường"));
};
$('#pvNext').onclick = () => { PV.i++; showPV(); };
$('#pvDelete').onclick = async () => {
  if (!await confirmBox(t("Xóa ảnh này?"), t("Ảnh sẽ bị xóa khỏi điểm ghi nhận."), t("Xóa"), true)) return;
  const pid = PV.m.photoIds[PV.i];
  PV.m.photoIds.splice(PV.i, 1); await DB.del('photos', pid); S.photos.delete(pid);
  await saveMarker(PV.m); renderSheetPhotos(); renderMarks(); showPV();
};
(() => {
  const st = $('#pvStage'), img = $('#pvImg'), pts = new Map(); let g = null, lastT = 0;
  st.addEventListener('pointerdown', e => {
    if (document.activeElement === $('#pvCapIn')) $('#pvCapIn').blur();
    st.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); img.classList.add('drag');
    if (pts.size === 1) g = { t: 'pan', x: e.clientX, y: e.clientY, px: PV.px, py: PV.py };
    else if (pts.size === 2) { const [a, b] = [...pts.values()]; g = { t: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: PV.z }; }
  });
  st.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId) || !g) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.t === 'pan' && pts.size === 1) { PV.px = g.px + (e.clientX - g.x); PV.py = PV.z > 1 ? g.py + (e.clientY - g.y) : 0; pvApply(); }
    else if (g.t === 'pinch' && pts.size === 2) { const [a, b] = [...pts.values()]; PV.z = clamp(g.z * Math.hypot(a.x - b.x, a.y - b.y) / g.d, 1, 6); pvApply(); }
  });
  const end = e => {
    if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId); img.classList.remove('drag');
    if (g?.t === 'pan' && pts.size === 0) {
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (PV.z === 1) {
        if (dx < -60 && PV.i < PV.m.photoIds.length - 1) { PV.i++; showPV(); }
        else if (dx > 60 && PV.i > 0) { PV.i--; showPV(); }
        else { PV.px = 0; pvApply(); }
      }
      if (Math.hypot(dx, dy) < 10) { const now = Date.now(); if (now - lastT < 320) { PV.z = PV.z > 1 ? 1 : 2.5; PV.px = PV.py = 0; pvApply(); lastT = 0; } else lastT = now; }
      g = null;
    } else if (pts.size === 0) { g = null; if (PV.z <= 1) { PV.z = 1; PV.px = PV.py = 0; pvApply(); } }
    else if (pts.size === 1) { const p = [...pts.values()][0]; g = { t: 'pan', x: p.x, y: p.y, px: PV.px, py: PV.py }; }
  };
  st.addEventListener('pointerup', end); st.addEventListener('pointercancel', end);
})();

/* ======================= PHOTO MARKUP (circle / arrow / box / pen / text on a site photo) ======================= */
const PE = { ph: null, img: null, shapes: [], tool: 'ellipse', color: '#ef4444', cur: null, useOrig: false };
async function openPhotoEditor(ph) {
  PE.ph = ph; PE.shapes = []; PE.cur = null; PE.useOrig = false;
  try { PE.img = await loadImage(ph.blob); } catch (e) { toast(e.message); return; }
  const c = $('#peCanvas'); c.width = PE.img.naturalWidth; c.height = PE.img.naturalHeight;
  $('#peOrig').hidden = !ph.orig;
  $('#photoEdit').hidden = false;
  pushLayer('photoedit', () => { $('#photoEdit').hidden = true; PE.img = null; });
  peDraw();
}
const peLW = () => Math.max(4, Math.round(Math.max(PE.img.naturalWidth, PE.img.naturalHeight) / 220));
function peShape(ctx, s) {
  const lw = s.lw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const stroke = path => { ctx.strokeStyle = 'rgba(0,0,0,.45)'; ctx.lineWidth = lw + Math.max(2, lw * 0.5); path(); ctx.stroke(); ctx.strokeStyle = s.color; ctx.lineWidth = lw; path(); ctx.stroke(); };
  if (s.t === 'ellipse') stroke(() => { ctx.beginPath(); ctx.ellipse((s.x0 + s.x1) / 2, (s.y0 + s.y1) / 2, Math.abs(s.x1 - s.x0) / 2 || 1, Math.abs(s.y1 - s.y0) / 2 || 1, 0, 0, Math.PI * 2); });
  else if (s.t === 'rect') stroke(() => { ctx.beginPath(); ctx.rect(Math.min(s.x0, s.x1), Math.min(s.y0, s.y1), Math.abs(s.x1 - s.x0), Math.abs(s.y1 - s.y0)); });
  else if (s.t === 'pen') stroke(() => { ctx.beginPath(); s.pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); });
  else if (s.t === 'arrow') {
    const a = Math.atan2(s.y1 - s.y0, s.x1 - s.x0), h = lw * 4.2;
    stroke(() => { ctx.beginPath(); ctx.moveTo(s.x0, s.y0); ctx.lineTo(s.x1, s.y1);
      ctx.moveTo(s.x1 - h * Math.cos(a - 0.45), s.y1 - h * Math.sin(a - 0.45)); ctx.lineTo(s.x1, s.y1); ctx.lineTo(s.x1 - h * Math.cos(a + 0.45), s.y1 - h * Math.sin(a + 0.45)); });
  } else if (s.t === 'text') {
    const fs = s.lw * 6.5; ctx.font = `700 ${fs}px 'Be Vietnam Pro', system-ui, sans-serif`; ctx.textBaseline = 'middle';
    const w = ctx.measureText(s.text).width, pad = fs * 0.3;
    ctx.fillStyle = s.color === '#ffffff' || s.color === '#facc15' ? 'rgba(15,23,42,.78)' : 'rgba(255,255,255,.88)';
    ctx.fillRect(s.x0 - pad, s.y0 - fs * 0.62, w + pad * 2, fs * 1.24);
    ctx.fillStyle = s.color; ctx.fillText(s.text, s.x0, s.y0);
  }
}
function peDraw() {
  const c = $('#peCanvas'), ctx = c.getContext('2d');
  ctx.drawImage(PE.img, 0, 0, c.width, c.height);
  PE.shapes.forEach(s => peShape(ctx, s)); if (PE.cur) peShape(ctx, PE.cur);
  $('#peUndo').disabled = !PE.shapes.length;
}
(() => {
  const c = $('#peCanvas');
  const pos = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
  c.addEventListener('pointerdown', async e => {
    if (!PE.img || PE.cur) return; e.preventDefault();
    const [x, y] = pos(e);
    if (PE.tool === 'text') {
      const txt = await promptBox(t("Nhập chữ ghi lên ảnh"), '', t("VD: Nứt 2mm, Thiếu bu lông…"));
      if (txt) { PE.shapes.push({ t: 'text', x0: x, y0: y, text: txt, color: PE.color, lw: peLW() }); peDraw(); }
      return;
    }
    c.setPointerCapture(e.pointerId);
    PE.cur = { t: PE.tool, x0: x, y0: y, x1: x, y1: y, pts: [[x, y]], color: PE.color, lw: peLW(), pid: e.pointerId };
  });
  c.addEventListener('pointermove', e => {
    if (!PE.cur || e.pointerId !== PE.cur.pid) return;
    const [x, y] = pos(e); PE.cur.x1 = x; PE.cur.y1 = y; if (PE.cur.t === 'pen') PE.cur.pts.push([x, y]);
    peDraw();
  });
  const end = e => {
    if (!PE.cur || e.pointerId !== PE.cur.pid) return;
    const s = PE.cur; PE.cur = null;
    if (Math.hypot(s.x1 - s.x0, s.y1 - s.y0) > peLW() * 2 || (s.t === 'pen' && s.pts.length > 2)) PE.shapes.push(s);
    peDraw();
  };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
})();
$('#peTools').onclick = e => { const b = e.target.closest('button'); if (!b) return; PE.tool = b.dataset.t; $('#peTools').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
$('#peColors').onclick = e => { const b = e.target.closest('button'); if (!b) return; PE.color = b.dataset.c; $('#peColors').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
$('#peUndo').onclick = () => { PE.shapes.pop(); peDraw(); };
$('#peCancel').onclick = async () => { if (PE.shapes.length && !await confirmBox(t("Bỏ các nét vẽ?"), t("Các nét vẽ chưa lưu sẽ bị bỏ."), t("Bỏ"), true)) return; closeLayer('photoedit'); };
$('#peOrig').onclick = async () => {
  if (!await confirmBox(t("Khôi phục ảnh gốc?"), t("Xóa toàn bộ nét vẽ đã lưu trên ảnh này và quay về ảnh chụp ban đầu."), t("Khôi phục"))) return;
  await storeEditedPhoto(PE.ph.orig, true); closeLayer('photoedit');
};
$('#peSave').onclick = async () => {
  if (!PE.shapes.length) { closeLayer('photoedit'); return; }
  busy(t("Đang lưu ảnh…"));
  try { await storeEditedPhoto(await canvasToBlob($('#peCanvas'), 'image/jpeg', 0.88), false); closeLayer('photoedit'); toast(t("Đã lưu nét vẽ trên ảnh")); }
  catch (e) { console.error(e); modal({ title: t("Không lưu được ảnh"), html: esc(e.message || e) }); }
  finally { unbusy(); }
};
async function storeEditedPhoto(blob, restore) {
  const ph = PE.ph;
  if (restore) delete ph.orig; else if (!ph.orig) ph.orig = ph.blob; // keep the untouched photo once
  ph.blob = blob; ph.thumb = (await compressImage(blob, 360, 0.72)).blob; ph.rev = ph._have = uid();
  await DB.put('photos', ph);
  ['f', 't'].forEach(k => { const u = urlCache.get(k + ph.id); if (u) { URL.revokeObjectURL(u); urlCache.delete(k + ph.id); } });
  const m = S.markers.find(x => x.id === ph.markerId); if (m) await saveMarker(m);
  if (!$('#photoViewer').hidden) showPV();
  if (S.cur && S.cur.photoIds.includes(ph.id)) renderSheetPhotos();
  renderMarks();
}

/* ======================= FILTER ======================= */
/** v2.12: các báo cáo đã ghi trên điểm của dự án (lấy từ m.reps – có cả báo cáo xuất trên máy khác), mới nhất trước */
function fltReports() {
  const map = new Map();
  for (const m of S.markers) for (const r of repsOf(m)) if (r?.id && !map.has(r.id)) map.set(r.id, r);
  return [...map.values()].sort((a, b) => (b.at || 0) - (a.at || 0));
}
function filterSummary(proj = false) {
  const f = S.filter, parts = [];
  if (proj && f.grps?.length) parts.push(f.grps.map(g => g ? grpName(g) : t("Chưa phân nhóm")).join(', ')); // v2.15
  if (proj && f.dwgs?.length) parts.push(f.dwgs.length === 1 ? dwgName(f.dwgs[0]) : t("{0} bản vẽ", [f.dwgs.length]));
  if (f.cats.length) parts.push(f.cats.map(c => t(CATS[c].name)).join(', '));
  if (f.st === 'open') parts.push(t("chưa xong")); if (f.st === 'closed') parts.push(t("đã xong"));
  if (f.sts?.length) parts.push(f.sts.map(k => t(ST[k]?.label || k)).join(', '));
  if (f.owners?.length) parts.push(f.owners.map(o => o || t("chưa giao phụ trách")).join(', '));
  if (f.by) parts.push(t("tạo bởi {0}", [creatorName(f.by)]));
  if (f.due) parts.push({ over: t("quá hạn"), soon: t("đến hạn trong 7 ngày"), none: t("chưa đặt hạn") }[f.due] || '');
  if (f.photo) parts.push(f.photo === 'yes' ? t("có ảnh") : t("chưa có ảnh"));
  if (f.rep) {
    const r = f.rep.startsWith('r:') ? fltReports().find(x => 'r:' + x.id === f.rep) : null;
    parts.push(f.rep === 'none' ? t("chưa xuất báo cáo") : f.rep === 'any' ? t("đã xuất báo cáo") : r ? t("trong báo cáo {0}", [rpRefLabel(r)]) : t("trong báo cáo đã chọn"));
  }
  if (f.work) { const w = worksOf(S.project).find(x => x.id === f.work), st = w?.steps.find(x => x.id === f.step); parts.push((w?.name || '?') + (st ? ' – ' + t(isOptStep(w, st) ? "có làm “{0}”" : "chưa xong “{0}”", [st.name]) : '')); }
  if (f.teams?.length) { const nm = f.teams.map(x => x ? teamName(x) : t("chưa giao đội")).join(', '); parts.push(f.tmode === 'any' ? t("có tham gia: {0}", [nm]) : t("đội phụ trách: {0}", [nm])); }
  if (f.toth) parts.push(t("có đội khác làm"));
  if (dateRange(f)) parts.push(f.dby === 'u'
    ? ({ today: t("cập nhật hôm nay"), yest: t("cập nhật hôm qua"), '7': t("cập nhật 7 ngày qua"), '30': t("cập nhật 30 ngày qua") }[f.dmode] ||
      t("cập nhật {0} – {1}", [f.dfrom ? fmtISO(f.dfrom) : '…', f.dto ? fmtISO(f.dto) : '…']))
    : ({ today: t("ghi nhận hôm nay"), yest: t("ghi nhận hôm qua"), '7': t("ghi nhận 7 ngày qua"), '30': t("ghi nhận 30 ngày qua") }[f.dmode] ||
      t("ghi nhận {0} – {1}", [f.dfrom ? fmtISO(f.dfrom) : '…', f.dto ? fmtISO(f.dto) : '…'])));
  return parts.join(' · ');
}
function updateFilterUI() {
  const on = filterActive();
  $('#filterDot').hidden = !on; $('#lpFilterDot').hidden = !on;
  const bar = $('#filterBar');
  if (on && S.drawing) {
    const all = dwgMarkers(), n = all.filter(passFilter).length;
    bar.innerHTML = t("<svg style=\"width:18px;height:18px\"><use href=\"#i-filter\"/></svg><span>Lọc: {0} — {1}/{2} điểm</span><button id=\"fbEdit\">Sửa</button><button id=\"fbClear\">Bỏ lọc</button>", [esc(filterSummary()), n, all.length]);
    $('#fbEdit').onclick = () => openFilter(false); $('#fbClear').onclick = () => { S.filter = emptyFilter(); afterFilter(); };
    bar.hidden = false;
  } else bar.hidden = true;
}
function afterFilter() {
  updateFilterUI(); renderMarks(); if (!$('#listPanel').hidden) renderList(); if (S.cur && !sheet.hidden) updateNav();
  if ($('#project').classList.contains('active')) renderProject();
  if (mgOpen()) { MG.limit = 60; renderMgr(); }
}
async function openFilter(proj = false) {
  proj = proj === true;
  const f = { ...emptyFilter(), ...S.filter, cats: [...S.filter.cats], dwgs: [...(S.filter.dwgs || [])], grps: [...(S.filter.grps || [])], sts: [...(S.filter.sts || [])], owners: [...(S.filter.owners || [])], teams: [...(S.filter.teams || [])] };
  const dwgGrp = proj && S.drawings.length > 1 ? `<div class="grp"><span>${esc(t("Bản vẽ"))}</span><div class="chips dwg-chips" id="fDwgs">${S.drawings.map(d => `<button class="chip lt ${f.dwgs.includes(d.id) ? 'on' : ''}" data-w="${d.id}"><span>${esc(d.name)}</span></button>`).join('')}</div></div>` : '';
  // v2.15: lọc theo nhóm bản vẽ (chọn nhiều; '' = chưa phân nhóm)
  const gsF = groupsOf(S.project), grpF = proj && gsF.length ? `<div class="grp"><span>${esc(t("Nhóm bản vẽ (chọn nhiều)"))}</span><div class="chips multi" id="fGrps">${[...gsF.map(g => [g.id, g.name]), ...(S.drawings.some(d => !grpOf(d)) ? [['', t("Chưa phân nhóm")]] : [])].map(([k, l]) => `<button class="chip lt ${f.grps.includes(k) ? 'on' : ''}" data-k="${esc(k)}">${esc(l)}</button>`).join('')}</div></div>` : '';
  const DM = [['all', t("Tất cả")], ['today', t("Hôm nay")], ['yest', t("Hôm qua")], ['7', t("7 ngày qua")], ['30', t("30 ngày qua")], ['range', t("Chọn ngày…")]];
  // v2.14: chọn mốc thời gian – ngày tạo hay lần cập nhật gần nhất
  const DBY = [['c', t("Ngày tạo")], ['u', t("Lần cập nhật gần nhất")]];
  const dateGrp = `<div class="grp"><span>${esc(t("Thời gian"))}</span><div class="chips" id="fDby">${DBY.map(([k, l]) => `<button class="chip lt ${f.dby === k ? 'on' : ''}" data-k="${k}">${esc(l)}</button>`).join('')}</div>
      <div class="chips" id="fDate" style="margin-top:6px">${DM.map(([k, l]) => `<button class="chip lt ${f.dmode === k ? 'on' : ''}" data-d="${k}">${esc(l)}</button>`).join('')}</div>
      <div class="drange" id="fRange" ${f.dmode === 'range' ? '' : 'hidden'}><label><span>${esc(t("Từ ngày"))}</span><input type="date" id="fFrom" value="${f.dfrom}"></label><label><span>${esc(t("Đến ngày"))}</span><input type="date" id="fTo" value="${f.dto}"></label></div></div>`;
  const owners = [...new Set(S.markers.map(m => (m.owner || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const chipGrp = (title, id, items, on, multi) => `<div class="grp"><span>${esc(title)}</span><div class="chips${multi ? ' multi' : ''}" id="${id}">${items.map(([k, l, dot]) => `<button class="chip lt ${on(k) ? 'on' : ''}" data-k="${esc(k)}">${dot ? `<i class="st-dot" style="background:${dot}"></i>` : ''}${esc(l)}</button>`).join('')}</div></div>`;
  // trạng thái cụ thể: chỉ các bước của những loại đang có trong dự án
  const presentCats = new Set(S.markers.map(m => m.cat)), stKeys = [];
  for (const fl of [FLOW.VM, FLOW.PS, FLOW._]) if ((fl === FLOW._ ? CAT_KEYS.filter(c => !FLOW[c]) : CAT_KEYS.filter(c => FLOW[c] === fl)).some(c => presentCats.has(c))) stKeys.push(...fl);
  const reps = fltReports();
  const creators = [...new Set(S.markers.map(m => m.by || '').filter(Boolean))].sort((a, b) => creatorName(a).localeCompare(creatorName(b)));
  const byGrp = creators.length ? `<div class="grp"><span>${esc(t("Người tạo"))}</span><select id="fBy"><option value="">${esc(t("Tất cả"))}</option>${creators.map(e => `<option value="${esc(e)}" ${f.by === e ? 'selected' : ''}>${esc(creatorName(e))}${e === Cloud.user?.email ? esc(t(" (tôi)")) : ''}</option>`).join('')}</select></div>` : '';
  const works = worksOf(S.project);
  const stepOpts = wid => { const w = works.find(x => x.id === wid); return `<option value="">${esc(t("Mọi bước"))}</option>` + (w ? w.steps.map(st => `<option value="${st.id}" ${f.step === st.id ? 'selected' : ''}>${esc(isOptStep(w, st) ? t("Có làm “{0}”", [st.name]) : t("Chưa xong “{0}”", [st.name]))}</option>`).join('') : ''); };
  const workGrp = works.length ? `<div class="grp"><span>${esc(t("Công tác thi công (Hiện trạng)"))}</span><select id="fWork"><option value="">${esc(t("Tất cả"))}</option>${works.map(w => `<option value="${w.id}" ${f.work === w.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select>
      <select id="fStep" style="margin-top:6px" ${f.work ? '' : 'hidden'}>${stepOpts(f.work)}</select></div>` : '';
  const ALL = [['', t("Tất cả")]];
  const tms = teamsOf(S.project);
  const teamGrp = tms.length ? chipGrp(t("Đội thi công – Hiện trạng (chọn nhiều)"), 'fTeams', [...tms.map(x => [x.id, x.name, x.color]), ['', t("Chưa giao đội"), '#cbd5e1']], k => f.teams.includes(k), true) +
    chipGrp(t("Tính đội theo"), 'fTmode', [['main', t("Đội phụ trách")], ['any', t("Có tham gia làm bước")]], k => f.tmode === k) +
    chipGrp(t("Đội khác làm"), 'fToth', [...ALL, ['1', t("Có bước do đội khác làm"), OTHER_COL]], k => f.toth === k) : '';
  const html = grpF + dwgGrp + workGrp + teamGrp +
    `<div class="grp"><span>${esc(t("Loại ghi nhận"))}</span><div class="chips" id="fCats">${CAT_KEYS.map(c => `<button class="chip lt ${f.cats.includes(c) ? 'on' : ''}" data-c="${c}">${catIcon(c, '#64748b', '')}${esc(t(CATS[c].name))}</button>`).join('')}</div></div>` +
    `<div class="grp"><span>${esc(t("Trạng thái"))}</span><div class="chips" id="fSt">${[['all', t("Tất cả")], ['open', t("Chưa xong")], ['closed', t("Đã xong / đóng")]].map(([k, l]) => `<button class="chip lt ${f.st === k ? 'on' : ''}" data-s="${k}">${esc(l)}</button>`).join('')}</div></div>` +
    (stKeys.length ? chipGrp(t("Bước trạng thái (chọn nhiều)"), 'fSts', stKeys.map(k => [k, t(ST[k].label), ST[k].color]), k => f.sts.includes(k), true) : '') +
    chipGrp(t("Hạn xử lý"), 'fDue', [...ALL, ['over', t("Quá hạn")], ['soon', t("Đến hạn trong 7 ngày")], ['none', t("Chưa đặt hạn")]], k => f.due === k) +
    dateGrp +
    chipGrp(t("Phụ trách (chọn nhiều)"), 'fOwners', [['', t("Chưa giao phụ trách")], ...owners.map(o => [o, o])], k => f.owners.includes(k), true) +
    byGrp +
    `<div class="grp"><span>${esc(t("Báo cáo"))}</span><select id="fRep"><option value="">${esc(t("Tất cả"))}</option><option value="none" ${f.rep === 'none' ? 'selected' : ''}>${esc(t("Chưa xuất trong báo cáo nào"))}</option><option value="any" ${f.rep === 'any' ? 'selected' : ''}>${esc(t("Đã xuất trong báo cáo"))}</option>${reps.map(r => `<option value="r:${esc(r.id)}" ${f.rep === 'r:' + r.id ? 'selected' : ''}>${esc(rpRefLabel(r) + (r.t && r.no ? ' · ' + r.t : ''))}</option>`).join('')}</select></div>` +
    chipGrp(t("Ảnh"), 'fPhoto', [...ALL, ['yes', t("Có ảnh")], ['no', t("Chưa có ảnh")]], k => f.photo === k);
  const res = await modal({
    title: t("Bộ lọc"), cls: 'fmodal',
    html,
    buttons: [{ label: t("Bỏ lọc"), value: 'clear' }, { label: t("Áp dụng"), cls: 'primary', value: () => {
      let a = f.dmode === 'range' ? $('#fFrom').value : '', b = f.dmode === 'range' ? $('#fTo').value : '';
      if (a && b && a > b) [a, b] = [b, a]; // dates entered the wrong way round
      const work = $('#fWork')?.value || '';
      return { ...f, by: $('#fBy')?.value || '', rep: $('#fRep').value, dfrom: a, dto: b, work, step: work ? $('#fStep').value : '' };
    } }],
    onOpen: b => {
      $('#fWork', b)?.addEventListener('change', e => { f.step = ''; $('#fStep', b).innerHTML = stepOpts(e.target.value); $('#fStep', b).hidden = !e.target.value; });
      b.querySelectorAll('#fDwgs button').forEach(x => x.onclick = () => { const w = x.dataset.w; f.dwgs = f.dwgs.includes(w) ? f.dwgs.filter(y => y !== w) : [...f.dwgs, w]; x.classList.toggle('on'); });
      b.querySelectorAll('#fCats button').forEach(x => x.onclick = () => { const c = x.dataset.c; f.cats = f.cats.includes(c) ? f.cats.filter(y => y !== c) : [...f.cats, c]; x.classList.toggle('on'); });
      b.querySelectorAll('#fSt button').forEach(x => x.onclick = () => { f.st = x.dataset.s; b.querySelectorAll('#fSt button').forEach(y => y.classList.toggle('on', y === x)); });
      // v2.12: nhóm chọn nhiều (sts, owners) và chọn một (due, photo)
      [['#fSts', 'sts'], ['#fOwners', 'owners'], ['#fTeams', 'teams'], ['#fGrps', 'grps']].forEach(([sel, key]) => b.querySelectorAll(sel + ' button').forEach(x => x.onclick = () => { const v = x.dataset.k; f[key] = f[key].includes(v) ? f[key].filter(y => y !== v) : [...f[key], v]; x.classList.toggle('on'); }));
      [['#fDue', 'due'], ['#fPhoto', 'photo'], ['#fTmode', 'tmode'], ['#fToth', 'toth'], ['#fDby', 'dby']].forEach(([sel, key]) => b.querySelectorAll(sel + ' button').forEach(x => x.onclick = () => { f[key] = x.dataset.k; b.querySelectorAll(sel + ' button').forEach(y => y.classList.toggle('on', y === x)); }));
      b.querySelectorAll('#fDate button').forEach(x => x.onclick = () => {
        f.dmode = x.dataset.d; b.querySelectorAll('#fDate button').forEach(y => y.classList.toggle('on', y === x));
        $('#fRange').hidden = f.dmode !== 'range';
        if (f.dmode === 'range' && !$('#fFrom').value && !$('#fTo').value) { $('#fFrom').value = isoDay(Date.now() - 6 * DAY); $('#fTo').value = isoDay(Date.now()); }
      });
    },
  });
  if (res === 'clear') S.filter = emptyFilter();
  else if (res) S.filter = res;
  else return;
  afterFilter();
}
$('#btnFilter').onclick = () => openFilter(false);
$('#lpFilter').onclick = () => openFilter(LS.proj);
$('#pjFilter').onclick = () => openFilter(true);

/* ======================= LIST ======================= */
const catOrder = c => CAT_KEYS.indexOf(c);
const numOf = m => m.n ?? 1e9;
const sortMarks = ms => [...ms].sort((a, b) => catOrder(a.cat) - catOrder(b.cat) || numOf(a) - numOf(b));
/** LS: phạm vi danh sách – trong một bản vẽ (mặc định) hoặc toàn dự án (v2.7: bấm thẻ thống kê ở màn hình dự án). */
let LS = { proj: false, cat: null, items: [] };
function openList() { LS = { proj: false, cat: null, items: [] }; $('#lpTitle').textContent = t("Danh sách"); $('#listPanel').hidden = false; pushLayer('list', () => { $('#listPanel').hidden = true; }); renderList(); }
/** opts.ids (v2.11): chỉ các điểm này (VD điểm của một báo cáo) – không áp bộ lọc; opts.title: tiêu đề danh sách */
function openProjList(cat, opts = {}) {
  LS = { proj: true, cat: cat || null, items: [], ids: opts.ids || null };
  $('#lpTitle').textContent = opts.title || (cat ? t("{0} – toàn dự án", [t(CATS[cat].name)]) : t("Toàn dự án"));
  $('#lpSearch').value = '';
  $('#listPanel').hidden = false; pushLayer('list', () => { $('#listPanel').hidden = true; LS.proj = false; LS.ids = null; }); renderList();
}
const codeCmp = (a, b) => catOrder(a.cat) - catOrder(b.cat) || numOf(a) - numOf(b);
const LIST_SORTS = {
  code: codeCmp,
  due: (a, b) => isClosed(a) - isClosed(b) || (a.due ? 0 : 1) - (b.due ? 0 : 1) || String(a.due || '').localeCompare(String(b.due || '')) || codeCmp(a, b),
  open: (a, b) => isClosed(a) - isClosed(b) || isOverdue(b) - isOverdue(a) || codeCmp(a, b),
  updated: (a, b) => (b.updated || 0) - (a.updated || 0),
  created: (a, b) => (b.created || 0) - (a.created || 0),
};
function listSortKey() { try { const v = localStorage.getItem('pm.lpSort'); return LIST_SORTS[v] ? v : 'code'; } catch { return 'code'; } }
$('#lpSort').value = listSortKey();
$('#lpSort').onchange = () => { try { localStorage.setItem('pm.lpSort', $('#lpSort').value); } catch {} renderList(); };
function renderList() {
  const q = $('#lpSearch').value.trim().toLowerCase();
  const all = LS.proj ? S.markers.filter(m => (!LS.cat || m.cat === LS.cat) && (!LS.ids || LS.ids.has(m.id))) : dwgMarkers(), sk = LIST_SORTS[$('#lpSort').value] ? $('#lpSort').value : 'code';
  const pass = LS.ids ? () => true : LS.proj ? passProj : passFilter, dOrd = id => S.drawings.findIndex(d => d.id === id);
  const sorter = LS.proj && sk === 'code' ? (a, b) => dOrd(a.drawingId) - dOrd(b.drawingId) || codeCmp(a, b) : LIST_SORTS[sk];
  const ms = [...(all.filter(pass).filter(m => !q || (markCode(m) + ' ' + m.title + ' ' + m.note + ' ' + (m.owner || '') + ' ' + Object.values(m.extra || {}).join(' ')).toLowerCase().includes(q)))].sort(sorter);
  LS.items = ms;
  const open = ms.filter(m => !isClosed(m)).length, over = ms.filter(isOverdue).length;
  $('#lpSum').innerHTML = t("<b>{0}</b>{1} điểm · {2} chưa xong{3}{4}", [ms.length, ms.length !== all.length ? '/' + all.length : '', open, over ? t(" · <span style=\"color:#dc2626\">{0} quá hạn</span>", [over]) : '', !LS.ids && filterActive(LS.proj) ? t(" · lọc: {0}", [esc(filterSummary(LS.proj))]) : '']);
  const box = $('#lpList'); box.innerHTML = '';
  if (!ms.length) { box.innerHTML = `<div class="empty"><p>${all.length ? t("Không có điểm phù hợp.") : t("Chưa có điểm ghi nhận nào.<br>Bấm “Đánh dấu”, chọn loại rồi chạm/kéo trên bản vẽ.")}</p></div>`; return; }
  let lastCat = null, lastDwg = null;
  ms.forEach(m => {
    if (LS.proj && sk === 'code') { if (m.drawingId !== lastDwg) { lastDwg = m.drawingId; const n = ms.filter(x => x.drawingId === m.drawingId).length; box.insertAdjacentHTML('beforeend', `<div class="lp-page">${esc(dwgName(m.drawingId))} (${n})</div>`); } }
    else if (sk === 'code' && m.cat !== lastCat) { lastCat = m.cat; const n = ms.filter(x => x.cat === m.cat).length; box.insertAdjacentHTML('beforeend', `<div class="lp-page">${esc(t(CATS[m.cat].name))} (${n})</div>`); }
    const st = stOf(m), ph = m.photoIds.length ? S.photos.get(m.photoIds[0]) : null;
    const b = document.createElement('button'); b.className = 'lp-item';
    b.innerHTML = t("<svg class=\"ic\" viewBox=\"-18 -18 36 36\">{0}</svg>\n      <div class=\"body\"><div class=\"t {1}\"><span class=\"code\" style=\"background:{2}\">{3}</span>{4}</div>\n      {5}\n      <div class=\"m\">{6} · {7} · {8} · {9} ảnh{10}{11}</div></div>\n      {12}", [symbolInner(m.cat, st.color, nLabel(m), 13), m.title ? '' : 'empty-t', st.color, esc(markCode(m)), esc(m.title || t("(chưa có tiêu đề)")), m.note ? `<div class="d">${esc(m.note)}</div>` : '', t(st.label), t(KINDS[m.kind]), esc(t("tr.{0}", [m.page])), m.photoIds.length, m.owner ? ' · ' + esc(m.owner) : '', m.due ? t(" · <span class=\"due-txt {0}\">Hạn {1}{2}</span>", [isOverdue(m) ? 'over' : '', fmtISO(m.due), isOverdue(m) ? t(" (quá hạn)") : '']) : '', ph ? `<div class="ph" style="background-image:url('${blobURL('t' + ph.id, ph.thumb)}')"></div>` : '']);
    { const wp = workProg(m); if (wp) b.querySelector('.m').insertAdjacentHTML('afterbegin', `<span class="wk">${esc(wp.w.name)} ${wp.done}/${wp.total}</span> · `); }
    if (m.cat === WORK_CAT && teamsOf(S.project).length) b.querySelector('.m').insertAdjacentHTML('afterbegin', teamPill(markTeam(m)) + (hasOther(m) ? ` <span class="tm-oth">${esc(t("+đội khác"))}</span>` : '') + ' · ');
    if (LS.proj) b.querySelector('.m').insertAdjacentHTML('afterbegin', `<span class="dw">${esc(dwgName(m.drawingId))}</span> · `);
    b.onclick = () => LS.proj ? jumpFromProj(m) : jumpToMarker(m);
    box.appendChild(b);
  });
}
$('#lpSearch').addEventListener('input', () => renderList());
$('#lpClose').onclick = () => closeLayer('list');
$('#lpReport').onclick = () => LS.proj ? openReport([...new Set(LS.items.map(m => m.drawingId))], { cats: LS.cat ? [LS.cat] : null }) : openReport([S.drawing.id]);
/** v2.7: từ danh sách toàn dự án → mở bản vẽ chứa điểm, phóng tới điểm và mở thẻ chi tiết */
async function jumpFromProj(m) {
  closeLayer('list'); await sleep(80);
  await openDrawing(m.drawingId, m.page);
  if (!S.base || S.drawing?.id !== m.drawingId) return;
  const [x, y] = markGeom(m, vpt).anchor;
  S.cur = m; renderMarks();
  await focusBase(x, y, Math.max(3, S.view.s), 0.5, 0.33);
  mkLayer.querySelector(`[data-id="${m.id}"]`)?.classList.add('flash');
  openSheet(m);
}
async function jumpToMarker(m) {
  closeLayer('list'); await sleep(60);
  if (m.page !== S.pageNum) await gotoPage(m.page);
  const [x, y] = markGeom(m, vpt).anchor;
  S.cur = m; renderMarks();
  await focusBase(x, y, Math.max(3, S.view.s), 0.5, 0.33);
  mkLayer.querySelector(`[data-id="${m.id}"]`)?.classList.add('flash');
  openSheet(m);
}

/* ======================= v2.9: BẢNG QUẢN LÝ GHI CHÚ (toàn dự án) =======================
   Mỗi dòng: mã · ô vị trí cắt từ bản vẽ (có ký hiệu điểm) · ảnh · nội dung · trạng thái · phụ trách · hạn · nút Chi tiết.
   Sửa nhanh ngay trên dòng; chọn nhiều dòng để đổi trạng thái / phụ trách / hạn một lần. Lọc bằng bộ lọc của màn hình dự án. */
/* v2.12: luôn nhóm theo bản vẽ (mọi kiểu sắp xếp – sắp xếp áp dụng trong từng nhóm), hoặc "Không nhóm" (nhớ ở localStorage pm.mgGroup).
   Mở bảng: các nhóm THU GỌN hết (MG.open = nhóm đang mở). Khi đang tìm kiếm: nhóm có kết quả tự mở (MG.shut = nhóm người dùng đóng lại trong lúc tìm). */
const MG = { sel: new Set(), limit: 60, items: [], back: false, scroll: 0, dirty: false, io: null, open: new Set(), shut: new Set(), q: '' };
const mgGrouped = () => $('#mgGroup').value !== 'none';
const mgIsOpen = id => MG.q ? !MG.shut.has(id) : MG.open.has(id);
function mgToggle(id, on = !mgIsOpen(id)) {
  if (MG.q) { if (on) MG.shut.delete(id); else MG.shut.add(id); }
  else if (on) MG.open.add(id); else MG.open.delete(id);
}
const mgOpen = () => !$('#mgrPanel').hidden;
function openMgr(keep = false) {
  if (!S.project) return;
  if (!keep) { MG.sel.clear(); MG.limit = 60; MG.scroll = 0; $('#mgSearch').value = ''; MG.open.clear(); MG.shut.clear(); MG.q = ''; }
  $('#mgSub').textContent = S.project.name;
  $('#mgrPanel').hidden = false;
  pushLayer('mgr', () => { $('#mgrPanel').hidden = true; $('#mgBulk').hidden = true; if ($('#project').classList.contains('active')) renderProject(); });
  fillOwnerList(); renderMgr();
  if (keep) requestAnimationFrame(() => { $('#mgWrap').scrollTop = MG.scroll; });
}
function mgSortKey() { try { const v = localStorage.getItem('pm.mgSort'); return LIST_SORTS[v] ? v : 'code'; } catch { return 'code'; } }
$('#mgSort').value = mgSortKey();
$('#mgSort').onchange = () => { try { localStorage.setItem('pm.mgSort', $('#mgSort').value); } catch {} MG.limit = 60; renderMgr(); };
$('#mgSearch').addEventListener('input', () => { MG.limit = 60; MG.shut.clear(); renderMgr(); });
try { const g = localStorage.getItem('pm.mgGroup'); if (g === 'none') $('#mgGroup').value = 'none'; } catch {}
$('#mgGroup').onchange = () => { try { localStorage.setItem('pm.mgGroup', $('#mgGroup').value); } catch {} MG.limit = 60; renderMgr(); };
$('#mgFold').onclick = () => {
  const ids = [...new Set(MG.items.map(m => m.drawingId))], anyOpen = ids.some(mgIsOpen);
  ids.forEach(id => mgToggle(id, !anyOpen)); MG.limit = 60; renderMgr();
};
$('#mgClose').onclick = () => closeLayer('mgr');
$('#mgFilter').onclick = () => openFilter(true);
$('#pjMgr').onclick = () => openMgr();
function mgFiltered() {
  const q = $('#mgSearch').value.trim().toLowerCase(), sk = LIST_SORTS[$('#mgSort').value] ? $('#mgSort').value : 'code';
  const dOrd = id => S.drawings.findIndex(d => d.id === id);
  const inner = sk === 'code' ? (a, b) => a.page - b.page || codeCmp(a, b) : LIST_SORTS[sk];
  const gOrd = id => { const i = dOrd(id); return i < 0 ? 1e9 : i; }; // bản vẽ chưa tải về: cuối
  const sorter = mgGrouped() || sk === 'code' ? (a, b) => gOrd(a.drawingId) - gOrd(b.drawingId) || inner(a, b) : inner;
  return { sk, ms: S.markers.filter(passProj).filter(m => !q || (markCode(m) + ' ' + m.title + ' ' + m.note + ' ' + (m.owner || '') + ' ' + Object.values(m.extra || {}).join(' ')).toLowerCase().includes(q)).sort(sorter) };
}
function renderMgr() {
  sortDrawings(); // v2.15: nhóm theo thứ tự nhóm bản vẽ
  if (!mgOpen() || !S.project) return;
  if ($('#mgList').contains(document.activeElement) && document.activeElement.matches('input[type=text],input[type=date],select,textarea')) { MG.dirty = true; return; } // đang gõ trên một dòng: vẽ lại sau (v2.12: ô sắp xếp / nhóm ở thanh công cụ không chặn)
  MG.dirty = false;
  const { sk, ms } = mgFiltered(), all = S.markers;
  MG.items = ms;
  for (const id of [...MG.sel]) if (!all.some(m => m.id === id)) MG.sel.delete(id);
  const fOn = filterActive(true), open = ms.filter(m => !isClosed(m)).length, over = ms.filter(isOverdue).length;
  $('#mgFilterDot').hidden = !fOn;
  $('#mgSum').innerHTML = t("<b>{0}</b>{1} điểm · {2} chưa xong{3}{4}", [ms.length, ms.length !== all.length ? '/' + all.length : '', open, over ? t(" · <span style=\"color:#dc2626\">{0} quá hạn</span>", [over]) : '', fOn ? t(" · lọc: {0}", [esc(filterSummary(true))]) : '']);
  const box = $('#mgList'); box.innerHTML = '';
  MG.io?.disconnect();
  MG.io = 'IntersectionObserver' in window ? new IntersectionObserver(ents => ents.forEach(e => { if (e.isIntersecting) { MG.io.unobserve(e.target); const m = S.markers.find(x => x.id === e.target.dataset.crop); if (m) needCrop(m); } }), { root: $('#mgWrap'), rootMargin: '400px' }) : null;
  if (!ms.length) { box.innerHTML = `<div class="empty"><p>${all.length ? t("Không có điểm phù hợp.") : t("Chưa có điểm ghi nhận nào.<br>Bấm “Đánh dấu”, chọn loại rồi chạm/kéo trên bản vẽ.")}</p></div>`; $('#mgFold').hidden = true; mgBulkUI(); return; }
  const frag = document.createDocumentFragment(), grouped = mgGrouped();
  $('#mgWrap').style.setProperty('--mgHeadH', ($('#mgWrap .mg-head').offsetHeight || 0) + 'px'); // tiêu đề nhóm dính ngay dưới hàng tiêu đề cột (laptop)
  MG.q = $('#mgSearch').value.trim();
  let shown = 0, hidden = 0;
  if (grouped) {
    const groups = new Map(); ms.forEach(m => { if (!groups.has(m.drawingId)) groups.set(m.drawingId, []); groups.get(m.drawingId).push(m); });
    for (const [id, list] of groups) {
      const on = mgIsOpen(id); frag.appendChild(mgGroupHead(id, list, on));
      if (!on) continue;
      for (const m of list) { if (shown < MG.limit) { frag.appendChild(mgRow(m)); shown++; } else hidden++; }
    }
    const anyOpen = [...groups.keys()].some(mgIsOpen);
    $('#mgFold').hidden = false; $('#mgFold').textContent = anyOpen ? t("Thu gọn tất cả") : t("Mở tất cả");
  } else {
    $('#mgFold').hidden = true;
    ms.forEach(m => { if (shown < MG.limit) { frag.appendChild(mgRow(m)); shown++; } else hidden++; });
  }
  if (hidden) {
    const more = document.createElement('button'); more.className = 'mg-more'; more.textContent = t("Hiện thêm ({0} điểm nữa)", [hidden]);
    more.onclick = () => { MG.limit += 100; MG.scroll = $('#mgWrap').scrollTop; renderMgr(); $('#mgWrap').scrollTop = MG.scroll; };
    frag.appendChild(more);
  }
  box.appendChild(frag);
  box.querySelectorAll('[data-crop]').forEach(el => { if (MG.io) MG.io.observe(el); else { const m = S.markers.find(x => x.id === el.dataset.crop); if (m) needCrop(m); } });
  mgBulkUI();
}
/** dòng tiêu đề nhóm: ô chọn cả nhóm · mũi tên · tên bản vẽ · số điểm / chưa xong / quá hạn. Chạm để thu gọn / mở. */
function mgGroupHead(id, list, on) {
  const el = document.createElement('div'), open = list.filter(m => !isClosed(m)).length, over = list.filter(isOverdue).length;
  const nSel = list.filter(m => MG.sel.has(m.id)).length;
  el.className = 'mg-grp' + (on ? ' open' : ''); el.dataset.g = id;
  el.innerHTML = `<label class="mg-gck"><input type="checkbox" data-gsel ${nSel && nSel === list.length ? 'checked' : ''} aria-label="${esc(t("Chọn cả bản vẽ"))}"></label>
    <button class="mg-gt" data-gtog aria-expanded="${on}"><svg class="chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
    ${dwgGrpName(id) ? `<i class="mg-gg">${esc(dwgGrpName(id))}</i>` : ''}<b>${esc(dwgName(id) || t("(bản vẽ chưa tải về)"))}</b>
    <span class="mg-gn">${esc(t("{0} điểm", [list.length]))}${open ? ' · ' + esc(t("{0} chưa xong", [open])) : ''}${over ? ` · <em>${esc(t("{0} quá hạn", [over]))}</em>` : ''}</span></button>`;
  const ck = el.querySelector('[data-gsel]'); ck.indeterminate = nSel > 0 && nSel < list.length;
  return el;
}
$('#mgList').addEventListener('click', e => {
  const g = e.target.closest('.mg-grp'); if (!g || !e.target.closest('[data-gtog]')) return;
  mgToggle(g.dataset.g); MG.scroll = $('#mgWrap').scrollTop; renderMgr();
  // thu gọn khi đang cuộn sâu: kéo tiêu đề nhóm về trong tầm nhìn
  const h = $(`#mgList .mg-grp[data-g="${CSS.escape(g.dataset.g)}"]`); if (h && h.getBoundingClientRect().top < $('#mgWrap').getBoundingClientRect().top) h.scrollIntoView({ block: 'start' });
});
function mgRow(m) {
  const st = stOf(m), ed = Cloud.canEditMark(m), wp = workProg(m), el = document.createElement('div');
  el.className = 'mg-row' + (MG.sel.has(m.id) ? ' picked' : ''); el.dataset.id = m.id; el.style.setProperty('--c', st.color);
  const phs = m.photoIds.map(id => S.photos.get(id)).filter(Boolean), nPh = m.photoIds.length;
  const show = phs.slice(0, ed ? 3 : 4);
  let ph = show.map((p, i) => `<button data-ph="${i}" style="background-image:url('${blobURL('t' + p.id, p.thumb)}')" aria-label="${esc(t("Xem ảnh"))}">${i === show.length - 1 && nPh > show.length ? `<b>+${nPh - show.length}</b>` : ''}</button>`).join('');
  if (ed) ph += `<button class="mg-addph" data-act="addph" aria-label="${esc(t("Thêm ảnh"))}" title="${esc(t("Thêm ảnh"))}"><svg><use href="#i-camera"/></svg></button>`;
  if (!nPh && !ed) ph = `<span class="mg-noph">${esc(t("Chưa có ảnh"))}</span>`;
  let stHtml;
  if (wp) {
    const can = Cloud.canTick(m.projectId);
    stHtml = `<div class="mg-prog"><span class="pill" style="background:${st.color}">${wp.done}/${wp.total}</span><small>${esc(wp.w.name)}${wp.next ? ' · ' + esc(t("Kế tiếp: {0}", [wp.next.name])) : ''}</small>` +
      (wp.next && can ? `<button class="btn primary" data-act="tick">${esc(t("Xong bước này"))}</button>` : '') + `</div>`;
  } else stHtml = '';
  if (m.cat === WORK_CAT && teamsOf(S.project).length) // v2.13: đội phụ trách – bấm để đổi
    stHtml += `<button class="mg-tm" data-act="team" ${ed ? '' : 'disabled'} title="${esc(t("Đội phụ trách"))}">${teamDot(markTeam(m), 10)}<span>${esc(markTeam(m) ? teamName(markTeam(m)) : t("Chưa giao đội"))}</span>${hasOther(m) ? `<i class="tm-dot" style="width:9px;height:9px;background:${OTHER_COL}" title="${esc(t("Có đội khác làm"))}"></i>` : ''}</button>`;
  if (!wp) stHtml = `<select data-f="status" ${ed ? '' : 'disabled'} aria-label="${esc(t("Trạng thái"))}">${flowOf(m.cat).map(k => `<option value="${k}" ${m.status === k || (!ST[m.status] && k === flowOf(m.cat)[0]) ? 'selected' : ''}>${esc(t(ST[k].label))}</option>`).join('')}</select>` + stHtml;
  const meta = [t("tr.{0}", [m.page]), t("Tạo {0}", [fmtDate(m.created).slice(0, 10)]), m.by ? creatorName(m.by) : ''].filter(Boolean).join(' · ');
  el.innerHTML = `<label class="mg-ck"><input type="checkbox" data-sel ${MG.sel.has(m.id) ? 'checked' : ''} aria-label="${esc(t("Chọn"))}"></label>
    <div class="mg-code"><span class="code" style="background:${st.color}">${esc(markCode(m))}</span><small>${esc(t(CATS[m.cat].name))} · ${esc(t(KINDS[m.kind]))}</small></div>
    <button class="mg-loc" data-act="detail" title="${esc(t("Mở bản vẽ tại điểm này"))}"><div class="mg-crop" data-crop="${m.id}">${cropInner(m)}</div><small>${esc(dwgName(m.drawingId))} · ${esc(t("tr.{0}", [m.page]))}</small></button>
    <div class="mg-ph">${ph}</div>
    <div class="mg-txt">${ed // v2.9.1: sửa tiêu đề + ghi chú ngay trên dòng
      ? `<input type="text" data-f="title" value="${esc(m.title || '')}" placeholder="${esc(t("Tiêu đề / hạng mục…"))}" autocomplete="off" enterkeyhint="done"><textarea data-f="note" rows="2" placeholder="${esc(t("Ghi chú: mô tả nội dung, vị trí, kích thước…"))}">${esc(m.note || '')}</textarea>`
      : `<b class="${m.title ? '' : 'empty-t'}">${esc(m.title || t("(chưa có tiêu đề)"))}</b>${m.note ? `<p>${esc(m.note)}</p>` : ''}`}<small>${esc(meta)}</small></div>
    <div class="mg-st">${stHtml}</div>
    <label class="mg-own"><span>${esc(t("Phụ trách"))}</span><input type="text" data-f="owner" list="ownerList" value="${esc(m.owner || '')}" placeholder="${esc(t("Đơn vị / người xử lý"))}" autocomplete="off" ${ed ? '' : 'disabled'}></label>
    <label class="mg-due"><span>${esc(t("Hạn xử lý"))}</span><input type="date" data-f="due" value="${esc(m.due || '')}" class="${isOverdue(m) ? 'over' : ''}" ${ed ? '' : 'disabled'}></label>
    <button class="btn mg-go" data-act="detail">${esc(t("Chi tiết"))}</button>`;
  return el;
}
/** cập nhật lại một dòng (sau khi sửa / thêm ảnh / nhận thay đổi) */
function mgRefreshRow(m, flash) {
  if (!mgOpen() || !m) return;
  const old = $(`#mgList .mg-row[data-id="${m.id}"]`); if (!old) return;
  const el = mgRow(m); old.replaceWith(el);
  el.querySelectorAll('[data-crop]').forEach(c => needCrop(m));
  if (flash) el.classList.add('saved');
}
$('#mgList').addEventListener('click', async e => {
  const row = e.target.closest('.mg-row'); if (!row) return;
  const m = S.markers.find(x => x.id === row.dataset.id); if (!m) return;
  const ph = e.target.closest('[data-ph]');
  if (ph) { openPhotoViewer(m, +ph.dataset.ph); return; }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'detail') mgDetail(m);
  else if (act === 'addph') {
    if (!Cloud.canEditMark(m)) return;
    menu([{ label: t("Chụp ảnh"), icon: 'i-camera', action: () => openCamera(m) },
      { label: t("Thư viện"), icon: 'i-image', action: () => { photoTarget = m.id; $('#inGallery').click(); } }]);
  } else if (act === 'tick') {
    const p = workProg(m); if (!p?.next) return;
    if (await tickStep(m, p.next.id, todayISO())) { mgRefreshRow(m, true); toast(t("Đã xong bước “{0}” · {1}", [p.next.name, progTxt(m)])); }
  } else if (act === 'team') {
    if (!Cloud.canEditMark(m)) return;
    const v = await pickTeam(t("Đội phụ trách {0}", [markCode(m)]), markTeam(m)); if (v == null) return;
    if (await assignTeam(m, v)) { mgRefreshRow(m, true); toast(t("{0}: {1}", [markCode(m), v ? teamName(v) : t("Chưa giao đội")])); }
  }
});
$('#mgList').addEventListener('change', async e => {
  if (e.target.matches('[data-gsel]')) { // chọn / bỏ chọn cả nhóm (gồm cả điểm đang thu gọn)
    const id = e.target.closest('.mg-grp').dataset.g;
    MG.items.filter(m => m.drawingId === id).forEach(m => e.target.checked ? MG.sel.add(m.id) : MG.sel.delete(m.id));
    MG.scroll = $('#mgWrap').scrollTop; renderMgr(); $('#mgWrap').scrollTop = MG.scroll; return;
  }
  const row = e.target.closest('.mg-row'); if (!row) return;
  const m = S.markers.find(x => x.id === row.dataset.id); if (!m) return;
  if (e.target.matches('[data-sel]')) { if (e.target.checked) MG.sel.add(m.id); else MG.sel.delete(m.id); row.classList.toggle('picked', e.target.checked); mgBulkUI(); return; }
  const f = e.target.dataset.f; if (!f || !Cloud.canEditMark(m)) return;
  const v = f === 'owner' || f === 'title' ? e.target.value.trim() : f === 'note' ? e.target.value.replace(/\s+$/, '') : e.target.value;
  if ((m[f] || '') === v) return;
  m[f] = v; await saveMarker(m);
  if (f === 'owner') fillOwnerList();
  mgRefreshRow(m, true);
});
$('#mgList').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input[data-f="title"],input[data-f="owner"]')) e.target.blur(); });
$('#mgrPanel').addEventListener('focusout', () => { if (MG.dirty) setTimeout(() => { if (MG.dirty) renderMgr(); }, 60); });
/** mở bản vẽ tại điểm + thẻ chi tiết; đóng bản vẽ thì quay lại bảng ở đúng chỗ đang xem */
async function mgDetail(m) {
  MG.scroll = $('#mgWrap').scrollTop; MG.back = true;
  closeLayer('mgr'); await sleep(80);
  await jumpFromProj(m);
  if (S.drawing?.id !== m.drawingId) MG.back = false; // không mở được bản vẽ → ở lại màn hình dự án
}
/* ---- chọn nhiều dòng → đổi một lần ---- */
function mgBulkUI() {
  const n = MG.sel.size, shown = MG.items.length;
  $('#mgBulk').hidden = !n || !mgOpen();
  $('#mgSelN').textContent = t("Đã chọn {0} điểm", [n]);
  $('#mgBTeam').hidden = !teamsOf(S.project).length;
  const all = $('#mgAll'); all.checked = !!shown && MG.items.every(m => MG.sel.has(m.id)); all.indeterminate = !all.checked && MG.items.some(m => MG.sel.has(m.id));
  $('#mgList').querySelectorAll('.mg-grp [data-gsel]').forEach(ck => { // v2.12: ô chọn của nhóm
    const id = ck.closest('.mg-grp').dataset.g, l = MG.items.filter(m => m.drawingId === id), n = l.filter(m => MG.sel.has(m.id)).length;
    ck.checked = !!l.length && n === l.length; ck.indeterminate = n > 0 && n < l.length;
  });
}
$('#mgAll').onchange = e => { MG.items.forEach(m => e.target.checked ? MG.sel.add(m.id) : MG.sel.delete(m.id)); renderMgr(); };
$('#mgBClear').onclick = () => { MG.sel.clear(); renderMgr(); };
const mgPicked = () => S.markers.filter(m => MG.sel.has(m.id));
async function mgApply(fn, what) {
  const ms = mgPicked(); let ok = 0, skip = 0;
  busy(t("Đang cập nhật {0} điểm…", [ms.length]));
  try { for (const m of ms) { if (!Cloud.canEditMark(m) || fn(m) === false) { skip++; continue; } await saveMarker(m); ok++; } }
  finally { unbusy(); }
  MG.sel.clear(); renderMgr();
  toast(t("Đã đổi {0} cho {1} điểm", [what, ok]) + (skip ? t(" · bỏ qua {0} điểm (không có quyền hoặc trạng thái tự tính theo công tác)", [skip]) : ''), 4500);
}
$('#mgBStatus').onclick = async () => {
  const ms = mgPicked(), cats = [...new Set(ms.map(m => m.cat))];
  const opts = cats.length === 1 ? flowOf(cats[0]).map(k => [k, t(ST[k].label)])
    : [['_0', t("Bước đầu (Cần xử lý / Mới ghi nhận / Ghi nhận)")], ['_1', t("Đang xử lý (bước tiếp theo)")], ['_c', t("Đã xong / Đã đóng / Đã duyệt")]];
  const v = await modal({
    title: t("Đổi trạng thái {0} điểm", [ms.length]),
    html: `<label class="mg-f"><span>${esc(t("Trạng thái mới"))}</span><select id="mgSt">${opts.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>` +
      (cats.length > 1 ? `<p class="mg-note">${esc(t("Các điểm thuộc nhiều loại – mỗi loại có trạng thái riêng nên chọn theo mức; app tự đổi sang trạng thái tương ứng của từng loại."))}</p>` : ''),
    buttons: [{ label: t("Hủy"), value: null }, { label: t("Áp dụng"), cls: 'primary', value: () => $('#mgSt').value }],
  });
  if (!v) return;
  const label = opts.find(o => o[0] === v)[1];
  await mgApply(m => {
    if (workProg(m)) return false; // điểm Hiện trạng theo công tác: trạng thái tự tính theo bước
    const fl = flowOf(m.cat);
    m.status = v === '_0' ? fl[0] : v === '_1' ? fl[1] : v === '_c' ? fl.find(k => ST[k].closed) : v;
  }, t("trạng thái “{0}”", [label]));
};
$('#mgBOwner').onclick = async () => {
  fillOwnerList();
  const v = await modal({
    title: t("Phụ trách cho {0} điểm", [MG.sel.size]),
    html: `<label class="mg-f"><span>${esc(t("Phụ trách"))}</span><input type="text" id="mgOw" list="ownerList" autocomplete="off" placeholder="${esc(t("Đơn vị / người xử lý"))}"></label><p class="mg-note">${esc(t("Để trống rồi bấm Áp dụng để xóa phụ trách."))}</p>`,
    buttons: [{ label: t("Hủy"), value: null }, { label: t("Áp dụng"), cls: 'primary', value: () => $('#mgOw').value.trim() }],
    onOpen: b => setTimeout(() => $('#mgOw', b).focus(), 50),
  });
  if (v == null) return;
  await mgApply(m => { m.owner = v; }, t("phụ trách"));
  fillOwnerList();
};
/* v2.13: giao đội hàng loạt – chỉ điểm Hiện trạng có quyền sửa */
$('#mgBTeam').onclick = async () => {
  if (!teamsOf(S.project).length) { if (Cloud.canEditWorks(S.project.id)) teamsDialog(); else toast(t("Dự án chưa có đội thi công nào – nhờ Quản lý dự án khai báo")); return; }
  const ms = mgPicked(), ht = ms.filter(m => m.cat === WORK_CAT);
  const v = await pickTeam(t("Giao đội cho {0} điểm", [ms.length]), null, ht.length < ms.length ? t("Chỉ áp dụng cho điểm Hiện trạng ({0}/{1} điểm đã chọn).", [ht.length, ms.length]) : '');
  if (v == null) return;
  let ok = 0, skip = ms.length - ht.length;
  busy(t("Đang cập nhật {0} điểm…", [ht.length]));
  try { for (const m of ht) { if (!Cloud.canEditMark(m)) { skip++; continue; } await assignTeam(m, v); ok++; } }
  finally { unbusy(); }
  try { if (v) localStorage.setItem(lastTeamKey(), v); } catch {}
  MG.sel.clear(); renderMgr();
  toast(t("Đã giao {0} cho {1} điểm", [v ? teamName(v) : t("Chưa giao đội"), ok]) + (skip ? t(" · bỏ qua {0} điểm (không phải Hiện trạng hoặc không có quyền)", [skip]) : ''), 4500);
};
$('#mgBDue').onclick = async () => {
  const v = await modal({
    title: t("Hạn xử lý cho {0} điểm", [MG.sel.size]),
    html: `<label class="mg-f"><span>${esc(t("Hạn xử lý"))}</span><input type="date" id="mgDu" value="${todayISO()}"></label>`,
    buttons: [{ label: t("Hủy"), value: null }, { label: t("Xóa hạn"), value: '' }, { label: t("Áp dụng"), cls: 'primary', value: () => $('#mgDu').value }],
  });
  if (v == null) return;
  await mgApply(m => { m.due = v; }, t("hạn xử lý"));
};

/* ---- ô vị trí: cắt một vùng bản vẽ quanh điểm (vẽ trang PDF một lần, cắt cho mọi điểm trên trang đó; lưu tạm trong phiên) ---- */
const CROP = { cache: new Map(), q: new Set(), busy: false, W: 320, H: 240 };
const cropSig = m => [m.drawingId, m.page, m.kind, m.x, m.y, m.x2, m.y2].join('|');
const apT = (T, x, y) => [T[0] * x + T[2] * y + T[4], T[1] * x + T[3] * y + T[5]];
function cropInner(m) {
  const c = CROP.cache.get(m.id);
  if (!c || c.sig !== cropSig(m)) return `<div class="mg-wait">${esc(t("Đang cắt vị trí…"))}</div>`;
  if (c.err) return `<div class="mg-wait">${esc(c.err)}</div>`;
  return `<img src="${c.url}" alt="">` + cropOverlay(m, c);
}
/** ký hiệu + hình của điểm vẽ đè lên ảnh cắt (SVG – đổi màu theo trạng thái không cần cắt lại) */
function cropOverlay(m, c) {
  // ô cắt 320×240 hiển thị cỡ ~160–180 px → nét và ký hiệu vẽ gấp đôi để nhìn rõ
  const col = stOf(m).color, toC = (x, y) => { const [a, b] = apT(c.T, x, y); return [(a - c.sx) * c.f, (b - c.sy) * c.f]; };
  const g = markGeom(m, toC), lbl = nLabel(m), f1 = v => v.toFixed(1);
  let s = '';
  if (g.tick) { const d = tickD(g.poly), w = Math.min(g.poly[2][0] - g.poly[0][0], g.poly[2][1] - g.poly[0][1]), sw = clamp(w * 0.13, 4, 14);
    s += `<path d="${d}" fill="none" stroke="#fff" stroke-width="${f1(sw + 4)}" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="${col}" stroke-width="${f1(sw)}" stroke-linecap="round" stroke-linejoin="round"/>`; }
  else if (g.poly) { const d = m.kind === 'cloud' ? segsToD(cloudSegs(g.poly, clamp(Math.min(g.poly[2][0] - g.poly[0][0], g.poly[2][1] - g.poly[0][1]) / 3.5, 8, 30))) : `M ${g.poly.map(p => p.map(f1).join(' ')).join(' L ')} Z`;
    s += `<path d="${d}" fill="${col}" fill-opacity=".14" stroke="#fff" stroke-width="9"/><path d="${d}" fill="none" stroke="${col}" stroke-width="4.5"/>`; }
  else if (g.tip) { const [tx, ty] = g.tip, [ux, uy] = g.tail, a = Math.atan2(ty - uy, tx - ux), h = 22;
    const p1 = [tx - h * Math.cos(a - 0.45), ty - h * Math.sin(a - 0.45)].map(f1), p2 = [tx - h * Math.cos(a + 0.45), ty - h * Math.sin(a + 0.45)].map(f1);
    s += `<path d="M ${f1(ux)} ${f1(uy)} L ${f1(tx)} ${f1(ty)}" stroke="#fff" stroke-width="10"/><path d="M ${f1(ux)} ${f1(uy)} L ${f1(tx)} ${f1(ty)}" stroke="${col}" stroke-width="5"/><path d="M ${f1(tx)} ${f1(ty)} L ${p1.join(' ')} L ${p2.join(' ')} Z" fill="${col}" stroke="#fff" stroke-width="2.5"/>`; }
  const [ax, ay] = g.anchor;
  if (m.kind === 'point') s += `<line x1="${f1(ax)}" y1="${f1(ay - 44)}" x2="${f1(ax)}" y2="${f1(ay - 6)}" stroke="#fff" stroke-width="9" stroke-linecap="round"/><line x1="${f1(ax)}" y1="${f1(ay - 44)}" x2="${f1(ax)}" y2="${f1(ay - 6)}" stroke="${col}" stroke-width="4.6" stroke-linecap="round"/><circle cx="${f1(ax)}" cy="${f1(ay)}" r="6.5" fill="${col}" stroke="#fff" stroke-width="2.8"/>` + symbolInner(m.cat, col, lbl, 24, ax, ay - 66);
  else if (m.kind !== 'tick') s += symbolInner(m.cat, col, lbl, 21, clamp(ax, 24, CROP.W - 24), clamp(ay, 24, CROP.H - 24));
  return `<svg viewBox="0 0 ${CROP.W} ${CROP.H}" preserveAspectRatio="none">${s}</svg>`;
}
function needCrop(m) {
  const c = CROP.cache.get(m.id); if (c && c.sig === cropSig(m)) { mgPaintCrop(m); return; }
  CROP.q.add(m.id); cropWorker();
}
function mgPaintCrop(m) { const el = $(`#mgList [data-crop="${m.id}"]`); if (el) el.innerHTML = cropInner(m); }
/** khung cắt (theo điểm ảnh của trang đã vẽ): đủ rộng để nhận ra vị trí – tối thiểu 16% cạnh dài của trang */
function cropBox(m, T, W, H) {
  const g = markGeom(m, (x, y) => apT(T, x, y)), pts = g.poly || (g.tip ? [g.tip, g.tail] : [g.anchor]);
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const R = CROP.H / CROP.W, cw = Math.max(0.16 * Math.max(W, H), (x1 - x0) * 1.5, (y1 - y0) * 1.5 / R), ch = cw * R;
  let cx = (x0 + x1) / 2, cy = (y0 + y1) / 2; if (m.kind === 'point') cy -= ch * 0.18; // ký hiệu điểm nằm phía trên mũi ghim
  let sx = cx - cw / 2, sy = cy - ch / 2;
  if (cw < W) sx = clamp(sx, 0, W - cw); if (ch < H) sy = clamp(sy, 0, H - ch);
  return { sx, sy, cw, ch, f: CROP.W / cw };
}
async function cropWorker() {
  if (CROP.busy) return; CROP.busy = true;
  const docs = new Map();
  try {
    while (CROP.q.size && S.project) {
      const first = S.markers.find(x => x.id === CROP.q.values().next().value);
      if (!first) { CROP.q.delete(CROP.q.values().next().value); continue; }
      const did = first.drawingId, pg = first.page, pid = S.project.id;
      const group = S.markers.filter(m => m.drawingId === did && m.page === pg);
      group.forEach(m => CROP.q.delete(m.id));
      const todo = group.filter(m => { const c = CROP.cache.get(m.id); return !c || c.sig !== cropSig(m); });
      if (!todo.length) { group.forEach(mgPaintCrop); continue; }
      try {
        let doc = docs.get(did);
        if (!doc) {
          let rec = await DB.get('pdfs', did);
          if (!rec?.blob && Cloud.isCloud(pid)) rec = { blob: await Cloud.fetchPdf(did, pid) };
          if (!rec?.blob) throw new Error(t("Chưa có bản vẽ trên máy"));
          doc = await pdfjsLib.getDocument({ isEvalSupported: false, data: new Uint8Array(await rec.blob.arrayBuffer()) }).promise; docs.set(did, doc);
        }
        const page = await doc.getPage(clamp(pg, 1, doc.numPages)), vp1 = page.getViewport({ scale: 1 });
        const k = Math.min(2400 / Math.max(vp1.width, vp1.height), Math.sqrt(5e6 / (vp1.width * vp1.height)));
        const vp = page.getViewport({ scale: k }), cv = document.createElement('canvas');
        cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
        const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const T = vp.transform.slice();
        for (const m of todo) {
          const b = cropBox(m, T, cv.width, cv.height), out = document.createElement('canvas'); out.width = CROP.W; out.height = CROP.H;
          const oc = out.getContext('2d'); oc.fillStyle = '#fff'; oc.fillRect(0, 0, CROP.W, CROP.H);
          oc.drawImage(cv, b.sx, b.sy, b.cw, b.ch, 0, 0, CROP.W, CROP.H);
          const blob = await canvasToBlob(out, 'image/jpeg', 0.85), old = CROP.cache.get(m.id);
          if (old?.url) URL.revokeObjectURL(old.url);
          CROP.cache.set(m.id, { sig: cropSig(m), url: URL.createObjectURL(blob), T, sx: b.sx, sy: b.sy, f: b.f });
          mgPaintCrop(m);
        }
        cv.width = cv.height = 0; page.cleanup();
      } catch (e) {
        console.warn('crop', e);
        const msg = navigator.onLine ? t("Không tải được bản vẽ") : t("Cần có mạng để tải bản vẽ");
        todo.forEach(m => { CROP.cache.set(m.id, { sig: cropSig(m), err: msg }); mgPaintCrop(m); });
      }
    }
  } finally {
    docs.forEach(d => { try { d.destroy(); } catch {} });
    CROP.busy = false;
    if (CROP.q.size && S.project) cropWorker();
  }
}

/* ======================= PDF: fonts, vector marks ======================= */
const hex2rgb = h => { const n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };
const pdfColor = hex => { const [r, g, b] = hex2rgb(hex); return window.PDFLib.rgb(r, g, b); };
async function fetchBytes(url) {
  const r = await fetch(url); if (!r.ok) throw new Error(t("Không tải được ") + url + t(" – mở app khi có mạng một lần để tải đủ dữ liệu."));
  return new Uint8Array(await r.arrayBuffer());
}
let fontCache = null;
async function embedFonts(doc) {
  doc.registerFontkit(window.fontkit);
  if (!fontCache) fontCache = { r: await fetchBytes('BeVietnamPro-Regular.ttf'), b: await fetchBytes('BeVietnamPro-Bold.ttf') };
  return { R: await doc.embedFont(fontCache.r, { subset: true }), B: await doc.embedFont(fontCache.b, { subset: true }) };
}
let cjkCache = null;
async function embedCJK(doc) {
  if (!cjkCache) cjkCache = { r: await fetchBytes('NotoSansSC-Regular.ttf'), b: await fetchBytes('NotoSansSC-Bold.ttf') };
  return { R: await doc.embedFont(cjkCache.r, { subset: true }), B: await doc.embedFont(cjkCache.b, { subset: true }) };
}
/** Draw a category symbol (vector) centred at user point (cx,cy). */
function pdfSymbol(pg, cx, cy, r, cat, colHex, label, font, rot) {
  const { degrees, rgb } = window.PDFLib, shp = CATS[cat].shape, white = rgb(1, 1, 1);
  pg.drawSvgPath(shapeD(shp, r), { x: cx, y: cy, color: pdfColor(colHex), borderColor: white, borderWidth: r * 0.17, rotate: degrees(rot) });
  if (shp === 'dcircle') pg.drawCircle({ x: cx, y: cy, size: r * 0.7, borderColor: white, borderWidth: r * 0.11 });
  if (!label) return;
  const fs = r * (label.length > 2 ? 0.78 : label.length > 1 ? 0.95 : 1.05), tw = font.widthOfTextAtSize(label, fs);
  const [ox, oy] = dispToU(rot)(-tw / 2, fs * 0.34 + r * glyphDy(shp));
  pg.drawText(label, { x: cx + ox, y: cy + oy, size: fs, font, color: white, rotate: degrees(rot) });
}
/** v2.13: ký hiệu Hiện trạng tô theo đội trong PDF – vòng chia đoạn theo bước, lõi màu đội phụ trách, chấm cam khi có đội khác làm. */
function pdfTeamSymbol(pg, cx, cy, r, m, label, font, rot) {
  const { degrees, rgb } = window.PDFLib, white = rgb(1, 1, 1), p = workProg(m), mt = markTeam(m), toU = dispToU(rot);
  const r0 = p ? r * 0.8 : r;
  if (p && p.total) {
    const R = r0 * 1.42, sw = r0 * 0.36, n = p.shown.length, gap = n > 1 ? Math.min(0.35, Math.PI / n * 0.5) : 0;
    pg.drawCircle({ x: cx, y: cy, size: R, borderColor: white, borderWidth: sw + r0 * 0.22 });
    p.shown.forEach((st, i) => {
      const tm = stepTeam(m, st.id), col = pdfColor(m.steps?.[st.id] ? (tm ? teamColor(tm) : '#334155') : '#cbd5e1');
      if (n === 1) { pg.drawCircle({ x: cx, y: cy, size: R, borderColor: col, borderWidth: sw }); return; }
      const a0 = -Math.PI / 2 + i * 2 * Math.PI / n + gap / 2, a1 = -Math.PI / 2 + (i + 1) * 2 * Math.PI / n - gap / 2;
      pg.drawSvgPath(`M ${(R * Math.cos(a0)).toFixed(2)} ${(R * Math.sin(a0)).toFixed(2)} A ${R.toFixed(2)} ${R.toFixed(2)} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${(R * Math.cos(a1)).toFixed(2)} ${(R * Math.sin(a1)).toFixed(2)}`,
        { x: cx, y: cy, borderColor: col, borderWidth: sw, rotate: degrees(rot) });
    });
  }
  if (mt) pdfSymbol(pg, cx, cy, r0, WORK_CAT, teamColor(mt), label, font, rot);
  else {
    pg.drawSvgPath(shapeD('hexagon', r0), { x: cx, y: cy, color: white, borderColor: pdfColor('#64748b'), borderWidth: r0 * 0.13, borderDashArray: [r0 * 0.3, r0 * 0.2], rotate: degrees(rot) });
    if (label) {
      const fs = r0 * (label.length > 2 ? 0.78 : label.length > 1 ? 0.95 : 1.05), tw = font.widthOfTextAtSize(label, fs), [ox, oy] = toU(-tw / 2, fs * 0.34);
      pg.drawText(label, { x: cx + ox, y: cy + oy, size: fs, font, color: pdfColor('#334155'), rotate: degrees(rot) });
    }
  }
  if (hasOther(m)) { const [ox, oy] = toU(r0 * 1.12, -r0 * 1.12); pg.drawCircle({ x: cx + ox, y: cy + oy, size: r0 * 0.42, color: pdfColor(OTHER_COL), borderColor: white, borderWidth: r0 * 0.14 }); }
}
const dispToU = rot => (dx, dy) => rot === 90 ? [dy, dx] : rot === 180 ? [-dx, dy] : rot === 270 ? [-dy, -dx] : [dx, -dy];
const pdfPathD = pts => 'M ' + pts.map(p => `${p[0].toFixed(2)} ${(-p[1]).toFixed(2)}`).join(' L ') + ' Z';

/** Draws all marks (vector) onto the pages of a pdf-lib document. */
function annotateDoc(doc, ms, font, opt = {}) {
  const { rgb, degrees } = window.PDFLib, white = rgb(1, 1, 1);
  const pages = doc.getPages();
  for (const m of ms) {
    const pg = pages[m.page - 1]; if (!pg) continue;
    const rot = ((pg.getRotation().angle % 360) + 360) % 360, toU = dispToU(rot);
    const { width, height } = pg.getSize();
    const tmHT = !!opt.team && m.cat === WORK_CAT; // v2.13: tô theo đội
    const R = clamp(Math.max(width, height) * 0.0095, 7, 36), colHex = tmHT ? (markTeam(m) ? teamColor(markTeam(m)) : '#64748b') : stOf(m).color, col = pdfColor(colHex), bw = Math.max(1, R * 0.16);
    const symb = (x, y, r) => tmHT ? pdfTeamSymbol(pg, x, y, r, m, nLabel(m), font, rot) : pdfSymbol(pg, x, y, r, m.cat, colHex, nLabel(m), font, rot);
    let ax, ay; // symbol anchor (user space)
    if (m.kind === 'tick') { // v2.7: dấu ✓ đứng thẳng theo hướng nhìn trang, số nhỏ ở góc trên phải, không kèm nhãn mã
      const poly = rectPoly([m.x, m.y], [m.x2, m.y2]), uw = poly[1][0] - poly[0][0], uh = poly[2][1] - poly[0][1];
      const cx = poly[0][0] + uw / 2, cy = poly[0][1] + uh / 2, [Wd, Hd] = rot === 90 || rot === 270 ? [uh, uw] : [uw, uh];
      const pts = [[-0.38, 0.05], [-0.10, 0.34], [0.40, -0.36]].map(([fx, fy]) => { const [ox, oy] = toU(fx * Wd, fy * Hd); return { x: cx + ox, y: cy + oy }; });
      const th = Math.max(0.5, Math.min(Wd, Hd) * 0.13), round = window.PDFLib.LineCapStyle.Round;
      for (const [c, w] of [[white, th + Math.max(0.6, th * 0.7)], [col, th]]) for (let i = 0; i < 2; i++) pg.drawLine({ start: pts[i], end: pts[i + 1], thickness: w, color: c, lineCap: round });
      const [rx, ry] = toU(1, 0), [ux, uy] = toU(0, -1);
      let best = -Infinity; for (const c of poly) { const sc = c[0] * (rx + ux) + c[1] * (ry + uy); if (sc > best) { best = sc; ax = c[0]; ay = c[1]; } }
      symb(ax, ay, clamp(Math.min(Wd, Hd) * 0.3, R * 0.3, R * 0.55));
      continue;
    }
    if (m.kind === 'rect' || m.kind === 'cloud') {
      const poly = rectPoly([m.x, m.y], [m.x2, m.y2]);
      if (m.kind === 'rect') {
        pg.drawRectangle({ x: poly[0][0], y: poly[0][1], width: poly[1][0] - poly[0][0], height: poly[2][1] - poly[0][1], color: col, opacity: 0.07, borderColor: col, borderWidth: bw, borderOpacity: 1 });
      } else {
        const w = poly[1][0] - poly[0][0], h = poly[2][1] - poly[0][1];
        pg.drawSvgPath(segsToD(cloudSegs(poly, clamp(Math.min(w, h) / 3.5, R * 0.6, R * 2.5)), -1), { x: 0, y: 0, borderColor: col, borderWidth: bw });
      }
      const [rx, ry] = toU(1, 0), [ux, uy] = toU(0, -1);
      let best = -Infinity; for (const c of poly) { const sc = c[0] * (rx + ux) + c[1] * (ry + uy); if (sc > best) { best = sc; ax = c[0]; ay = c[1]; } }
    } else if (m.kind === 'arrow') {
      const tip = [m.x, m.y], tail = [m.x2, m.y2], L = Math.hypot(tip[0] - tail[0], tip[1] - tail[1]) || 1;
      const dx = (tip[0] - tail[0]) / L, dy = (tip[1] - tail[1]) / L, hl = R * 1.5, hw = R * 0.7;
      pg.drawLine({ start: { x: tail[0], y: tail[1] }, end: { x: tip[0] - dx * hl * 0.8, y: tip[1] - dy * hl * 0.8 }, thickness: bw * 1.1, color: col });
      pg.drawSvgPath(pdfPathD([tip, [tip[0] - dx * hl - dy * hw, tip[1] - dy * hl + dx * hw], [tip[0] - dx * hl * 0.75, tip[1] - dy * hl * 0.75], [tip[0] - dx * hl + dy * hw, tip[1] - dy * hl - dx * hw]]), { x: 0, y: 0, color: col, borderColor: white, borderWidth: R * 0.06 });
      ax = tail[0]; ay = tail[1];
    } else {
      if (CATS[m.cat].cloud) {
        const Rc = R * 2.3, n = 14; let d = '';
        for (let i = 0; i <= n; i++) {
          const a = i / n * Math.PI * 2, x = Math.cos(a) * Rc, y = Math.sin(a) * Rc;
          if (i === 0) d += `M ${x} ${y} `; else { const am = (i - 0.5) / n * Math.PI * 2; d += `Q ${Math.cos(am) * Rc * 1.32} ${Math.sin(am) * Rc * 1.32} ${x} ${y} `; }
        }
        pg.drawSvgPath(d, { x: m.x, y: m.y, borderColor: col, borderWidth: bw });
        const [ox, oy] = toU(Rc * 0.7, -Rc * 0.7); ax = m.x + ox; ay = m.y + oy;
      } else {
        const [ox, oy] = toU(R * 1.5, -R * 1.5); ax = m.x + ox; ay = m.y + oy;
        pg.drawLine({ start: { x: m.x, y: m.y }, end: { x: ax, y: ay }, thickness: bw, color: col });
        pg.drawCircle({ x: m.x, y: m.y, size: R * 0.3, color: col, borderColor: white, borderWidth: R * 0.08 });
      }
    }
    symb(ax, ay, R);
    // code tag beside the symbol
    const code = markCode(m) + (progTxt(m) ? ' · ' + progTxt(m) : ''), fs = R * 0.78, tw = font.widthOfTextAtSize(code, fs), pad = fs * 0.3, h = fs + pad * 2;
    const [bx, by] = toU(R * 1.3, h / 2);
    pg.drawRectangle({ x: ax + bx, y: ay + by, width: tw + pad * 2, height: h, color: white, opacity: 0.9, borderColor: col, borderWidth: R * 0.07, rotate: degrees(rot) });
    const [tx, ty] = toU(R * 1.3 + pad, h / 2 - pad - fs * 0.18);
    pg.drawText(code, { x: ax + tx, y: ay + ty, size: fs, font, color: col, rotate: degrees(rot) });
  }
}

/* Quick export: one drawing with marks. */
async function exportDrawingDialog() {
  const ms0 = dwgMarkers();
  if (!ms0.length) { toast(t("Chưa có điểm ghi nhận nào để xuất")); return; }
  const useFilter = filterActive();
  const ok = await confirmBox(t("Xuất bản vẽ đã đánh dấu"), t("Xuất <b>{0}</b> với {1}.<br><br><span style=\"color:#64748b;font-size:13.5px\">Cần báo cáo đầy đủ gửi các bên? Dùng <b>Lập báo cáo PDF</b>.</span>", [esc(S.drawing.name), useFilter ? t("<b>{0}</b> điểm theo bộ lọc hiện tại ({1})", [ms0.filter(passFilter).length, esc(filterSummary())]) : t("tất cả <b>{0}</b> điểm", [ms0.length])]), t("Xuất"));
  if (!ok) return;
  const ms = useFilter ? ms0.filter(passFilter) : ms0;
  busy(t("Đang tạo PDF…"));
  try {
    await loadPdfLib();
    const doc = await window.PDFLib.PDFDocument.load(await S.pdfBlob.arrayBuffer(), { ignoreEncryption: true, updateMetadata: false });
    const { B } = await embedFonts(doc);
    annotateDoc(doc, ms, B, { team: teamMode() });
    const bytes = await doc.save(); unbusy();
    await deliverFile(new Blob([bytes], { type: 'application/pdf' }), `${safeName(S.drawing.name)}_danh-dau.pdf`, t("Đã tạo PDF"));
  } catch (e) { unbusy(); console.error(e); modal({ title: t("Xuất PDF lỗi"), html: esc(e.message || e) }); }
}

/** Render a whole page once (capped size); snippets are cropped from it – much faster than one render per mark. */
async function renderPageImage(doc, pn) {
  const page = await doc.getPage(pn), vp1 = page.getViewport({ scale: 1 });
  const sc = Math.min(4, 4096 / Math.max(vp1.width, vp1.height), Math.sqrt(11e6 / (vp1.width * vp1.height)));
  const vp = page.getViewport({ scale: sc });
  const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return { c, sc, vp1 };
}
/** Snippet (w×h canvas) around a mark cropped from a page image, with the mark drawn on it. */
function snippetFromPage(pi, m, w, h) {
  const { c: src, sc, vp1 } = pi;
  const g1 = markGeom(m, (x, y) => vp1.convertToViewportPoint(x, y));
  const pts = g1.poly || (g1.tip ? [g1.tip, g1.tail] : [g1.point]);
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const bx0 = Math.min(...xs), bx1 = Math.max(...xs), by0 = Math.min(...ys), by1 = Math.max(...ys);
  const span = Math.max(Math.max(vp1.width, vp1.height) * 0.14, (bx1 - bx0) * 1.5, (by1 - by0) * 1.5 * w / h);
  const k = w / span, cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  const sx = (cx - w / 2 / k) * sc, sy = (cy - h / 2 / k) * sc;
  ctx.drawImage(src, sx, sy, (w / k) * sc, (h / k) * sc, 0, 0, w, h);
  const T = p => [(p[0] - cx) * k + w / 2, (p[1] - cy) * k + h / 2];
  const g = { poly: g1.poly?.map(T), tip: g1.tip && T(g1.tip), tail: g1.tail && T(g1.tail), point: g1.point && T(g1.point), anchor: T(g1.anchor) };
  const col = stOf(m).color, r = Math.min(w, h) * 0.05, lw = Math.max(3, w * 0.007);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const stroke = (path, width) => { ctx.strokeStyle = '#fff'; ctx.lineWidth = width + 4; ctx.stroke(path); ctx.strokeStyle = col; ctx.lineWidth = width; ctx.stroke(path); };
  let anchor = g.anchor;
  if (m.kind === 'tick') {
    const pw = g.poly[1][0] - g.poly[0][0], ph = g.poly[2][1] - g.poly[0][1];
    stroke(new Path2D(tickD(g.poly)), Math.max(3, Math.min(pw, ph) * 0.13));
  } else if (g.poly) {
    const pw = g.poly[1][0] - g.poly[0][0], ph = g.poly[2][1] - g.poly[0][1];
    const p = new Path2D(m.kind === 'cloud' ? segsToD(cloudSegs(g.poly, clamp(Math.min(pw, ph) / 3.5, 6, 40))) : `M ${g.poly.map(q => q.join(' ')).join(' L ')} Z`);
    ctx.fillStyle = col + '14'; ctx.fill(p); stroke(p, lw);
  } else if (g.tip) {
    stroke(new Path2D(`M ${g.tail.join(' ')} L ${g.tip.join(' ')}`), lw);
    const a = Math.atan2(g.tip[1] - g.tail[1], g.tip[0] - g.tail[0]);
    ctx.save(); ctx.translate(g.tip[0], g.tip[1]); ctx.rotate(a); ctx.beginPath(); ctx.moveTo(4, 0); ctx.lineTo(-r * 1.6, -r * 0.8); ctx.lineTo(-r * 1.15, 0); ctx.lineTo(-r * 1.6, r * 0.8); ctx.closePath();
    ctx.fillStyle = col; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); ctx.restore();
  } else {
    const rr = Math.min(w, h) * 0.13;
    stroke(new Path2D(`M ${g.point[0] + rr} ${g.point[1]} A ${rr} ${rr} 0 1 1 ${g.point[0] - rr} ${g.point[1]} A ${rr} ${rr} 0 1 1 ${g.point[0] + rr} ${g.point[1]}`), lw);
    ctx.beginPath(); ctx.arc(g.point[0], g.point[1], lw * 0.9, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
    anchor = [g.point[0] + rr * 0.72, g.point[1] - rr * 0.72];
  }
  ctx.save(); ctx.translate(anchor[0], anchor[1]);
  const sp = new Path2D(shapeD(CATS[m.cat].shape, r));
  ctx.fillStyle = col; ctx.fill(sp); ctx.strokeStyle = '#fff'; ctx.lineWidth = r * 0.18; ctx.stroke(sp);
  ctx.fillStyle = '#fff'; ctx.font = `800 ${Math.round(r * 0.95)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(nLabel(m), 0, r * glyphDy(CATS[m.cat].shape) + 1); ctx.restore();
  return c;
}

/* ======================= REPORT ======================= */
let RP = { cats: [], dwgs: [], titleTouched: false, autoNo: '' };
const rpAutoNo = () => (S.project.prefix || '') + pad2(S.project.seq || 1);
function rpSelected() {
  const st = $('#rpSt').value;
  const useF = !$('#rpFiltRow').hidden && $('#rpFilt').checked;
  return sortMarks(S.markers.filter(m => RP.dwgs.includes(m.drawingId) && RP.cats.includes(m.cat) &&
    (st === 'all' || (st === 'open' ? !isClosed(m) : isClosed(m))) && (!useF || passFilter(m))));
}
function rpLang() { return $('#rpLang')?.value || getLang(); }
function rpAutoTitle(l = rpLang()) { return tl(l, RP.cats.length === 1 ? CATS[RP.cats[0]].title : "BÁO CÁO GHI NHẬN HIỆN TRƯỜNG"); }
function fillReportProjectHint() {
  const p = S.project;
  $('#rpProjHint').textContent = `(${[p.company || t("chưa có đơn vị lập"), p.logo ? t("có logo") : t("chưa có logo")].join(' · ')})`;
}
/** dwgIds: chỉ các bản vẽ này (v2.7: bản vẽ đang chọn / theo bộ lọc dự án). opts.cats: chỉ các loại này. */
function openReport(dwgIds, opts = {}) {
  if (!S.markers.length) { toast(t("Dự án chưa có điểm ghi nhận nào")); return; }
  if (S.cur) flushSheet();
  const p = S.project, rp = p.rp || {};
  const present = CAT_KEYS.filter(c => S.markers.some(m => m.cat === c));
  const dwgWith = S.drawings.filter(d => S.markers.some(m => m.drawingId === d.id)).map(d => d.id);
  if (dwgIds?.length && !dwgIds.some(id => dwgWith.includes(id))) { toast(dwgIds.length > 1 ? t("Các bản vẽ đã chọn chưa có điểm ghi nhận nào") : t("Bản vẽ này chưa có điểm ghi nhận nào")); return; }
  const fCats = (opts.cats || (S.filter.cats.length ? S.filter.cats : null))?.filter(c => present.includes(c));
  RP = { cats: fCats?.length ? fCats : present, dwgs: dwgIds?.length ? dwgIds.filter(id => dwgWith.includes(id)) : dwgWith, titleTouched: false, autoNo: rpAutoNo() };
  if (!RP.dwgs.length) RP.dwgs = dwgWith;
  // bộ lọc đang dùng (phụ trách, người tạo, ngày, quá hạn…): cho chọn chỉ lấy các điểm theo bộ lọc
  const fOn = filterActive(false);
  $('#rpFiltRow').hidden = !fOn; $('#rpFilt').checked = fOn;
  if (fOn) $('#rpFiltTxt').textContent = filterSummary(false);
  $('#rpCats').innerHTML = CAT_KEYS.map(c => { const n = S.markers.filter(m => m.cat === c).length;
    return `<button class="chip lt ${RP.cats.includes(c) ? 'on' : ''}" data-c="${c}" ${n ? '' : 'disabled style="opacity:.4"'}>${catIcon(c, '#64748b', '')}${esc(t(CATS[c].name))} (${n})</button>`; }).join('');
  $('#rpCats').querySelectorAll('button').forEach(b => b.onclick = () => {
    const c = b.dataset.c; RP.cats = RP.cats.includes(c) ? RP.cats.filter(x => x !== c) : [...RP.cats, c];
    b.classList.toggle('on', RP.cats.includes(c)); if (!RP.titleTouched) $('#rpTitle').value = rpAutoTitle(); updateRpCount();
  });
  sortDrawings();
  const dwgRow = d => { const n = S.markers.filter(m => m.drawingId === d.id).length;
    return t("<label><input type=\"checkbox\" value=\"{0}\" {1} {2}><span>{3}</span><small>{4} điểm</small></label>", [d.id, RP.dwgs.includes(d.id) ? 'checked' : '', n ? '' : 'disabled', esc(d.name), n]); };
  // v2.15: có nhóm → tiêu đề nhóm có ô chọn cả nhóm
  const rgs = groupsOf(p);
  $('#rpDwgs').innerHTML = !rgs.length ? S.drawings.map(dwgRow).join('') : [...rgs, { id: '', name: t("Chưa phân nhóm") }].map(g => {
    const ds = S.drawings.filter(d => grpOf(d) === g.id); if (!ds.length) return '';
    return `<label class="rp-grp" data-g="${esc(g.id)}"><input type="checkbox" class="rp-gck"><span>${esc(g.name)}</span><small>${esc(t("Chọn cả nhóm"))}</small></label>` + ds.map(dwgRow).join('');
  }).join('');
  const rpSyncGrp = () => $('#rpDwgs').querySelectorAll('.rp-grp').forEach(h => {
    const ins = [...$('#rpDwgs').querySelectorAll('input[value]:not(:disabled)')].filter(i => grpOf(S.drawings.find(d => d.id === i.value)) === h.dataset.g);
    const on = ins.filter(i => i.checked).length, ck = h.querySelector('input');
    ck.disabled = !ins.length; ck.checked = !!ins.length && on === ins.length; ck.indeterminate = on > 0 && on < ins.length;
  });
  const rpReadDwgs = () => { RP.dwgs = [...$('#rpDwgs').querySelectorAll('input[value]:checked')].map(x => x.value); rpSyncGrp(); updateRpCount(); };
  $('#rpDwgs').querySelectorAll('input[value]').forEach(i => i.onchange = rpReadDwgs);
  $('#rpDwgs').querySelectorAll('.rp-gck').forEach(ck => ck.onchange = () => {
    const g = ck.closest('.rp-grp').dataset.g;
    $('#rpDwgs').querySelectorAll('input[value]:not(:disabled)').forEach(i => { if (grpOf(S.drawings.find(d => d.id === i.value)) === g) i.checked = ck.checked; });
    rpReadDwgs();
  });
  rpSyncGrp();
  $('#rpSt').value = S.filter.st !== 'all' ? S.filter.st : (rp.st || 'all');
  $('#rpNo').value = RP.autoNo; $('#rpDate').value = todayISO();
  $('#rpTo').value = p.to || ''; $('#rpSummary').value = rp.summary || '';
  $('#rpLang').innerHTML = Object.entries(LANGS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('');
  $('#rpLang').value = LANGS[rp.lang] ? rp.lang : getLang();
  $('#rpPerRow').value = rp.perRow || '2'; $('#rpQuality').value = rp.quality || 'std';
  $('#rpTitle').value = rpAutoTitle();
  $('#rpDrawing').checked = rp.drawing !== false; $('#rpDetail').checked = rp.detail !== false; $('#rpSnip').checked = rp.snip !== false;
  $('#rpTeamRow').hidden = !teamsOf(p).length; $('#rpTeam').checked = rp.team !== false; // v2.13
  // v2.11: chuyển trạng thái + ghi số báo cáo lên điểm – Quản lý / Biên tập (dự án cá nhân: luôn được); Đóng góp, Chỉ xem: báo cáo nội bộ
  const canM = rpCanMark(p.id);
  $('#rpMarkRow').hidden = !canM; $('#rpMark').checked = canM && rp.mark !== false;
  $('#rpInternal').hidden = canM;
  if (!canM) $('#rpInternal').textContent = t("Quyền {0}: báo cáo bạn xuất là báo cáo nội bộ – không đổi trạng thái và không ghi số báo cáo lên điểm.", [t(ROLES[Cloud.role(p.id)] || '')]);
  fillReportProjectHint(); updateRpCount();
  $('#reportPanel').hidden = false;
  pushLayer('report', () => { saveRpForm(); $('#reportPanel').hidden = true; });
}
function updateRpCount() {
  const ms = rpSelected(), ph = ms.reduce((a, m) => a + m.photoIds.length, 0);
  $('#rpCount').textContent = t("Báo cáo gồm {0} điểm, {1} ảnh hiện trường, {2} bản vẽ.", [ms.length, ph, RP.dwgs.length]) +
    (rpMarkOn() ? ' ' + t("Sẽ chuyển trạng thái {0} điểm.", [ms.filter(rpNextSt).length]) : '');
}
const rpMarkOn = () => !$('#rpMarkRow').hidden && $('#rpMark').checked;
function saveRpForm() {
  if (!S.project) return;
  S.project.rp = { lang: $('#rpLang').value, summary: $('#rpSummary').value, st: $('#rpSt').value, perRow: $('#rpPerRow').value, quality: $('#rpQuality').value,
    drawing: $('#rpDrawing').checked, detail: $('#rpDetail').checked, snip: $('#rpSnip').checked, team: $('#rpTeam').checked,
    mark: $('#rpMarkRow').hidden ? (S.project.rp?.mark !== false) : $('#rpMark').checked };
  DB.put('projects', S.project);
}
$('#rpTitle').addEventListener('input', () => { RP.titleTouched = true; });
$('#rpSt').onchange = updateRpCount;
$('#rpFilt').onchange = updateRpCount;
$('#rpMark').onchange = updateRpCount;
$('#rpLang').onchange = () => { if (!RP.titleTouched) $('#rpTitle').value = rpAutoTitle(); };
$('#rpClose').onclick = () => closeLayer('report');
$('#rpEditProj').onclick = () => openProjPanel(S.project);
$('#rpGo').onclick = async () => {
  saveRpForm();
  const ms = rpSelected();
  if (!ms.length) { toast(t("Không có điểm nào theo lựa chọn")); return; }
  const p = S.project;
  const cfg = { title: $('#rpTitle').value.trim() || rpAutoTitle(), no: $('#rpNo').value.trim(), date: $('#rpDate').value || todayISO(),
    to: $('#rpTo').value.trim(), summary: $('#rpSummary').value.trim(), perRow: +$('#rpPerRow').value, quality: $('#rpQuality').value,
    drawing: $('#rpDrawing').checked, detail: $('#rpDetail').checked, snip: $('#rpSnip').checked,
    dwgs: S.drawings.filter(d => RP.dwgs.includes(d.id)), marks: ms, project: p, lang: rpLang(), mark: rpMarkOn() && rpCanMark(p.id),
    team: !$('#rpTeamRow').hidden && $('#rpTeam').checked };
  if (Cloud.isCloud(p.id) && !await teamReady(ms, cfg.dwgs)) return;
  // v2.16 (L4): dự án nhóm dùng số tự động → xin số từ máy chủ (không trùng khi 2 người cùng xuất); mất mạng thì dùng số trên máy và báo
  let took = false;
  if (Cloud.isCloud(p.id) && cfg.no && cfg.no === RP.autoNo) {
    const n = await Cloud.takeSeq(p.id, p.seq || 1);
    if (n != null) { took = true; cfg.no = (p.prefix || '') + pad2(n); $('#rpNo').value = cfg.no; }
    else toast(t("Đang mất mạng: số báo cáo lấy theo máy này, có thể trùng nếu người khác cũng vừa xuất báo cáo."));
  }
  const ok = await buildReport(cfg);
  if (ok && Cloud.isCloud(p.id) && !p.reported) { p.reported = true; await DB.put('projects', p); }
  if (took) { RP.autoNo = rpAutoNo(); $('#rpNo').value = RP.autoNo; renderProject(); }
  else if (ok && cfg.no && cfg.no === RP.autoNo) { p.seq = (p.seq || 1) + 1; await DB.put('projects', p); RP.autoNo = rpAutoNo(); $('#rpNo').value = RP.autoNo; renderProject(); }
};
window.__pm = { S, DB, ntQueue, zoomAt: (...a) => zoomAt(...a), fitView: () => fitView(), renderMarks: () => renderMarks(), passFilter: m => passFilter(m), ntDiff: (...a) => ntDiff(...a), ntLines: n => ntLines(n) }; // ntQueue: v2.10; còn lại: v2.13, cho test

/** Team project: fetch drawings/photos not on this phone yet, warn about marks still waiting for a number. */
async function teamReady(ms, dwgs) {
  const pid = S.project.id;
  busy(t("Đang tải ảnh và bản vẽ từ máy chủ…"));
  let miss = 0;
  try {
    for (const d of dwgs || []) await Cloud.fetchPdf(d.id, pid);
    miss = await Cloud.ensurePhotos(pid, ms.flatMap(m => m.photoIds));
  } catch (e) { unbusy(); modal({ title: t("Lỗi"), html: esc(e.message || e) }); return false; }
  unbusy();
  const noNum = ms.filter(m => m.n == null).length;
  const warn = [miss ? t("<b>{0} ảnh</b> chưa tải được về máy này (cần có mạng) – sẽ thiếu trong file.", [miss]) : '',
    noNum ? t("<b>{0} điểm</b> chưa được máy chủ cấp số (đang chờ mạng) – sẽ hiện mã dạng VM-?.", [noNum]) : ''].filter(Boolean);
  if (warn.length && !await confirmBox(t("Vẫn tiếp tục?"), warn.join('<br><br>'), t("Tiếp tục"))) return false;
  return true;
}
async function buildReport(cfg) {
  const appLang = getLang();
  let r;
  setLang(cfg.lang || appLang);
  try { r = await buildReport0(cfg, appLang); } finally { setLang(appLang); }
  if (!r) return false;
  const ch = cfg.mark && r.rec ? await rpApplyMarks(r.rec, cfg.marks) : null;
  renderReports();
  const note = t("Báo cáo được lưu trong mục <b>Báo cáo đã xuất</b> của dự án – có thể chia sẻ lại bất cứ lúc nào.") +
    (ch ? '<br><br>' + (ch.length ? t("Đã chuyển trạng thái <b>{0} điểm</b> ({1}) và ghi số báo cáo lên {2} điểm.", [ch.length, esc(rpStSummary(ch)), cfg.marks.length])
      : t("Đã ghi số báo cáo lên {0} điểm (không có điểm nào cần chuyển trạng thái).", [cfg.marks.length])) : '');
  await deliverFile(r.blob, r.fname, t("Đã tạo báo cáo"), note);
  if (ch?.length) snack(t("Đã chuyển trạng thái {0} điểm", [ch.length]), t("Hoàn tác"), () => rpUndo(ch), 10000);
  return true;
}
async function buildReport0(cfg, AL) {
  const ui = (k, args) => tl(AL, k, args);
  busy(ui("Đang chuẩn bị báo cáo…"));
  try { await loadPdfLib(); } catch (e) { unbusy(); modal({ title: ui("Lỗi"), html: esc(e.message) }); return false; }
  const PDFLib = window.PDFLib;
  const { PDFDocument, rgb, degrees } = PDFLib;
  const P = cfg.project, ms = cfg.marks;
  const step = t => { $('#busyText').textContent = t; };
  busy(ui("Đang chuẩn bị báo cáo…"));
  const docs = new Map();
  const getDoc = async did => {
    if (S.doc && S.drawing?.id === did) return S.doc;
    if (!docs.has(did)) { const rec = await DB.get('pdfs', did); docs.set(did, await pdfjsLib.getDocument({ isEvalSupported: false, data: new Uint8Array(await rec.blob.arrayBuffer()) }).promise); }
    return docs.get(did);
  };
  try {
    const out = await PDFDocument.create();
    const { R, B } = await embedFonts(out);
    const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/;
    let FB = null;
    if (getLang() === 'zh' || CJK_RE.test(JSON.stringify([cfg.title, cfg.to, cfg.summary, P.name, P.code, P.client, P.company, P.location, P.author, P.signers, cfg.dwgs.map(d => d.name), ms.map(m => [m.title, m.note, m.owner, m.extra])]))) {
      step(ui("Đang tải phông chữ tiếng Trung…"));
      try { const c = await embedCJK(out); FB = new Map([[R, c.R], [B, c.B]]); }
      catch (e) { console.warn(e); toast(ui("Không tải được phông chữ tiếng Trung – hãy mở app khi có mạng."), 4000); }
    }
    const hasG = new Map();
    const inBase = (f, ch) => { let m = hasG.get(f); if (!m) hasG.set(f, m = new Map()); if (!m.has(ch)) m.set(ch, ch.charCodeAt(0) < 0x2e80 || f.embedder.font.hasGlyphForCodePoint(ch.codePointAt(0))); return m.get(ch); };
    /** Split a string into runs of [text, font] using the CJK fallback where the base font has no glyph. */
    const runs = (s, f) => {
      if (!FB || !FB.has(f)) return [[s, f]];
      const fb = FB.get(f), outR = [];
      for (const ch of s) { const ff = inBase(f, ch) ? f : fb; const last = outR[outR.length - 1]; if (last && last[1] === ff) last[0] += ch; else outR.push([ch, ff]); }
      return outR;
    };
    const DT = (page, s, o) => {
      const rs = runs(s, o.font); if (rs.length === 1) return page.drawText(s, { ...o, font: rs[0][1] });
      const rot = o.rotate ? ((o.rotate.angle ?? o.rotate.value ?? 0) % 360 + 360) % 360 : 0;
      let x = o.x, yy = o.y;
      for (const [str, ff] of rs) { page.drawText(str, { ...o, x, y: yy, font: ff }); const [ax, ay] = dispToU(rot)(ff.widthOfTextAtSize(str, o.size), 0); x += ax; yy += ay; }
    };
    let logo = null;
    if (P.logo) { try { logo = await out.embedPng(Uint8Array.from(atob(P.logo.split(',')[1]), c => c.charCodeAt(0))); } catch (e) { console.warn(e); } }
    const N = s => String(s ?? '').normalize('NFC').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
    const C = pdfColor;
    const W = 595.28, H = 841.89, M = 42, CW = W - 2 * M, TOP = 36, BOT = 52;
    const DARK = '#0f172a', MUTED = '#64748b', LINE = '#cbd5e1', SOFT = '#f1f5f9';
    let pg = null, y = 0;
    const kinds = [];
    const tw = (s, f, z) => runs(s, f).reduce((a, [str, ff]) => a + ff.widthOfTextAtSize(str, z), 0);
    const text = (s, x, base, f = R, z = 10, col = DARK) => DT(pg, N(s), { x, y: H - base, size: z, font: f, color: C(col) });
    const textC = (s, cx, base, f, z, col) => text(s, cx - tw(N(s), f, z) / 2, base, f, z, col);
    const textR = (s, rx, base, f, z, col) => text(s, rx - tw(N(s), f, z), base, f, z, col);
    const rect = (x, yy, w, h, fill, stroke, bw = 0.6) => pg.drawRectangle({ x, y: H - yy - h, width: w, height: h,
      ...(fill ? { color: C(fill) } : {}), ...(stroke ? { borderColor: C(stroke), borderWidth: bw } : { borderWidth: 0 }) });
    const hline = (x1, x2, yy, col = LINE, t = 0.6) => pg.drawLine({ start: { x: x1, y: H - yy }, end: { x: x2, y: H - yy }, thickness: t, color: C(col) });
    const sym = (cx, cyTop, r, m, label) => typeof m === 'object' && cfg.team && m.cat === WORK_CAT ? pdfTeamSymbol(pg, cx, H - cyTop, r, m, label, B, 0)
      : pdfSymbol(pg, cx, H - cyTop, r, m.cat ?? m, typeof m === 'string' ? '#64748b' : stOf(m).color, label, B, 0);
    const wrap = (s, f, z, maxW, maxLines = 999) => {
      const outL = [];
      for (const para of N(s).split(/\r?\n/)) {
        let line = '';
        for (const w of para.replace(/([\u2e80-\u9fff\uff00-\uffef\u3000-\u303f])(?=\S)/g, '$1\u0001').split(/[\s\u0001]+/).filter(Boolean)) {
          const t = line ? line + (CJK_RE.test(line.slice(-1)) || CJK_RE.test(w[0]) ? '' : ' ') + w : w;
          if (tw(t, f, z) <= maxW) { line = t; continue; }
          if (line) outL.push(line);
          if (tw(w, f, z) > maxW) { let q = ''; for (const ch of w) { if (tw(q + ch, f, z) > maxW) { outL.push(q); q = ch; } else q += ch; } line = q; }
          else line = w;
        }
        outL.push(line);
      }
      if (outL.length > maxLines) { const cut = outL.slice(0, maxLines); cut[maxLines - 1] = cut[maxLines - 1].replace(/\s*\S*$/, '') + ' …'; return cut; }
      return outL;
    };
    const pill = (label, rx, yy, col, z = 8) => { const w = tw(N(label), B, z) + 12; rect(rx - w, yy, w, z + 7, col); text(label, rx - w + 6, yy + z + 2.2, B, z, '#ffffff'); return w; };
    const header = () => {
      let x = M;
      if (logo) { const k = Math.min(70 / logo.width, 22 / logo.height); pg.drawImage(logo, { x, y: H - TOP - 22 + (22 - logo.height * k) / 2, width: logo.width * k, height: logo.height * k }); x += logo.width * k + 8; }
      text(wrap(P.company || P.name, B, 8.5, 260, 1)[0] || '', x, TOP + 14, B, 8.5, DARK);
      textR([cfg.no ? t("Số: ") + cfg.no : '', fmtISO(cfg.date)].filter(Boolean).join('  ·  '), W - M, TOP + 14, R, 8, MUTED);
      hline(M, W - M, TOP + 28, LINE, 0.8); y = TOP + 42;
    };
    const newPage = (withHeader = true) => { pg = out.addPage([W, H]); kinds.push('r'); y = TOP; if (withHeader) header(); };
    const ensure = h => { if (y + h > H - BOT) { newPage(); return true; } return false; };
    const section = t => { ensure(40); text(t, M, y + 11, B, 11.5, DARK); y += 22; };
    const cats = CAT_KEYS.filter(c => ms.some(m => m.cat === c));
    const signers = (P.signers || '').split('\n').map(s => s.trim()).filter(Boolean);

    /* ---- cover ---- */
    step(ui("Đang tạo trang bìa và bảng tổng hợp…"));
    newPage(false);
    {
      let x = M; const hh = 44;
      if (logo) { const k = Math.min(120 / logo.width, hh / logo.height); pg.drawImage(logo, { x, y: H - y - hh + (hh - logo.height * k) / 2, width: logo.width * k, height: logo.height * k }); x += logo.width * k + 12; }
      const cl = wrap(P.company || '', B, 11, W - M - x - 150, 2);
      cl.forEach((l, i) => text(l, x, y + 16 + i * 14, B, 11, DARK));
      if (P.author) text(t("Người lập: ") + P.author, x, y + 18 + cl.length * 14, R, 8.5, MUTED);
      textR(cfg.no ? t("Số: ") + cfg.no : '', W - M, y + 16, B, 9.5, DARK);
      textR(t("Ngày ") + fmtISO(cfg.date), W - M, y + 31, R, 9, MUTED);
      y += Math.max(hh, 22 + cl.length * 14) + 12;
      hline(M, W - M, y, DARK, 1.2); y += 26;
      wrap(cfg.title.toUpperCase(), B, 16, CW - 20).forEach(l => { textC(l, W / 2, y + 14, B, 16, DARK); y += 21; });
      wrap(P.name + (P.code ? ` (${P.code})` : ''), R, 10.5, CW - 40, 2).forEach(l => { textC(l, W / 2, y + 12, R, 10.5, MUTED); y += 15; });
      y += 14;
    }
    {
      const statLine = cats.map(c => { const a = ms.filter(m => m.cat === c), o = a.filter(m => !isClosed(m)).length; return `${t(CATS[c].name)}: ${a.length}${o ? t(" (chưa xong {0})", [o]) : ''}`; }).join(' · ');
      const over = ms.filter(isOverdue).length;
      const rows = [
        [t("Dự án / Công trình"), P.name + (P.code ? t(" — Mã: {0}", [P.code]) : '')], [t("Chủ đầu tư"), P.owner], [t("Địa điểm"), P.loc],
        [t("Bản vẽ"), cfg.dwgs.map(d => d.name).join('; ')], [t("Kính gửi"), cfg.to], [t("Đơn vị lập"), P.company], [t("Người lập"), P.author],
        [t("Ngày lập"), fmtISO(cfg.date)], [t("Số điểm ghi nhận"), t("{0} điểm — {1}{2}", [ms.length, statLine, over ? t(" · Quá hạn: {0}", [over]) : ''])],
      ].filter(r => r[1]);
      const LW = 130;
      for (const [k, v] of rows) {
        const f = k === t("Kính gửi") ? B : R, ls = wrap(v, f, 9.5, CW - LW - 16), h = ls.length * 13 + 10;
        ensure(h);
        rect(M, y, LW, h, SOFT, LINE); rect(M + LW, y, CW - LW, h, null, LINE);
        text(k, M + 8, y + 15, B, 9, '#334155');
        ls.forEach((l, i) => text(l, M + LW + 8, y + 15 + i * 13, f, 9.5, DARK));
        y += h;
      }
      y += 18;
    }
    let sec = 1; const roman = ['I', 'II', 'III', 'IV', 'V'];
    if (cfg.summary) {
      section(t("{0}. NỘI DUNG TÓM TẮT / KIẾN NGHỊ", [roman[sec++ - 1]]));
      for (const l of wrap(cfg.summary, R, 10, CW)) { ensure(15); text(l, M, y + 10, R, 10, DARK); y += 14.5; }
      y += 12;
    }
    /* ---- summary table (grouped by category) ---- */
    section(t("{0}. BẢNG TỔNG HỢP CÁC VỊ TRÍ GHI NHẬN", [roman[sec++ - 1]]));
    {
      const multiDwg = cfg.dwgs.length > 1;
      const hasT = teamsOf(P).length > 0 && ms.some(m => m.cat === WORK_CAT); // v2.13: cột Phụ trách / Đội
      const cols = [[t("Mã"), 54], [multiDwg ? t("Bản vẽ / trang") : t("Trang"), multiDwg ? 74 : 34], [t("Nội dung"), 0], [hasT ? t("Phụ trách / Đội") : t("Phụ trách"), hasT ? 88 : 76], [t("Hạn xử lý"), 54], [t("Trạng thái"), 62]];
      cols[2][1] = CW - cols.reduce((a, c) => a + c[1], 0);
      const xs = []; let acc = M; cols.forEach(c => { xs.push(acc); acc += c[1]; });
      const head = () => { rect(M, y, CW, 20, '#e2e8f0', LINE); cols.forEach((c, i) => textC(c[0], xs[i] + c[1] / 2, y + 13.5, B, 8, '#1e293b')); y += 20; };
      head();
      for (const c of cats) {
        const group = ms.filter(m => m.cat === c);
        if (ensure(18 + 48)) head();
        rect(M, y, CW, 18, '#f8fafc', LINE);
        sym(M + 10, y + 9, 5.6, c, '');
        text(t("{0} — {1} điểm", [t(CATS[c].name).toUpperCase(), group.length]), M + 20, y + 12.5, B, 8.5, DARK);
        y += 18;
        for (const m of group) {
          const st = stOf(m);
          const tl = wrap(m.title || t("(Chưa có tiêu đề)"), B, 9, cols[2][1] - 10, 3);
          const wp = workProg(m); // v2.8: tiến độ hạng mục thi công
          const pl = wp ? wrap(t("{0}: {1}/{2}", [wp.w.name, wp.done, wp.total]) + (wp.last ? t(" – đã xong “{0}”", [wp.last.name]) : '') + (wp.next ? t(" – tiếp: “{0}”", [wp.next.name]) : ''), B, 8, cols[2][1] - 10, 2) : [];
          const nl = m.note ? wrap(m.note, R, 8.2, cols[2][1] - 10, 4) : [];
          const ol = wrap(m.owner || '—', R, 8.2, cols[3][1] - 8, 4);
          const tml = hasT && m.cat === WORK_CAT ? wrap(markTeam(m) ? teamName(markTeam(m)) : t("Chưa giao đội"), B, 8, cols[3][1] - 16, 2) : [];
          const otl = hasT ? otherSteps(m).flatMap(st => wrap(`+ ${teamName(stepTeam(m, st.id))}: ${st.name}`, R, 7.2, cols[3][1] - 8, 2)) : [];
          const dl = multiDwg ? wrap(dwgName(m.drawingId), R, 7.4, cols[1][1] - 8, 2) : [];
          const stl = wrap(t(st.label), B, 8, cols[5][1] - 6, 2);
          const h = Math.max(tl.length * 12 + pl.length * 10.5 + nl.length * 10.5, ol.length * 10.5 + tml.length * 10.5 + otl.length * 9.5, dl.length * 9.5 + 10, 16) + 12;
          if (ensure(h)) head();
          cols.forEach((cc, i) => rect(xs[i], y, cc[1], h, null, LINE));
          sym(xs[0] + 11, y + 13, 7, m, nLabel(m));
          text(markCode(m), xs[0] + 21, y + 16, B, 7.6, st.color);
          if (multiDwg) { dl.forEach((l, i) => text(l, xs[1] + 4, y + 13 + i * 9.5, R, 7.4, DARK)); text('tr. ' + m.page, xs[1] + 4, y + 13 + dl.length * 9.5, R, 7.4, MUTED); }
          else textC(String(m.page), xs[1] + cols[1][1] / 2, y + 15, R, 8.5, DARK);
          let yy = y + 14;
          tl.forEach(l => { text(l, xs[2] + 5, yy, B, 9, DARK); yy += 12; });
          pl.forEach(l => { text(l, xs[2] + 5, yy, B, 8, '#b45309'); yy += 10.5; });
          nl.forEach(l => { text(l, xs[2] + 5, yy, R, 8.2, '#475569'); yy += 10.5; });
          ol.forEach((l, i) => text(l, xs[3] + 4, y + 14 + i * 10.5, R, 8.2, DARK));
          if (tml.length) {
            const ty0 = y + 14 + ol.length * 10.5, mt = markTeam(m);
            pg.drawCircle({ x: xs[3] + 7.5, y: H - (ty0 - 3), size: 3.2, color: pdfColor(mt ? teamColor(mt) : '#ffffff'), borderColor: pdfColor(mt ? teamColor(mt) : '#64748b'), borderWidth: 0.8 });
            tml.forEach((l, i) => text(l, xs[3] + 14, ty0 + i * 10.5, B, 8, mt ? teamColor(mt) : MUTED));
            otl.forEach((l, i) => text(l, xs[3] + 4, ty0 + tml.length * 10.5 + i * 9.5, R, 7.2, '#c2410c'));
          }
          if (m.due) {
            textC(fmtISO(m.due), xs[4] + cols[4][1] / 2, y + 14, isOverdue(m) ? B : R, 8.2, isOverdue(m) ? '#dc2626' : DARK);
            if (isOverdue(m)) textC(t("Quá hạn"), xs[4] + cols[4][1] / 2, y + 24.5, R, 7, '#dc2626');
          } else textC('—', xs[4] + cols[4][1] / 2, y + 14, R, 8.2, MUTED);
          stl.forEach((l, i) => textC(l, xs[5] + cols[5][1] / 2, y + 14 + i * 10, B, 8, st.color));
          y += h;
        }
      }
      y += 8;
      const notes = [];
      if (cfg.drawing) notes.push(t("vị trí xem Phụ lục 1 (bản vẽ đánh dấu)"));
      if (cfg.detail) notes.push(t("chi tiết và hình ảnh hiện trường xem Phụ lục 2"));
      if (notes.length) { ensure(14); text(t("Ghi chú: ") + notes.join('; ') + '.', M, y + 9, R, 8, MUTED); y += 16; }
      y += 10;
    }
    /* ---- signatures ---- */
    if (signers.length) {
      const perRow = Math.min(3, signers.length), gap = 10, bw = (CW - gap * (perRow - 1)) / perRow, bh = 108;
      ensure(22 + bh); section(t("{0}. XÁC NHẬN CỦA CÁC BÊN", [roman[sec++ - 1]]));
      const authorIdx = Math.max(0, signers.findIndex(s => /lập|prepar|编制/i.test(s)));
      for (let i = 0; i < signers.length; i += perRow) {
        ensure(bh + 8);
        for (let j = 0; j < perRow && i + j < signers.length; j++) {
          const x = M + j * (bw + gap), cx = x + bw / 2;
          rect(x, y, bw, bh, null, LINE);
          wrap(signers[i + j].toUpperCase(), B, 8.8, bw - 12, 2).forEach((l, k) => textC(l, cx, y + 16 + k * 11.5, B, 8.8, DARK));
          textC(t("(Ký, ghi rõ họ tên)"), cx, y + 42, R, 7.5, MUTED);
          if (i + j === authorIdx && P.author) textC(wrap(P.author, B, 9, bw - 12, 1)[0], cx, y + bh - 10, B, 9, DARK);
        }
        y += bh + 8;
      }
    }

    /* ---- Appendix 1: drawings with marks (vector, original quality) ---- */
    if (cfg.drawing) {
      for (const d of cfg.dwgs) {
        const dm = ms.filter(m => m.drawingId === d.id); if (!dm.length) continue;
        step(ui("Đang đánh dấu bản vẽ {0}…", [d.name]));
        const rec = await DB.get('pdfs', d.id);
        const src = await PDFDocument.load(await rec.blob.arrayBuffer(), { ignoreEncryption: true, updateMetadata: false });
        const sf = await embedFonts(src);
        annotateDoc(src, dm, sf.B, { team: cfg.team });
        const idx = [...new Set(dm.map(m => m.page - 1))].sort((a, b) => a - b);
        const copied = await out.copyPages(src, idx);
        copied.forEach((p, i) => { const pm = dm.filter(m => m.page === idx[i] + 1); out.addPage(p);
          kinds.push({ d, page: idx[i] + 1, cats: CAT_KEYS.filter(c => pm.some(m => m.cat === c)),
            teams: cfg.team ? teamsOf(P).map(x => x.id).filter(id => pm.some(m => teamsIn(m).includes(id))) : [], oth: !!cfg.team && pm.some(hasOther) }); });
      }
    }

    /* ---- Appendix 2: details ---- */
    const snips = new Map();
    if (cfg.detail && cfg.snip) {
      const groups = new Map();
      ms.forEach(m => { const k = m.drawingId + '|' + m.page; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); });
      let gi = 0;
      for (const [k, list] of groups) {
        gi++; step(ui("Đang trích vị trí trên bản vẽ ({0}/{1})…", [gi, groups.size]));
        try {
          const pi = await renderPageImage(await getDoc(list[0].drawingId), list[0].page);
          for (const m of list) snips.set(m.id, await canvasToBlob(snippetFromPage(pi, m, 800, 600), 'image/jpeg', 0.85));
          pi.c.width = pi.c.height = 0;
        } catch (e) { console.warn(e); }
      }
    }
    if (cfg.detail) {
      newPage();
      text(cfg.drawing ? t("PHỤ LỤC 2") : t("PHỤ LỤC"), M, y + 12, B, 13, DARK);
      text(t("CHI TIẾT CÁC VỊ TRÍ GHI NHẬN VÀ HÌNH ẢNH HIỆN TRƯỜNG"), M, y + 30, B, 11, '#334155');
      y += 46;
      const STEP_DONE = '#15803d'; // màu chữ bước thi công đã xong
      const COLS = cfg.perRow || 2, GAP = 8, CELLW = (CW - GAP * (COLS - 1)) / COLS, CELLH = CELLW * 0.75, CAP = 13;
      let i = 0, lastCat = null;
      for (const m of ms) {
        i++; step(ui("Đang xử lý ảnh {0} ({1}/{2})…", [markCode(m), i, ms.length]));
        const st = stOf(m);
        const tl = wrap(m.title || t("(Chưa có tiêu đề)"), B, 11.5, CW - 34 - 90 - 50, 3);
        const meta = wrap([t("{0} · Bản vẽ: {1} (trang {2})", [t(KINDS[m.kind]), dwgName(m.drawingId), m.page]), t("Phụ trách: {0}", [m.owner || '—']),
          ...(m.cat === WORK_CAT && teamsOf(P).length ? [t("Đội: {0}", [markTeam(m) ? teamName(markTeam(m)) : t("Chưa giao đội")])] : []),
          t("Hạn xử lý: {0}", [m.due ? fmtISO(m.due) + (isOverdue(m) ? t(" (quá hạn)") : '') : '—']), t("Ghi nhận: {0}", [fmtDate(m.created)])].join('   ·   '), R, 8.2, CW - 34);
        const nl = m.note ? wrap(m.note, R, 9.5, CW - 34) : [];
        const exs = CATS[m.cat].fields.filter(([k]) => (m.extra?.[k] || '').trim()).map(([k, l]) => ({ l: t(l), lines: wrap(m.extra[k], R, 9.2, CW - 34) }));
        { const wp = workProg(m); if (wp) exs.unshift({ l: t("Hạng mục thi công – {0} ({1}/{2})", [wp.w.name, wp.done, wp.total]), lines: wp.w.steps.flatMap((st, k) => {
          const d = m.steps?.[st.id];
          const tm = d && teamsOf(P).length ? stepTeam(m, st.id) : '', oth = tm && markTeam(m) && tm !== markTeam(m);
          return wrap(`${k + 1}. ${st.name}: ` + (d ? fmtISO(d.d) + (d.name ? ' – ' + d.name : '') + (tm ? ' · ' + teamName(tm) + (oth ? ' ' + t("(đội khác)") : '') : '') : isOptStep(wp.w, st) ? t("không ghi nhận (bước nếu có)") : t("chưa làm")), R, 9.2, CW - 34)
            .map(s => d ? { s, color: STEP_DONE } : s); // v2.17.1: bước đã xong in chữ xanh lá
        }) }); }
        const cells = [];
        if (cfg.snip) cells.push({ snip: true, label: t("Vị trí trên bản vẽ (trang {0})", [m.page]) });
        m.photoIds.forEach((pid, k) => { const ph = S.photos.get(pid); if (ph?.blob) cells.push({ ph, label: t("Ảnh {0} · {1}", [k + 1, fmtDate(ph.created)]) }); });
        const headH = 8 + tl.length * 15 + meta.length * 11 + 4 + nl.length * 13.5 + exs.reduce((a, e) => a + 13 + e.lines.length * 12.5, 0) + 8;
        const capLines = c => c.ph?.cap ? wrap(c.ph.cap, R, 8, CELLW, 3) : [];
        const rowHOf = r => CELLH + CAP + 8 + Math.max(0, ...cells.slice(r, r + COLS).map(c => capLines(c).length)) * 10.5;
        const rowH = cells.length ? rowHOf(0) : 0;
        if (m.cat !== lastCat) {
          lastCat = m.cat; ensure(30 + headH + (cells.length ? rowH : 0));
          rect(M, y, CW, 20, '#e2e8f0'); sym(M + 11, y + 10, 6.5, m.cat, '');
          text(`${t(CATS[m.cat].name).toUpperCase()} (${ms.filter(x => x.cat === m.cat).length})`, M + 24, y + 14, B, 9.5, DARK); y += 30;
        }
        ensure(headH + (cells.length ? rowH : 0));
        const y0 = y, pg0 = pg;
        sym(M + 12, y + 13, 11, m, nLabel(m));
        const pw = pill(t(st.label), W - M, y + 3, st.color, 8.5);
        textR(markCode(m), W - M - pw - 6, y + 13.5, B, 10, st.color);
        tl.forEach((l, k) => text(l, M + 32, y + 17 + k * 15, B, 11.5, DARK));
        y += 8 + tl.length * 15;
        meta.forEach(l => { text(l, M + 32, y + 8, R, 8.2, MUTED); y += 11; });
        y += 4;
        nl.forEach(l => { ensure(14); text(l, M + 32, y + 10, R, 9.5, '#1e293b'); y += 13.5; });
        for (const e of exs) {
          ensure(26); text(e.l + ':', M + 32, y + 10, B, 8.8, '#334155'); y += 13;
          e.lines.forEach(l => { ensure(13); text(l.s ?? l, M + 32, y + 10, R, 9.2, l.color || '#1e293b'); y += 12.5; });
        }
        y += 8;
        if (y - y0 > 40 && pg === pg0) pg.drawRectangle({ x: M + 11, y: H - y + 6, width: 2, height: Math.max(0, y - y0 - 34), color: C(st.color) });
        for (let r = 0; r < cells.length; r += COLS) {
          const rh = rowHOf(r);
          if (ensure(rh)) { text(t("{0} {1} (tiếp)", [markCode(m), m.title || '']).slice(0, 90), M, y + 9, B, 9, MUTED); y += 18; }
          for (let j = 0; j < COLS && r + j < cells.length; j++) {
            const cell = cells[r + j], x = M + j * (CELLW + GAP);
            rect(x, y, CELLW, CELLH, SOFT);
            try {
              let jpg;
              if (cell.snip) { jpg = snips.get(m.id); if (!jpg) throw new Error('no snippet'); }
              else jpg = (cfg.quality === 'high' || cell.ph.blob.size <= 450e3) ? cell.ph.blob : (await compressImage(cell.ph.blob, 1400, 0.78)).blob;
              const im = await out.embedJpg(new Uint8Array(await jpg.arrayBuffer()));
              const k = Math.min(CELLW / im.width, CELLH / im.height), iw = im.width * k, ih = im.height * k;
              pg.drawImage(im, { x: x + (CELLW - iw) / 2, y: H - y - CELLH + (CELLH - ih) / 2, width: iw, height: ih });
            } catch (e) { console.warn(e); textC(t("(không đọc được ảnh)"), x + CELLW / 2, y + CELLH / 2, R, 8, MUTED); }
            rect(x, y, CELLW, CELLH, null, LINE);
            text(wrap(cell.label, R, 7.5, CELLW, 1)[0], x + 1, y + CELLH + 10, R, 7.5, MUTED);
            capLines(cell).forEach((l, k) => text(l, x + 1, y + CELLH + 21 + k * 10.5, R, 8, '#1e293b'));
          }
          y += rh;
        }
        if (!cells.length) { text(t("(Không có ảnh)"), M + 32, y + 6, R, 8.5, MUTED); y += 14; }
        y += 4; hline(M, W - M, y, LINE, 0.8); y += 16;
      }
    }

    /* ---- page numbers / drawing strips ---- */
    step(ui("Đang đánh số trang…"));
    const pages = out.getPages(), total = pages.length;
    const leftLabel = [cfg.no ? t("Số ") + cfg.no : '', P.name].filter(Boolean).join(' · ');
    pages.forEach((p, i) => {
      const kind = kinds[i] || 'r';
      if (kind === 'r') {
        p.drawLine({ start: { x: M, y: 34 }, end: { x: W - M, y: 34 }, thickness: 0.5, color: C(LINE) });
        DT(p, N(wrap(leftLabel, R, 7.5, CW - 80, 1)[0] || ''), { x: M, y: 22, size: 7.5, font: R, color: C(MUTED) });
        const pt = t("Trang {0}/{1}", [i + 1, total]);
        DT(p, pt, { x: W - M - tw(pt, R, 8), y: 22, size: 8, font: R, color: C(MUTED) });
        return;
      }
      const rot = ((p.getRotation().angle % 360) + 360) % 360, b0 = p.getCropBox();
      const dW = rot % 180 ? b0.height : b0.width, dH = rot % 180 ? b0.width : b0.height;
      const z = clamp(Math.max(dW, dH) * 0.011, 8, 22), strip = z * 2.8, box = { ...b0 };
      if (rot === 90) { box.x -= strip; box.width += strip; } else if (rot === 180) { box.y -= strip; box.height += strip; }
      else if (rot === 270) { box.width += strip; } else { box.height += strip; }
      p.setMediaBox(box.x, box.y, box.width, box.height); p.setCropBox(box.x, box.y, box.width, box.height);
      const toUser = (dx, dy) => rot === 90 ? [box.x + dy, box.y + dx] : rot === 180 ? [box.x + box.width - dx, box.y + dy]
        : rot === 270 ? [box.x + box.width - dy, box.y + box.height - dx] : [box.x + dx, box.y + box.height - dy];
      const mg = z * 0.9, base = strip / 2 + z * 0.36;
      const label = N(t("PHỤ LỤC 1 – {0} (trang {1})", [kind.d.name, kind.page]));
      const right = [];
      kind.cats.forEach(c => right.push({ cat: c, t: t(CATS[c].name) }));
      (kind.teams || []).forEach(id => right.push({ dot: teamColor(id), t: teamName(id) })); // v2.13: chú giải màu đội
      if (kind.oth) right.push({ dot: OTHER_COL, t: t("Có đội khác làm") });
      right.push({ t: t("Trang {0}/{1}", [i + 1, total]), bold: true });
      const rw = right.reduce((a, it) => a + tw(N(it.t), it.bold ? B : R, z * 0.9) + (it.cat || it.dot ? z * 1.5 : 0) + z * 1.3, 0);
      const lmax = dW - 2 * mg - rw - z;
      let lt = label; while (lt.length > 8 && tw(lt, B, z) > lmax) lt = lt.slice(0, -2);
      if (lt !== label) lt = lt.replace(/\s*\S?$/, '') + '…';
      let [tx, ty] = toUser(mg, base);
      DT(p, lt, { x: tx, y: ty, size: z, font: B, color: C(DARK), rotate: degrees(rot) });
      let rx = dW - mg;
      for (let k = right.length - 1; k >= 0; k--) {
        const it = right[k], f = it.bold ? B : R, w = tw(N(it.t), f, z * 0.9);
        rx -= w; [tx, ty] = toUser(rx, base);
        DT(p, N(it.t), { x: tx, y: ty, size: z * 0.9, font: f, color: C(DARK), rotate: degrees(rot) });
        if (it.cat) { rx -= z * 0.85; const [cx, cy] = toUser(rx, strip / 2); pdfSymbol(p, cx, cy, z * 0.5, it.cat, '#475569', '', B, rot); rx -= z * 0.65; }
        if (it.dot) { rx -= z * 0.85; const [cx, cy] = toUser(rx, strip / 2); p.drawCircle({ x: cx, y: cy, size: z * 0.42, color: pdfColor(it.dot), borderColor: window.PDFLib.rgb(1, 1, 1), borderWidth: z * 0.08 }); rx -= z * 0.65; }
        rx -= z * 1.3;
      }
      const [l1x, l1y] = toUser(0, strip), [l2x, l2y] = toUser(dW, strip);
      p.drawLine({ start: { x: l1x, y: l1y }, end: { x: l2x, y: l2y }, thickness: z * 0.08, color: C(DARK) });
    });
    out.setTitle(N(cfg.title)); out.setAuthor(N(P.author || P.company || '')); out.setSubject(N(P.name)); out.setCreator(t("Đánh dấu PDF"));
    step(ui("Đang lưu file…"));
    const bytes = await out.save();
    unbusy();
    const dd = fmtISO(cfg.date).replace(/\//g, '-');
    const fname = asciiName(`${getLang() === 'vi' ? 'BaoCao' : 'Report'}_${cfg.no ? cfg.no + '_' : ''}${P.code || P.name}_${dd}.pdf`);
    const blob = new Blob([bytes], { type: 'application/pdf' });
    // v2.11: lưu thêm ngày lập + danh sách điểm (để xem lại điểm của báo cáo, gỡ khỏi điểm khi xóa)
    const rec = { id: uid(), projectId: P.id, name: fname, title: N(cfg.title), no: cfg.no, date: cfg.date, count: ms.length, markIds: ms.map(m => m.id), size: blob.size, created: Date.now(), blob };
    try { await DB.put('reports', rec); }
    catch (e) { console.warn('save report', e); return { blob, fname, rec: null }; }
    return { blob, fname, rec };
  } catch (e) {
    unbusy(); console.error(e);
    modal({ title: ui("Tạo báo cáo lỗi"), html: esc(e.message || e) });
    return false;
  } finally {
    docs.forEach(d => { try { d.destroy(); } catch {} });
  }
}

/* ---------- v2.11: sau khi xuất báo cáo – chuyển trạng thái, ghi báo cáo lên điểm, hoàn tác ---------- */
async function rpApplyMarks(rec, ms) {
  const me = Cloud.user;
  const ref = { id: rec.id, no: rec.no || '', t: rec.title || '', d: rec.date || todayISO(), at: rec.created, by: me?.email || '', bn: me?.name || '' };
  const ch = [];
  busy(t("Đang cập nhật {0} điểm…", [ms.length]));
  try {
    for (const m0 of ms) {
      const m = S.markers.find(x => x.id === m0.id); if (!m || !Cloud.canEditMark(m)) continue;
      const nx = rpNextSt(m);
      m.reps = [...repsOf(m).filter(x => x.id !== ref.id), ref];
      if (nx) { ch.push({ id: m.id, a: m.status, b: nx }); m.status = nx; }
      await saveMarker(m);
    }
  } finally { unbusy(); }
  rpRefreshViews();
  return ch;
}
/** "Đã gửi: 3, Đang xử lý: 5" */
function rpStSummary(ch) {
  const cnt = new Map(); ch.forEach(c => cnt.set(c.b, (cnt.get(c.b) || 0) + 1));
  return [...cnt].map(([k, n]) => `${t(ST[k].label)}: ${n}`).join(', ');
}
/** hoàn tác: trả trạng thái các điểm vừa chuyển (bỏ qua điểm đã bị đổi tiếp sau đó); số báo cáo vẫn giữ trên điểm */
async function rpUndo(ch) {
  let k = 0;
  for (const c of ch) {
    const m = S.markers.find(x => x.id === c.id);
    if (!m || m.status !== c.b || !Cloud.canEditMark(m)) continue;
    m.status = c.a; await saveMarker(m); k++;
  }
  rpRefreshViews();
  toast(t("Đã trả lại trạng thái {0} điểm", [k]));
}
function rpRefreshViews() {
  if (S.base) { renderMarks(); updateCounts(); }
  if (S.cur && !sheet.hidden) paintSheet();
  if ($('#project').classList.contains('active')) renderProject();
  if (mgOpen()) renderMgr();
}

/* ======================= v2.10: THÔNG BÁO THAY ĐỔI (dự án nhóm) =======================
   Mỗi khi một điểm của dự án nhóm được tạo / sửa / xóa – trên máy này (DB.put / DB.del) hoặc từ máy khác (sync.js → applyRemote) –
   app so sánh bản cũ với bản mới rồi ghi một thông báo vào kho "notifs" trong máy. Không cần máy chủ, rules Firestore giữ nguyên.
   - Lần đầu tải một dự án trên máy này: không báo (sync.js không gọi). Thay đổi do chính mình làm: vẫn báo.
   - Điểm có thông báo "Điểm mới" chưa đọc: các lần sửa sau gộp vào dòng đó (chỉ hiện là điểm mới).
   - Cùng người sửa cùng điểm, chưa đọc, cách nhau dưới 15 phút: gộp thành một dòng (VD gõ tiêu đề, đổi phụ trách nhiều lần).
   - Một lần nhận quá NT_BULK điểm từ máy chủ (VD khôi phục phiên bản): gộp thành một thông báo.
   - Mỗi máy tự đánh dấu đã đọc; tắt thông báo theo từng dự án (lưu trong máy); thông báo quá 30 ngày tự xóa. */
const NT = { proj: '', unread: false, limit: 200, items: [], q: Promise.resolve(), badgeT: null };
const NT_KEEP = 30 * DAY, NT_MERGE = 15 * 60e3, NT_BULK = 50;
const NT_ORDER = ['status', 'owner', 'team', 'due', 'step', 'steam', 'photo', 'edit'];
const NT_SKIP = new Set(['id', 'projectId', 'updated', 'eby', 'sv', 'by', 'byName', 'n', 'created', 'photoIds', 'steps', 'status', 'owner', 'due', 'deleted', 'deletedBy', 'reps', 'team']);
const ntMuted = () => { try { return new Set(JSON.parse(localStorage.getItem('pm.ntMute') || '[]')); } catch { return new Set(); } };
const ntSetMuted = s => { try { localStorage.setItem('pm.ntMute', JSON.stringify([...s])); } catch {} };
/** dự án này có được ghi thông báo không: dự án nhóm và chưa bị tắt */
const ntWatch = pid => !!pid && Cloud.enabled && Cloud.isCloud(pid) && !ntMuted().has(pid);
const ntStable = v => v === null || typeof v !== 'object' ? JSON.stringify(v ?? null) : Array.isArray(v) ? '[' + v.map(ntStable).join(',') + ']'
  : '{' + Object.keys(v).filter(k => v[k] !== undefined && v[k] !== '').sort().map(k => JSON.stringify(k) + ':' + ntStable(v[k])).join(',') + '}';
const ntClone = m => m ? JSON.parse(JSON.stringify(m)) : null;
/** tên bước thi công theo id (lấy từ danh sách công tác của dự án) */
const ntStepName = (p, m, id) => worksOf(p).find(w => w.id === m.work)?.steps.find(s => s.id === id)?.name || worksOf(p).flatMap(w => w.steps).find(s => s.id === id)?.name || id;
/** so sánh bản cũ a với bản mới b → danh sách thay đổi */
function ntDiff(a, b, p) {
  const ch = [];
  for (const f of ['status', 'owner', 'due']) if ((a[f] || '') !== (b[f] || '')) ch.push({ f, a: a[f] || '', b: b[f] || '' });
  const sa = a.steps || {}, sb = b.steps || {};
  const add = Object.keys(sb).filter(k => !sa[k]), rm = Object.keys(sa).filter(k => !sb[k]);
  if (add.length || rm.length) { const nm = {}; [...add, ...rm].forEach(k => { nm[k] = ntStepName(p, b.work ? b : a, k); }); ch.push({ f: 'step', add, rm, nm }); }
  // v2.13: đội phụ trách, đội làm bước (lưu tên đội để thông báo vẫn đọc được khi đội bị đổi tên)
  const tnm = id => id ? teamsOf(p).find(x => x.id === id)?.name || '?' : '';
  if ((a.team || '') !== (b.team || '')) ch.push({ f: 'team', a: tnm(a.team), b: tnm(b.team) });
  const st = Object.keys(sb).filter(k => sa[k] && sb[k] && (sa[k].team ?? a.team ?? '') !== (sb[k].team ?? b.team ?? ''))
    .map(k => ({ s: ntStepName(p, b, k), b: tnm(sb[k].team ?? b.team) }));
  if (st.length) ch.push({ f: 'steam', l: st });
  const pa = new Set(a.photoIds || []), pb = new Set(b.photoIds || []);
  const nAdd = (b.photoIds || []).filter(x => !pa.has(x)).length, nRm = (a.photoIds || []).filter(x => !pb.has(x)).length;
  if (nAdd) ch.push({ f: 'photo', n: nAdd });
  let edit = nRm > 0;
  if (!edit) for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k[0] === '_' || NT_SKIP.has(k)) continue;
    if (ntStable(a[k]) !== ntStable(b[k])) { edit = true; break; }
  }
  if (edit) ch.push({ f: 'edit' });
  return ch;
}
/** gộp thay đổi mới (y) vào thông báo đang có (x) */
function ntMerge(xs, ys) {
  const out = xs.map(c => ({ ...c, add: c.add && [...c.add], rm: c.rm && [...c.rm], nm: c.nm && { ...c.nm } }));
  for (const y of ys) {
    const x = out.find(c => c.f === y.f);
    if (!x) { out.push({ ...y }); continue; }
    if (['status', 'owner', 'due', 'team'].includes(y.f)) x.b = y.b;
    else if (y.f === 'steam') x.l = [...x.l.filter(o => !y.l.some(q => q.s === o.s)), ...y.l];
    else if (y.f === 'step') {
      for (const k of y.add) { const i = x.rm.indexOf(k); if (i >= 0) x.rm.splice(i, 1); else if (!x.add.includes(k)) x.add.push(k); }
      for (const k of y.rm) { const i = x.add.indexOf(k); if (i >= 0) x.add.splice(i, 1); else if (!x.rm.includes(k)) x.rm.push(k); }
      Object.assign(x.nm, y.nm);
    } else if (y.f === 'photo') x.n += y.n;
  }
  return out.filter(c => !(['status', 'owner', 'due', 'team'].includes(c.f) && c.a === c.b) && !(c.f === 'step' && !c.add.length && !c.rm.length))
    .sort((a, b) => NT_ORDER.indexOf(a.f) - NT_ORDER.indexOf(b.f));
}
const ntSnap = m => ({ code: markCode(m), cat: m.cat, title: m.title || '', did: m.drawingId || '', page: m.page || 1 });
const ntNames = new Map(); // email → tên hiển thị (lấy từ người tạo điểm, tài khoản đang đăng nhập)
/** ghi một loạt thay đổi của dự án pid vào kho thông báo. evs: [{ old, cur, actor, at }] (cur = null: điểm bị xóa) */
async function ntProcess(pid, evs, remote) {
  if (!ntWatch(pid) || !evs.length) return;
  const p = await RAW.get('projects', pid); if (!p) return;
  evs.forEach(e => { const m = e.cur || e.old; if (m?.by && m.byName) ntNames.set(m.by, m.byName); });
  if (Cloud.user) ntNames.set(Cloud.user.email, Cloud.user.name);
  const nameOf = em => ntNames.get(em) || '';
  const pAll = await RAW.byIdx('notifs', 'pid', pid), reps = new Map(), repPut = new Map();
  pAll.filter(n => n.kind === 'rep').forEach(n => reps.set(n.rid, n));
  // v2.11: điểm vừa được ghi một báo cáo mới (xuất báo cáo) → gộp vào MỘT thông báo của báo cáo đó; phần còn lại xử lý như thường
  evs = evs.map(e => {
    if (!e.old || !e.cur) return e;
    const had = new Set(repsOf(e.old).map(r => r.id)), nr = repsOf(e.cur).filter(r => !had.has(r.id)).pop();
    if (!nr) return e;
    let n = reps.get(nr.id);
    if (!n) { n = { id: uid(), pid, mid: '', kind: 'rep', rid: nr.id, no: nr.no || '', title: nr.t || '', code: '', mids: [], sts: {}, n: 0, at: e.at, actor: e.actor || nr.by || '', actorName: nameOf(e.actor || nr.by) || nr.bn || '', ch: [], read: false }; reps.set(nr.id, n); }
    if (!n.mids.includes(e.cur.id)) { n.mids.push(e.cur.id); if (n.read) n.read = false; }
    n.n = n.mids.length; n.at = Math.max(n.at || 0, e.at || 0);
    if ((e.old.status || '') !== (e.cur.status || '')) {
      const x = n.sts[e.cur.id] || { a: e.old.status || '' }; x.b = e.cur.status || '';
      if (x.a === x.b) delete n.sts[e.cur.id]; else n.sts[e.cur.id] = x;
    }
    repPut.set(n.id, n);
    return { ...e, old: { ...e.old, status: e.cur.status, reps: e.cur.reps }, rep: true };
  });
  // thay đổi chỉ gồm "ghi báo cáo + đổi trạng thái" thì không cần thêm dòng riêng cho từng điểm
  evs = evs.filter(e => !e.rep || ntDiff(e.old, e.cur, p).length);
  for (const n of repPut.values()) await RAW.put('notifs', n);
  if (repPut.size) ntBadgeSoon();
  if (!evs.length) return;
  if (remote && evs.length > NT_BULK) { // VD khôi phục phiên bản: một thông báo chung
    const cnt = {}; evs.forEach(e => { cnt[e.actor] = (cnt[e.actor] || 0) + 1; });
    const actor = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || '';
    await RAW.put('notifs', { id: uid(), pid, mid: '', kind: 'bulk', n: evs.length, at: Math.max(...evs.map(e => e.at || 0)) || Date.now(), actor, actorName: nameOf(actor), ch: [], read: false });
    ntBadgeSoon(); return;
  }
  const all = (await RAW.byIdx('notifs', 'pid', pid)).filter(n => !n.read && n.mid);
  const byMid = new Map(); all.forEach(n => { if (!byMid.has(n.mid)) byMid.set(n.mid, []); byMid.get(n.mid).push(n); });
  const put = new Map(), del = new Set();
  const keep = n => { put.set(n.id, n); del.delete(n.id); };
  const drop = n => { del.add(n.id); put.delete(n.id); const l = byMid.get(n.mid); if (l) l.splice(l.indexOf(n), 1); };
  const add = n => { keep(n); if (!byMid.has(n.mid)) byMid.set(n.mid, []); byMid.get(n.mid).push(n); };
  for (const { old, cur, actor, at } of evs) {
    const m = cur || old; if (!m?.id) continue;
    const list = byMid.get(m.id) || [], newN = list.find(n => n.kind === 'new');
    const base = { pid, mid: m.id, actor: actor || '', actorName: nameOf(actor), read: false };
    if (!cur) { // điểm bị xóa: bỏ các thông báo chưa đọc của điểm, ghi một dòng "Đã xóa điểm"
      [...list].forEach(drop);
      add({ id: uid(), ...base, kind: 'del', at, ...ntSnap(old), ch: [] });
      continue;
    }
    if (newN) { Object.assign(newN, ntSnap(cur)); keep(newN); continue; } // vừa tạo, người nhận chưa xem → vẫn chỉ là "Điểm mới"
    if (!old) { add({ id: uid(), ...base, kind: 'new', at, ...ntSnap(cur), ch: [] }); continue; }
    let ch = ntDiff(old, cur, p); if (!ch.length) continue;
    const sc = ch.find(c => c.f === 'status');
    if (sc) { // v2.11: hoàn tác trạng thái vừa chuyển do xuất báo cáo (cùng người, < 15 phút) → sửa luôn thông báo của báo cáo
      const rn = [...reps.values()].find(n => n.sts?.[m.id]?.b === sc.a && n.actor === (actor || '') && Math.abs(at - n.at) < NT_MERGE);
      if (rn) {
        const x = rn.sts[m.id]; x.b = sc.b; if (x.a === x.b) delete rn.sts[m.id];
        await RAW.put('notifs', rn); ntBadgeSoon();
        ch = ch.filter(c => c !== sc); if (!ch.length) continue;
      }
    }
    const last = list.filter(n => n.kind === 'upd' && n.actor === (actor || '') && Math.abs(at - n.at) < NT_MERGE).sort((a, b) => b.at - a.at)[0];
    if (last) {
      last.ch = ntMerge(last.ch, ch); Object.assign(last, ntSnap(cur), { at: Math.max(last.at, at) });
      if (last.ch.length) keep(last); else drop(last);
    } else add({ id: uid(), ...base, kind: 'upd', at, ...ntSnap(cur), ch: ntMerge([], ch) });
  }
  for (const id of del) await RAW.del('notifs', id);
  for (const n of put.values()) await RAW.put('notifs', n);
  if (put.size || del.size) ntBadgeSoon();
}
/* v2.16: hai người cùng sửa ĐÚNG một trường của một điểm → người gửi sau thắng; máy người gửi sau ghi thông báo "đã ghi đè" */
const NT_FIELD = { title: "Tiêu đề", note: "Ghi chú", status: "Trạng thái", owner: "Phụ trách", due: "Hạn xử lý", team: "Đội phụ trách", work: "Công tác",
  x: "Vị trí", y: "Vị trí", x2: "Vị trí", y2: "Vị trí", page: "Vị trí", cat: "Loại", kind: "Kiểu", photoIds: "Ảnh", reps: "Báo cáo", steps: "Bước thi công", extra: "Nội dung khác" };
const ntFieldLabel = k => NT_FIELD[k] || NT_FIELD[k.split('.')[0]] || "Nội dung khác";
function ntConflict(pid, coll, id, fields, actor) {
  if (coll !== 'markers' || !ntWatch(pid)) return;
  const labels = [...new Set(fields.map(ntFieldLabel))];
  NT.q = NT.q.then(async () => {
    const m = await RAW.get('markers', id); if (!m) return;
    await RAW.put('notifs', { id: uid(), pid, mid: id, kind: 'conf', at: Date.now(), actor: actor || '', actorName: ntNames.get(actor) || '', ...ntSnap(m), f: labels, ch: [], read: false });
    ntBadgeSoon();
  }).catch(e => console.warn('notif', e));
}
/** hàng đợi: xử lý lần lượt để không ghi đè lẫn nhau */
function ntQueue(pid, evs, remote) {
  NT.q = NT.q.then(() => ntProcess(pid, evs, remote)).catch(e => console.warn('notif', e));
  return NT.q;
}
/** thay đổi trên máy này (gọi từ DB.put / DB.del) */
function ntLocal(pid, old, cur) {
  ntQueue(pid, [{ old: ntClone(old), cur: ntClone(cur), actor: Cloud.user?.email || '', at: Date.now() }], false);
}
async function ntPurge() {
  const lim = Date.now() - NT_KEEP;
  for (const n of await RAW.all('notifs')) if ((n.at || 0) < lim) await RAW.del('notifs', n.id);
}
function ntBadgeSoon() { clearTimeout(NT.badgeT); NT.badgeT = setTimeout(() => { ntBadge(); if (!$('#ntPanel').hidden) renderNotifs(); }, 120); }
async function ntBadge() {
  const on = Cloud.enabled && !!Cloud.user;
  $('#btnNotif').hidden = !on;
  $('#pjNotif').hidden = !(on && S.project && Cloud.isCloud(S.project.id));
  if (!on) return;
  const un = (await RAW.all('notifs')).filter(n => !n.read);
  const show = (el, k) => { el.hidden = !k; el.textContent = k > 99 ? '99+' : String(k); };
  show($('#ntBadgeH'), un.length);
  show($('#ntBadgeP'), S.project ? un.filter(n => n.pid === S.project.id).length : 0);
}
const ntWho = em => !em ? '' : em === Cloud.user?.email ? t("Bạn") : (ntNames.get(em) || em.split('@')[0]);
const ntStLabel = s => s ? t(ST[s]?.label || s) : t("(trống)");
/** các dòng mô tả thay đổi của một thông báo */
function ntLines(n) {
  if (n.kind === 'new') return [t("Điểm mới")];
  if (n.kind === 'del') return [t("Đã xóa điểm")];
  if (n.kind === 'bulk') return [t("{0} điểm được cập nhật cùng lúc", [n.n])];
  if (n.kind === 'conf') return [t("Bạn và người này cùng sửa điểm. Bản của bạn được giữ, thay cho bản của họ ở: {0}", [(n.f || []).map(x => t(x)).join(', ')])];
  if (n.kind === 'rep') {
    const cnt = new Map(); Object.values(n.sts || {}).forEach(x => cnt.set(x.b, (cnt.get(x.b) || 0) + 1));
    return [t("Xuất báo cáo gồm {0} điểm", [n.n || 0]), ...[...cnt].map(([k, c]) => t("{0} điểm → {1}", [c, ntStLabel(k)]))];
  }
  return (n.ch || []).map(c => {
    if (c.f === 'status') return t("Trạng thái: {0} → {1}", [ntStLabel(c.a), ntStLabel(c.b)]);
    if (c.f === 'owner') return t("Phụ trách: {0} → {1}", [c.a || t("(trống)"), c.b || t("(trống)")]);
    if (c.f === 'due') return t("Hạn xử lý: {0} → {1}", [c.a ? fmtISO(c.a) : t("(trống)"), c.b ? fmtISO(c.b) : t("(trống)")]);
    if (c.f === 'step') return [c.add.length ? t("Tick bước: {0}", [c.add.map(k => c.nm[k] || k).join(', ')]) : '', c.rm.length ? t("Bỏ tick bước: {0}", [c.rm.map(k => c.nm[k] || k).join(', ')]) : ''].filter(Boolean).join(' · ');
    if (c.f === 'photo') return t("Thêm {0} ảnh", [c.n]);
    if (c.f === 'team') return t("Đội: {0} → {1}", [c.a || t("(chưa giao)"), c.b || t("(chưa giao)")]);
    if (c.f === 'steam') return t("Đội làm bước: {0}", [c.l.map(o => `${o.s} → ${o.b || t("(chưa giao)")}`).join(', ')]);
    return t("Sửa nội dung");
  });
}
const ntDayLabel = ms => { const d = new Date(ms), a = new Date(); a.setHours(0, 0, 0, 0); const diff = Math.round((a - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / DAY);
  return diff === 0 ? t("Hôm nay") : diff === 1 ? t("Hôm qua") : fmtDate(ms).slice(0, 10); };
async function openNotifs() {
  const projs = (await RAW.all('projects')).filter(p => p.cloud).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  NT.proj = S.project && Cloud.isCloud(S.project.id) && $('#project').classList.contains('active') ? S.project.id : '';
  NT.limit = 200;
  const sel = $('#ntProj'), muted = ntMuted();
  sel.innerHTML = `<option value="">${esc(t("Tất cả dự án"))}</option>` + projs.map(p => `<option value="${esc(p.id)}">${esc(p.name || p.id)}${muted.has(p.id) ? ' ' + esc(t("(đã tắt thông báo)")) : ''}</option>`).join('');
  sel.value = NT.proj; $('#ntUnread').checked = NT.unread;
  $('#ntPanel').hidden = false;
  pushLayer('notif', () => { $('#ntPanel').hidden = true; ntBadge(); });
  await ntPurge(); await renderNotifs();
}
async function renderNotifs() {
  const projs = new Map((await RAW.all('projects')).map(p => [p.id, p]));
  let items = (await RAW.all('notifs')).filter(n => projs.has(n.pid));
  if (NT.proj) items = items.filter(n => n.pid === NT.proj);
  if (NT.unread) items = items.filter(n => !n.read);
  items.sort((a, b) => b.at - a.at);
  NT.items = items;
  $('#ntSub').textContent = NT.proj ? projs.get(NT.proj)?.name || '' : t("Tất cả dự án");
  const box = $('#ntList');
  if (!items.length) {
    box.innerHTML = `<div class="empty"><svg class="empty-ic"><use href="#i-bell"/></svg><p>${esc(NT.unread ? t("Không có thông báo chưa đọc.") : t("Chưa có thông báo nào."))}</p><p>${esc(t("Mỗi khi có người thêm, sửa hoặc xóa điểm trong dự án nhóm, thông báo sẽ hiện ở đây."))}</p></div>`;
    return;
  }
  const shown = items.slice(0, NT.limit);
  const curs = await Promise.all(shown.map(n => n.mid && n.kind !== 'del' ? RAW.get('markers', n.mid) : null));
  let html = '', day = '';
  shown.forEach((n, i) => {
    const d = ntDayLabel(n.at); if (d !== day) { day = d; html += `<div class="nt-day">${esc(d)}</div>`; }
    const m = curs[i], code = m ? markCode(m) : n.code || '', title = m ? m.title || '' : n.title || '';
    const ic = { new: '+', upd: '✎', del: '×', bulk: '≡', rep: '▤', conf: '!' }[n.kind] || '•';
    const who = ntWho(n.actor), pj = projs.get(n.pid)?.name || '';
    html += `<button class="nt-item${n.read ? '' : ' unread'}" data-id="${esc(n.id)}"><span class="nt-ic k-${n.kind}">${ic}</span><div class="nt-body">` +
      (n.kind === 'bulk' ? `<div class="nt-l1"><span class="nt-t">${esc(pj)}</span></div>` :
        n.kind === 'rep' ? `<div class="nt-l1"><b>${esc(n.no ? t("Báo cáo số {0}", [n.no]) : t("Báo cáo"))}</b><span class="nt-t">${esc(n.title || '')}</span></div>` :
        `<div class="nt-l1"><b>${esc(code)}</b><span class="nt-t${title ? '' : ' empty-t'}">${esc(title || t("(chưa có tiêu đề)"))}</span></div>`) +
      `<ul class="nt-ch">${ntLines(n).map(l => `<li>${esc(l)}</li>`).join('')}</ul>` +
      `<div class="nt-meta">${esc([NT.proj || n.kind === 'bulk' ? '' : pj, who, fmtDate(n.at).slice(11)].filter(Boolean).join(' · '))}</div></div></button>`;
  });
  if (items.length > shown.length) html += `<button class="btn nt-more" id="ntMore">${esc(t("Xem thêm ({0})", [items.length - shown.length]))}</button>`;
  box.innerHTML = html;
  box.querySelectorAll('.nt-item').forEach(b => b.onclick = () => ntOpen(NT.items.find(n => n.id === b.dataset.id)));
  $('#ntMore') && ($('#ntMore').onclick = () => { NT.limit += 200; renderNotifs(); });
}
async function ntMarkRead(list) {
  for (const n of list) if (!n.read) { n.read = true; await RAW.put('notifs', n); }
  ntBadge();
}
/** chạm vào thông báo: đánh dấu đã đọc, mở dự án → bản vẽ tại điểm */
async function ntOpen(n) {
  if (!n) return;
  await ntMarkRead([n]);
  if (n.kind === 'del') { toast(t("Điểm này đã bị xóa")); renderNotifs(); return; }
  if (!await RAW.get('projects', n.pid)) { toast(t("Dự án không còn trên máy này")); renderNotifs(); return; }
  if (n.kind === 'rep') { // v2.11: mở danh sách các điểm của báo cáo
    closeLayer('notif'); await sleep(90);
    if (S.project?.id !== n.pid) await openProject(n.pid);
    if (S.project?.id !== n.pid) return;
    const ids = new Set((n.mids || []).filter(id => S.markers.some(m => m.id === id)));
    if (!ids.size) { toast(t("Các điểm của báo cáo này không còn trong dự án")); return; }
    openProjList(null, { ids, title: n.no ? t("Báo cáo số {0}", [n.no]) : n.title || t("Báo cáo") });
    return;
  }
  const m = n.mid ? await RAW.get('markers', n.mid) : null;
  if (n.mid && !m) { toast(t("Điểm này đã bị xóa")); renderNotifs(); return; }
  closeLayer('notif'); await sleep(90);
  if (S.project?.id !== n.pid) await openProject(n.pid);
  if (!m || S.project?.id !== n.pid) return;
  const mm = S.markers.find(x => x.id === n.mid); if (mm) await jumpFromProj(mm);
}
async function ntMuteDialog() {
  const projs = (await RAW.all('projects')).filter(p => p.cloud).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  if (!projs.length) { toast(t("Chưa có dự án nhóm nào")); return; }
  const muted = ntMuted();
  const v = await modal({ title: t("Nhận thông báo của dự án"),
    html: `<p class="hint-txt">${esc(t("Bỏ chọn dự án không muốn nhận thông báo (chỉ áp dụng trên máy này)."))}</p><div class="nt-mute">` +
      projs.map(p => `<label><input type="checkbox" data-pid="${esc(p.id)}"${muted.has(p.id) ? '' : ' checked'}><span>${esc(p.name || p.id)}</span></label>`).join('') + '</div>',
    buttons: [{ label: t("Hủy"), value: null }, { label: t("Lưu"), value: () => [...$('#mBody').querySelectorAll('input[data-pid]')].filter(i => !i.checked).map(i => i.dataset.pid), cls: 'primary' }] });
  if (!v) return;
  ntSetMuted(new Set(v)); toast(t("Đã lưu")); openNotifsRefreshSelect(); renderNotifs();
}
function openNotifsRefreshSelect() {
  const muted = ntMuted();
  [...$('#ntProj').options].forEach(o => { if (!o.value) return; o.textContent = o.textContent.replace(' ' + t("(đã tắt thông báo)"), '') + (muted.has(o.value) ? ' ' + t("(đã tắt thông báo)") : ''); });
}
/** Excel: danh sách thông báo đang hiện (theo dự án và "chỉ chưa đọc" đang chọn) */
async function ntExport() {
  const items = NT.items; if (!items.length) { toast(t("Không có thông báo nào để xuất")); return; }
  busy(t("Đang tạo file Excel…"));
  try {
    const projs = new Map((await RAW.all('projects')).map(p => [p.id, p]));
    const stColors = [...new Set(Object.keys(ST).map(k => ST[k].color))];
    const head = [t("Thời gian"), t("Dự án"), t("Mã"), t("Loại"), t("Tiêu đề"), t("Thay đổi"), t("Người thay đổi"), t("Trạng thái hiện tại"), t("Phụ trách"), t("Hạn xử lý"), t("Đã đọc")];
    const rows = [head.map(h => ({ v: h, s: 1 }))];
    for (const n of items) {
      const m = n.mid && n.kind !== 'del' ? await RAW.get('markers', n.mid) : null;
      rows.push([{ v: fmtDate(n.at), s: 5 }, { v: projs.get(n.pid)?.name || '', s: 2 }, { v: m ? markCode(m) : n.code || '', s: 3 },
        { v: n.cat && CATS[n.cat] ? t(CATS[n.cat].name) : '', s: 2 }, { v: m ? m.title || '' : n.title || '', s: 2 }, { v: ntLines(n).join('\n'), s: 2 },
        { v: n.actor === Cloud.user?.email ? (Cloud.user?.name || n.actor) : (ntNames.get(n.actor) ? `${ntNames.get(n.actor)} (${n.actor})` : n.actor || ''), s: 2 },
        m ? { v: t(stOf(m).label), s: 9 + stColors.indexOf(stOf(m).color) } : { v: n.kind === 'del' ? t("Đã xóa điểm") : '', s: 2 },
        { v: m?.owner || '', s: 2 }, { v: m?.due ? xSerialISO(m.due) : '', s: 4 }, { v: n.read ? t("Đã đọc") : t("Chưa đọc"), s: 5 }]);
    }
    const sh = { name: t("Thông báo"), xml: xlsxSheet(rows, { widths: [17, 24, 9, 16, 32, 44, 26, 16, 18, 12, 10] }), filterRef: `$A$1:$${xCol(head.length - 1)}$${rows.length}` };
    const blob = await buildXlsx([sh], stColors);
    unbusy();
    const pj = NT.proj ? projs.get(NT.proj) : null;
    await deliverFile(blob, `${pj ? safeName(pj.code || pj.name) + '_' : ''}${getLang() === 'vi' ? 'thong-bao' : 'notifications'}_${todayISO()}.xlsx`, t("File Excel thông báo"));
  } catch (e) { unbusy(); console.error(e); modal({ title: t("Lỗi"), html: esc(e.message || e) }); }
}
$('#btnNotif').onclick = () => openNotifs();
$('#pjNotif').onclick = () => openNotifs();
$('#ntClose').onclick = () => closeLayer('notif');
$('#ntProj').onchange = () => { NT.proj = $('#ntProj').value; NT.limit = 200; renderNotifs(); };
$('#ntUnread').onchange = () => { NT.unread = $('#ntUnread').checked; NT.limit = 200; renderNotifs(); };
$('#ntMenu').onclick = () => menu([
  { label: t("Đánh dấu tất cả là đã đọc"), icon: 'i-check', action: async () => { await ntMarkRead(NT.items); renderNotifs(); } },
  { label: t("Xuất Excel danh sách thông báo"), icon: 'i-export', action: () => ntExport() },
  { label: t("Chọn dự án nhận thông báo…"), icon: 'i-bell', action: () => ntMuteDialog() },
]);
ntPurge().catch(e => console.warn('ntPurge', e));

/* ======================= CSV / BACKUP / RESTORE ======================= */
/* ---- Real Excel workbook (.xlsx): header styling, colour-coded status, real dates, filter + frozen header ---- */
const xEsc = v => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xCol = i => { let s = ''; i++; while (i) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = (i - 1 - r) / 26; } return s; };
const xSerialMs = ms => ms / 864e5 + 25569 - new Date(ms).getTimezoneOffset() / 1440;
const xSerialISO = iso => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5 + 25569; };
function xlsxSheet(rows, { widths = [], header = true, freeze = true, filter = true } = {}) {
  // rows: array of arrays of cells; a cell is a value or { v, s } (s = style index, n = number)
  const out = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => {
    const cell = (c && typeof c === 'object') ? c : { v: c }, ref = xCol(ci) + (ri + 1), st = cell.s ? ` s="${cell.s}"` : '';
    if (cell.v === '' || cell.v == null) return `<c r="${ref}"${st}/>`;
    if (typeof cell.v === 'number') return Number.isFinite(cell.v) ? `<c r="${ref}"${st}><v>${cell.v}</v></c>` : `<c r="${ref}"${st}/>`; // NaN/Infinity làm hỏng file
    return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xEsc(cell.v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const nCols = Math.max(...rows.map(r => r.length)), last = xCol(nCols - 1) + rows.length;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    (freeze ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>') +
    `<sheetFormatPr defaultRowHeight="16"/>` +
    (widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '') +
    `<sheetData>${out}</sheetData>` + (filter && header ? `<autoFilter ref="A1:${last}"/>` : '') +
    `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}
/** v2.8.1: Excel chỉ chấp nhận MỘT khối <definedNames> trong workbook.xml (bản 2.8.0 ghi mỗi sheet có bộ lọc một khối → file hỏng khi có sheet công tác). */
const xDefNames = sheets => {
  const dn = sheets.map((sh, i) => sh.filterRef ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xEsc(sh.name.slice(0, 31))}'!${sh.filterRef}</definedName>` : '').join('');
  return dn ? `<definedNames>${dn}</definedNames>` : '';
};
async function buildXlsx(sheets, statusColors) {
  // style indexes: 1 header, 2 text, 3 centered text, 4 date, 5 number, 6 overdue (red bold), 7 title, 8 label, 9.. status colours
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>', '<fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/></patternFill></fill>',
    ...statusColors.map(c => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c.slice(1).toUpperCase()}"/></patternFill></fill>`),
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFEF08A"/></patternFill></fill>']; // v2.13: ô vàng = bước do đội khác làm (style 9 + số màu trạng thái)
  const B = 'borderId="1" applyBorder="1"', A = '<alignment vertical="top" wrapText="1"/>';
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>',
    `<xf numFmtId="0" fontId="1" fillId="2" ${B} applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>`,
    `<xf numFmtId="0" fontId="0" fillId="0" ${B} applyAlignment="1">${A}</xf>`,
    `<xf numFmtId="0" fontId="2" fillId="0" ${B} applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>`,
    `<xf numFmtId="164" fontId="0" fillId="0" ${B} applyNumberFormat="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>`,
    `<xf numFmtId="0" fontId="0" fillId="0" ${B} applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>`,
    `<xf numFmtId="0" fontId="3" fillId="0" ${B} applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>`,
    `<xf numFmtId="0" fontId="4" fillId="0" borderId="0" applyFont="1"/>`,
    `<xf numFmtId="0" fontId="2" fillId="0" borderId="0" applyFont="1" applyAlignment="1"><alignment vertical="top"/></xf>`,
    ...statusColors.map((c, i) => `<xf numFmtId="0" fontId="1" fillId="${3 + i}" ${B} applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="top" wrapText="1"/></xf>`),
    `<xf numFmtId="0" fontId="0" fillId="${3 + statusColors.length}" ${B} applyFill="1" applyAlignment="1">${A}</xf>`];
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts>
<fonts count="5"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFDC2626"/><name val="Calibri"/></font><font><b/><sz val="15"/><name val="Calibri"/></font></fonts>
<fills count="${fills.length}">${fills.join('')}</fills>
<borders count="2"><border/><border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const enc = s => new Blob([s], { type: 'application/xml' });
  const entries = [
    { name: '[Content_Types].xml', blob: enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`) },
    { name: '_rels/.rels', blob: enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`) },
    { name: 'xl/workbook.xml', blob: enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((sh, i) => `<sheet name="${xEsc(sh.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${xDefNames(sheets)}</workbook>`) },
    { name: 'xl/_rels/workbook.xml.rels', blob: enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`) },
    { name: 'xl/styles.xml', blob: enc(styles) },
    ...sheets.map((sh, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, blob: enc(sh.xml) })),
  ];
  const zip = await buildZip(entries);
  return new Blob([zip], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
async function exportXlsx() {
  if (!S.markers.length) { toast(t("Chưa có điểm ghi nhận nào")); return; }
  busy(t("Đang tạo file Excel…"));
  try {
    const P = S.project, stKeys = Object.keys(ST), stColors = [...new Set(stKeys.map(k => ST[k].color))];
    const stStyle = m => 9 + stColors.indexOf(stOf(m).color), YEL = 9 + stColors.length;
    const hasT = teamsOf(P).length > 0, tnm = id => id ? teamName(id) : ''; // v2.13: đội thi công
    const extraCols = [['proposal', "Đề xuất xử lý"], ['reply', "Phản hồi của các bên"], ['basis', "Căn cứ"], ['fix', "Yêu cầu / biện pháp khắc phục"]];
    const head = [t("Mã"), t("Loại"), t("Kiểu"), t("Nhóm bản vẽ"), t("Bản vẽ"), t("Trang"), t("Tiêu đề"), t("Ghi chú"), ...extraCols.map(e => t(e[1])), t("Phụ trách"), t("Hạn xử lý"), t("Trạng thái"), t("Tiến độ thi công"), ...(hasT ? [t("Đội phụ trách"), t("Đội khác tham gia")] : []), t("Báo cáo đã xuất"), t("Quá hạn"), t("Số ảnh"), t("Ngày tạo"), t("Cập nhật"), t("Người tạo")];
    const rows = [head.map(h => ({ v: h, s: 1 }))];
    sortMarks(S.markers).forEach(m => rows.push([
      { v: markCode(m), s: 3 }, { v: t(CATS[m.cat].name), s: 2 }, { v: t(KINDS[m.kind]), s: 2 }, { v: dwgGrpName(m.drawingId), s: 2 }, { v: dwgName(m.drawingId), s: 2 }, { v: m.page, s: 5 },
      { v: m.title, s: 2 }, { v: m.note, s: 2 },
      ...extraCols.map(([k]) => ({ v: CATS[m.cat].fields.some(f => f[0] === k) ? m.extra?.[k] || '' : '', s: 2 })),
      { v: m.owner || '', s: 2 }, { v: m.due ? xSerialISO(m.due) : '', s: 4 }, { v: t(stOf(m).label), s: stStyle(m) },
      { v: workProg(m) ? `${workProg(m).w.name} ${progTxt(m)}` : '', s: 2 },
      ...(hasT ? [{ v: m.cat === WORK_CAT ? tnm(markTeam(m)) : '', s: 2 },
        { v: otherSteps(m).map(st => `${tnm(stepTeam(m, st.id))}: ${st.name}`).join('\n'), s: hasOther(m) ? YEL : 2 }] : []),
      { v: [...repsOf(m)].sort((a, b) => (a.at || 0) - (b.at || 0)).map(rpRefLabel).join('\n'), s: 2 }, // v2.11
      { v: isOverdue(m) ? t("Quá hạn") : '', s: 6 }, { v: m.photoIds.length, s: 5 },
      { v: m.created ? xSerialMs(m.created) : '', s: 4 }, { v: m.updated ? xSerialMs(m.updated) : '', s: 4 }, { v: m.byName || m.by || '', s: 2 }]));
    const widths = [9, 14, 10, 16, 22, 7, 32, 44, 28, 28, 24, 28, 18, 12, 15, 22, ...(hasT ? [16, 26] : []), 24, 10, 8, 12, 12, 20];
    const list = { name: t("Danh sách"), xml: xlsxSheet(rows, { widths }), filterRef: `$A$1:$${xCol(head.length - 1)}$${rows.length}` };
    // summary sheet
    const info = [[{ v: t("Danh sách điểm ghi nhận hiện trường"), s: 7 }], [],
      [{ v: t("Dự án"), s: 8 }, P.name || ''], [{ v: t("Mã dự án"), s: 8 }, P.code || ''], [{ v: t("Chủ đầu tư"), s: 8 }, P.owner || ''],
      [{ v: t("Đơn vị lập"), s: 8 }, P.company || ''], [{ v: t("Ngày xuất"), s: 8 }, fmtDate(Date.now())], [],
      [{ v: t("Loại"), s: 1 }, { v: t("Tổng số"), s: 1 }, { v: t("Chưa xong"), s: 1 }, { v: t("Quá hạn"), s: 1 }],
      ...CAT_KEYS.map(c => { const ms = S.markers.filter(m => m.cat === c); return [{ v: t(CATS[c].name), s: 2 }, { v: ms.length, s: 5 }, { v: ms.filter(m => !isClosed(m)).length, s: 5 }, { v: ms.filter(isOverdue).length, s: 5 }]; }),
      [{ v: t("Cộng"), s: 3 }, { v: S.markers.length, s: 3 }, { v: S.markers.filter(m => !isClosed(m)).length, s: 3 }, { v: S.markers.filter(isOverdue).length, s: 3 }]];
    const sum = { name: t("Tổng hợp"), xml: xlsxSheet(info, { widths: [26, 40, 12, 12], header: false, freeze: false }) };
    // v2.8: mỗi công tác thi công một sheet – mỗi bước một cột "ngày – người"
    const used = new Set(['Danh sách', 'Tổng hợp', t("Danh sách"), t("Tổng hợp")].map(x => x.toLowerCase())), wsheets = [];
    for (const w of worksOf(P)) {
      const ms = sortMarks(S.markers.filter(m => m.cat === WORK_CAT && m.work === w.id)); if (!ms.length) continue;
      const wh = [t("Mã"), t("Nhóm bản vẽ"), t("Bản vẽ"), t("Trang"), t("Tiêu đề"), t("Phụ trách"), ...(hasT ? [t("Đội phụ trách")] : []), t("Trạng thái"), t("Tiến độ"), ...w.steps.map(st => st.name),
        ...(hasT ? w.steps.map(st => t("Đội – {0}", [st.name])) : []), t("Ghi chú")];
      const wr = [wh.map(h => ({ v: h, s: 1 }))];
      // ô vàng: bước do đội khác (≠ đội phụ trách) làm
      const oth = (m, st) => { const x = stepTeam(m, st.id), mt = markTeam(m); return !!(x && mt && x !== mt); };
      ms.forEach(m => wr.push([{ v: markCode(m), s: 3 }, { v: dwgGrpName(m.drawingId), s: 2 }, { v: dwgName(m.drawingId), s: 2 }, { v: m.page, s: 5 }, { v: m.title, s: 2 }, { v: m.owner || '', s: 2 },
        ...(hasT ? [{ v: tnm(markTeam(m)), s: 2 }] : []),
        { v: t(stOf(m).label), s: stStyle(m) }, { v: progTxt(m), s: 5 },
        ...w.steps.map(st => { const d = m.steps?.[st.id]; return { v: d ? fmtISO(d.d) + (d.name ? ' – ' + d.name : '') : '', s: oth(m, st) ? YEL : 2 }; }),
        ...(hasT ? w.steps.map(st => ({ v: tnm(stepTeam(m, st.id)), s: oth(m, st) ? YEL : 2 })) : []), { v: m.note, s: 2 }]));
      let nm = (w.name || 'Công tác').replace(/[\[\]:*?\/\\']/g, ' ').trim().slice(0, 28) || 'Sheet';
      let k = 2, base = nm; while (used.has(nm.toLowerCase())) nm = `${base.slice(0, 25)} (${k++})`;
      used.add(nm.toLowerCase());
      wsheets.push({ name: nm, xml: xlsxSheet(wr, { widths: [9, 16, 22, 7, 30, 18, ...(hasT ? [16] : []), 14, 9, ...w.steps.map(() => 22), ...(hasT ? w.steps.map(() => 16) : []), 36] }), filterRef: `$A$1:$${xCol(wh.length - 1)}$${wr.length}` });
    }
    // v2.13: sheet "Theo đội" – mỗi đội: số điểm phụ trách / đã xong / có tham gia; rồi Đội × Công tác × Bước = số bước đã làm
    if (hasT) {
      const ht = S.markers.filter(m => m.cat === WORK_CAT), tl = [...teamsOf(P), { id: '', name: t("Chưa giao đội") }];
      const tr = [[{ v: t("Tổng hợp theo đội thi công"), s: 7 }], [],
        [t("Đội"), t("Điểm phụ trách"), t("Đã xong"), t("Điểm đội khác phụ trách mà đội có làm"), t("Số bước đã làm")].map(h => ({ v: h, s: 1 }))];
      for (const x of tl) {
        const main = ht.filter(m => markTeam(m) === x.id), help = x.id ? ht.filter(m => markTeam(m) !== x.id && teamsIn(m).includes(x.id)) : [];
        const nSteps = ht.reduce((a, m) => { const p = workProg(m); return a + (p ? p.w.steps.filter(st => m.steps?.[st.id] && stepTeam(m, st.id) === x.id).length : 0); }, 0);
        if (!main.length && !help.length && !nSteps && (x.off || !x.id)) continue;
        tr.push([{ v: x.name, s: 2 }, { v: main.length, s: 5 }, { v: main.filter(isClosed).length, s: 5 }, { v: help.length, s: help.length ? YEL : 5 }, { v: nSteps, s: 5 }]);
      }
      tr.push([], [t("Đội"), t("Công tác"), t("Bước"), t("Số vị trí đã làm"), t("Trong đó trên điểm đội khác phụ trách")].map(h => ({ v: h, s: 1 })));
      for (const x of tl) for (const w of worksOf(P)) for (const st of w.steps) {
        const done = ht.filter(m => m.work === w.id && m.steps?.[st.id] && stepTeam(m, st.id) === x.id); if (!done.length) continue;
        const o = done.filter(m => markTeam(m) && markTeam(m) !== x.id).length;
        tr.push([{ v: x.name, s: 2 }, { v: w.name, s: 2 }, { v: st.name, s: 2 }, { v: done.length, s: 5 }, { v: o, s: o ? YEL : 5 }]);
      }
      wsheets.push({ name: t("Theo đội").slice(0, 28), xml: xlsxSheet(tr, { widths: [24, 22, 22, 22, 22], header: false, freeze: false }) });
    }
    const blob = await buildXlsx([list, ...wsheets, sum], stColors);
    unbusy();
    await deliverFile(blob, `${safeName(P.code || P.name)}_${getLang() === 'vi' ? 'danh-sach' : 'list'}.xlsx`, t("File Excel danh sách"));
  } catch (e) { unbusy(); console.error(e); modal({ title: t("Lỗi"), html: esc(e.message || e) }); }
}
/* .pmk v2 = "PMK2" + uint32 manifest length + manifest JSON + binary blobs */
async function backupProject(pid) {
  busy(t("Đang tạo file sao lưu…"));
  try {
    const p = await DB.get('projects', pid);
    const dws = await DB.byIdx('drawings', 'projectId', pid);
    const markers = await DB.byIdx('markers', 'projectId', pid), photos = await DB.byIdx('photos', 'projectId', pid);
    const parts = []; let off = 0;
    const add = b => { if (!b) return null; const r = [off, b.size, b.type]; parts.push(b); off += b.size; return r; };
    const drawings = [];
    for (const d of dws) { const pdf = await DB.get('pdfs', d.id); drawings.push({ ...d, thumb: add(d.thumb), pdf: add(pdf?.blob) }); }
    const man = { v: 2, app: APP_VERSION, project: p, drawings, markers, photos: photos.map(ph => ({ ...ph, blob: add(ph.blob), thumb: add(ph.thumb), orig: add(ph.orig) })) };
    const json = new TextEncoder().encode(JSON.stringify(man));
    const head = new Uint8Array(8); head.set([80, 77, 75, 50]); new DataView(head.buffer).setUint32(4, json.length, true);
    unbusy();
    const act = await deliverFile(new Blob([head, json, ...parts], { type: 'application/octet-stream' }), `${safeName(p.code || p.name)}.pmk`, t("File sao lưu dự án"),
      t("Gửi file này lên Google Drive, Zalo hoặc email của chính anh/chị để giữ an toàn. Khôi phục: menu ⋮ ở màn hình chính → Khôi phục từ file sao lưu."));
    if (act === 'share' || act === 'save') {
      await setProjectField(pid, { lastBackup: Date.now(), backupSnooze: 0 });
      toast(t("Đã ghi nhận sao lưu lúc {0}", [fmtDate(Date.now())]));
      if (S.project?.id === pid) renderProject(); else if ($('#home').classList.contains('active')) renderHome();
    }
  } catch (e) { unbusy(); console.error(e); modal({ title: t("Sao lưu lỗi"), html: esc(e.message || e) }); }
}
async function restoreBackup(file) {
  busy(t("Đang khôi phục…"));
  try {
    const head = new Uint8Array(await file.slice(0, 8).arrayBuffer()), magic = String.fromCharCode(...head.slice(0, 4));
    if (magic !== 'PMK1' && magic !== 'PMK2') throw new Error(t("Đây không phải file sao lưu .pmk của app"));
    const len = new DataView(head.buffer).getUint32(4, true);
    let man = JSON.parse(new TextDecoder().decode(await file.slice(8, 8 + len).arrayBuffer()));
    const base = 8 + len;
    const readBlob = async r => r ? new Blob([await file.slice(base + r[0], base + r[0] + r[1]).arrayBuffer()], { type: r[2] }) : null;
    if (man.v === 1 || magic === 'PMK1') { // old single-PDF backup
      const op = man.project, smap = { todo: 'vm_new', doing: 'vm_sent', done: 'vm_closed' };
      man = { v: 2, project: { id: op.id, name: op.report?.project || op.name, to: op.report?.to || '', signers: '', seq: 1, created: op.created, updated: op.updated, rp: {} },
        drawings: [{ id: op.id, projectId: op.id, name: op.name, pages: op.pages, thumb: man.thumb, pdf: man.pdf, lastPage: 1, created: op.created, updated: op.updated }],
        markers: man.markers.map(m => ({ ...m, cat: 'VM', kind: 'point', drawingId: op.id, status: smap[m.status] || 'vm_new', extra: {} })), photos: man.photos };
    }
    const pid = uid(), now = Date.now();
    const dMap = new Map(man.drawings.map(d => [d.id, uid()])), mkMap = new Map(man.markers.map(m => [m.id, uid()])), phMap = new Map(man.photos.map(ph => [ph.id, uid()]));
    for (const d of man.drawings) {
      $('#busyText').textContent = t("Đang khôi phục bản vẽ {0}…", [d.name]);
      await DB.put('pdfs', { id: dMap.get(d.id), blob: await readBlob(d.pdf) });
      const dr = { ...d, id: dMap.get(d.id), projectId: pid, thumb: await readBlob(d.thumb), pdf: undefined }; dropSync(dr); cleanDwg(dr); // v2.16: kiểm dữ liệu file .pmk
      await DB.put('drawings', dr);
    }
    for (const [i, ph] of man.photos.entries()) {
      if (i % 10 === 0) $('#busyText').textContent = t("Đang khôi phục ảnh {0}/{1}…", [i + 1, man.photos.length]);
      const pr = { ...ph, id: phMap.get(ph.id), projectId: pid, markerId: mkMap.get(ph.markerId), blob: await readBlob(ph.blob), thumb: await readBlob(ph.thumb), orig: ph.orig ? await readBlob(ph.orig) : undefined };
      dropSync(pr); cleanPhoto(pr); await DB.put('photos', pr);
    }
    for (const m of man.markers) {
      const r = { ...m, id: mkMap.get(m.id), projectId: pid, drawingId: dMap.get(m.drawingId), photoIds: (Array.isArray(m.photoIds) ? m.photoIds : []).map(x => phMap.get(x)).filter(Boolean) };
      dropSync(r); if (cleanMark(r)) await DB.put('markers', r);
    }
    const exists = (await DB.all('projects')).some(x => x.name === man.project.name);
    if (Array.isArray(man.project.dsort?.ids)) man.project.dsort.ids = man.project.dsort.ids.map(x => dMap.get(x)).filter(Boolean); // v2.19: bản vẽ khôi phục có id mới
    await DB.put('projects', cleanProject({ ...man.project, id: pid, name: cStr(man.project.name, 2000) + (exists ? t(" (khôi phục)") : ''), updated: now, lastBackup: now, backupSnooze: 0 }));
    requestPersist(); unbusy(); toast(t("Đã khôi phục “{0}”", [man.project.name])); renderHome();
  } catch (e) { unbusy(); console.error(e); modal({ title: t("Khôi phục lỗi"), html: esc(e.message || e) }); }
}
$('#inBackup').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) restoreBackup(f); });

async function renumber() {
  const team = Cloud.isCloud(S.project.id);
  if (team && !Cloud.isManager(S.project.id)) { modal({ title: t("Không đánh số lại được"), html: t("Trong dự án nhóm, chỉ người <b>Quản lý</b> được đánh số lại.") }); return; }
  if (team && (!navigator.onLine || S.markers.some(m => m.n == null))) { modal({ title: t("Không đánh số lại được"), html: t("Cần có mạng và tất cả điểm đã được máy chủ cấp số.") }); return; }
  const nRep = (await DB.byIdx('reports', 'projectId', S.project.id)).length || (S.project.reported ? 1 : 0);
  if (nRep) {
    modal({ title: t("Không đánh số lại được"), html: t("Dự án đã xuất <b>{0} báo cáo</b>. Nếu đánh số lại, mã điểm trong các báo cáo đã gửi các bên sẽ không còn khớp với app.<br><br>Điểm mới vẫn được đánh số tiếp theo bình thường. Nếu thật sự cần đánh số lại, hãy xóa các báo cáo trong mục <b>Báo cáo đã xuất</b> trước.", [nRep]) });
    return;
  }
  if (!await confirmBox(t("Đánh số lại?"), t("Mỗi loại sẽ được đánh số liên tục 01, 02… trong toàn dự án, theo thứ tự bản vẽ, trang, từ trên xuống dưới."), t("Đánh số lại"))) return;
  const dOrder = id => S.drawings.findIndex(d => d.id === id);
  for (const c of CAT_KEYS) {
    const ms = S.markers.filter(m => m.cat === c).sort((a, b) => dOrder(a.drawingId) - dOrder(b.drawingId) || a.page - b.page || (b.y - a.y) || (a.x - b.x));
    for (let i = 0; i < ms.length; i++) if (ms[i].n !== i + 1) { ms[i].n = i + 1; await saveMarker(ms[i]); }
  }
  if (team) { const cnt = {}; CAT_KEYS.forEach(c => { cnt[c] = S.markers.filter(m => m.cat === c).length; }); await Cloud.setCounters(S.project.id, cnt).catch(e => toast(e.message)); }
  renderMarks(); toast(t("Đã đánh số lại"));
}

/* ======================= TEAM WORK (v2.6) ======================= */
async function doSignIn() {
  if (inAppBrowser()) return openInBrowserHelp(); // v2.6.1: Zalo, Facebook… – Google chặn đăng nhập, không thử nữa
  try { await Cloud.signIn(); }
  catch (e) {
    const c = e.code || '';
    if (c === 'need-browser') return openInBrowserHelp();
    if (/popup-closed|cancelled-popup/.test(c || e.message || '')) { toast(t("Đã đóng cửa sổ đăng nhập. Nếu cửa sổ bị trắng, bấm “Không đăng nhập được?”."), 5000); return; }
    modal({ title: t("Không đăng nhập được"), html: esc(e.message || e) });
  }
}
/** v2.6.1: đang chạy trong trình duyệt nhúng của app khác (Zalo, Facebook, Messenger…)? Trả về tên app, '' nếu là trình duyệt thật. */
function inAppBrowser() {
  const ua = navigator.userAgent || '';
  const m = ua.match(/\b(Zalo|FBAN|FBAV|FB_IAB|FBIOS|Messenger|Instagram|Line\/|MicroMessenger|TikTok|musical_ly|BytedanceWebview|Telegram|GSA\/)/i);
  if (m) {
    const k = m[1].toLowerCase();
    return k === 'zalo' ? 'Zalo' : /^fb|messenger/.test(k) ? 'Facebook / Messenger' : k === 'instagram' ? 'Instagram' : k === 'line/' ? 'LINE'
      : k === 'micromessenger' ? 'WeChat' : k === 'telegram' ? 'Telegram' : k === 'gsa/' ? 'Google' : 'TikTok';
  }
  if (/Android/i.test(ua) && /; wv\)/.test(ua)) return t("ứng dụng khác");
  if (isIOS() && !isStandalone() && /AppleWebKit/i.test(ua) && !/Safari\//i.test(ua)) return t("ứng dụng khác");
  return '';
}
/** v2.6.1: hướng dẫn mở app bằng Chrome/Safari để đăng nhập (thay cho cách đăng nhập chuyển trang bị trắng màn hình) */
async function openInBrowserHelp() {
  const url = location.origin + location.pathname, ua = navigator.userAgent || '';
  const ios = isIOS(), android = /Android/i.test(ua), app = inAppBrowser();
  const intent = `intent://${location.host}${location.pathname}#Intent;scheme=https;package=com.android.chrome;end`;
  const lead = app
    ? t("Bạn đang mở app bên trong <b>{0}</b>. Google không cho đăng nhập trong trình duyệt của Zalo, Facebook, Messenger…", [esc(app)])
    : t("Trình duyệt này không mở được cửa sổ đăng nhập Google.");
  const how = ios && isStandalone()
    ? t("Trên iPhone, app cài ở màn hình chính đôi khi không mở được cửa sổ đăng nhập. Bấm <b>Copy link</b>, mở <b>Safari</b>, dán link, đăng nhập và dùng dự án nhóm trong Safari.")
    : ios ? t("<b>iPhone:</b> bấm nút <b>⋯</b> hoặc biểu tượng la bàn → <b>Mở bằng Safari</b>. Hoặc bấm <b>Copy link</b> rồi dán vào Safari.")
    : android ? t("<b>Android:</b> bấm <b>Mở bằng Chrome</b>. Nếu không được: bấm <b>⋮</b> góc trên → <b>Mở bằng trình duyệt</b> (hoặc <b>Mở trong Chrome</b>); hoặc bấm <b>Copy link</b> rồi dán vào Chrome.")
    : t("Hãy mở link dưới đây bằng Chrome, Edge hoặc Safari rồi đăng nhập lại.");
  await modal({
    title: t("Mở app bằng Chrome/Safari để đăng nhập"),
    html: `<p>${lead}</p><p>${how}</p><pre class="invite" id="oibUrl">${esc(url)}</pre>
      <div class="oib-btns">${android && !isStandalone() ? `<a class="btn primary" id="oibChrome" href="${esc(intent)}">${esc(t("Mở bằng Chrome"))}</a>` : ''}<button class="btn" id="oibCopy">${esc(t("Copy link"))}</button></div>`,
    buttons: [{ label: t("Đóng"), value: false }],
    onOpen: b => {
      $('#oibCopy', b).onclick = async () => {
        try { await navigator.clipboard.writeText(url); toast(t("Đã copy link")); }
        catch { const r = document.createRange(); r.selectNodeContents($('#oibUrl', b)); const s = getSelection(); s.removeAllRanges(); s.addRange(r); toast(t("Bấm giữ vào link đã chọn để copy")); }
      };
    },
  });
}
/** v2.17: bản ghi khôi phục từ .pmk là bản ghi MỚI – bỏ dấu "đã gửi lên máy chủ" (_up…) của dự án cũ, nếu không khi chia sẻ sẽ không gửi file */
function dropSync(r) { for (const k in r) if (k[0] === '_') delete r[k]; }
async function doSignOut() {
  const n = await Cloud.pending();
  if (!await confirmBox(t("Đăng xuất?"), t("Các dự án nhóm sẽ được gỡ khỏi máy này (dữ liệu vẫn còn trên máy chủ, đăng nhập lại là có).") +
    (n ? '<br><br>' + t("<b>{0} thay đổi chưa gửi được</b> lên máy chủ sẽ bị mất.", [n]) : ''), t("Đăng xuất"), !!n)) return;
  if (S.project && Cloud.isCloud(S.project.id)) { while (layers.length) { closeLayer(); await sleep(30); } }
  await Cloud.signOut();
}
function renderAcct() {
  const box = $('#acctBox'); if (!box) return;
  if (!Cloud.enabled) { box.hidden = true; return; }
  const u = Cloud.user; box.hidden = false;
  box.innerHTML = u
    ? `<div class="acct-in"><span class="av">${esc((u.name || u.email)[0].toUpperCase())}</span><div class="who"><b>${esc(u.name)}</b><small>${esc(u.email)}</small></div><span class="sync-st" id="homeSync"></span></div>`
    : inAppBrowser()
      ? `<div class="acct-out warn"><svg><use href="#i-users"/></svg><p>${t("Bạn đang mở app trong <b>{0}</b>. Muốn đăng nhập làm việc nhóm, hãy mở app bằng <b>Chrome</b> (Android) hoặc <b>Safari</b> (iPhone).", [esc(inAppBrowser())])}</p><button class="btn primary" id="acctIn">${esc(t("Cách mở"))}</button></div>`
      : `<div class="acct-out"><svg><use href="#i-users"/></svg><p>${esc(t("Đăng nhập Google để làm việc nhóm: cùng đánh dấu trên một dự án, phân quyền thành viên, khôi phục phiên bản theo ngày."))}<br><button class="link-btn acct-help" id="acctHelp">${esc(t("Không đăng nhập được?"))}</button></p><button class="btn primary" id="acctIn">${esc(t("Đăng nhập"))}</button></div>`;
  $('#acctIn') && ($('#acctIn').onclick = doSignIn);
  $('#acctHelp') && ($('#acctHelp').onclick = openInBrowserHelp);
  renderSync(); ntBadge();
}
let syncSeq = 0;
async function renderSync() {
  const my = ++syncSeq, st = Cloud.status();
  const pid = S.project && Cloud.isCloud(S.project.id) ? S.project.id : null;
  const none = { n: 0, blocked: 0 }, iAll = st.state === 'off' ? none : await Cloud.pendingInfo(), iP = pid ? await Cloud.pendingInfo(pid) : none, nAll = iAll.n, nP = iP.n;
  if (my !== syncSeq) return;
  // v2.17: xanh lá CHỈ khi đã gửi hết; còn chờ gửi = cam; bị từ chối / hết phiên = đỏ. Số còn lại giảm dần trong lúc gửi
  const view = (n, inf) => {
    const wait = n - inf.blocked, mb = st.sent >= 1e5 ? ' · ' + t("đã gửi {0}", [fmtSize(st.sent)]) : '';
    switch (st.state) {
      case 'signedout': return ['warn', t("Chưa đăng nhập – thay đổi sẽ được gửi khi đăng nhập")];
      case 'offline': return ['warn', n ? t("Mất mạng – {0} thay đổi chờ gửi", [n]) : t("Mất mạng – vẫn làm việc bình thường")];
      case 'auth': return ['err', t("Hết phiên đăng nhập – chạm để đăng nhập lại") + (n ? ` (${n})` : '')];
      case 'error': return ['err', t("Lỗi đồng bộ – sẽ thử lại: {0}", [st.msg || ''])];
    }
    if (st.state === 'syncing' && wait > 0) return ['sending', t("Đang gửi… còn {0} thay đổi", [wait]) + mb];
    if (st.state === 'weak' && wait > 0) return ['warn', t("Mạng yếu – còn {0} thay đổi, app tự gửi lại", [wait])];
    if (wait > 0) return ['warn', t("Chờ gửi {0} thay đổi", [wait])];
    if (inf.blocked) return ['err', t("{0} thay đổi bị máy chủ từ chối – chạm để xem", [inf.blocked])];
    return st.state === 'syncing' ? ['sending', t("Đang đồng bộ…")] : ['ok', t("Đã đồng bộ")];
  };
  const act = n => n > 0 || st.state === 'auth';
  const hs = $('#homeSync'); if (hs) { const [cls, tx] = st.state === 'off' ? ['', ''] : view(nAll, iAll); hs.className = 'sync-st ' + cls + (act(nAll) ? ' tap' : ''); hs.textContent = tx; hs.onclick = act(nAll) ? () => syncBox() : null; }
  const bar = $('#pjSync'); if (!bar) return;
  bar.hidden = !pid;
  if (pid) {
    const [cls, tx] = view(nP, iP);
    bar.className = 'sync-bar ' + cls + (act(nP) ? ' tap' : ''); bar.innerHTML = `<svg><use href="#i-cloud"/></svg><span>${esc(tx)}</span>` + (st.state === 'signedout' ? `<button class="link-btn" id="syncIn">${esc(t("Đăng nhập"))}</button>` : '');
    bar.onclick = act(nP) && st.state !== 'signedout' ? () => syncBox(pid) : null;
    $('#syncIn') && ($('#syncIn').onclick = doSignIn);
  }
}
/** v2.17: chạm dòng trạng thái → còn gì chưa gửi, gửi ngay, đăng nhập lại, xử lý mục bị từ chối */
async function syncBox(pid) {
  const st = Cloud.status(), i = await Cloud.pendingInfo(pid);
  if (!i.n && st.state !== 'auth') return;
  const li = [[i.markers, t("{0} điểm", [i.markers])], [i.photos, t("{0} ảnh", [i.photos])], [i.drawings, t("{0} bản vẽ", [i.drawings])], [i.projects, t("Thông tin dự án")]].filter(x => x[0]).map(x => `<li>${esc(x[1])}</li>`).join('');
  const html = (li ? `<p>${esc(t("Đã lưu trên máy này, chưa lên máy chủ:"))}</p><ul>${li}</ul>` : '') +
    (st.state === 'auth' ? `<p>${esc(t("Phiên đăng nhập đã hết hạn. Đăng nhập lại đúng tài khoản {0} để gửi tiếp. Không cần đăng xuất.", [Cloud.user?.email || '']))}</p>` : '') +
    (i.blocked ? `<p><b>${esc(t("{0} thay đổi bị máy chủ từ chối.", [i.blocked]))}</b> ${esc(t("Thường do quyền trong dự án vừa đổi. Nhờ Quản lý dự án kiểm tra quyền, rồi bấm Gửi ngay."))}</p>` : '') +
    `<p class="muted">${esc(t("Bạn vẫn dùng app bình thường trong lúc gửi. Nếu chuyển sang app khác hoặc tắt màn hình, việc gửi có thể tạm dừng và chạy tiếp khi mở lại app. Đừng đăng xuất hay gỡ app khi chưa gửi xong."))}</p>`;
  const v = await modal({ title: t("Thay đổi chưa gửi"), html, buttons: [
    ...(i.blocked ? [{ label: t("Bỏ mục bị từ chối"), value: 'drop' }] : []), { label: t("Đóng"), value: null },
    st.state === 'auth' ? { label: t("Đăng nhập lại"), value: 'login', cls: 'primary' } : { label: t("Gửi ngay"), value: 'send', cls: 'primary' }] });
  if (v === 'send') { if (!navigator.onLine) toast(t("Đang mất mạng – app sẽ tự gửi khi có mạng")); Cloud.retry(); }
  if (v === 'login') {
    try { await Cloud.reLogin(); renderSync(); }
    catch (e) { if (!/popup-closed|cancelled-popup/.test(e.code || '')) modal({ title: t("Không đăng nhập được"), html: esc(/user-mismatch/.test(e.code || '') ? t("Bạn đã chọn tài khoản khác. Hãy chọn đúng {0}.", [Cloud.user?.email || '']) : e.message || e) }); }
  }
  if (v === 'drop' && await confirmBox(t("Bỏ mục bị từ chối?"), t("<b>{0} thay đổi</b> sẽ bị xóa khỏi máy này và lấy lại bản trên máy chủ. Ảnh mới chưa gửi sẽ mất hẳn, không khôi phục được.", [i.blocked]), t("Bỏ thay đổi"), true)) {
    try { toast(t("Đã bỏ {0} thay đổi", [await Cloud.discardBlocked(pid)])); } catch (e) { toast(t("Chưa bỏ được – cần có mạng để lấy lại bản trên máy chủ"), 4000); }
  }
}
/** v2.17: đăng nhập tài khoản khác khi máy còn thay đổi chưa gửi của tài khoản cũ. true = bỏ thay đổi, dùng tài khoản mới */
const askSwitch = async (old, n, cur) => !!(await confirmBox(t("Máy còn thay đổi chưa gửi"), t("Tài khoản <b>{0}</b> còn <b>{1} thay đổi</b> chưa gửi trên máy này. Dùng tài khoản <b>{2}</b> sẽ xóa hẳn các thay đổi đó. Bấm Hủy để quay lại đăng nhập {0}.", [esc(old), n, esc(cur)]), t("Xóa và dùng tài khoản mới"), true));
/** keep in-memory objects in step with fields the sync layer wrote (number handed out, version uploaded…) */
function patchMem(store, id, patch) {
  let o = null;
  if (store === 'markers') o = S.markers.find(m => m.id === id);
  else if (store === 'drawings') o = S.drawings.find(d => d.id === id);
  else if (store === 'photos') o = S.photos.get(id);
  else if (store === 'projects' && S.project?.id === id) o = S.project;
  if (o) Object.assign(o, patch);
}
let remoteTimer = null;
function onRemote(pid, store, recs, dels) {
  if (S.project?.id === pid) {
    if (store === 'markers') {
      for (const r of recs) { const ex = S.markers.find(m => m.id === r.id); if (ex) Object.assign(ex, r); else S.markers.push(r); }
      if (dels.length) {
        S.markers = S.markers.filter(m => !dels.includes(m.id));
        if (S.cur && dels.includes(S.cur.id)) { S.cur = null; if (hasLayer('sheet')) closeLayer('sheet'); toast(t("Điểm đang xem đã bị người khác xóa")); }
      }
    } else if (store === 'drawings') {
      for (const r of recs) { const ex = S.drawings.find(d => d.id === r.id); if (ex) Object.assign(ex, r); else S.drawings.push(r); }
      sortDrawings();
      if (dels.length) {
        S.drawings = S.drawings.filter(d => !dels.includes(d.id)); S.markers = S.markers.filter(m => !dels.includes(m.drawingId));
        if (S.drawing && dels.includes(S.drawing.id)) { closeLayer('viewer'); toast(t("Bản vẽ đã bị người khác xóa")); }
      }
      recs.forEach(r => { const u = urlCache.get('dt' + r.id); if (u) { URL.revokeObjectURL(u); urlCache.delete('dt' + r.id); } });
    } else if (store === 'photos') {
      for (const r of recs) {
        const ex = S.photos.get(r.id); if (ex) Object.assign(ex, r); else S.photos.set(r.id, r);
        ['t', 'f'].forEach(k => { const u = urlCache.get(k + r.id); if (u) { URL.revokeObjectURL(u); urlCache.delete(k + r.id); } });
      }
      dels.forEach(id => S.photos.delete(id));
    }
  }
  clearTimeout(remoteTimer); remoteTimer = setTimeout(refreshUI, 150);
}
function refreshUI() {
  if ($('#home').classList.contains('active')) { renderHome(); return; }
  if (!S.project) return;
  if ($('#project').classList.contains('active')) { renderProject(); if (!$('#listPanel').hidden && LS.proj) renderList(); }
  if (mgOpen()) renderMgr(); // v2.9
  if (S.drawing && S.base) {
    renderMarks(); updateCounts(); updateFilterUI();
    if (!$('#listPanel').hidden && !LS.proj) renderList();
    if (S.cur && !sheet.hidden) {
      const m = S.cur, focus = document.activeElement;
      [['#shTitle', 'title'], ['#shNote', 'note'], ['#shOwner', 'owner'], ['#shDue', 'due']].forEach(([sel, k]) => { if ($(sel) !== focus) $(sel).value = m[k] || ''; });
      paintSheet(); if (!$('#shExtra').contains(focus)) renderExtra(); renderSheetPhotos();
    }
  }
  if (!$('#photoViewer').hidden && PV.m) showPV();
}
async function onProjects() {
  if (S.project) {
    const p = await DB.get('projects', S.project.id);
    if (p) { Object.assign(S.project, p); if ($('#project').classList.contains('active')) renderProject(); if (S.cur && !sheet.hidden) paintSheet(); if (S.drawing) $('#btnAdd').hidden = !Cloud.canCreate(p.id); }
  }
  if ($('#home').classList.contains('active')) renderHome();
  renderAcct();
}
async function onGone(pid, why) {
  if (S.project?.id !== pid) { if ($('#home').classList.contains('active')) renderHome(); return; }
  while (layers.length) { closeLayer(); await sleep(40); }
  modal({ title: t("Dự án không còn trên máy này"), html: why === 'deleted' ? t("Người tạo đã xóa dự án nhóm này.") : t("Anh/chị không còn là thành viên của dự án này.") });
}
async function reloadProject() {
  const pid = S.project.id;
  S.project = cleanProject(await DB.get('projects', pid));
  S.drawings = (await DB.byIdx('drawings', 'projectId', pid)).filter(cleanDwg).sort((a, b) => a.created - b.created); sortDrawings();
  S.markers = (await DB.byIdx('markers', 'projectId', pid)).filter(cleanMark);
  S.photos = new Map((await DB.byIdx('photos', 'projectId', pid)).filter(cleanPhoto).map(ph => [ph.id, ph]));
}
async function shareDialog() {
  if (!Cloud.user) {
    if (!await confirmBox(t("Đăng nhập Google"), t("Cần đăng nhập Google để chia sẻ dự án với nhóm."), t("Đăng nhập"))) return;
    await doSignIn(); for (let i = 0; i < 20 && !Cloud.user; i++) await sleep(250);
    if (!Cloud.user) return;
  }
  const p = S.project;
  if (!await confirmBox(t("Chia sẻ dự án với nhóm?"), t("Dự án <b>{0}</b> (bản vẽ, điểm ghi nhận, ảnh) sẽ được đưa lên máy chủ. Sau đó anh/chị mời thành viên bằng email Google và phân quyền.<br><br>• Từ nay <b>mã điểm do máy chủ cấp</b> để không bị trùng giữa các máy; điểm tạo lúc mất mạng tạm hiện dạng VM-? cho tới khi có mạng.<br>• Mỗi ngày có thay đổi, app <b>tự lưu một phiên bản</b> (giữ 90 ngày) để khôi phục khi cần.", [esc(p.name)]), t("Chia sẻ"))) return;
  busy(t("Đang chia sẻ dự án…"));
  try { await Cloud.shareProject(p.id); await reloadProject(); }
  catch (e) { unbusy(); console.error(e); modal({ title: t("Không chia sẻ được"), html: esc(e.message || e) }); return; }
  unbusy(); renderProject(); toast(t("Đã chia sẻ – bản vẽ và ảnh đang được gửi lên máy chủ"), 4000);
  membersDialog();
}
async function deleteTeamProject(p) {
  if (p.ownerEmail !== Cloud.user?.email) { modal({ title: t("Không xóa được"), html: t("Chỉ người tạo dự án nhóm (<b>{0}</b>) mới xóa được dự án. Nếu không cần nữa, nhờ người quản lý gỡ anh/chị khỏi danh sách thành viên.", [esc(p.ownerEmail || '')]) }); return false; }
  if (!await confirmBox(t("Xóa dự án nhóm?"), t("Xóa <b>{0}</b> cho <b>tất cả thành viên</b>. Không thể hoàn tác.<br><br>Nên <b>sao lưu (.pmk)</b> trước khi xóa.", [esc(p.name)]), t("Xóa"), true)) return false;
  busy(t("Đang xóa…"));
  try { await Cloud.deleteProject(p.id); } catch (e) { unbusy(); modal({ title: t("Lỗi"), html: esc(e.message || e) }); return false; }
  unbusy(); toast(t("Đã xóa dự án")); if ($('#home').classList.contains('active')) renderHome(); return true;
}
async function membersDialog() {
  const pid = S.project.id, mgr = Cloud.isManager(pid), me = Cloud.user?.email;
  if (!navigator.onLine) { modal({ title: t("Thành viên & phân quyền"), html: t("Cần có mạng để xem và sửa danh sách thành viên.") }); return; }
  busy(t("Đang tải…"));
  let info; try { info = await Cloud.members(pid); } catch (e) { unbusy(); modal({ title: t("Lỗi"), html: esc(e.message || e) }); return; }
  unbusy(); if (!info) return;
  const roleOpts = sel => Object.keys(ROLES).map(r => `<option value="${r}" ${r === sel ? 'selected' : ''}>${esc(t(ROLES[r]))}</option>`).join('');
  const invite = email => t("Mời anh/chị tham gia dự án “{0}” trên app Đánh dấu PDF.\n1. Copy link {1} rồi mở bằng Chrome (Android) hoặc Safari (iPhone). Không bấm mở ngay trong Zalo/Facebook vì Google chặn đăng nhập ở đó.\n2. Bấm Đăng nhập, chọn tài khoản Google {2}.\n3. Dự án sẽ hiện trong danh sách (nên cài app vào màn hình chính).", [S.project.name, location.origin + location.pathname, email]);
  const paint = box => {
    const rows = Object.entries(info.roles).sort((a, b) => (b[0] === info.ownerEmail) - (a[0] === info.ownerEmail) || a[0].localeCompare(b[0]));
    box.innerHTML = `<div class="mem-list">${rows.map(([e, r]) => `<div class="mem"><div class="who"><b>${esc(e)}</b><small>${e === info.ownerEmail ? esc(t("Người tạo dự án")) : ''}${e === me ? esc(t(" (tôi)")) : ''}</small></div>` +
      (mgr && e !== info.ownerEmail ? `<select data-e="${esc(e)}">${roleOpts(r)}</select><button class="icon-btn dark" data-del="${esc(e)}" aria-label="${esc(t("Gỡ"))}"><svg><use href="#i-close"/></svg></button>` : `<span class="role-tag">${esc(t(ROLES[r]))}</span>`) + `</div>`).join('')}</div>` +
      (mgr ? `<div class="mem-add"><input type="email" id="memEmail" placeholder="${esc(t("Email Google của thành viên"))}" autocomplete="off"><select id="memRole">${roleOpts('contrib')}</select><button class="btn primary" id="memAdd">${esc(t("Thêm"))}</button></div>` : '') +
      `<div class="role-help">${Object.keys(ROLES).map(r => `<div><b>${esc(t(ROLES[r]))}</b>: ${esc(t(ROLE_HINT[r]))}</div>`).join('')}</div>`;
    const run = async (email, role, msg) => {
      busy(t("Đang lưu…"));
      try { info.roles = await Cloud.setMember(pid, email, role); S.project.roles = info.roles; unbusy(); toast(msg); paint(box); return true; }
      catch (e) { unbusy(); toast(e.message || String(e), 4000); paint(box); return false; }
    };
    box.querySelectorAll('select[data-e]').forEach(sl => sl.onchange = () => run(sl.dataset.e, sl.value, t("Đã đổi quyền")));
    box.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { if (await confirmBox(t("Gỡ thành viên?"), t("<b>{0}</b> sẽ không còn thấy dự án này.", [esc(b.dataset.del)]), t("Gỡ"), true)) { await run(b.dataset.del, null, t("Đã gỡ thành viên")); membersDialog(); } });
    const add = $('#memAdd', box);
    if (add) add.onclick = async () => {
      const email = $('#memEmail', box).value.trim().toLowerCase(); if (!email) { $('#memEmail', box).focus(); return; }
      if (await run(email, $('#memRole', box).value, t("Đã thêm {0}", [email]))) {
        const msg = invite(email);
        const ok = await modal({ title: t("Gửi lời mời"), html: t("Đã thêm <b>{0}</b>. Gửi cho người này lời nhắn dưới đây (Zalo, email…) để họ biết cách vào dự án:", [esc(email)]) + `<pre class="invite">${esc(msg)}</pre>`,
          buttons: [{ label: t("Đóng"), value: false }, { label: navigator.share ? t("Gửi…") : t("Sao chép"), value: true, cls: 'primary' }] });
        if (ok) { if (navigator.share) navigator.share({ text: msg }).catch(() => {}); else { try { await navigator.clipboard.writeText(msg); toast(t("Đã sao chép")); } catch {} } }
        membersDialog();
      }
    };
  };
  modal({ title: t("Thành viên & phân quyền"), cls: 'mem-dlg', html: '<div id="memBox"></div>', buttons: [{ label: t("Đóng"), value: false }], onOpen: box => paint($('#memBox', box)) });
}
const SNAP_REASON = { auto: 'Tự động', manual: 'Lưu thủ công', 'before-restore': 'Trước khi khôi phục' };
async function versionsDialog() {
  const pid = S.project.id, mgr = Cloud.isManager(pid);
  if (!navigator.onLine) { modal({ title: t("Phiên bản & khôi phục"), html: t("Cần có mạng để xem các phiên bản.") }); return; }
  busy(t("Đang tải danh sách phiên bản…"));
  let list; try { list = await Cloud.listSnapshots(pid); } catch (e) { unbusy(); modal({ title: t("Lỗi"), html: esc(e.message || e) }); return; }
  unbusy();
  let sel = list[0]?.id || null;
  const row = v => `<label class="snap ${v.id === sel ? 'on' : ''}"><input type="radio" name="snap" value="${v.id}" ${v.id === sel ? 'checked' : ''} ${mgr ? '' : 'disabled'}>
    <div><b>${esc(fmtDate(v.at))}</b> · ${esc(t(SNAP_REASON[v.reason] || v.reason))}<small>${esc(t("{0} điểm · {1} ảnh · {2} bản vẽ · dữ liệu đến {3} · {4}", [v.n?.m ?? 0, v.n?.p ?? 0, v.n?.d ?? 0, v.asOf ? fmtDate(v.asOf) : '—', v.byName || v.by || '']))}</small></div></label>`;
  const btns = [{ label: t("Đóng"), value: false }, { label: t("Lưu phiên bản ngay"), value: 'save' }];
  if (mgr && list.length) btns.push({ label: t("Khôi phục…"), value: () => sel && 'restore', cls: 'primary' });
  const act = await modal({ title: t("Phiên bản & khôi phục"), cls: 'snap-dlg',
    html: `<p class="dl-tip">${esc(t("Mỗi ngày có thay đổi, app tự lưu một phiên bản của cả dự án (giữ 90 ngày)."))} ${esc(mgr ? t("Chọn ngày để khôi phục cả dự án về trạng thái cuối ngày đó.") : t("Chỉ người quản lý được khôi phục."))}</p>` +
      (mgr && list.length ? `<label class="fld"><span>${esc(t("Khôi phục về ngày"))}</span><input type="date" id="snapDay" max="${todayISO()}"></label><p class="dl-tip" id="snapPick"></p>` : '') +
      `<div class="snap-list" id="snapList">${list.length ? list.map(row).join('') : `<p class="dl-tip">${esc(t("Chưa có phiên bản nào. Phiên bản đầu tiên được lưu khi có thành viên mở dự án vào ngày hôm sau, hoặc bấm “Lưu phiên bản ngay”."))}</p>`}</div>`,
    buttons: btns,
    onOpen: box => {
      const repaint = () => { $('#snapList', box).querySelectorAll('.snap').forEach(l => l.classList.toggle('on', l.querySelector('input').value === sel)); const r = $('#snapList', box).querySelector(`input[value="${sel}"]`); if (r) { r.checked = true; r.closest('.snap').scrollIntoView({ block: 'nearest' }); } };
      $('#snapList', box).querySelectorAll('input').forEach(i => i.onchange = () => { sel = i.value; repaint(); });
      const day = $('#snapDay', box);
      if (day) day.onchange = () => {
        if (!day.value) return;
        const end = dayStart(new Date(day.value + 'T00:00')) + DAY;
        const c = list.filter(v => (v.asOf || v.at) < end).sort((a, b) => (b.asOf || 0) - (a.asOf || 0) || b.at - a.at)[0];
        $('#snapPick', box).innerHTML = c ? t("Trạng thái cuối ngày {0} = phiên bản lúc <b>{1}</b> (đã chọn bên dưới).", [fmtISO(day.value), fmtDate(c.at)]) : t("Không có phiên bản nào chứa dữ liệu đến hết ngày {0}.", [fmtISO(day.value)]);
        if (c) { sel = c.id; repaint(); }
      };
    } });
  if (act === 'save') {
    busy(t("Đang lưu phiên bản…"));
    try { await Cloud.settle(pid); await Cloud.makeSnapshot(pid); unbusy(); toast(t("Đã lưu phiên bản")); } catch (e) { unbusy(); modal({ title: t("Lỗi"), html: esc(e.message || e) }); return; }
    versionsDialog(); return;
  }
  if (act !== 'restore') return;
  const v = list.find(x => x.id === sel); if (!v) return;
  if (!await confirmBox(t("Khôi phục dự án?"), t("Đưa <b>toàn bộ dự án</b> về phiên bản lúc <b>{0}</b> (dữ liệu đến {1}) cho tất cả thành viên:<br>• Điểm, ảnh, bản vẽ thêm sau thời điểm đó sẽ bị gỡ.<br>• Điểm bị xóa sau thời điểm đó sẽ hiện lại, nội dung sửa sẽ trở về như cũ.<br><br>App lưu bản hiện tại thành một phiên bản trước khi khôi phục, nên vẫn khôi phục ngược lại được.", [fmtDate(v.at), v.asOf ? fmtDate(v.asOf) : '—']), t("Khôi phục"), true)) return;
  busy(t("Đang khôi phục…"));
  try {
    const r = await Cloud.restoreSnapshot(pid, v.id, txt => { $('#busyText').textContent = txt; });
    unbusy(); toast(t("Đã khôi phục – {0} mục thay đổi", [r.changed]), 4000);
  } catch (e) { unbusy(); console.error(e); modal({ title: t("Khôi phục lỗi"), html: esc(e.message || e) }); }
}

/* ======================= WIRING ======================= */
$('#btnNewProject').onclick = () => openProjPanel(null);
$('#btnBack').onclick = () => closeLayer('viewer');
$('#btnAdd').onclick = () => { if (S.moveId) { const m = S.markers.find(x => x.id === S.moveId); setMoveMode(null); if (m) openSheet(m); return; } if (S.cur) closeLayer('sheet'); setAddMode(!S.addMode); };
$('#btnFit').onclick = () => animateView(fitTarget());
$('#btnThumbs').onclick = () => {
  S.showThumbs = !S.showThumbs; try { localStorage.setItem('pm.thumbs', S.showThumbs ? '1' : '0'); } catch {}
  $('#btnThumbs').classList.toggle('on', S.showThumbs); renderMarks();
  toast(S.showThumbs ? t("Hiện ảnh thu nhỏ trên bản vẽ") : t("Ẩn ảnh thu nhỏ"));
};
$('#btnList').onclick = () => { if (S.cur) flushSheet(); openList(); };
$('#pgPrev').onclick = () => gotoPage(S.pageNum - 1);
$('#pgNext').onclick = () => gotoPage(S.pageNum + 1);
$('#pgLabel').onclick = async () => {
  if (S.doc.numPages < 2) return;
  const n = parseInt(await promptBox(t("Đến trang (1–{0})", [S.doc.numPages]), String(S.pageNum)), 10); if (n) gotoPage(n);
};
$('#vTitleBox').onclick = () => renameDrawing(S.drawing);
$('#btnColorBy').onclick = toggleColorBy;
$('#btnViewMenu').onclick = () => menu([
  { label: t("Lập báo cáo PDF"), icon: 'i-export', action: () => openReport([S.drawing.id]) },
  { label: t("Xuất bản vẽ đã đánh dấu"), icon: 'i-doc', action: exportDrawingDialog },
  { label: t("Bộ lọc"), icon: 'i-filter', action: openFilter },
  { label: t("Công tác thi công ({0})", [worksOf(S.project).length]), icon: 'k-tick', action: worksDialog },
  ...(teamsOf(S.project).length || Cloud.canEditWorks(S.project.id) ? [{ label: t("Đội thi công ({0})", [teamsOf(S.project).length]), icon: 'i-palette', action: teamsDialog }] : []),
  { label: t("Xuất danh sách Excel (.xlsx)"), icon: 'i-list', action: exportXlsx },
  { label: t("Tải ảnh hiện trường"), icon: 'i-dl', action: () => photosDialog(true) },
  { label: t("Cỡ ký hiệu: {0}", [mkSizeName(S.mkSize)]), icon: 'i-pin', action: mkSizeDialog },
  '-',
  ...(!Cloud.isCloud(S.project.id) || Cloud.isManager(S.project.id) ? [{ label: t("Đánh số lại các điểm"), icon: 'i-pin', action: renumber }] : []),
  ...(Cloud.canManageDwg(S.project.id) ? [{ label: t("Đổi tên bản vẽ"), icon: 'i-edit', action: () => renameDrawing(S.drawing) }] : []),
  { label: t("Hướng dẫn sử dụng"), icon: 'i-search', action: showHelp },
]);
const mkSizeName = k => ({ s: t("Nhỏ"), m: t("Vừa"), l: t("Lớn") })[k];
function mkSizeDialog() {
  menu(MK_SIZES_KEYS.map(k => ({ label: mkSizeName(k) + (S.mkSize === k ? ' ✓' : ''), icon: 'i-pin', action: () => {
    S.mkSize = k; try { localStorage.setItem('pm.mksize', k); } catch {}
    applyView(); renderMarks();
  } })));
}
function langDialog() {
  modal({ title: 'Ngôn ngữ · Language · 语言', cls: 'lang-dlg',
    html: `<div class="lang-list">${Object.entries(LANGS).map(([k, l]) => `<button class="lang-opt ${getLang() === k ? 'on' : ''}" data-l="${k}"><b>${l}</b>${getLang() === k ? '<svg><use href="#i-check"/></svg>' : ''}</button>`).join('')}</div>
      <p class="lang-note">${esc(t("Chọn ngôn ngữ hiển thị của app. App sẽ tải lại để áp dụng."))}<br>${esc(t("Nội dung anh/chị tự nhập (tiêu đề, ghi chú…) giữ nguyên như đã gõ."))}</p>`,
    buttons: [{ label: t("Đóng"), value: false }],
    onOpen: (box, finish) => box.querySelectorAll('.lang-opt').forEach(b => b.onclick = () => { finish(false); if (b.dataset.l !== getLang()) saveLang(b.dataset.l); }) });
}
$('#btnLang').onclick = langDialog;
// Chinese UI: fetch the Chinese report fonts in the background so reports also work offline later
if (getLang() === 'zh') setTimeout(() => ['NotoSansSC-Regular.ttf', 'NotoSansSC-Bold.ttf'].forEach(f => fetch(f).catch(() => {})), 8000);
$('#langCode').textContent = { vi: 'VI', en: 'EN', zh: '中文' }[getLang()];
$('#btnHomeMenu').onclick = () => menu([
  ...(Cloud.enabled ? [Cloud.user ? { label: t("Đăng xuất ({0})", [Cloud.user.email]), icon: 'i-users', action: doSignOut } : { label: t("Đăng nhập Google (làm việc nhóm)"), icon: 'i-users', action: doSignIn }] : []),
  { label: t("Ngôn ngữ") + ' · Language · 语言', icon: 'i-globe', action: langDialog },
  { label: t("Tên người tick (dự án cá nhân)"), icon: 'i-edit', action: setMyName },
  { label: t("Khôi phục từ file sao lưu (.pmk)"), icon: 'i-export', action: () => $('#inBackup').click() },
  { label: t("Cài app lên màn hình chính"), icon: 'i-plus', action: showInstallHelp },
  { label: t("Hướng dẫn sử dụng"), icon: 'i-search', action: showHelp },
]);
function showHelp() {
  modal({ title: t("Hướng dẫn nhanh"), html: t("<ol>\n    <li>Tạo <b>dự án</b> và khai báo: mã dự án, chủ đầu tư, đơn vị lập, logo, các bên ký. Mỗi dự án dùng thông tin riêng.</li>\n    <li><b>Thêm bản vẽ PDF</b> vào dự án (chọn được nhiều file một lúc).</li>\n    <li>Trong bản vẽ bấm <b>Đánh dấu</b> → chọn <b>loại</b> (vướng mắc, phát sinh, thay đổi…) và <b>kiểu</b>: điểm, vùng, vùng mây hoặc mũi tên → chạm/kéo trên bản vẽ.</li>\n    <li>Mỗi loại có <b>ký hiệu riêng</b>, màu thể hiện <b>trạng thái</b>. Vướng mắc và Phát sinh có quy trình trạng thái riêng.</li>\n    <li>Nhập tiêu đề, ghi chú, phụ trách, hạn xử lý; chụp hoặc chọn ảnh hiện trường.</li>\n    <li><b>Bộ lọc</b> theo loại, trạng thái, phụ trách, quá hạn – áp dụng cho bản vẽ và danh sách.</li>\n    <li><b>Lập báo cáo PDF</b>: chọn loại, bản vẽ, trạng thái → bìa, bảng tổng hợp, ký xác nhận, phụ lục bản vẽ và ảnh. Số báo cáo tự tăng.</li>\n    <li><b>Sao lưu .pmk</b> để chuyển dự án sang máy khác hoặc gửi đồng nghiệp.</li></ol>") +
    t("<p><b>Bản vẽ:</b> ở màn hình dự án bấm <b>Chọn</b> để chọn nhiều bản vẽ → <b>Báo cáo</b>, <b>Nhân bản</b> hoặc <b>Sao chép</b> sang dự án khác (chỉ bản vẽ hoặc kèm điểm, ảnh). Bấm vào một ô <b>Thống kê</b> để xem danh sách điểm của loại đó trong toàn dự án; <b>Bộ lọc</b> lọc được theo bản vẽ.</p><p><b>Dấu tick ✓:</b> kiểu đánh dấu mới để tick vào ô bảng theo dõi trên bản vẽ – kéo lần đầu cho vừa ô, các lần sau chỉ cần chạm.</p>") +
    t("<p><b>Hạng mục thi công (Hiện trạng):</b> Quản lý dự án khai báo các <b>công tác</b> và trình tự bước ở menu ⋮ → <b>Công tác thi công</b>. Điểm Hiện trạng chọn một công tác rồi tick từng bước (ghi ngày, người tick); trạng thái tự tính. Nút <b>✓</b> ở thanh dưới bản vẽ bật <b>Tick nhanh</b>: chạm ký hiệu là xong bước kế tiếp.</p>") +
    t("<p><b>Bước “Nếu có”:</b> bước không phải lúc nào cũng làm (VD: Sửa khung) thì Quản lý tick ô <b>Nếu có</b> trong <b>Công tác thi công</b>. Trong thẻ điểm, có làm thì bấm <b>Có làm</b> (nút <b>▸</b> để chọn đội khác), không làm thì bỏ qua; bước này không tính vào tiến độ.</p>") +
    (Cloud.enabled ? t("<p><b>Làm việc nhóm:</b> đăng nhập Google → mở dự án → menu ⋮ → <b>Làm việc nhóm</b> → mời thành viên bằng email. Mọi người cùng đánh dấu trên một dự án; mỗi ngày app tự lưu một phiên bản để người quản lý khôi phục khi cần. Bộ lọc có thêm mục <b>Người tạo</b>.</p>") : '') });
}
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; renderInstallBox(); });
function isStandalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
function renderInstallBox() {
  const box = $('#installBox');
  if (isStandalone()) { box.hidden = true; return; }
  if (deferredInstall) {
    box.innerHTML = t("<p>Cài app lên điện thoại để mở nhanh và dùng khi không có mạng.</p><button class=\"btn primary\">Cài đặt</button>");
    box.querySelector('button').onclick = async () => { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; box.hidden = true; };
    box.hidden = false;
  } else if (isIOS()) { box.innerHTML = t("<p>Cài app: bấm nút <b>Chia sẻ</b> của Safari → <b>Thêm vào MH chính</b>.</p>"); box.hidden = false; }
}
function showInstallHelp() {
  if (deferredInstall) { deferredInstall.prompt(); return; }
  modal({ title: t("Cài app lên điện thoại"), html: isStandalone() ? t("<p>App đã được cài và đang chạy ở chế độ ứng dụng.</p>") : t("\n    <p><b>Android (Chrome):</b> menu ⋮ của Chrome → <b>Thêm vào màn hình chính</b> / <b>Cài đặt ứng dụng</b>.</p>\n    <p><b>iPhone (Safari):</b> nút <b>Chia sẻ</b> → <b>Thêm vào MH chính</b> → <b>Thêm</b>.</p>") });
}
let lastW = window.innerWidth;
window.addEventListener('resize', () => {
  if (!S.page || Math.abs(window.innerWidth - lastW) < 2) return;
  lastW = window.innerWidth; clearTimeout(window._rz); window._rz = setTimeout(() => gotoPage(S.pageNum), 200);
});
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSheet(); });
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) toast(t("Đã có bản cập nhật – đóng và mở lại app để dùng bản mới"), 5000); });
    });
  }).catch(e => console.warn('SW', e));
}
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async p => {
    if (!p.files?.length) return;
    const files = await Promise.all(p.files.map(f => f.getFile()));
    if (S.project) addDrawings(files); else toast(t("Hãy mở một dự án rồi thêm bản vẽ"));
  });
}
history.replaceState({ layer: 'home', n: 0 }, '');
renderHome();
Cloud.init({ raw: RAW, hooks: { onRemote, onChanges: ntQueue, onProjects, onGone, onStatus: renderSync, toast, patch: patchMem, clean: cleanRec, onConflict: ntConflict, askSwitch } }).then(on => { if (on) { renderAcct(); renderHome(); } ntBadge(); });
renderInstallBox();
setTimeout(() => (window.requestIdleCallback || (f => f()))(() => loadPdfLib().catch(() => {})), 4000);
