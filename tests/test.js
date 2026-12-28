// node --test tests/test.js   (지어낸 자료만 사용)
const test = require('node:test'), assert = require('node:assert'), fake = require('./fake');
const sent = (o) => Object.assign({ team: '운', pages: '5', title: '제출', date: '2027-01-04', person: '홍길동', party: '시청', method: '이메일', visibility: '공개' }, o);
const ref = (r, o) => Object.assign({ year: 2027, seq: r.seq, number: r.number, at: r.at, uat: r.uat }, o);
const up = (day = '2027-01-04') => { const e = fake(day), run = (a, x) => e.api(a, Object.assign({ by: '홍길동' }, x)); e.ok = (a, x) => { const r = run(a, x); assert.ok(r.ok, r.error); return r.data; }; e.no = (a, x) => { const r = run(a, x); assert.ok(!r.ok); return r.error; }; return e; };

test('5개 대장 모두 2027년 1호부터', () => {
  const e = up('2026-12-24'), n = {};
  assert.deepEqual(e.ok('config').years, [2027]);
  n.sent = e.ok('add', { ledger: 'sent', rec: sent() })[0].number;
  n.internal = e.ok('add', { ledger: 'internal', rec: sent({ team: '획' }) })[0].number;
  n.received = e.ok('add', { ledger: 'received', rec: sent() })[0].number;
  n.seal = e.ok('add', { ledger: 'seal', rec: sent({ reason: '계약' }) })[0].number;
  n.award = e.ok('add', { ledger: 'award', rec: { kind: '임용장', reason: '신규', person: '홍길동', date: '2027-01-02' } })[0].number;
  assert.deepEqual(n, { sent: '양주장복(운)2027-1호', internal: '양주장복(획) 2027-1호', received: '양주장복(운) 2027-1호', seal: '2027-1', award: '제27-1호' });
  const d = e.ok('load', { year: 2027 }).rows;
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
  let r = e.ok('load', { year: 2027 }).rows.sent[0];
  assert.equal(r.title, '=1+1'); assert.equal(r.link, '2027-1');
  const x = e.ok('edit', { ...ref(r), ledger: 'sent', rec: sent({ team: '자', title: '고침', pages: '7' }) });
  assert.equal(x.number, '양주장복(자)2027-1호'); assert.equal(x.pages, '1-7');
  assert.match(e.no('edit', { ...ref(r), ledger: 'sent', rec: sent() }), /다른 사람/);
  assert.equal(e.ok('load', { year: 2027 }).rows.seal[0].link, '양주장복(자)2027-1호');
  e.ok('toggle', { ...ref(x), ledger: 'sent' });
  assert.equal(e.ok('add', { ledger: 'sent', rec: sent() })[0].seq, 2);
  assert.deepEqual(e.ok('history', { ledger: 'sent', year: 2027, seq: 1 }).map((h) => h.action), ['취소', '수정', '등록']);
  assert.equal(a.seq, 1);
});
test('1000줄을 넘어도 번호가 이어짐', () => {
  const e = up(), me = { name: 'x' };
  for (let i = 0; i < 1010; i++) e.ok('add', { ledger: 'seal', rec: sent({ reason: 'x' }) });
  const s = e.ok('load', { year: 2027 }).rows.seal; assert.equal(s.length, 1010); assert.equal(s[1009].seq, 1010);
});
test('로그인 없이 열리고, 쓸 때는 작성자가 남음', () => {
  const e = up();
  assert.ok(e.api('load', { year: 2027 }).ok);
  assert.match(e.api('add', { ledger: 'sent', rec: sent() }).error, /작성자/);
  e.ok('add', { by: '김아무', ledger: 'sent', rec: sent() });
  assert.equal(e.ok('load', { year: 2027 }).rows.sent[0].by, '김아무');
  assert.equal(e.ok('history', { ledger: 'sent', year: 2027, seq: 1 })[0].by, '김아무');
  assert.ok(!e.api('constructor').ok);
  const open = Object.keys(e.g).filter((k) => typeof e.g[k] === 'function' && !k.endsWith('_')).sort();
  assert.deepEqual(open, ['api', 'backupNow', 'dailyBackup', 'doGet', 'onOpen', 'setupBackup']);
});
test('자료가 바뀔 때만 rev 가 바뀜', () => {
  const e = up(), a = e.ok('rev');
  assert.equal(e.ok('rev'), a); assert.equal(e.ok('load', { year: 2027 }).rev, a);
  e.ok('add', { ledger: 'sent', rec: sent() }); const b = e.ok('rev'); assert.notEqual(b, a);
  e.no('add', { ledger: 'sent', rec: sent({ title: '' }) }); assert.equal(e.ok('rev'), b);
  delete e.cache.rev; assert.notEqual(e.ok('rev'), b);
});
test('삭제, 번호 재사용, 복구', () => {
  const e = up(), add = (o, seal) => e.ok('add', { ledger: 'sent', rec: sent(o), seal }), rows = () => e.ok('load', { year: 2027 }).rows;
  const [a] = add({ title: '첫째' }, true), [b] = add({ title: '둘째' }), [c] = add({ title: '셋째' });
  assert.match(e.api('remove', { ...ref(b), ledger: 'sent' }).error, /작성자/);
  assert.equal(e.ok('remove', { ...ref(b), ledger: 'sent' }).length, 1);             // 중간: 빈 번호
  assert.equal(add({ title: '넷째' })[0].seq, 4);
  assert.deepEqual(rows().sent.map((r) => r.title), ['첫째', '셋째', '넷째']);
  const [, , d] = rows().sent; e.ok('remove', { ...ref(d), ledger: 'sent' });         // 마지막: 다시 씀
  e.g.NOW = '2027-01-04 10:00:00';
  const [n] = add({ title: '새 넷째' }); assert.equal(n.seq, 4);
  assert.match(e.no('edit', { ...ref(d), ledger: 'sent', rec: sent() }), /다른 사람/);  // 옛 화면에서 새 문서를 덮어쓰지 못함
  assert.match(e.no('remove', { ...ref(d), ledger: 'sent' }), /다른 사람/);
  assert.deepEqual(e.ok('history', { ledger: 'sent', year: 2027, seq: 4 }).map((h) => h.action), ['등록']);
  const bin = e.ok('bin'); assert.deepEqual(bin.map((x) => x.title), ['넷째', '둘째']);
  assert.match(e.no('restore', { id: bin[0].id }), /이미 다른 문서/);
  e.ok('restore', { id: bin[1].id }); assert.ok(rows().sent.some((r) => r.title === '둘째' && r.seq === 2));
  assert.match(e.no('restore', { id: bin[1].id }), /찾을 수 없는/); assert.equal(e.ok('bin').length, 1);
  const one = rows().sent.find((r) => r.seq === 1);
  assert.equal(e.ok('remove', { ...ref(one), ledger: 'sent', both: true }).length, 2); assert.equal(rows().seal.length, 0);
  const [p] = add({}, true); e.ok('remove', { ...ref(rows().sent.find((r) => r.seq === p.seq)), ledger: 'sent' });
  assert.equal(rows().seal.length, 1); assert.equal(rows().seal[0].link, ''); assert.equal(a.seq + c.seq, 4);
});
test('백업', () => {
  const e = up('2027-03-15'), live = () => e.files.filter((f) => !f.gone).map((f) => f.name.slice(8));
  assert.throws(() => e.g.setupBackup()); assert.throws(() => e.g.backupNow()); assert.equal(e.files.length, 0);  // 웹에서는 못 부름
  let msg = ''; e.setUi({ alert: (m) => { msg = m; } });
  assert.equal(e.ok('config').backupAt, '');
  e.g.setupBackup(); e.g.setupBackup();
  assert.equal(e.triggers.length, 1); assert.deepEqual(live(), ['2027-03-15']); assert.match(msg, /켰습니다/);
  e.g.dailyBackup(); assert.equal(live().length, 1); assert.equal(e.ok('config').backupAt, '2027-03-15 09:00:00');
  e.g.backupNow(); assert.deepEqual(live(), ['2027-03-15', '2027-03-15 09시00분']);
  const day = (n) => new Date(Date.UTC(2027, 2, 15) + n * 864e5).toISOString().slice(0, 10);
  e.g.DriveApp.mkf('내 다른 파일 2020-01-01');
  for (let i = 1; i <= 100; i++) { e.g.NOW = day(i) + ' 02:10:00'; e.g.dailyBackup(); }           // 6월 23일까지
  const l = live().filter((n) => /^2027/.test(n));
  assert.deepEqual(l.slice(0, 4), ['2027-03-15', '2027-04-01', '2027-05-01', '2027-05-24']); assert.equal(l.length, 3 + 31);
  assert.ok(e.files.find((f) => f.name.startsWith('내 다른')).gone === false);
  e.g.DriveApp.folders.d0.gone = true; e.g.NOW = day(101) + ' 02:10:00'; e.g.dailyBackup(); assert.ok(e.g.DriveApp.folders.d1);
});
