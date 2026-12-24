"""실제 대장 대신 지어낸 자료로만 시험합니다."""
import io
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from pathlib import Path

import pytest
from openpyxl import Workbook, load_workbook

sys.path.insert(0, str(Path(__file__).parent.parent))
import db  # noqa: E402
import excel  # noqa: E402
from app import create_app  # noqa: E402

Y = date.today().year


def book(head, *rows):
    wb = Workbook()
    ws = wb.active
    ws.append(["대장"])
    ws.append(head)
    for r in rows:
        ws.append(r)
    out = io.BytesIO()
    wb.save(out)
    out.seek(0)
    return out


INTERNAL = ["연번", "접수번호", "페이지", "제         목", "일자 ", "담당자", "    ", "비고"]


def sample(title="계획"):
    return book(INTERNAL,
                [1, "양주장복(운) 2026-1호", "1-3", title, datetime(2026, 1, 2), "홍길동", " 공개", None],
                [2, "양주장복(운) 2026-1호", "1-4", "중복", "2026-01-03.", "홍길동", "공개", None],
                [3, "양주장복(지) 2026-2호", "2-4", "연도 오타", datetime(2029, 1, 2), "홍길동", "공", None],
                [4, "양주장복() 2026-3호", "3-", None, None, None, None, None])


class Web:
    def __init__(self, app):
        self.c = app.test_client()

    def post(self, url, follow=True, **d):
        self.c.get("/login")
        with self.c.session_transaction() as s:
            d["csrf"] = s["csrf"]
        return self.c.post(url, data=d, follow_redirects=follow)

    def text(self, url):
        return self.c.get(url).get_data(as_text=True)


@pytest.fixture
def app(tmp_path):
    return create_app(tmp_path)


@pytest.fixture
def web(app):
    w = Web(app)
    w.post("/setup", login="admin", name="관리자", pw="password1")
    return w


def sent(**k):
    return dict(dict(team="운", pages="5", title="제출", date=f"{Y}-03-02", person="홍길동", party="시청", method="이메일", visibility="공개"), **k)


def test_dates():
    assert excel.to_date("01월 13일", 2026) == "2026-01-13"
    assert excel.to_date(46024, 2026) == "2026-01-02"
    assert excel.to_date("2026-11-11.", 2026) == "2026-11-11"
    assert excel.to_date("=--E1", 2026) == "=--E1"


def test_read_keeps_duplicates_and_flags():
    [(key, recs, bad)] = excel.read_book(sample())
    assert key == "internal" and len(recs) == 3 and not bad
    assert [r["sub"] for r in recs] == [0, 1, 0]
    assert recs[0]["flags"] == [] and recs[0]["visibility"] == "공개"
    assert recs[1]["flags"] == ["번호 중복"]
    assert len(recs[2]["flags"]) == 3


def test_reimport(app, web):
    up = lambda b: web.post("/import", files=(b, "a.xlsx")).get_data(as_text=True)
    assert "새로 추가 3" in up(sample())
    assert "변동 없음 3" in up(sample())
    assert "갱신 1" in up(sample("바뀐 계획"))
    web.post("/record/1/edit", team="획", pages="1-3", title="서버에서 수정", date="2026-01-02", person="홍길동", visibility="공개")
    assert "덮어쓰지 않았습니다" in up(sample())
    page = web.text("/record/1")
    assert "서버에서 수정" in page and "양주장복(획) 2026-1호" in page and "→" in page


def test_number_and_seal(web):
    r = web.post("/new/sent", **sent(seal="1")).get_data(as_text=True)
    assert f"양주장복(운){Y}-1호" in r and f"직인대장 {Y}-1" in r and "1-5" in r
    web.post("/new/sent", **sent(date=f"{Y + 1}-01-02"))
    assert f"양주장복(운){Y + 1}-1호" in web.text("/records?ledger=sent")
    assert "연도" in web.post("/new/sent", **sent(date=f"{Y + 3}-01-02")).get_data(as_text=True)


def test_void_keeps_number(web):
    web.post("/new/sent", **sent())
    web.post("/record/1/void")
    assert f"{Y}-2호" in web.post("/new/sent", **sent()).get_data(as_text=True)


def test_concurrent_numbers(app):
    def add(_):
        c = db.connect(app.config["DB"])
        with db.tx(c):
            db.insert(c, "seal", dict(year=Y, title="x"), "a")
        c.close()
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(add, range(60)))
    c = db.connect(app.config["DB"])
    assert [r[0] for r in c.execute("SELECT seq FROM records ORDER BY seq")] == list(range(1, 61))


def test_export_round_trip(web):
    web.post("/import", files=(sample(), "a.xlsx"))
    web.post("/record/1/edit", team="운", pages="1-3", title="=1+1", date="2026-01-02", person="홍길동", visibility="공개")
    data = web.c.get("/export/internal/2026").data
    ws = load_workbook(io.BytesIO(data)).active
    assert ws["D3"].value == "=1+1" and ws["D3"].data_type != "n"
    [(key, recs, _)] = excel.read_book(io.BytesIO(data))
    assert key == "internal" and len(recs) == 3


def test_search_and_access(app, web):
    web.post("/new/sent", **sent(title="드론 대회 100% 안내"))
    assert "드론 대회" in web.text("/records?q=100%25+시청")
    assert "드론 대회" not in web.text("/records?q=없는말")
    assert app.test_client().get("/records").status_code == 302
    assert web.c.post("/new/sent", data=sent()).status_code == 400
    web.post("/users", act="add", login="staff", name="직원", pw="password2")
    s = Web(app)
    s.post("/login", login="staff", pw="password2")
    assert s.c.get("/import").status_code == 403 and s.c.get("/records").status_code == 200


def test_setup_only_from_server_pc(app):
    assert app.test_client().get("/setup", environ_base={"REMOTE_ADDR": "192.168.0.9"}).status_code == 403


def test_backup(app, tmp_path):
    p = db.backup(app.config["DB"], tmp_path / "b")
    assert p.exists() and re.search(r"\d{8}", p.name)
