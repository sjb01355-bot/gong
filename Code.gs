/**
 * 문서대장 웹앱 (구글 시트 + Apps Script)
 * @OnlyCurrentDoc  이 시트 하나에만 접근합니다.
 *
 * 이름이 _ 로 끝나는 함수는 웹 화면에서 직접 부를 수 없습니다.
 * 화면에서 부르는 함수는 api, saveAdmin 두 개이며 둘 다 권한을 확인합니다.
 */
const START_YEAR = 2027;
const ORG = '양주장복';
const TZ = 'Asia/Seoul';
const TEAMS = { 운: '운영지원팀', 획: '기획지원팀', 상: '상담사례지원팀', 자: '자립생활지원팀', 사: '사회참여지원팀', 능: '기능향상지원팀', 주: '주간보호팀' };
const METHODS = ['이메일', '팩스', '우편', '등기', '홈페이지', '인편', '카톡', '밴드'];
const VISIBILITY = ['공개', '비공개'];

// cols: [필드, 시트 제목], req: 꼭 입력할 필드. 열 순서는 기존 엑셀 대장과 같습니다.
const LEDGERS = {
  internal: { name: '내부결재', team: true, main: 'title', no: (y, n, t) => `${ORG}(${t}) ${y}-${n}호`,
    cols: [['serial', '연번'], ['number', '접수번호'], ['pages', '페이지'], ['title', '제목'], ['date', '일자'], ['person', '담당자'], ['visibility', '공개여부'], ['note', '비고']],
    req: ['title', 'date', 'person', 'visibility'] },
  received: { name: '공문접수', team: true, main: 'title', no: (y, n, t) => `${ORG}(${t}) ${y}-${n}호`,
    cols: [['number', '접수번호'], ['pages', '페이지'], ['title', '제목'], ['date', '일자'], ['party', '발신처'], ['method', '수신방법'], ['note', '비고']],
    req: ['title', 'date', 'party', 'method'] },
  sent: { name: '공문발송', team: true, main: 'title', no: (y, n, t) => `${ORG}(${t})${y}-${n}호`,
    cols: [['serial', '연번'], ['number', '문서번호'], ['pages', '페이지'], ['title', '제목'], ['date', '발의일자'], ['person', '담당자'], ['party', '수신처'], ['method', '발신방법'], ['visibility', '공개여부'], ['note', '비고']],
    req: ['title', 'date', 'person', 'party', 'method', 'visibility'] },
  seal: { name: '직인', team: false, main: 'title', no: (y, n) => `${y}-${n}`,
    cols: [['date', '발급일'], ['number', '발급번호'], ['person', '신청자'], ['title', '내용'], ['party', '수신처(00외 00건)'], ['reason', '발급사유'], ['confirm', '확인']],
    req: ['title', 'date', 'person', 'party', 'reason'] },
  award: { name: '상장·위촉장', team: false, main: 'kind', no: (y, n) => `제${String(y).slice(2)}-${n}호`,
    cols: [['serial', '연번'], ['date', '발급일'], ['number', '발급번호'], ['person', '신청자'], ['kind', '종류'], ['reason', '발급사유'], ['note', '비고']],
    req: ['kind', 'date', 'person', 'reason'] },
};
const EXTRA = [['status', '상태'], ['link', '함께 등록'], ['by', '등록자'], ['at', '등록일시'], ['uby', '수정자'], ['uat', '수정일시']];
const USERS = '사용자', LOG = '이력';

// ---------- 시작 ----------
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index').setTitle('문서대장')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('문서대장').addItem('관리자 만들기 / 비밀번호 재설정', 'openSetup').addToUi();
}

