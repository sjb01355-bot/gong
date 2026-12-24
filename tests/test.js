// node --test tests/test.js   (지어낸 자료만 사용)
const test = require('node:test'), assert = require('node:assert'), fake = require('./fake');
const sent = (o) => Object.assign({ team: '운', pages: '5', title: '제출', date: '2027-01-04', person: '홍길동', party: '시청', method: '이메일', visibility: '공개' }, o);
const login = (e, id = 'admin', pw = 'password1') => e.api('', 'login', { id, pw });
const up = (day = '2027-01-04') => { const e = fake(day), t = login(e).data; e.ok = (a, x) => { const r = e.api(t, a, x); assert.ok(r.ok, r.error); return r.data; }; e.no = (a, x) => { const r = e.api(t, a, x); assert.ok(!r.ok); return r.error; }; return e; };

test('5개 대장 모두 2027년 1호부터', () => {
  const e = up('2026-12-24'), n = {};
  assert.deepEqual(e.ok('config').years, [2027]);
  n.sent = e.ok('add', { ledger: 'sent', rec: sent() })[0].number;
  n.internal = e.ok('add', { ledger: 'internal', rec: sent({ team: '획' }) })[0].number;
  n.received = e.ok('add', { ledger: 'received', rec: sent() })[0].number;
  n.seal = e.ok('add', { ledger: 'seal', rec: sent({ reason: '계약' }) })[0].number;
  n.award = e.ok('add', { ledger: 'award', rec: { kind: '임용장', reason: '신규', person: '홍길동', date: '2027-01-02' } })[0].number;
  assert.deepEqual(n, { sent: '양주장복(운)2027-1호', internal: '양주장복(획) 2027-1호', received: '양주장복(운) 2027-1호', seal: '2027-1', award: '제27-1호' });
  const d = e.ok('load', { year: 2027 });
  assert.equal(d.seal[0].number, '2027-1');  // 날짜로 바뀌지 않음
  assert.equal(d.sent[0].pages, '1-5'); assert.equal(d.award[0].seq, 1);
  assert.match(e.no('add', { ledger: 'sent', rec: sent({ date: '2026-12-31' }) }), /2027년부터/);
});
test('해가 바뀌면 다시 1호', () => {
  const e = up('2027-12-30');
  e.ok('add', { ledger: 'sent', rec: sent() }); e.ok('add', { ledger: 'sent', rec: sent() });
  assert.equal(e.ok('add', { ledger: 'sent', rec: sent({ date: '2028-01-02' }) })[0].number, '양주장복(운)2028-1호');
  assert.deepEqual(e.ok('config').years, [2028, 2027]);
  assert.match(e.no('add', { ledger: 'sent', rec: sent({ date: '2029-09-16' }) }), /연도/);
  assert.match(e.no('add', { ledger: 'sent', rec: sent({ date: '2027-02-30' }) }), /일자/);
});
test('직인 동시 등록, 수정, 취소, 이력', () => {
  const e = up(), [a, b] = e.ok('add', { ledger: 'sent', rec: sent({ title: '=1+1' }), seal: true });
  assert.equal(b.number, '2027-1');
  let r = e.ok('load', { year: 2027 }).sent[0];
  assert.equal(r.title, '=1+1'); assert.equal(r.link, '2027-1');
  const x = e.ok('edit', { ledger: 'sent', year: 2027, seq: 1, uat: '', rec: sent({ team: '자', title: '고침', pages: '7' }) });
  assert.equal(x.number, '양주장복(자)2027-1호'); assert.equal(x.pages, '1-7');
  assert.match(e.no('edit', { ledger: 'sent', year: 2027, seq: 1, uat: '', rec: sent() }), /다른 사람/);
  e.ok('toggle', { ledger: 'sent', year: 2027, seq: 1 });
  assert.equal(e.ok('add', { ledger: 'sent', rec: sent() })[0].seq, 2);
  assert.deepEqual(e.ok('history', { ledger: 'sent', year: 2027, seq: 1 }).map((h) => h.action), ['취소', '수정', '등록']);
  assert.equal(a.seq, 1);
});
test('1000줄을 넘어도 번호가 이어짐', () => {
  const e = up(), me = { name: 'x' };
  for (let i = 0; i < 1010; i++) e.ok('add', { ledger: 'seal', rec: sent({ reason: 'x' }) });
  const s = e.ok('load', { year: 2027 }).seal; assert.equal(s.length, 1010); assert.equal(s[1009].seq, 1010);
});
test('권한', () => {
  const e = up();
  assert.ok(e.api('', 'load', { year: 2027 }).login); assert.ok(e.api('a'.repeat(64), 'users').login);
  assert.throws(() => e.g.saveAdmin('x', { id: 'bad', name: 'b', pw: 'password9' })); assert.throws(() => e.g.saveAdmin(null, {})); assert.throws(() => e.g.openSetup());
  const open = Object.keys(e.g).filter((k) => typeof e.g[k] === 'function' && !k.endsWith('_')).sort();
  assert.deepEqual(open, ['api', 'doGet', 'onOpen', 'openSetup', 'saveAdmin']);
  e.ok('userAdd', { id: 'staff', name: '직원', pw: 'password2' });
  const t = login(e, 'staff', 'password2').data;
  assert.ok(e.api(t, 'load', { year: 2027 }).ok); assert.match(e.api(t, 'users').error, /관리자/); assert.match(e.api(t, 'userAdd', {}).error, /관리자/);
  e.ok('userReset', { id: 'staff', pw: 'password3' }); assert.ok(e.api(t, 'load', { year: 2027 }).login);
  const t2 = login(e, 'staff', 'password3').data; e.ok('userToggle', { id: 'staff' }); assert.ok(e.api(t2, 'load', { year: 2027 }).login);
  assert.ok(!e.api('', 'constructor').ok);
  for (let i = 0; i < 5; i++) login(e, 'admin', 'wrong'); assert.match(login(e).error, /5분/);
  assert.ok(!JSON.stringify(e.sheets.map((s) => s.cells)).includes('password'));
});
