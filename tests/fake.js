// 구글 서비스를 흉내 내는 시험용 대역. 시트는 글자 형식('@')이 아닌 칸의 "2027-1" 을 날짜로 바꾸는 습성까지 따라 합니다.
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), path = require('path');
module.exports = function (today) {
  const files = [], triggers = [], sheets = [], cache = {}, props = {};
  const mk = (name) => {
    const cells = {}, fmt = {}; let max = 1000;
    const s = {
      cells, getName: () => name, getMaxRows: () => max, insertRowsAfter: (_, n) => { max += n; }, setFrozenRows() { }, deleteRow(n) { const o = Object.assign({}, cells); Object.keys(cells).forEach((k) => delete cells[k]); Object.keys(o).forEach((k) => { const [r, c] = k.split(',').map(Number); if (r !== n) cells[`${r > n ? r - 1 : r},${c}`] = o[k]; }); max--; }, setColumnWidth() { },
      getLastRow: () => Object.keys(cells).reduce((m, k) => (cells[k] !== '' ? Math.max(m, +k.split(',')[0]) : m), 0),
      getRange(r, c, h = 1, w = 1) {
        if (r + h - 1 > max || h < 1) throw new Error('범위 오류');
        const R = {
          setNumberFormat(f) { for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) fmt[`${r + i},${c + j}`] = f; return R; },
          setValues(v) {
            if (v.length !== h || v[0].length !== w) throw new Error('크기 오류');
            v.forEach((row, i) => row.forEach((x, j) => { const k = `${r + i},${c + j}`; if (/^=/.test(x)) x = '#수식'; else if (fmt[k] !== '@' && /^\d{4}-\d+$/.test(x)) x = '#날짜'; cells[k] = String(x); })); return R;
          },
          setValue(x) { return R.setValues([[x]]); }, setFontWeight: () => R, setBackground: () => R,
          getDisplayValues: () => Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => cells[`${r + i},${c + j}`] || '')),
        };
        return R;
      },
    };
    return s;
  };
  let ui = null, locked = false;
  const g = {
    console, SpreadsheetApp: { getActiveSpreadsheet: () => ({ getId: () => 'main', getSheetByName: (n) => sheets.find((s) => s.getName() === n) || null, getSheets: () => sheets, insertSheet: (n) => { const s = mk(n); sheets.push(s); return s; } }), flush() { }, getUi: () => { if (!ui) throw new Error('no ui'); return ui; } },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = v; }, remove: (k) => { delete cache[k]; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => (locked ? false : (locked = true)), releaseLock: () => { locked = false; } }) },
    Utilities: { Charset: { UTF_8: 1 }, getUuid: () => crypto.randomUUID(), base64Encode: (x) => Buffer.from(x).toString('base64'), computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()], formatDate: () => g.NOW },
    ScriptApp: { getProjectTriggers: () => triggers.slice(), deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1), newTrigger: (n) => { const b = { timeBased: () => b, everyDays: () => b, atHour: () => b, inTimezone: () => b, create: () => triggers.push({ getHandlerFunction: () => n }) }; return b; } },
    DriveApp: (() => {
      const folders = {};
      const mkf = (name) => { const f = { name, gone: false, getName: () => name, setTrashed: (v) => { f.gone = v; } }; files.push(f); return f; };
      return { mkf, folders, createFolder: () => { const id = 'd' + Object.keys(folders).length, d = { gone: false, getId: () => id, isTrashed: () => d.gone, getFiles: () => { const l = files.filter((x) => !x.gone); return { hasNext: () => l.length > 0, next: () => l.shift() }; } }; folders[id] = d; return d; },
        getFolderById: (id) => { if (!folders[id]) throw new Error('없음'); return folders[id]; }, getFileById: (id) => { if (id !== 'main') throw new Error('다른 파일'); return { makeCopy: (n) => mkf(n) }; } };
    })(),
    HtmlService: { createHtmlOutput: () => { const o = { setWidth: () => o, setHeight: () => o }; return o; } }, NOW: today + ' 09:00:00',
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8'), g);
  return { files, triggers, setUi: (u) => { ui = u; }, g, sheets, cache, api: (a, x) => JSON.parse(JSON.stringify(g.api(a, x))) };
};