/** 시트를 열 수 있는 사람만 쓸 수 있습니다. 웹에서 부르면 getUi 에서 멈춥니다. */
function openSetup() {
  const ui = SpreadsheetApp.getUi();
  Object.keys(LEDGERS).forEach((k) => sheet_(k, START_YEAR, true));
  const nonce = token_();
  CacheService.getScriptCache().put('setup', nonce, 900);
  const html = `<style>body{font:14px sans-serif}input{display:block;width:100%;box-sizing:border-box;margin:4px 0 12px;padding:8px}button{padding:8px 16px}</style>
<form id="f"><label>이름<input name="name" required></label><label>아이디<input name="id" required></label>
<label>비밀번호 (8자 이상)<input name="pw" type="password" minlength="8" required></label><button>저장</button> <span id="m"></span></form>
<script>f.onsubmit=function(e){e.preventDefault();m.textContent='저장 중…';google.script.run.withSuccessHandler(function(t){m.textContent=t}).withFailureHandler(function(x){m.textContent=x.message}).saveAdmin('${nonce}',{name:f.elements.name.value,id:f.elements.id.value,pw:f.elements.pw.value})}</script>`;
  ui.showModalDialog(HtmlService.createHtmlOutput(html).setWidth(360).setHeight(290), '관리자 계정');
}

function saveAdmin(nonce, u) {
  const real = CacheService.getScriptCache().get('setup');
  if (!real || real !== nonce) throw new Error('시트 메뉴에서 다시 열어 주세요.');
  locked_(() => putUser_({ id: u.id, name: u.name, pw: u.pw, admin: true }));
  CacheService.getScriptCache().remove('setup');
  return '저장했습니다. 창을 닫아도 됩니다.';
}

