"""Build two self-contained HR dashboard views from an existing risk workbook."""
import argparse
import csv
import json
import math
import os
import re
import secrets
import sys
from collections import Counter, defaultdict
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from fractions import Fraction
from pathlib import Path
from zipfile import BadZipFile

try:
    from openpyxl import load_workbook
    from openpyxl.utils.exceptions import InvalidFileException
except ImportError:
    sys.exit("openpyxl이 있는 Python을 사용하세요. SKILL.md의 실행 안내를 참고하세요.")

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
MIN_GROUP = 5
GRADES = ("상", "중", "하", "보류")
SCALE = {label: index for index, label in enumerate("DCBAS")}
UNLINKED = ("현재 결과 파일에는 무작위 검토번호만 있습니다. 원본 사번과 연결할 대조표가 없어 직원별 "
            "원본 월 합계와 소속은 확인할 수 없습니다. 직원 행에는 결과 엑셀에서 확인 가능한 근거를 표시합니다.")


@contextmanager
def workbook(path):
    try:
        handle = path.open("rb")
    except PermissionError:
        if os.name != "nt":
            raise
        import ctypes
        import msvcrt
        from ctypes import wintypes

        open_file = ctypes.WinDLL("kernel32", use_last_error=True).CreateFileW
        open_file.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                              wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
        open_file.restype = wintypes.HANDLE
        shared = open_file(str(path.resolve()), 0x80000000, 7, None, 3, 0x80, None)
        if shared == ctypes.c_void_p(-1).value:
            raise ctypes.WinError(ctypes.get_last_error())
        handle = os.fdopen(msvcrt.open_osfhandle(shared, os.O_RDONLY | os.O_BINARY), "rb")
    with handle:
        book = load_workbook(handle, read_only=True, data_only=True)
        try:
            yield book
        finally:
            book.close()


def text(value):
    return str(value).strip() if value is not None else ""


