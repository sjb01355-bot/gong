/**
 * 문서대장 웹앱 (구글 시트 + Apps Script)
 * @OnlyCurrentDoc  스프레드시트는 이 시트에만 접근합니다. 드라이브 권한은 백업 사본을 만들고 정리하는 데만 씁니다.
 *
 * 이름이 _ 로 끝나는 함수는 웹 화면에서 직접 부를 수 없습니다.
 * 로그인이 없습니다. 웹 앱 주소를 아는 사람은 누구나 보고, 등록하고, 고칠 수 있습니다.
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
const LOG = '이력', BIN = '삭제함';

// ---------- 시작 ----------
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index').setTitle('문서대장')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ---------- 백업 ----------
const BACKUP = '문서대장 백업', KEEP_DAYS = 30;

function onOpen() {
  SpreadsheetApp.getUi().createMenu('문서대장').addItem('자동 백업 켜기', 'setupBackup').addItem('지금 백업하기', 'backupNow').addToUi();
}

/** 메뉴용 두 함수는 웹에서 부르면 getUi 에서 멈춥니다. */
function setupBackup() {
  const ui = SpreadsheetApp.getUi();
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'dailyBackup').forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(2).inTimezone(TZ).create();
  dailyBackup();
  ui.alert(`자동 백업을 켰습니다. 매일 새벽 2~3시에 내 드라이브의 '${BACKUP}' 폴더에 저장합니다. 오늘 사본은 방금 만들었습니다.`);
}

function backupNow() {
  const ui = SpreadsheetApp.getUi(), name = copy_(now_().slice(0, 16).replace(':', '시') + '분');
  ui.alert(`'${BACKUP}' 폴더에 '${name}' 사본을 만들었습니다.`);
}

/** 매일 한 번. 오늘 사본이 있으면 아무것도 하지 않으므로 여러 번 불려도 괜찮습니다. */
function dailyBackup() {
  const last = PropertiesService.getScriptProperties().getProperty('backupDay');
  if (last === today_()) return;
  copy_(today_());
  PropertiesService.getScriptProperties().setProperty('backupDay', today_());
  prune_();
}

function copy_(stamp) {
  const name = `${BACKUP} ${stamp}`, lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error('다른 사람이 저장하고 있습니다. 잠시 뒤 다시 시도해 주세요.');
  try {
    SpreadsheetApp.flush();
    DriveApp.getFileById(book_().getId()).makeCopy(name, folder_());
    PropertiesService.getScriptProperties().setProperty('backupAt', now_());
  } finally { lock.releaseLock(); }
  return name;
}

function folder_() {
  const props = PropertiesService.getScriptProperties(), id = props.getProperty('backupFolder');
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { /* 폴더가 지워졌으면 새로 만듭니다 */ } }
  const f = DriveApp.createFolder(BACKUP);
  props.setProperty('backupFolder', f.getId());
  return f;
}