// ---------- 화면에서 부르는 입구 ----------
function api(token, action, arg) {
  try {
    if (action === 'login') return { ok: true, data: login_(arg || {}) };
    const me = session_(token);
    if (!me) return { ok: false, login: true, error: '로그인이 필요합니다.' };
    const fn = Object.prototype.hasOwnProperty.call(ACTIONS, action) && ACTIONS[action];
    if (!fn) throw new Error('알 수 없는 요청입니다.');
    if (action.indexOf('user') === 0 && !me.admin) throw new Error('관리자만 할 수 있습니다.');
    return { ok: true, data: fn(arg || {}, me, token) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

const ACTIONS = {
  config: (a, me) => ({
    me: { id: me.id, name: me.name, admin: me.admin }, startYear: START_YEAR, today: today_(), teams: TEAMS, methods: METHODS, visibility: VISIBILITY,
    ledgers: Object.keys(LEDGERS).map((k) => ({ key: k, name: LEDGERS[k].name, team: LEDGERS[k].team, main: LEDGERS[k].main, cols: LEDGERS[k].cols, req: LEDGERS[k].req })),
    years: years_(),
  }),
  load: (a) => { const y = year_(a.year), out = {}; Object.keys(LEDGERS).forEach((k) => { out[k] = rows_(k, y); }); return out; },
  add: (a, me) => locked_(() => {
    const r = clean_(a.ledger, a.rec), y = +r.date.slice(0, 4), first = append_(a.ledger, y, r, me);
    if (a.ledger !== 'sent' || !a.seal) return [first];
    const seal = append_('seal', y, { date: r.date, person: r.person, title: r.title, party: r.party, reason: '공문발송', link: first.number }, me);
    const at = find_('sent', y, first.seq);
    first.link = seal.number;
    write_('sent', at.sh, at.row, first);
    return [first, seal];
  }),
  edit: (a, me) => locked_(() => {
    const y = year_(a.year), at = find_(a.ledger, y, a.seq), old = at.rec, r = clean_(a.ledger, a.rec);
    if ((old.uat || '') !== (a.uat || '')) throw new Error('그 사이 다른 사람이 수정했습니다. 새로고침한 뒤 다시 고쳐 주세요.');
    if (+r.date.slice(0, 4) !== y) throw new Error(`${y}년 대장의 문서이므로 일자도 ${y}년이어야 합니다.`);
    const next = Object.assign({}, old, r, { pages: r.pages ? `${a.seq}-${r.pages}` : '' });
    next.number = LEDGERS[a.ledger].no(y, old.seq, r.team);
    const diff = LEDGERS[a.ledger].cols.filter(([f]) => String(old[f] || '') !== String(next[f] || '')).map(([f, h]) => `${h}: ${old[f] || '빈칸'} → ${next[f] || '빈칸'}`);
    if (!diff.length) return old;
    return change_(a.ledger, y, at, next, me, '수정', diff.join('\n'));
  }),
  toggle: (a, me) => locked_(() => {
    const y = year_(a.year), at = find_(a.ledger, y, a.seq), off = at.rec.status === '취소';
    return change_(a.ledger, y, at, Object.assign({}, at.rec, { status: off ? '' : '취소' }), me, off ? '취소 해제' : '취소', '');
  }),
  history: (a) => {
    const sh = book_().getSheetByName(LOG), key = `${a.ledger}/${year_(a.year)}/${+a.seq}`;
    if (!sh || sh.getLastRow() < 2) return [];
    return sh.getRange(2, 1, sh.getLastRow() - 1, 6).getDisplayValues().filter((r) => r[2] === key).map((r) => ({ at: r[0], by: r[1], action: r[4], detail: r[5] })).reverse();
  },
  password: (a, me) => {
    if (me.hash !== hash_(a.old || '', me.salt)) throw new Error('현재 비밀번호가 맞지 않습니다.');
    locked_(() => putUser_({ id: me.id, name: me.name, admin: me.admin, pw: a.pw }));
    return open_(users_().find((u) => u.id === me.id));
  },
  logout: (a, me, token) => { CacheService.getScriptCache().remove('s:' + token); return true; },
  users: () => users_().map((u) => ({ id: u.id, name: u.name, admin: u.admin, active: u.active })),
  userAdd: (a) => locked_(() => {
    if (users_().some((u) => u.id === String(a.id || '').trim())) throw new Error('이미 있는 아이디입니다.');
    putUser_({ id: a.id, name: a.name, pw: a.pw, admin: !!a.admin }); return true;
  }),
  userReset: (a) => locked_(() => { const u = needUser_(a.id); putUser_({ id: u.id, name: u.name, admin: u.admin, pw: a.pw }); return true; }),
  userToggle: (a, me) => locked_(() => {
    const u = needUser_(a.id);
    if (u.id === me.id) throw new Error('본인 계정은 중지할 수 없습니다.');
    users_.sheet().getRange(u.row, 4).setValue(u.active ? '중지' : '사용'); return true;
  }),
};

// ---------- 대장 ----------
function clean_(ledger, rec) {
  const L = ledger_(ledger), r = {};
  L.cols.forEach(([f]) => { if (f !== 'serial' && f !== 'number') r[f] = String((rec || {})[f] || '').replace(/\s+/g, ' ').trim().slice(0, 500); });
  const miss = L.cols.filter(([f]) => L.req.includes(f) && !r[f]).map((c) => c[1]);
  if (miss.length) throw new Error('입력해 주세요: ' + miss.join(', '));
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(r.date), d = m && new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
  if (!d || d.toISOString().slice(0, 10) !== r.date) throw new Error('일자를 확인해 주세요.');
  const max = Math.max(START_YEAR, +today_().slice(0, 4) + 1);
  if (+m[1] < START_YEAR || +m[1] > max) throw new Error(`일자의 연도(${m[1]}년)를 확인해 주세요. ${START_YEAR}년부터 등록할 수 있습니다.`);
  if (L.team) { r.team = String(rec.team || ''); if (!Object.prototype.hasOwnProperty.call(TEAMS, r.team)) throw new Error('담당팀을 선택해 주세요.'); }
  if (r.pages && !/^\d{1,5}$/.test(r.pages)) throw new Error('페이지 수는 숫자만 입력해 주세요.');
  if ('method' in r && !METHODS.includes(r.method)) throw new Error('발신·수신 방법을 선택해 주세요.');
  if ('visibility' in r && !VISIBILITY.includes(r.visibility)) throw new Error('공개여부를 선택해 주세요.');
  return r;
}

function append_(ledger, y, r, me) {
  const sh = sheet_(ledger, y, true), all = rows_(ledger, y);
  const seq = all.reduce((m, x) => Math.max(m, x.seq), 0) + 1;
  const rec = Object.assign({}, r, { seq, serial: String(seq), number: LEDGERS[ledger].no(y, seq, r.team), pages: r.pages ? `${seq}-${r.pages}` : '', by: me.name, at: now_() });
  const row = sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 200);
  write_(ledger, sh, row, rec);
  log_(ledger, y, rec, me, '등록', '');
  return rec;
}

function change_(ledger, y, at, next, me, action, detail) {
  next.uby = me.name;
  next.uat = now_();
  write_(ledger, at.sh, at.row, next);
  log_(ledger, y, next, me, action, detail);
  return next;
}

function write_(ledger, sh, row, rec) {
  const cols = all_(ledger);
  sh.getRange(row, 1, 1, cols.length).setNumberFormat('@').setValues([cols.map(([f]) => text_(rec[f]))]);
}

/** 시트가 '=…' 을 수식으로 읽지 않게 앞에 빈칸을 둡니다. 읽을 때는 빈칸을 뺍니다. */
function text_(v) { const s = v === undefined || v === null ? '' : String(v); return /^[=+\-@]/.test(s) ? ' ' + s : s; }

function rows_(ledger, y) {
  const sh = sheet_(ledger, y, false);
  if (!sh || sh.getLastRow() < 2) return [];
  const cols = all_(ledger), out = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getDisplayValues().forEach((v, i) => {
    const r = { row: i + 2 };
    cols.forEach(([f], j) => { r[f] = v[j].trim(); });
    const m = /(\d+)\s*호?\s*$/.exec(r.number);
    if (!m) return;
    r.seq = +m[1];
    if (LEDGERS[ledger].team) r.team = (/\((.*?)\)/.exec(r.number) || [])[1] || '';
    out.push(r);
  });
  return out;
}

function find_(ledger, y, seq) {
  const rec = rows_(ledger, y).find((r) => r.seq === +seq);
  if (!rec) throw new Error('문서를 찾을 수 없습니다.');
  return { sh: sheet_(ledger, y, false), row: rec.row, rec };
}

function ledger_(k) { if (!Object.prototype.hasOwnProperty.call(LEDGERS, k)) throw new Error('대장을 찾을 수 없습니다.'); return LEDGERS[k]; }
function all_(k) { return ledger_(k).cols.concat(EXTRA); }
function year_(y) { if (!/^20\d\d$/.test(String(y))) throw new Error('연도를 확인해 주세요.'); return +y; }

/** 시트 탭 '2027 내부결재'. 새해 첫 문서를 등록할 때 자동으로 생깁니다. */
function sheet_(ledger, y, make) {
  const name = `${y} ${ledger_(ledger).name}`, sh = book_().getSheetByName(name);
  return sh || !make ? sh : tab_(name, all_(ledger).map((c) => c[1]));
}

function tab_(name, heads) {
  const ss = book_(), sh = ss.insertSheet(name, ss.getSheets().length);
  sh.getRange(1, 1, sh.getMaxRows(), heads.length).setNumberFormat('@');
  sh.getRange(1, 1, 1, heads.length).setValues([heads]).setFontWeight('bold').setBackground('#e4efeb');
  sh.setFrozenRows(1);
  const at = heads.indexOf('제목') + heads.indexOf('내용') + 2;
  if (at > 0) sh.setColumnWidth(at, 420);
  return sh;
}

function years_() {
  const set = new Set([START_YEAR, Math.max(START_YEAR, +today_().slice(0, 4))]);
  book_().getSheets().forEach((s) => { const m = /^(20\d\d) /.exec(s.getName()); if (m) set.add(+m[1]); });
  return Array.from(set).sort((a, b) => b - a);
}

function log_(ledger, y, rec, me, action, detail) {
  const sh = book_().getSheetByName(LOG) || tab_(LOG, ['일시', '사용자', '문서', '번호', '내용', '상세']);
  const row = sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 500);
  sh.getRange(row, 1, 1, 6).setNumberFormat('@').setValues([[now_(), me.name, `${ledger}/${y}/${rec.seq}`, rec.number, action, detail].map(text_)]);
}

function book_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function now_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }
function today_() { return now_().slice(0, 10); }

