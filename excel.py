"""기존 엑셀 대장 읽기 / 같은 양식으로 내보내기."""
import io
import re
from datetime import date, datetime, timedelta

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from ledgers import LEDGERS, check, fields_of, parse_number


def _squash(v):
    return re.sub(r"\s+", "", str(v or ""))


def _text(v):
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return re.sub(r"\s+", " ", str(v)).strip()


def to_date(v, year):
    """날짜·엑셀 일련번호·'1월 3일'·'2026-11-11.' 을 ISO 날짜로. 못 읽으면 원문 그대로."""
    if v is None or v == "":
        return ""
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, (int, float)) and 30000 < v < 80000:
        return (date(1899, 12, 30) + timedelta(days=int(v))).isoformat()
    s = _text(v)
    m = re.fullmatch(r"(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*[.일]?", s)
    p = (m[1], m[2], m[3]) if m else None
    if not p:
        m = re.fullmatch(r"(\d{1,2})\s*[월./-]\s*(\d{1,2})\s*[일.]?", s)
        p = (year, m[1], m[2]) if m else None
    try:
        return date(*map(int, p)).isoformat() if p else s
    except ValueError:
        return s


def _detect(ws):
    """(대장 종류, 제목 행 번호). 빈 제목 칸은 허용합니다."""
    for i, row in enumerate(ws.iter_rows(min_row=1, max_row=6, values_only=True), 1):
        cells = [_squash(c) for c in row]
        for key, led in LEDGERS.items():
            want = [_squash(c[1]) for c in led["columns"]]
            got = (cells + [""] * len(want))[:len(want)]
            if sum(map(bool, got)) >= len(want) - 1 and all(g in ("", w) for g, w in zip(got, want)):
                return key, i
    return None


def read_book(stream):
    """[(대장, 레코드 목록, 못 읽은 행 목록)]"""
    wb = load_workbook(stream, data_only=False)
    found = []
    for ws in wb.worksheets:
        hit = _detect(ws)
        if not hit:
            continue
        key, head = hit
        cols, main = fields_of(key), LEDGERS[key]["main"]
        recs, bad, seen = [], [], {}
        for i, row in enumerate(ws.iter_rows(min_row=head + 1, max_col=len(cols), values_only=True), head + 1):
            raw = dict(zip(cols, row))
            if not _text(raw[main]):
                rest = [f for f in cols if f not in ("serial", "number", "pages", main) and _text(raw[f])]
                if rest:
                    bad.append(f"{i}행: 제목 칸이 비어 있음")
                continue  # 번호만 미리 채워 둔 빈 줄
            num = parse_number(raw["number"])
            if not num:
                bad.append(f"{i}행: 번호를 읽을 수 없음 ({_text(raw['number']) or '빈칸'})")
                continue
            year, seq, team = num
            r = {f: _text(raw[f]) for f in cols}
            r["date"] = to_date(raw["date"], year)
            r["serial"] = raw["serial"] if isinstance(raw.get("serial"), int) else None
            sub = seen.get((year, seq), 0)
            seen[(year, seq)] = sub + 1
            r.update(year=year, seq=seq, sub=sub, team=team if LEDGERS[key]["team"] else "")
            r["flags"] = check(key, r)
            recs.append(r)
        found.append((key, recs, bad))
    return found


def write_book(key, year, rows):
    led = LEDGERS[key]
    wb = Workbook()
    ws = wb.active
    ws.title = led["book"]
    n = len(led["columns"])
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=n)
    ws["A1"] = f"{year}년 {led['book']}"
    ws["A1"].font = Font(size=18, bold=True)
    ws["A1"].alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[1].height = 36
    line = Side(style="thin", color="BFBFBF")
    box = Border(left=line, right=line, top=line, bottom=line)
    for j, (_, head, width) in enumerate(led["columns"], 1):
        c = ws.cell(2, j, head)
        c.font, c.border = Font(bold=True), box
        c.fill = PatternFill("solid", fgColor="E7ECEA")
        c.alignment = Alignment(horizontal="center", vertical="center")
        ws.column_dimensions[get_column_letter(j)].width = width
    wide = {"title", "party", "reason", "note"}
    for i, r in enumerate(rows, 3):
        for j, (f, _, _) in enumerate(led["columns"], 1):
            v = r[f]
            if r["status"] == "void" and f == led["main"]:
                v = f"[취소] {v}"
            c = ws.cell(i, j)
            if f == "date" and v:
                try:
                    v = date.fromisoformat(v)
                except ValueError:
                    pass
            c.value = v if v != "" else None
            if isinstance(v, str):
                c.data_type = "s"  # '=' 로 시작하는 글자가 수식이 되지 않게
            if isinstance(v, date):
                c.number_format = "yyyy-mm-dd"
            c.border = box
            c.alignment = Alignment(horizontal="left" if f in wide else "center", vertical="center", wrap_text=f in wide)
    ws.freeze_panes = "A3"
    ws.auto_filter.ref = f"A2:{get_column_letter(n)}{max(2, len(rows) + 2)}"
    ws.print_title_rows = "1:2"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.paperSize = 9
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    out = io.BytesIO()
    wb.save(out)
    out.seek(0)
    return out
