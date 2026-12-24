"""대장 5종의 정의. 열 순서는 기존 엑셀 양식과 같습니다."""
import re
from datetime import date

ORG = "양주장복"
TEAMS = {"운": "운영지원팀", "획": "기획지원팀", "상": "상담사례지원팀", "자": "자립생활지원팀",
         "사": "사회참여지원팀", "능": "기능향상지원팀", "주": "주간보호팀"}
METHODS = ["이메일", "팩스", "우편", "등기", "홈페이지", "인편", "카톡", "밴드"]
VISIBILITY = ["공개", "비공개"]

# columns: (필드, 엑셀 제목, 열 너비)
LEDGERS = {
    "internal": dict(
        name="내부결재", book="내부결재", team=True, number="{org}({team}) {year}-{seq}호", main="title",
        columns=[("serial", "연번", 7), ("number", "접수번호", 24), ("pages", "페이지", 11), ("title", "제목", 70),
                 ("date", "일자", 13), ("person", "담당자", 10), ("visibility", "공개여부", 10), ("note", "비고", 14)],
        required=["title", "date", "person", "visibility"]),
    "received": dict(
        name="공문접수", book="공문접수대장", team=True, number="{org}({team}) {year}-{seq}호", main="title",
        columns=[("number", "접수번호", 24), ("pages", "페이지", 11), ("title", "제목", 70), ("date", "일자", 13),
                 ("party", "발신처", 32), ("method", "수신방법", 11), ("note", "비고", 14)],
        required=["title", "date", "party", "method"]),
    "sent": dict(
        name="공문발송", book="공문발송대장", team=True, number="{org}({team}){year}-{seq}호", main="title",
        columns=[("serial", "연번", 7), ("number", "문서번호", 24), ("pages", "페이지", 11), ("title", "제목", 70),
                 ("date", "발의일자", 13), ("person", "담당자", 10), ("party", "수신처", 32), ("method", "발신방법", 11),
                 ("visibility", "공개여부", 10), ("note", "비고", 14)],
        required=["title", "date", "person", "party", "method", "visibility"]),
    "seal": dict(
        name="직인", book="직인대장", team=False, number="{year}-{seq}", main="title",
        columns=[("date", "발급일", 13), ("number", "발급번호", 12), ("person", "신청자", 10), ("title", "내용", 64),
                 ("party", "수신처(00외 00건)", 34), ("reason", "발급사유", 16), ("confirm", "확인", 10)],
        required=["title", "date", "person", "party", "reason"]),
    "award": dict(
        name="상장·위촉장", book="상장발급대장", team=False, number="제{yy}-{seq}호", main="kind",
        columns=[("serial", "연번", 7), ("date", "발급일", 13), ("number", "발급번호", 13), ("person", "신청자", 10),
                 ("kind", "종류", 12), ("reason", "발급사유", 34), ("note", "비고", 34)],
        required=["kind", "date", "person", "reason"]),
}
FIELDS = ["pages", "title", "date", "person", "party", "method", "visibility", "kind", "reason", "confirm", "note"]


def fields_of(key):
    return [c[0] for c in LEDGERS[key]["columns"]]


def label(key, field):
    if field == "team":
        return "담당팀"
    return next((c[1] for c in LEDGERS[key]["columns"] if c[0] == field), field)


def make_number(key, year, seq, team=""):
    return LEDGERS[key]["number"].format(org=ORG, team=team or "", year=year, yy=f"{year % 100:02d}", seq=seq)


def parse_number(text):
    """번호 문자열 -> (연도, 순번, 팀). 해석할 수 없으면 None."""
    s = str(text or "").strip()
    m = re.search(r"(20\d\d)\s*-\s*(\d+)", s) or re.search(r"제\s*(\d\d)\s*-\s*(\d+)", s)
    if not m:
        return None
    year = int(m[1])
    head = re.sub(r"[()\s]", "", s[:m.start()].replace(ORG, ""))
    return (year if year > 99 else 2000 + year), int(m[2]), head


def check(key, r):
    """사람이 확인해야 할 점을 문장 목록으로 돌려줍니다."""
    out = []
    for f in LEDGERS[key]["required"]:
        if not r.get(f):
            out.append(f"{label(key, f)} 없음")
    if r.get("date"):
        try:
            y = date.fromisoformat(r["date"]).year
            if y != r["year"]:
                out.append(f"일자가 {y}년으로 되어 있음")
        except ValueError:
            out.append(f"일자를 읽을 수 없음: {r['date']}")
    if LEDGERS[key]["team"] and r.get("team") not in TEAMS:
        out.append(f"담당팀 확인: '{r['team']}'" if r.get("team") else "담당팀 없음")
    if r.get("visibility") and r["visibility"] not in VISIBILITY:
        out.append(f"공개여부 확인: '{r['visibility']}'")
    if r.get("method") and r["method"] not in METHODS:
        out.append(f"{label(key, 'method')} 확인: '{r['method']}'")
    if r.get("pages"):
        m = re.fullmatch(r"(\d+)\s*-\s*(\d*)", r["pages"])
        if not m or int(m[1]) != r["seq"]:
            out.append(f"페이지 확인: '{r['pages']}'")
    if r.get("sub"):
        out.append("번호 중복")
    return out