/** 한 번에 한 사람만 쓰게 해서 번호가 겹치지 않습니다. */
function locked_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error('다른 사람이 저장하고 있습니다. 잠시 뒤 다시 시도해 주세요.');
  try { const r = fn(); SpreadsheetApp.flush(); return r; } finally { lock.releaseLock(); }
}

// ---------- 사용자 ----------
users_.sheet = function () { return book_().getSheetByName(USERS) || tab_(USERS, ['아이디', '이름', '권한', '상태', '비밀번호(암호화)']); };
function users_() {
  const sh = users_.sheet();
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 5).getDisplayValues().map((v, i) => {
    const p = v[4].trim().split('$');
    return { row: i + 2, id: v[0].trim(), name: v[1].trim(), admin: v[2] === '관리자', active: v[3] === '사용', salt: p[0], hash: p[1] || '' };
  }).filter((u) => u.id);
}
function needUser_(id) { const u = users_().find((x) => x.id === id); if (!u) throw new Error('사용자를 찾을 수 없습니다.'); return u; }

function putUser_(u) {
  const id = String(u.id || '').trim(), name = String(u.name || '').trim(), pw = String(u.pw || '');
  if (!/^[A-Za-z0-9._가-힣]{2,30}$/.test(id)) throw new Error('아이디는 한글, 영문, 숫자로 2~30자여야 합니다.');
  if (!name || name.length > 30) throw new Error('이름을 입력해 주세요.');
  if (pw.length < 8 || pw.length > 100) throw new Error('비밀번호는 8자 이상이어야 합니다.');
  const old = users_().find((x) => x.id === id), sh = users_.sheet(), salt = token_();
  const row = old ? old.row : sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 50);
  sh.getRange(row, 1, 1, 5).setNumberFormat('@').setValues([[id, text_(name), u.admin ? '관리자' : '직원', '사용', `${salt}$${hash_(pw, salt)}`]]);
}