def as_date(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(text(value)[:10])
    except ValueError:
        return None


def numeric(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def table(book, sheet, key, required=False):
    if sheet in book.sheetnames:
        rows = book[sheet].values
        for header in rows:
            if key in header:
                return [dict(zip(header, row)) for row in rows if row[header.index(key)] not in (None, "")]
    if required:
        raise ValueError(f"{sheet} 시트에서 필수 열 {key}을(를) 찾지 못했습니다.")
    return []


def clean_grade(value):
    label = text(value).removeprefix("잠정 ").strip()
    return label if label in GRADES[:-1] else "보류"


def team_key(division, team):
    return json.dumps([division, team], ensure_ascii=False, separators=(",", ":"))


def hours_in_report(value):
    return {int(month): float(hours) for month, hours in re.findall(r"(\d{1,2})월\s*([\d.]+)h", text(value))}


def read_results(path):
    with workbook(path) as book:
        rows = table(book, "직원별 결과", "검토번호", required=True)
        if not rows or not {"기준일", "등급"}.issubset(rows[0]):
            raise ValueError("직원별 결과 시트에 기준일 및 등급이 있는 직원 행이 필요합니다.")
        dates = {as_date(row["기준일"]) for row in rows}
        codes = [text(row["검토번호"]) for row in rows]
        if len(dates) != 1 or None in dates or len(set(codes)) != len(codes):
            raise ValueError("결과 엑셀의 기준일 또는 검토번호를 확인하세요.")
        basis = next(iter(dates))
        employees = [{
            "id": code, "grade": clean_grade(row.get("등급")), "state": text(row.get("판정 상태")),
            "reason": text(row.get("판정 근거")), "hours": text(row.get("야근(초과근무) 관측값") or row.get("초과근무 변화")),
            "ratings": text(row.get("확정 평가 관측값") or row.get("확정 평가 변화")),
            "pay": text(row.get("정기 인상률(참고)")), "hold": text(row.get("보류 사유")),
            "order": text(row.get("면담 검토 순서")), "action": text(row.get("HR 확인 항목"))
        } for code, row in zip(codes, rows)]
        teams = {}
        for row in table(book, "팀 판정 근거", "사업부"):
            division, name = text(row.get("사업부")), text(row.get("팀"))
            population = row.get("기준일 인원")
            if not name:
                continue
            status = text(row.get("판정 상태"))
            teams[team_key(division, name)] = {
                "division": division, "name": name, "population": population,
                "grade": clean_grade(row.get("등급")), "state": status,
                "small": "표본 부족" in status or (numeric(population) and population < MIN_GROUP),
                "reportOT": hours_in_report(row.get("근무일당 초과근무(월별)")),
                "reportN": row.get("근태 비교 인원")
            }
        methods = [(text(row.get("항목")), text(row.get("이번 실습에서 적용한 기준")))
                   for row in table(book, "분류 기준", "항목")]
        audit = {}
        observed_by_grade = {}
        if "실습 검산" in book.sheetnames:
            for row in book["실습 검산"].values:
                if len(row) > 2 and numeric(row[2]):
                    label = text(row[1])
                    audit[label] = row[2]
                    if label in GRADES and label not in observed_by_grade:
                        observed_by_grade[label] = row[2]
        if len(observed_by_grade) == len(GRADES):
            audit["관측 자발적 퇴사"] = sum(observed_by_grade.values())
            audit["상중 포착 건수"] = observed_by_grade["상"] + observed_by_grade["중"]
        return basis, employees, teams, methods, audit


def unique(rows, keys, fields):
    values, ambiguous = {}, set()
    for row in rows:
        key = tuple(text(row.get(field)) for field in keys)
        if not all(key):
            continue
        facts = tuple(row.get(field) for field in fields)
        if key in values and values[key] != facts:
            ambiguous.add(key)
        else:
            values[key] = facts
    return {key: facts for key, facts in values.items() if key not in ambiguous}


def confirmed_pay(rows, cutoff):
    """Use latest recorded regular raise and the prior effective base pay."""
    grouped = defaultdict(list)
    for row in rows:
        effective, recorded = as_date(row.get("effective_from")), as_date(row.get("recorded_at"))
        if effective and recorded and max(effective, recorded) <= cutoff:
            grouped[text(row.get("employee_id"))].append((effective, row))
    checks = {}
    for key, entries in grouped.items():
        dates = [day for day, row in entries if row.get("change_reason") == "정기인상"]
        if not dates:
            continue
        latest = max(dates)
        recent = {(row.get("change_pct"), row.get("base_annual_krw10k")) for day, row in entries
                  if day == latest and row.get("change_reason") == "정기인상"}
        if len(recent) != 1:
            checks[key] = [latest.isoformat()[:7], None, "확인 불가"]
            continue
        pct, after = next(iter(recent))
        checks[key] = [latest.isoformat()[:7], pct if numeric(pct) else None, "확인 불가"]
        previous = [day for day, _ in entries if day < latest]
        if not numeric(pct) or not previous:
            continue
        bases = {row.get("base_annual_krw10k") for day, row in entries if day == max(previous)}
        if len(bases) != 1:
            continue
        before = next(iter(bases))
        if not all(numeric(v) and v > .5 for v in (before, after)):
            continue
        before, after, rate = (Fraction(str(v)) for v in (before, after, pct))
        half = Fraction(1, 2)
        low = 100 * ((after - half) / (before + half) - 1)
        high = 100 * ((after + half) / (before - half) - 1)
        checks[key][2] = "확인됨" if low <= rate + Fraction(1, 20) and high >= rate - Fraction(1, 20) else "불일치"
    return checks


class SourceBasisError(ValueError):
    """The supplied source does not establish the same as-of date as the report."""


def read_source(path, basis, cutoff):
    with workbook(path) as book:
        declared = {as_date(r.get("내용")) for r in table(book, "개요", "항목")
                    if text(r.get("항목")) == "기준일"}
        all_roster = table(book, "v_employees_current", "employee_id", required=True)
        roster_dates = {as_date(r.get("as_of")) for r in all_roster} - {None}
        if (declared or roster_dates) != {basis} or basis not in roster_dates:
            def labels(dates):
                return ", ".join(d.isoformat() for d in sorted(dates - {None})) or "확인 불가"

            raise SourceBasisError(
                f"기준일 불일치 또는 확인 불가. 결과 엑셀 {basis.isoformat()}, "
                f"원본 표기 {labels(declared) if declared else '미기재'}, 원본 재직 명부 {labels(roster_dates)}. "
                "기준일이 같은 원본을 선택하세요."
            )
        roster_rows = [r for r in all_roster if as_date(r.get("as_of")) == basis]
        roster = {key: dict(zip(("division", "team", "name"), map(text, facts)))
                  for (key,), facts in unique(roster_rows, ["employee_id"],
                                              ["division_name", "org_unit_name", "name"]).items()}
        if not roster:
            raise ValueError("원본 기준일 명부를 고유하게 연결할 수 없습니다.")
        attendance_rows = table(book, "v_attendance_monthly", "employee_id")
        series = defaultdict(dict)
        for (key, month), (hours, days) in unique(attendance_rows, ["employee_id", "pay_month"],
                                                    ["overtime_hours", "scheduled_days"]).items():
            if (key in roster and re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month)
                    and numeric(hours) and numeric(days) and hours >= 0 and days > 0):
                series[key][month] = [hours, days]
        reviews = [r for r in table(book, "hr_performance_reviews", "employee_id")
                   if as_date(r.get("finalized_at")) and as_date(r["finalized_at"]) <= cutoff
                   and r.get("status") == "확정" and r.get("final_rating") in SCALE]
        ratings = defaultdict(dict)
        cycle_dates = {}
        for (key, cycle), (rating, reviewer, finalized) in unique(
                reviews, ["employee_id", "cycle_id"], ["final_rating", "reviewer_ref", "finalized_at"]).items():
            if key in roster:
                ratings[key][cycle] = [rating, text(reviewer), as_date(finalized)]
                cycle_dates[cycle] = max(cycle_dates.get(cycle, date.min), as_date(finalized))
        cycles = sorted(cycle_dates, key=lambda cycle: (cycle_dates[cycle], cycle))[-2:]
        events = defaultdict(list)
        for r in table(book, "hr_personnel_actions", "employee_id"):
            if r.get("action_type") in {"승진", "전보", "이동", "직무변경"} and as_date(r.get("effective_date")):
                events[text(r["employee_id"])].append(as_date(r["effective_date"]))
        deltas = {}
        if len(cycles) == 2:
            previous, current = cycles
            for key, values in ratings.items():
                if previous in values and current in values:
                    a, b = values[previous], values[current]
                    if a[1] and a[1] == b[1] and not any(a[2] < when <= b[2] for when in events[key]):
                        deltas[key] = int(SCALE[b[0]] < SCALE[a[0]])
        pay = confirmed_pay(table(book, "hr_compensation_history", "employee_id"), cutoff)
    return roster, series, cycles, ratings, deltas, pay


def month_series(series):
    valid = sorted({month for person in series.values() for month in person})
    if not valid:
        return []
    cursor, end = (date.fromisoformat(month + "-01") for month in (valid[0], valid[-1]))
    months = []
    while cursor <= end:
        months.append(cursor.isoformat()[:7])
        cursor = (cursor + timedelta(days=32)).replace(day=1)
    return months


def recent_months(cutoff):
    latest = cutoff.replace(day=1)
    previous = (latest - timedelta(days=1)).replace(day=1)
    earlier = (previous - timedelta(days=1)).replace(day=1)
    return [m.isoformat()[:7] for m in (earlier, previous, latest)]


def aggregate(ids, series, deltas, pay):
    by_month = defaultdict(lambda: [0, 0, 0])
    recorded_ratings, confirmed = [], []
    for key in ids:
        for month, (hours, days) in series.get(key, {}).items():
            data = by_month[month]
            data[0] += hours
            data[1] += days
            data[2] += 1
        if key in deltas:
            recorded_ratings.append(deltas[key])
        if key in pay and pay[key][2] == "확인됨":
            confirmed.append(pay[key][1])
    changes = {"value": 100 * sum(recorded_ratings) / len(recorded_ratings) if recorded_ratings else None,
               "n": len(recorded_ratings)}
    raises = {"value": sum(confirmed) / len(confirmed) if confirmed else None, "n": len(confirmed)}
    return dict(by_month), changes, raises


def verified_links(path, basis, employees, roster):
    if not path:
        return {}, None
    with path.open(encoding="utf-8-sig", newline="") as file:
        reader = csv.DictReader(file)
        if not {"기준일", "검토번호", "사번"}.issubset(reader.fieldnames or []):
            raise ValueError("대조표 CSV에 기준일, 검토번호, 사번 열이 필요합니다.")
        pairs = {(text(row["검토번호"]), text(row["사번"])) for row in reader if as_date(row["기준일"]) == basis}
    counts = Counter(code for code, _ in pairs)
    inverse = Counter(staff for _, staff in pairs)
    lookup = {code for code in employees}
    links = {code: staff for code, staff in pairs
             if counts[code] == inverse[staff] == 1 and code in lookup and staff in roster}
    return links, {"matched": len(links), "unmatched": len(lookup) - len(links)}


def enrich(report, raw, mapping, reveal):
    basis, employees, teams, methods, audit = report
    cutoff = basis - timedelta(days=1) if basis.day == 1 else basis
    recent = recent_months(cutoff)
    problem, company, months, links_stats = None, None, [], None
    if raw:
        try:
            roster, series, cycles, ratings, deltas, pay = read_source(raw, basis, cutoff)
        except SourceBasisError:
            raise
        except (ValueError, OSError, BadZipFile, InvalidFileException) as err:
            problem = str(err)
        else:
            months = month_series(series)
            company_months, company_eval, company_pay = aggregate(roster, series, deltas, pay)
            distribution = {}
            for cycle in cycles:
                counts = Counter(values[cycle][0] for values in ratings.values() if cycle in values)
                distribution[cycle] = dict(counts)
            company = {"months": {m: company_months[m] for m in recent if m in company_months},
                       "ratings": distribution, "eval": company_eval, "pay": company_pay}
            members = defaultdict(list)
            for key, row in roster.items():
                if row["team"]:
                    members[team_key(row["division"], row["team"])].append(key)
            for key, ids in members.items():
                division, name = json.loads(key)
                team = teams.setdefault(key, {"division": division, "name": name, "population": len(ids),
                                             "grade": "보류", "state": "팀 등급 자료 없음", "reportOT": {}, "reportN": None})
                team["small"] = team.get("small", False) or len(ids) < MIN_GROUP
                team["months"], team["eval"], team["pay"] = aggregate(ids, series, deltas, pay)
            links, links_stats = verified_links(mapping, basis, [e["id"] for e in employees], roster)
            for employee in employees:
                staff = links.get(employee["id"])
                if not staff:
                    continue
                person = roster[staff]
                if person["team"]:
                    employee["team"] = team_key(person["division"], person["team"])
                employee["months"] = series.get(staff, {})
                employee["evalDrop"] = deltas.get(staff)
                employee["confirmedPay"] = pay[staff][1] if staff in pay and pay[staff][2] == "확인됨" else None
                employee["sourcePay"] = pay.get(staff)
                if reveal:
                    employee["name"], employee["number"] = person["name"], staff
    positive = sum(audit.get(label, 0) for label in
                   ("기본급 변동과 일치", "기본급 변동과 불일치", "직전 기본급 비교 불가"))
    validation = {"seen": audit.get("상·중 포착률"), "cases": audit.get("관측 자발적 퇴사"),
                  "caught": audit.get("상중 포착 건수"), "missedLow": audit.get("하에서 놓친 건수"),
                  "missedHold": audit.get("보류에서 놓친 건수"), "payN": positive,
                  "payOK": audit.get("기본급 변동과 일치"), "payMismatch": audit.get("기본급 변동과 불일치"),
                  "payMissing": audit.get("직전 기본급 비교 불가")}
    return {"basis": basis.isoformat(), "cutoffMonth": cutoff.isoformat()[:7], "recent": recent,
            "rows": employees, "teams": list({"key": k, **team} for k, team in teams.items()),
            "methods": methods, "validation": validation, "company": company, "months": months,
            "links": links_stats, "notice": problem or (None if raw else "원본 인사데이터 미입력"),
            "mappingNotice": UNLINKED if not links_stats or not links_stats["matched"]
            else f"대조표 일치 {links_stats['matched']}명, 미연결 {links_stats['unmatched']}명. 일치한 직원만 원본과 연결했습니다."}


def private_page(data):
    return {**data, "shared": False}


def narrow_group(data):
    return data if data and data["n"] >= MIN_GROUP else {"value": None, "n": None, "state": "표본 부족"}


def public_team(team):
    safe = {k: team[k] for k in ("key", "division", "name", "grade", "state", "small")}
    safe["population"] = team["population"] if not team["small"] else None
    safe["months"] = {m: v if not team["small"] and v[2] >= MIN_GROUP else None
                      for m, v in team.get("months", {}).items()}
    safe["reportOT"] = team.get("reportOT", {}) if not team["small"] and (team.get("reportN") or 0) >= MIN_GROUP else {}
    safe["reportN"] = team.get("reportN") if safe["reportOT"] else None
    for label in ("eval", "pay"):
        safe[label] = narrow_group(team[label]) if label in team and not team["small"] else None
    return safe


def public_rows(employees):
    rows = []
    for e in employees:
        reason = []
        if "초과근무 연속 증가" in e["reason"] and "초과근무 연속 증가 없음" not in e["reason"]:
            reason.append("초과근무 증가")
        if "평가 하락" in e["reason"] and "평가 하락 없음" not in e["reason"]:
            reason.append("평가 하락")
        hours = re.findall(r"월\s*(\d+(?:\.\d+)?)(?:~[\d.]+)?h", e["hours"])
        hours_band = "관측 구간 없음"
        if hours:
            lower = math.floor(float(hours[-1]) * 2) / 2
            hours_band = f"{lower:.1f}~{lower+.5:.1f}시간/일"
        rating = re.search(r"→\s*([SABCD])(?:\s|·|$)", e["ratings"])
        evaluation = {"S": "상위군", "A": "상위군", "B": "중간군", "C": "하위군", "D": "하위군"}
        pay = re.search(r"기록\s+(-?\d+(?:\.\d+)?)(?:~[\d.]+)?%", e["pay"])
        rate = "관측 구간 없음"
        if pay:
            lower = math.floor(float(pay[1]) / 3) * 3
            rate = f"{lower}~{lower+3}%"
        rows.append({"grade": e["grade"], "reason": " · ".join(reason) or ("자료 보완" if e["grade"] == "보류" else "추가 신호 없음"),
                     "hours": hours_band, "ratings": evaluation[rating[1]] if rating else "관측 구간 없음", "pay": rate})
    fields = ("grade", "reason", "hours", "ratings", "pay")
    signatures = Counter(tuple(r[k] for k in fields) for r in rows)
    groups = Counter((r["grade"], r["reason"]) for r in rows)
    for row in rows:
        if signatures[tuple(row[k] for k in fields)] < MIN_GROUP:
            row.update(hours="표본 보호", ratings="표본 보호", pay="표본 보호")
            if groups[row["grade"], row["reason"]] < MIN_GROUP:
                row["reason"] = "세부 근거 비공개"
    # Pool residual rare signatures within a grade. If the residual bucket is
    # itself too small, generalize a complete existing same-grade group into it.
    visible = defaultdict(list)
    for row in rows:
        visible[tuple(row[k] for k in fields)].append(row)
    for grade in GRADES:
        cohorts = [group for signature, group in visible.items() if signature[0] == grade]
        pool = [row for group in cohorts if len(group) < MIN_GROUP for row in group]
        if 0 < len(pool) < MIN_GROUP:
            frequent = [group for group in cohorts if len(group) >= MIN_GROUP]
            if frequent:
                pool.extend(min(frequent, key=len))
        for row in pool:
            row.update(reason="세부 근거 비공개", hours="표본 보호", ratings="표본 보호", pay="표본 보호")
    secrets.SystemRandom().shuffle(rows)
    return [{"id": f"대상자 #{i}", **row} for i, row in enumerate(rows, start=1)]


def public_rating_counts(values):
    private = {grade for grade, count in values.items() if 0 < count < MIN_GROUP}
    if len(private) == 1:
        companions = [(n, g) for g, n in values.items() if n >= MIN_GROUP]
        if companions:
            private.add(min(companions)[1])
    return {g: None if g in private else n for g, n in values.items()}


def public_page(data):
    company = data["company"]
    if company:
        company = {
            "months": {m: v if v[2] >= MIN_GROUP else None for m, v in company["months"].items()},
            "ratings": {c: public_rating_counts(values) for c, values in company["ratings"].items()},
            "pay": narrow_group(company["pay"]), "eval": narrow_group(company["eval"]),
        }
    v = data["validation"]
    return {**{k: data[k] for k in ("basis", "cutoffMonth", "recent", "months")},
            "validation": {k: v[k] for k in ("seen", "cases", "caught", "missedLow", "missedHold", "payN", "payMismatch", "payMissing")},
            "company": company, "teams": [public_team(t) for t in data["teams"]], "rows": public_rows(data["rows"]),
            "shared": True, "methods": [], "notice": "원본 집계 없음" if data["notice"] else None,
            "mappingNotice": "직원 행은 보고용 가명으로 표시합니다. 조직 필터는 조직 자료에만 사용됩니다."}


def compile_page(data):
    template = (ASSETS / "template.html").read_text(encoding="utf-8")
    json_text = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    escaped = json_text.replace("<", r"\u003c").replace(">", r"\u003e").replace("&", r"\u0026")
    assets = {"STYLE": (ASSETS / "dashboard.css").read_text(encoding="utf-8"),
              "APP": (ASSETS / "dashboard.js").read_text(encoding="utf-8"),
              "DATA": escaped,
              "MODE": "보고·공유용" if data["shared"] else "HR 내부용",
              "NOTES": "" if data["shared"] else "<script>" + (ASSETS / "notes.js").read_text(encoding="utf-8") + "</script>"}
    return re.sub(r"@@([A-Z]+)@@", lambda m: assets[m[1]], template)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path, help="HR용 결과 엑셀")
    parser.add_argument("--raw", type=Path, help="같은 기준일의 원본 인사 엑셀")
    parser.add_argument("--mapping", type=Path, help="선택 대조표 CSV(기준일,검토번호,사번)")
    parser.add_argument("--show-identifiers", action="store_true", help="검증된 매칭에서만 내부용 이름·사번 표시")
    args = parser.parse_args()
    if args.mapping and not args.raw or args.show_identifiers and not args.mapping:
        parser.error("대조표에는 원본 엑셀이 필요하고, 식별자 표시에는 대조표가 필요합니다.")
    try:
        enriched = enrich(read_results(args.report), args.raw, args.mapping, args.show_identifiers)
        outputs = [(ROOT / "dashboard.html", compile_page(private_page(enriched))),
                   (ROOT / "dashboard_share.html", compile_page(public_page(enriched)))]
        for dest, html in outputs:
            dest.write_text(html, encoding="utf-8")
            print(dest)
        if enriched["notice"]:
            print(f"원본 안내: {enriched['notice']}")
    except (OSError, ValueError, KeyError, BadZipFile, InvalidFileException) as err:
        parser.exit(1, f"대시보드 생성 실패: {err}\n")


if __name__ == "__main__":
    main()
