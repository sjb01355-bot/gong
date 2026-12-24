import json
import sqlite3
from datetime import datetime
from pathlib import Path

from ledgers import FIELDS, LEDGERS, make_number

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, login TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pw TEXT NOT NULL,
  admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS records(
  id INTEGER PRIMARY KEY, ledger TEXT NOT NULL, year INTEGER NOT NULL, seq INTEGER NOT NULL,
  sub INTEGER NOT NULL DEFAULT 0, serial INTEGER, number TEXT NOT NULL, team TEXT NOT NULL DEFAULT '',
  pages TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', date TEXT NOT NULL DEFAULT '',
  person TEXT NOT NULL DEFAULT '', party TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '',
  confirm TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  flags TEXT NOT NULL DEFAULT '', reviewed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active', link_id INTEGER, source TEXT NOT NULL DEFAULT 'app',
  edited INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  UNIQUE(ledger, year, seq, sub));
CREATE INDEX IF NOT EXISTS ix_date ON records(date);
CREATE TABLE IF NOT EXISTS history(
  id INTEGER PRIMARY KEY, record_id INTEGER, at TEXT NOT NULL, who TEXT NOT NULL, action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '');
"""


def now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def connect(path):
    con = sqlite3.connect(path, timeout=15, isolation_level=None)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    return con


def init(path):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    con = connect(path)
    con.executescript(SCHEMA)
    con.close()


class tx:
    """쓰기 잠금을 먼저 잡아 두 사람이 동시에 등록해도 번호가 겹치지 않습니다."""

    def __init__(self, con):
        self.con = con

    def __enter__(self):
        self.con.execute("BEGIN IMMEDIATE")
        return self.con

    def __exit__(self, kind, *_):
        self.con.execute("ROLLBACK" if kind else "COMMIT")


def log(con, rid, who, action, detail=None):
    con.execute("INSERT INTO history(record_id,at,who,action,detail) VALUES(?,?,?,?,?)",
                (rid, now(), who, action, json.dumps(detail, ensure_ascii=False) if detail else ""))


def next_seq(con, ledger, year):
    return con.execute("SELECT COALESCE(MAX(seq),0)+1 FROM records WHERE ledger=? AND year=?", (ledger, year)).fetchone()[0]


def insert(con, ledger, r, who, source="app"):
    """r 에 seq 가 없으면 다음 번호를 부여합니다. tx 안에서 부르세요."""
    r = dict(r)
    has_serial = any(c[0] == "serial" for c in LEDGERS[ledger]["columns"])
    if "seq" not in r:
        r["seq"] = next_seq(con, ledger, r["year"])
        r["number"] = make_number(ledger, r["year"], r["seq"], r.get("team"))
        if r.get("pages"):
            r["pages"] = f"{r['seq']}-{r['pages']}"
        if has_serial:
            r["serial"] = con.execute("SELECT COALESCE(MAX(serial),0)+1 FROM records WHERE ledger=? AND year=?",
                                      (ledger, r["year"])).fetchone()[0]
    cols = ["year", "seq", "sub", "serial", "number", "team", "link_id", *FIELDS]
    defaults = {"sub": 0, "serial": None, "link_id": None}
    vals = [r.get(c, defaults.get(c, "")) for c in cols]
    cur = con.execute(
        f"INSERT INTO records(ledger,source,created_at,flags,{','.join(cols)}) VALUES({','.join('?' * (len(cols) + 4))})",
        [ledger, source, now(), " · ".join(r.get("flags", [])), *vals])
    if source == "app":
        log(con, cur.lastrowid, who, "등록")
    return cur.lastrowid


def import_records(con, ledger, recs, who):
    """다시 올려도 안전합니다: 엑셀에서 바뀐 줄만 갱신하고, 서버에서 고친 줄은 건드리지 않습니다."""
    res = dict(added=0, updated=0, same=0, kept=[])
    cols = ["serial", "number", "team", *FIELDS]
    for r in recs:
        old = con.execute("SELECT * FROM records WHERE ledger=? AND year=? AND seq=? AND sub=?",
                          (ledger, r["year"], r["seq"], r["sub"])).fetchone()
        if not old:
            insert(con, ledger, r, who, "excel")
            res["added"] += 1
            continue
        new = [r.get(c, None if c == "serial" else "") for c in cols]
        flags = " · ".join(r["flags"])
        if new == [old[c] for c in cols]:
            res["same"] += 1
        elif old["source"] == "app" or old["edited"]:
            res["kept"].append(r["number"])
        else:
            con.execute(f"UPDATE records SET {','.join(c + '=?' for c in cols)}, flags=?, reviewed=0 WHERE id=?",
                        [*new, flags, old["id"]])
            log(con, old["id"], who, "엑셀로 갱신")
            res["updated"] += 1
    return res


def backup(path, folder, keep=30):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / f"daejang-{datetime.now():%Y%m%d}.db"
    if not dest.exists():
        tmp = dest.with_suffix(".tmp")
        src, out = sqlite3.connect(path), sqlite3.connect(tmp)
        src.backup(out)
        src.close()
        out.close()
        tmp.replace(dest)
    for old in sorted(folder.glob("daejang-*.db"))[:-keep]:
        old.unlink()
    return dest