function token_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }

/** 시트에 없는 비밀 값(스크립트 속성)을 섞어 여러 번 해시합니다. */
function hash_(pw, salt) {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('pepper');
  if (!key) { key = token_(); props.setProperty('pepper', key); }
  let h = salt + pw;
  for (let i = 0; i < 300; i++) h = Utilities.base64Encode(Utilities.computeHmacSha256Signature(h + salt, key, Utilities.Charset.UTF_8));
  return h;
}

function login_(a) {
  const cache = CacheService.getScriptCache(), id = String(a.id || '').trim().slice(0, 30), k = 'f:' + Utilities.base64Encode(id, Utilities.Charset.UTF_8);
  const n = +(cache.get(k) || 0);
  if (n >= 5) throw new Error('로그인에 여러 번 실패했습니다. 5분 뒤 다시 시도해 주세요.');
  const u = users_().find((x) => x.id === id && x.active);
  const h = hash_(String(a.pw || '').slice(0, 100), u ? u.salt : 'x');
  if (!u || h !== u.hash) { cache.put(k, String(n + 1), 300); throw new Error('아이디 또는 비밀번호가 맞지 않습니다.'); }
  cache.remove(k);
  return open_(u);
}
function open_(u) { const t = token_(); CacheService.getScriptCache().put('s:' + t, JSON.stringify([u.id, u.hash.slice(0, 16)]), 21600); return t; }
function session_(t) {
  if (!/^[0-9a-f]{64}$/.test(String(t || ''))) return null;
  const s = CacheService.getScriptCache().get('s:' + t);
  if (!s) return null;
  const [id, h] = JSON.parse(s);
  return users_().find((u) => u.id === id && u.active && u.hash.slice(0, 16) === h) || null;
}
