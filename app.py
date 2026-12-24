import json
import os
import secrets
import time
from datetime import date, timedelta
from functools import wraps
from pathlib import Path

from flask import (Flask, abort, flash, g, redirect, render_template, request, send_file, session, url_for)
from werkzeug.security import check_password_hash, generate_password_hash

import db
import excel
from ledgers import FIELDS, LEDGERS, METHODS, TEAMS, VISIBILITY, check, fields_of, label, make_number

PER = 50
FAILS = {}


def create_app(data=None):
    data = Path(data or os.environ.get("DAEJANG_DATA") or Path(__file__).parent / "data")
    data.mkdir(parents=True, exist_ok=True)
    key = data / "secret.key"
    if not key.exists():
        key.write_text(secrets.token_hex(32))
    app = Flask(__name__)
    app.config.update(SECRET_KEY=key.read_text().strip(), DB=str(data / "daejang.db"), DATA=data,
                      MAX_CONTENT_LENGTH=60 * 1024 * 1024, SESSION_COOKIE_SAMESITE="Lax", SESSION_COOKIE_HTTPONLY=True,
                      PERMANENT_SESSION_LIFETIME=timedelta(hours=12))
    db.init(app.config["DB"])
    app.jinja_env.globals.update(LEDGERS=LEDGERS, TEAMS=TEAMS, METHODS=METHODS, VISIBILITY=VISIBILITY, label=label)

    def con():
        if "con" not in g:
            g.con = db.connect(app.config["DB"])
        return g.con

    @app.teardown_appcontext
    def close(_):
        c = g.pop("con", None)
        if c:
            c.close()

    def rows(sql, *a):
        return con().execute(sql, a).fetchall()

    def one(sql, *a):
        return con().execute(sql, a).fetchone()

    @app.before_request
    def guard():
        g.user = None
        if request.endpoint == "static":
            return
        if request.method == "POST":
            if not secrets.compare_digest(session.get("csrf", "-"), request.form.get("csrf", "")):
                abort(400, "화면이 오래되었습니다. 새로고침한 뒤 다시 시도해 주세요.")
        session.setdefault("csrf", secrets.token_hex(16))
        if session.get("uid"):
            g.user = one("SELECT * FROM users WHERE id=? AND active=1", session["uid"])
            if g.user and session.get("stamp") != g.user["pw"][-12:]:
                g.user = None  # 비밀번호가 바뀌면 기존 로그인 해제
        if request.endpoint in ("login", "setup"):
            return
        if not g.user:
            return redirect(url_for("login"))

    @app.after_request
    def headers(r):
        r.headers["X-Frame-Options"] = "DENY"
        r.headers["X-Content-Type-Options"] = "nosniff"
        if request.endpoint != "static":
            r.headers["Cache-Control"] = "no-store"
        return r

    @app.context_processor
    def common():
        n = one("SELECT COUNT(*) FROM records WHERE flags<>'' AND reviewed=0 AND status='active'")[0] if g.get("user") else 0
        return dict(user=g.get("user"), csrf=session.get("csrf"), todo=n)

    def admin(f):
        @wraps(f)
        def w(*a, **k):
            if not g.user["admin"]:
                abort(403, "관리자만 할 수 있습니다.")
            return f(*a, **k)
        return w

    def sign_in(u):
        session.clear()
        session.permanent = True
        session.update(uid=u["id"], stamp=u["pw"][-12:], csrf=secrets.token_hex(16))

    # ---------- 로그인 ----------
    @app.route("/setup", methods=["GET", "POST"])
    def setup():
        if one("SELECT 1 FROM users"):
            return redirect(url_for("login"))
        if request.remote_addr not in ("127.0.0.1", "::1"):
            abort(403, "첫 관리자 계정은 서버가 켜진 PC에서만 만들 수 있습니다.")
        if request.method == "POST":
            f = request.form
            err = bad_user(f)
            if err:
                flash(err, "err")
            else:
                with db.tx(con()) as c:
                    if not c.execute("SELECT 1 FROM users").fetchone():
                        c.execute("INSERT INTO users(login,name,pw,admin) VALUES(?,?,?,1)",
                                  (f["login"].strip(), f["name"].strip(), generate_password_hash(f["pw"])))
                sign_in(one("SELECT * FROM users ORDER BY id LIMIT 1"))
                return redirect(url_for("import_"))
        return render_template("login.html", first=True)

    def bad_user(f):
        if not f.get("login", "").strip() or not f.get("name", "").strip():
            return "아이디와 이름을 입력해 주세요."
        if len(f.get("pw", "")) < 8:
            return "비밀번호는 8자 이상이어야 합니다."

    @app.route("/login", methods=["GET", "POST"])
    def login():
        if not one("SELECT 1 FROM users"):
            return redirect(url_for("setup"))
        if request.method == "POST":
            name = request.form.get("login", "").strip()
            k = (request.remote_addr, name)
            recent = [t for t in FAILS.get(k, []) if t > time.time() - 300]
            if len(recent) >= 5:
                flash("로그인에 여러 번 실패했습니다. 5분 뒤 다시 시도해 주세요.", "err")
            else:
                u = one("SELECT * FROM users WHERE login=? AND active=1", name)
                if u and check_password_hash(u["pw"], request.form.get("pw", "")):
                    FAILS.pop(k, None)
                    sign_in(u)
                    return redirect(url_for("home"))
                FAILS[k] = recent + [time.time()]
                flash("아이디 또는 비밀번호가 맞지 않습니다.", "err")
        return render_template("login.html", first=False)

    @app.post("/logout")
    def logout():
        session.clear()
        return redirect(url_for("login"))

    # ---------- 조회 ----------
    # 2029년 같은 오타나 읽을 수 없는 일자가 최근 문서로 올라오지 않게 뒤로 보냅니다
    RECENT = "(date > date('now','localtime','+60 days')), date DESC, id DESC"

    def years():
        return sorted({date.today().year, *(r[0] for r in rows("SELECT DISTINCT year FROM records"))}, reverse=True)

    @app.route("/")
    def home():
        y = request.args.get("year", type=int) or date.today().year
        cards = [dict(key=k, count=one("SELECT COUNT(*) FROM records WHERE ledger=? AND year=? AND status='active'", k, y)[0],
                      next=make_number(k, y, db.next_seq(con(), k, y), "　")) for k in LEDGERS]
        recent = rows(f"SELECT * FROM records WHERE year=? ORDER BY {RECENT} LIMIT 15", y)
        return render_template("home.html", cards=cards, recent=recent, year=y, years=years())

    def query():
        a = request.args
        w, p = ["1=1"], []
        for f in ("ledger", "team", "visibility"):
            if a.get(f):
                w.append(f"{f}=?")
                p.append(a[f])
        if a.get("year", type=int):
            w.append("year=?")
            p.append(a.get("year", type=int))
        if a.get("person", "").strip():
            w.append("person LIKE ?")
            p.append(f"%{a['person'].strip()}%")
        if a.get("from"):
            w.append("date>=?")
            p.append(a["from"])
        if a.get("to"):
            w.append("date<>'' AND date<=?")
            p.append(a["to"])
        if a.get("todo"):
            w.append("flags<>'' AND reviewed=0 AND status='active'")
        for word in a.get("q", "").split():
            esc = word.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            w.append("(" + " OR ".join(f"{c} LIKE ? ESCAPE '\\'" for c in
                                       ("number", "title", "person", "party", "kind", "reason", "note")) + ")")
            p += [f"%{esc}%"] * 7
        return " AND ".join(w), p

    @app.route("/records")
    def records():
        w, p = query()
        total = one(f"SELECT COUNT(*) FROM records WHERE {w}", *p)[0]
        pages = max(1, -(-total // PER))
        page = min(max(1, request.args.get("page", 1, type=int)), pages)
        key = request.args.get("ledger")
        order = "year DESC, seq DESC, sub DESC" if key in LEDGERS else RECENT
        items = rows(f"SELECT * FROM records WHERE {w} ORDER BY {order} LIMIT {PER} OFFSET {(page - 1) * PER}", *p)
        args = {k: v for k, v in request.args.items() if k != "page" and v}
        return render_template("records.html", items=items, total=total, page=page, pages=pages, args=args,
                               key=key if key in LEDGERS else None, years=years())

    # ---------- 등록 · 수정 ----------
    def suggestions():
        def top(col):
            return [r[0] for r in rows(f"SELECT {col} FROM records WHERE {col}<>'' GROUP BY {col} ORDER BY COUNT(*) DESC LIMIT 300")]
        return {c: top(c) for c in ("person", "party", "kind", "reason", "note")}

    def read_form(key):
        use = [f for f in fields_of(key) if f in FIELDS]
        r = {f: " ".join(request.form.get(f, "").split()) for f in use}
        r["team"] = request.form.get("team", "") if LEDGERS[key]["team"] else ""
        errs = [f"{label(key, f)}을(를) 입력해 주세요." for f in LEDGERS[key]["required"] if not r[f]]
        if LEDGERS[key]["team"] and r["team"] not in TEAMS:
            errs.append("담당팀을 선택해 주세요.")
        try:
            d = date.fromisoformat(r["date"]) if r["date"] else None
        except ValueError:
            d = None
            errs.append("일자 형식이 올바르지 않습니다.")
        return r, d, errs

    @app.route("/new/<key>", methods=["GET", "POST"])
    def new(key):
        if key not in LEDGERS:
            abort(404)
        r = dict(date=date.today().isoformat(), person=g.user["name"], visibility="공개", method="이메일")
        if request.method == "POST":
            r, d, errs = read_form(key)
            if d and abs(d.year - date.today().year) > 1:
                errs.append(f"일자의 연도({d.year}년)를 확인해 주세요.")
            if r.get("pages") and not r["pages"].isdigit():
                errs.append("페이지 수는 숫자만 입력해 주세요.")
            if errs:
                for e in errs:
                    flash(e, "err")
            else:
                r["year"] = d.year
                with db.tx(con()) as c:
                    rid = db.insert(c, key, r, g.user["name"])
                    if key == "sent" and request.form.get("seal"):
                        sid = db.insert(c, "seal", dict(year=d.year, date=r["date"], person=r["person"], title=r["title"],
                                                        party=r["party"], reason="공문발송", link_id=rid), g.user["name"])
                        c.execute("UPDATE records SET link_id=? WHERE id=?", (sid, rid))
                got = one("SELECT number,link_id FROM records WHERE id=?", rid)
                msg = f"{LEDGERS[key]['name']} {got['number']} 등록했습니다."
                if got["link_id"]:
                    msg += f" 직인대장 {one('SELECT number FROM records WHERE id=?', got['link_id'])[0]}도 함께 등록했습니다."
                flash(msg, "ok")
                return redirect(url_for("record", rid=rid))
        y = date.today().year
        return render_template("form.html", key=key, r=r, rec=None, sug=suggestions(),
                               next=make_number(key, y, db.next_seq(con(), key, y), "　"))

    def get(rid):
        return one("SELECT * FROM records WHERE id=?", rid) or abort(404)

    @app.route("/record/<int:rid>")
    def record(rid):
        rec = get(rid)
        link = one("SELECT * FROM records WHERE id=?", rec["link_id"]) if rec["link_id"] else None
        hist = [dict(h, detail=json.loads(h["detail"]) if h["detail"] else [])
                for h in rows("SELECT * FROM history WHERE record_id=? ORDER BY id DESC", rid)]
        return render_template("record.html", rec=rec, link=link, hist=hist)

    @app.route("/record/<int:rid>/edit", methods=["GET", "POST"])
    def edit(rid):
        rec = get(rid)
        key, r = rec["ledger"], dict(rec)
        if request.method == "POST":
            new_, _, errs = read_form(key)
            r.update(new_)
            if errs and not request.form.get("reviewed"):
                for e in errs:
                    flash(e, "err")
                flash("원래 비어 있던 항목이라면 '확인 완료'에 체크하고 저장하세요.", "err")
            else:
                if r["team"] != rec["team"]:
                    r["number"] = make_number(key, rec["year"], rec["seq"], r["team"])
                watch = ["number", *new_]
                diff = [[label(key, f), rec[f], r[f]] for f in watch if rec[f] != r[f]]
                with db.tx(con()) as c:
                    c.execute(f"UPDATE records SET {','.join(f + '=?' for f in watch)}, flags=?, reviewed=?, edited=1 WHERE id=?",
                              [*(r[f] for f in watch), " · ".join(check(key, r)), int(bool(request.form.get("reviewed"))), rid])
                    db.log(c, rid, g.user["name"], "수정" if diff else "확인", diff)
                flash("저장했습니다.", "ok")
                return redirect(url_for("record", rid=rid))
        return render_template("form.html", key=key, r=r, rec=rec, sug=suggestions(), next=None)

    @app.post("/record/<int:rid>/void")
    def void(rid):
        rec = get(rid)
        to = "active" if rec["status"] == "void" else "void"
        with db.tx(con()) as c:
            c.execute("UPDATE records SET status=?, edited=1 WHERE id=?", (to, rid))
            db.log(c, rid, g.user["name"], "취소" if to == "void" else "취소 해제")
        flash("취소 처리했습니다. 번호는 결번으로 남습니다." if to == "void" else "취소를 해제했습니다.", "ok")
        return redirect(url_for("record", rid=rid))

    # ---------- 엑셀 ----------
    @app.route("/export/<key>/<int:year>")
    def export(key, year):
        if key not in LEDGERS:
            abort(404)
        items = rows("SELECT * FROM records WHERE ledger=? AND year=? ORDER BY seq, sub", key, year)
        db.log(con(), None, g.user["name"], f"엑셀 내보내기: {LEDGERS[key]['name']} {year}")
        return send_file(excel.write_book(key, year, items), as_attachment=True,
                         download_name=f"{year}_{LEDGERS[key]['book']}.xlsx",
                         mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")

    @app.route("/import", methods=["GET", "POST"], endpoint="import_")
    @admin
    def import_():
        results = []
        if request.method == "POST":
            for f in request.files.getlist("files"):
                if not f.filename:
                    continue
                try:
                    books = excel.read_book(f.stream)
                except Exception:
                    app.logger.exception("엑셀 읽기 실패")
                    results.append(dict(file=f.filename, error="엑셀 파일(.xlsx)로 읽을 수 없습니다."))
                    continue
                if not books:
                    results.append(dict(file=f.filename, error="대장 5종 중 어느 양식과도 열 제목이 맞지 않습니다."))
                for key, recs, bad in books:
                    with db.tx(con()) as c:
                        res = db.import_records(c, key, recs, g.user["name"])
                        db.log(c, None, g.user["name"], f"엑셀 가져오기: {LEDGERS[key]['name']} {len(recs)}건")
                    results.append(dict(file=f.filename, key=key, bad=bad, total=len(recs),
                                        flagged=sum(bool(r["flags"]) for r in recs), **res))
        return render_template("import.html", results=results)

    # ---------- 사용자 ----------
    @app.route("/users", methods=["GET", "POST"])
    @admin
    def users():
        if request.method == "POST":
            f = request.form
            act = f.get("act")
            u = one("SELECT * FROM users WHERE id=?", f.get("id", 0, type=int))
            if act == "add":
                err = bad_user(f)
                if not err and one("SELECT 1 FROM users WHERE login=?", f["login"].strip()):
                    err = "이미 있는 아이디입니다."
                if err:
                    flash(err, "err")
                else:
                    con().execute("INSERT INTO users(login,name,pw,admin) VALUES(?,?,?,?)",
                                  (f["login"].strip(), f["name"].strip(), generate_password_hash(f["pw"]), int(bool(f.get("admin")))))
                    flash("사용자를 추가했습니다.", "ok")
            elif act == "toggle" and u:
                if u["id"] == g.user["id"]:
                    flash("본인 계정은 중지할 수 없습니다.", "err")
                else:
                    con().execute("UPDATE users SET active=1-active WHERE id=?", (u["id"],))
            elif act == "reset" and u:
                if len(f.get("pw", "")) < 8:
                    flash("비밀번호는 8자 이상이어야 합니다.", "err")
                else:
                    con().execute("UPDATE users SET pw=? WHERE id=?", (generate_password_hash(f["pw"]), u["id"]))
                    flash(f"{u['name']} 님의 비밀번호를 바꿨습니다.", "ok")
            return redirect(url_for("users"))
        return render_template("users.html", users=rows("SELECT * FROM users ORDER BY active DESC, name"))

    @app.route("/me", methods=["GET", "POST"])
    def me():
        if request.method == "POST":
            f = request.form
            if not check_password_hash(g.user["pw"], f.get("old", "")):
                flash("현재 비밀번호가 맞지 않습니다.", "err")
            elif len(f.get("pw", "")) < 8:
                flash("새 비밀번호는 8자 이상이어야 합니다.", "err")
            else:
                con().execute("UPDATE users SET pw=? WHERE id=?", (generate_password_hash(f["pw"]), g.user["id"]))
                sign_in(one("SELECT * FROM users WHERE id=?", g.user["id"]))
                flash("비밀번호를 바꿨습니다.", "ok")
                return redirect(url_for("home"))
        return render_template("me.html")

    @app.errorhandler(400)
    @app.errorhandler(403)
    @app.errorhandler(404)
    @app.errorhandler(413)
    def oops(e):
        text = {404: "찾는 화면이 없습니다.", 413: "파일이 너무 큽니다."}.get(e.code, e.description)
        return render_template("error.html", text=text), e.code

    return app