/** 30일이 지난 사본은 휴지통으로 보내되, 달마다 가장 이른 사본 하나는 계속 남깁니다. */
function prune_() {
  const it = folder_().getFiles(), list = [], months = {};
  while (it.hasNext()) { const f = it.next(), m = new RegExp(`^${BACKUP} (\\d{4}-\\d\\d-\\d\\d)`).exec(f.getName()); if (m) list.push({ f, day: m[1], name: f.getName() }); }
  const limit = new Date(Date.parse(today_()) - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  list.sort((a, b) => (a.name < b.name ? -1 : 1)).forEach((x) => {
    const month = x.day.slice(0, 7), first = !months[month];
    months[month] = true;
    if (!first && x.day < limit) x.f.setTrashed(true);
  });
}

// ---------- 화면에서 부르는 입구 ----------
function api(action, arg) {
  try {
    const a = arg || {}, fn = Object.prototype.hasOwnProperty.call(ACTIONS, action) && ACTIONS[action];
    if (!fn) throw new Error('알 수 없는 요청입니다.');
    const me = { name: String(a.by || '').replace(/\s+/g, ' ').trim().slice(0, 30) };
    if (['add', 'edit', 'toggle', 'remove', 'restore'].includes(action) && !me.name) throw new Error('작성자 이름을 입력해 주세요.');
    return { ok: true, data: fn(a, me) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

const ACTIONS = {
  config: () => ({
    startYear: START_YEAR, today: today_(), teams: TEAMS, methods: METHODS, visibility: VISIBILITY,
    ledgers: Object.keys(LEDGERS).map((k) => ({ key: k, name: LEDGERS[k].name, team: LEDGERS[k].team, main: LEDGERS[k].main, cols: LEDGERS[k].cols, req: LEDGERS[k].req })),
    years: years_(), backupAt: PropertiesService.getScriptProperties().getProperty('backupAt') || '',
  }),
  // rev 를 먼저 읽습니다. 읽는 사이에 누가 저장하면 다음 확인 때 다시 받게 됩니다.
  load: (a) => { const y = year_(a.year), rev = rev_(), rows = {}; Object.keys(LEDGERS).forEach((k) => { rows[k] = rows_(k, y); }); return { rev, rows, years: years_() }; },
  rev: () => rev_(),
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
    same_(old, a);
    if (+r.date.slice(0, 4) !== y) throw new Error(`${y}년 대장의 문서이므로 일자도 ${y}년이어야 합니다.`);
    const next = Object.assign({}, old, r, { pages: r.pages ? `${a.seq}-${r.pages}` : '' });
    next.number = LEDGERS[a.ledger].no(y, old.seq, r.team);
    const diff = LEDGERS[a.ledger].cols.filter(([f]) => String(old[f] || '') !== String(next[f] || '')).map(([f, h]) => `${h}: ${old[f] || '빈칸'} → ${next[f] || '빈칸'}`);
    if (!diff.length) return old;
    const other = next.number !== old.number && pair_(a.ledger, y, old);
    if (other) write_(other.ledger, other.at.sh, other.at.row, Object.assign({}, other.at.rec, { link: next.number }));
    return change_(a.ledger, y, at, next, me, '수정', diff.join('\n'));
  }),
  toggle: (a, me) => locked_(() => {
    const y = year_(a.year), at = find_(a.ledger, y, a.seq), off = at.rec.status === '취소';
    same_(at.rec, a);
    return change_(a.ledger, y, at, Object.assign({}, at.rec, { status: off ? '' : '취소' }), me, off ? '취소 해제' : '취소', '');
  }),
  /** 대장에서 빼서 '삭제함' 탭으로 옮깁니다. 마지막 번호였다면 다음 문서가 그 번호를 씁니다. */
  remove: (a, me) => locked_(() => {
    const y = year_(a.year), at = find_(a.ledger, y, a.seq), other = pair_(a.ledger, y, at.rec), done = [];
    same_(at.rec, a);
    done.push(bin_(a.ledger, y, at, me));
    if (other && a.both) done.push(bin_(other.ledger, y, other.at, me));
    else if (other) write_(other.ledger, other.at.sh, other.at.row, Object.assign({}, other.at.rec, { link: '' }));
    return done;
  }),
  bin: () => {
    const sh = book_().getSheetByName(BIN);
    if (!sh || sh.getLastRow() < 2) return [];
    return sh.getRange(2, 1, sh.getLastRow() - 1, 7).getDisplayValues().map((r) => ({ at: r[0], by: r[1], ledger: r[2], number: r[3], title: r[4], id: r[5] })).filter((r) => r.id).reverse();
  },
  restore: (a, me) => locked_(() => {
    const sh = book_().getSheetByName(BIN), v = sh && sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 7).getDisplayValues() : [];
    const i = v.findIndex((r) => r[5] === String(a.id || '-'));
    if (i < 0) throw new Error('이미 복구했거나 찾을 수 없는 문서입니다.');
    const { ledger, year, rec } = JSON.parse(v[i][6]), to = sheet_(ledger, year, true);
    if (rows_(ledger, year).some((r) => r.seq === rec.seq)) throw new Error(`${rec.number} 번호를 이미 다른 문서가 쓰고 있어 복구할 수 없습니다. 새로 등록해 주세요.`);
    rec.link = '';
    const row = to.getLastRow() + 1;
    if (row > to.getMaxRows()) to.insertRowsAfter(to.getMaxRows(), 200);
    write_(ledger, to, row, rec);
    sh.deleteRow(i + 2);
    log_(ledger, year, rec, me, '복구', '삭제했던 문서를 되살림');
    return { ledger, year, seq: rec.seq, number: rec.number };
  }),
  history: (a) => {
    const sh = book_().getSheetByName(LOG), key = `${a.ledger}/${year_(a.year)}/${+a.seq}`;
    if (!sh || sh.getLastRow() < 2) return [];
    const all = sh.getRange(2, 1, sh.getLastRow() - 1, 6).getDisplayValues().filter((r) => r[2] === key);
    const cut = all.map((r) => r[4]).lastIndexOf('삭제') + 1;  // 같은 번호를 썼던 지워진 문서의 이력은 뺍니다
    return all.slice(cut).map((r) => ({ at: r[0], by: r[1], action: r[4], detail: r[5] })).reverse();
  },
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

/** 화면에 보이던 그 문서가 맞는지 확인합니다. 그 사이 고쳐졌거나, 지워지고 번호가 다시 쓰였으면 멈춥니다. */
function same_(rec, a) {
  if (rec.at !== (a.at || '') || rec.uat !== (a.uat || '') || rec.number !== (a.number || '')) throw new Error('그 사이 다른 사람이 이 문서를 바꿨습니다. 목록에서 다시 열어 확인해 주세요.');
}

/** 함께 등록한 발송-직인 짝 */
function pair_(ledger, y, rec) {
  const to = { sent: 'seal', seal: 'sent' }[ledger];
  if (!to || !rec.link) return null;
  const hit = rows_(to, y).find((r) => r.number === rec.link && r.link === rec.number);
  return hit ? { ledger: to, at: { sh: sheet_(to, y, false), row: hit.row, rec: hit } } : null;
}

function bin_(ledger, y, at, me) {
  const sh = book_().getSheetByName(BIN) || tab_(BIN, ['삭제일시', '삭제한 사람', '대장', '번호', '제목', '식별값', '원본']);
  const rec = Object.assign({}, at.rec), row = sh.getLastRow() + 1;
  delete rec.row;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 200);
  sh.getRange(row, 1, 1, 7).setNumberFormat('@').setValues([[now_(), me.name, LEDGERS[ledger].name, rec.number, rec.title || [rec.kind, rec.reason].join(' · '), Utilities.getUuid(), JSON.stringify({ ledger, year: y, rec })].map(text_)]);
  at.sh.deleteRow(at.row);
  log_(ledger, y, rec, me, '삭제', '');
  return { ledger, seq: rec.seq, number: rec.number };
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
  const sh = book_().getSheetByName(LOG) || tab_(LOG, ['일시', '작성자', '문서', '번호', '내용', '상세']);
  const row = sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 500);
  sh.getRange(row, 1, 1, 6).setNumberFormat('@').setValues([[now_(), me.name, `${ledger}/${y}/${rec.seq}`, rec.number, action, detail].map(text_)]);
}

function book_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function now_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }
function today_() { return now_().slice(0, 10); }

/** 자료가 바뀔 때마다 달라지는 표시. 화면은 시트를 읽지 않고 이 값만 가볍게 확인합니다. */
function rev_(bump) {
  const cache = CacheService.getScriptCache();
  let v = bump ? null : cache.get('rev');
  if (!v) { v = Utilities.getUuid(); cache.put('rev', v, 21600); }
  return v;
}

/** 한 번에 한 사람만 쓰게 해서 번호가 겹치지 않습니다. */
function locked_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error('다른 사람이 저장하고 있습니다. 잠시 뒤 다시 시도해 주세요.');
  try { const r = fn(); SpreadsheetApp.flush(); rev_(true); return r; } finally { lock.releaseLock(); }
}
