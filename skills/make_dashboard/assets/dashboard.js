"use strict";
const data = JSON.parse(document.getElementById("dataset").textContent);
const byId = id => document.getElementById(id);
const grades = ["상", "중", "하", "보류"];
const smallGroup = 5;
const emptyText = data.notice || "관측 자료 없음";
const localNumber = new Intl.NumberFormat("ko-KR", {maximumFractionDigits: 2});
const number = n => Number.isFinite(n) ? localNumber.format(n) : "—";
const pct = n => number(n) + "%";
const filterKeys = ["division", "team", "search", "grade", "verify"];
const hasLinks = !data.shared && Boolean(data.links?.matched);
const teamIndex = new Map(data.teams.map(t => [t.key, t]));
const notes = !data.shared ? window.initNotes?.(data.basis, data.rows, refresh) : null;
const svgNS = "http://www.w3.org/2000/svg";

function node(tag, content, className) {
  const element = document.createElement(tag);
  if (content !== null && content !== undefined) element.textContent = String(content);
  if (className) element.className = className;
  return element;
}
function svg(tag, attrs, content) {
  const element = document.createElementNS(svgNS, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  if (content !== undefined) element.textContent = content;
  return element;
}
function info(host, message) { host.replaceChildren(node("p", message, "placeholder")); }
function pill(grade, label = grade) {
  const e = node("span", label, "pill");
  e.dataset.grade = grade;
  return e;
}
function option(menu, caption, value) { menu.add(new Option(caption, value)); }
function sortText(a, b) { return a.localeCompare(b, "ko"); }
function gradeTotals(rows) {
  const result = Object.fromEntries(grades.map(g => [g, 0]));
  rows.forEach(row => { if (row.grade in result) result[row.grade] += 1; });
  return result;
}
function table(headers) {
  const wrap = node("div", null, "table-scroll");
  wrap.tabIndex = 0;
  wrap.setAttribute("aria-label", "스크롤 가능한 데이터 표");
  const grid = node("table");
  const thead = grid.createTHead();
  headers.forEach(label => {
    const th = node("th", label);
    th.scope = "col";
    if (typeof label === "object") {
      th.textContent = "";
      th.append(label);
    }
    (thead.rows[0] || thead.insertRow()).append(th);
  });
  wrap.append(grid);
  return [wrap, grid.createTBody()];
}
function cell(row, value, note, className) {
  const td = row.insertCell();
  if (className) td.className = className;
  if (value instanceof Node) td.append(value);
  else td.textContent = value ?? emptyText;
  if (note) td.append(node("small", note));
  return td;
}
function companyText() {
  const company = data.company;
  if (!company) return [emptyText, emptyText, emptyText];
  const hours = data.recent.map(m => {
    const v = company.months[m];
    return m + " · " + (v ? number(v[0] / v[2]) + "시간/명 · " + number(v[0] / v[1]) + "시간/일 (n=" + v[2] + ")" : "관측 자료 없음");
  }).join(" / ");
  const distribution = Object.entries(company.ratings).map(([cycle, list]) => {
    const allVisible = !Object.values(list).includes(null);
    const total = Object.values(list).reduce((n, v) => n + (v || 0), 0);
    return cycle + " · " + ["S","A","B","C","D"].map(g => g + " " +
      (list[g] === null ? "표본 보호" : number(list[g] ?? 0) + "명" +
      (allVisible && total ? " (" + pct(100 * (list[g] ?? 0) / total) + ")" : ""))).join(" · ");
  }).join(" / ");
  const pay = company.pay;
  return [hours, distribution || "비교 가능한 평가 없음", Number.isFinite(pay?.value)
    ? pct(pay.value) + " · 확인 표본 " + pay.n + "명" + (pay.n < smallGroup ? " (소수 표본)" : "")
    : (pay?.state || "확인된 인상률 없음")];
}
const benchmarks = companyText();
function init() {
  byId("basis").textContent = data.basis;
  byId("mapping").textContent = data.mappingNotice;
  byId("search").placeholder = data.shared ? "대상자 번호" : data.rows.some(r => r.name || r.number) ? "검토번호, 이름, 사번" : "검토번호";
  const divisions = [...new Set(data.teams.map(t => t.division).filter(Boolean))].sort(sortText);
  for (const division of divisions) option(byId("division"), division, division);
  fillTeams("");
  byId("search").addEventListener("input", refresh);
  byId("filters").addEventListener("change", event => {
    if (event.target.tagName !== "SELECT") return;
    if (event.target.id === "division") fillTeams(byId("division").value);
    refresh();
  });
  byId("filters").addEventListener("submit", event => event.preventDefault());
  byId("filters").addEventListener("reset", () => requestAnimationFrame(() => { fillTeams(""); refresh(); }));
  for (const [i, label] of ["전사 야근 비교", "전사 확정 평가 분포", "전사 정기 인상률"].entries()) {
    const card = node("div", null, "benchmark");
    card.append(node("h3", label), node("small", benchmarks[i]));
    byId("benchmarks").append(card);
  }
  reviewDetails();
  refresh();
}
function fillTeams(division) {
  const menu = byId("team"), old = menu.value;
  menu.replaceChildren(new Option("전체 팀", ""));
  for (const t of data.teams.filter(t => !division || t.division === division).sort((a, b) => sortText(a.name, b.name)))
    option(menu, division || !t.division ? t.name : t.division + " / " + t.name, t.key);
  if ([...menu.options].some(o => o.value === old)) menu.value = old;
}
function refresh() {
  const state = Object.fromEntries(filterKeys.map(k => [k, byId(k)?.value.trim() || ""]));
  const orgActive = Boolean(state.division || state.team);
  const peopleActive = Boolean(state.search || state.grade || state.verify);
  const query = state.search.toLocaleLowerCase("ko");
  let teams = data.teams.filter(t => (!state.division || t.division === state.division) && (!state.team || t.key === state.team));
  const teamKeys = new Set(teams.map(t => t.key));
  const match = data.rows.filter(row =>
    (!query || [row.id, row.name, row.number].some(value => value?.toLocaleLowerCase("ko").includes(query))) &&
    (!state.grade || row.grade === state.grade) &&
    (!state.verify || notes?.status(row.id) === state.verify));
  const visible = orgActive && hasLinks ? match.filter(r => teamKeys.has(r.team)) : match;
  const unavailable = orgActive && !hasLinks;
  const cannotJoin = "결합 집계 불가 · 직원 결과와 팀 소속을 연결할 수 없습니다.";
  const peopleMessage = data.shared && orgActive ? "공유용 직원 행에는 팀 소속이 없습니다." : cannotJoin;
  byId("summary-scope").textContent = unavailable ? peopleMessage + " 전사 기준만 표시합니다."
    : (orgActive ? "일치한 직원만 포함 · " : "") + "표시 인원 " + visible.length + "명";
  const orgMessage = peopleActive
    ? hasLinks ? "일대일로 연결된 직원의 지표입니다. 팀 고유 등급은 전체 팀 기준입니다."
      : "직원 필터와 연결할 수 없는 팀 자료입니다. 선택 조직의 원본 집계를 표시합니다."
    : "기준일 소속 팀 기준";
  byId("org-scope").textContent = orgMessage;
  byId("trend-scope").textContent = orgMessage;
  byId("people-scope").textContent = unavailable ? peopleMessage : "표시 " + visible.length + "명" +
    (orgActive ? " · 대조표 일치 직원 기준" : "");
  byId("detail-scope").textContent = unavailable ? peopleMessage : (peopleActive || orgActive)
    ? "필터가 적용되었습니다. 아래 검증 수치는 기준일 전체 자료입니다." : "기준일 전체 자료";
  renderKpis(unavailable ? null : visible);
  renderPeople(unavailable ? null : visible, peopleMessage);
  if (peopleActive && hasLinks) {
    teams = filterTeams(teams, visible);
  }
  renderOrg(teams, peopleActive && hasLinks);
  renderTrend(teams);
}
function renderKpis(rows) {
  const total = gradeTotals(data.rows);
  const current = rows ? gradeTotals(rows) : total;
  const figures = [["총인원", rows === null ? data.rows.length : rows.length, data.rows.length, ""]];
  for (const grade of grades) figures.push([grade === "보류" ? "판정 보류" : "위험 " + grade, current[grade], total[grade], grade]);
  byId("kpis").replaceChildren(...figures.map(([title, count, company, grade]) => {
    const card = node("div", null, "kpi");
    card.dataset.grade = grade;
    card.append(node("span", title), node("strong", count + "명"), node("small", "전체 기준 " + company + "명"));
    return card;
  }));
}
function renderPeople(rows, message) {
  const host = byId("people-table");
  if (rows === null) { info(host, message); return; }
  if (!rows.length) { info(host, "필터 조건에 해당하는 직원이 없습니다."); return; }
  const titles = ["직원", "위험 등급", "판정 근거", "야근 · 개인", "확정 평가 · 개인", "인상률 · 개인"];
  if (notes) titles.push("HR 메모");
  const [view, body] = table(titles);
  for (const e of rows) {
    const row = body.insertRow();
    row.dataset.employee = e.id;
    const caption = e.name ? e.name + (e.number ? " / " + e.number : "") : e.id;
    cell(row, caption, e.name && e.id || null);
    cell(row, pill(e.grade), data.shared ? null : e.state);
    const reasonNote = [e.order, e.hold, e.action].filter(Boolean).join(" · ");
    cell(row, e.reason || "기록된 판정 근거 없음", data.shared ? null : reasonNote, "evidence");
    const exact = e.months && data.recent.filter(m => e.months[m]).map(m => {
      const [hours, days] = e.months[m];
      return m + " · " + number(hours) + "시간 / " + number(hours / days) + "시간/일";
    }).join(" · ");
    cell(row, exact || e.hours || "근태 근거 자료 없음", data.shared ? null :
      exact ? null : !e.months ? "월 합계 미확인 · 대조표 연결 없음" : "비교월 관측 자료 없음", "evidence");
    cell(row, e.ratings || "평가 근거 자료 없음", null, "evidence");
    const pay = e.sourcePay;
    const known = e.pay?.includes("불일치") ? "불일치" : e.pay?.includes("기본급 변동과 일치") ? "확인됨" : "확인 불가";
    cell(row, pay && Number.isFinite(pay[1]) ? pay[0] + " · 기록 " + pct(pay[1]) : e.pay || "인상률 근거 자료 없음",
      data.shared ? null : (pay?.[2] || known) + " · 등급 미반영", "evidence");
    if (notes) cell(row, notes.editor(e.id), null, "memo");
  }
  host.replaceChildren(view);
}
function filterTeams(teams, employees) {
  const grouped = new Map();
  for (const e of employees) {
    if (!e.team) continue;
    const list = grouped.get(e.team) || [];
    list.push(e);
    grouped.set(e.team, list);
  }
  return teams.filter(t => grouped.has(t.key)).map(t => {
    const subset = grouped.get(t.key);
    const months = {};
    const rates = [], evals = [];
    for (const e of subset) {
      for (const [m, [hours, days]] of Object.entries(e.months || {})) {
        const v = months[m] ||= [0,0,0]; v[0] += hours; v[1] += days; v[2] += 1;
      }
      if (Number.isFinite(e.confirmedPay)) rates.push(e.confirmedPay);
      if (Number.isFinite(e.evalDrop)) evals.push(100 * e.evalDrop);
    }
    const avg = ls => ({n: ls.length, value: ls.length ? ls.reduce((a,b) => a+b,0)/ls.length : null});
    return {...t, months, reportOT:{}, reportN:null, eval:avg(evals), pay:avg(rates),
      employeeTotals:gradeTotals(subset), filteredN:subset.length};
  });
}
function level(value, reference) {
  if (!Number.isFinite(value) || !Number.isFinite(reference)) return "reference";
  return value > reference ? "above" : value < reference ? "below" : "reference";
}
function renderOrg(teams, filtered) {
  const host = byId("heatmap"), dist = byId("team-distribution");
  const totals = gradeTotals(teams.filter(t => !t.small));
  dist.replaceChildren(node("span", "팀 등급 분포 (팀 수)", "muted"),
    ...grades.map(g => pill(g, g + " " + totals[g] + "팀")));
  const extra = teams.filter(t => t.small).length;
  if (extra) dist.append(node("span", "표본 부족 " + extra + "팀", "muted"));
  if (!teams.length) { info(host, data.teams.length ? "조건에 해당하는 팀이 없습니다." : "결과 엑셀에 팀 집계가 없습니다."); return; }
  const readableEmployees = hasLinks && !data.shared;
  const [view, body] = table(["팀", "팀 등급", "근무일당 초과근무", "평가 하락 비중", "확인된 인상률",
    ...(readableEmployees ? ["팀 연결 직원 분포"] : [])]);
  const month = data.recent.at(-1);
  const ref = data.company?.months[month];
  for (const team of teams) {
    const tr = body.insertRow();
    cell(tr, team.name, team.division || null);
    cell(tr, team.small ? "소규모 팀(표본 부족)" : pill(team.grade), team.small ? null : team.state);
    const populationSmall = team.small || (filtered && team.filteredN < smallGroup);
    const values = team.months?.[month];
    const reportHours = team.reportOT?.[Number(month.slice(5))];
    const n = values?.[2] ?? team.reportN;
    const overtime = (values && values[2] >= smallGroup ? values[0]/values[1] :
      Number.isFinite(reportHours) && n >= smallGroup ? reportHours : null);
    const work = cell(tr, populationSmall || (Number.isFinite(n) && n < smallGroup) || values === null ? "표본 부족" : Number.isFinite(overtime)
      ? number(overtime) + "시간/일" : emptyText, !populationSmall && Number.isFinite(overtime)
      ? month + " · n=" + n : null, "heat-cell");
    work.dataset.level = level(overtime, ref && ref[0] / ref[1]);
    for (const [field, baseline] of [["eval", data.company?.eval?.value], ["pay", data.company?.pay?.value]]) {
      const m = team[field];
      const t = cell(tr, populationSmall || m?.state || (m && m.n < smallGroup)
        ? "표본 부족" : Number.isFinite(m?.value) ? pct(m.value) : emptyText,
      !populationSmall && m?.n >= smallGroup ? "n=" + m.n : null, "heat-cell");
      t.dataset.level = level(m?.value, baseline);
    }
    if (readableEmployees) {
      const counts = filtered ? team.employeeTotals : gradeTotals(data.rows.filter(r => r.team === team.key));
      const n = Object.values(counts || {}).reduce((sum,x) => sum+x,0);
      cell(tr, n >= smallGroup ? grades.map(g => g + " " + counts[g]).join(" · ") : "표본 부족");
    }
  }
  const note = node("p", readableEmployees ?
    "직원 분포는 대조표에 일치한 직원만 포함합니다. 히트맵 색은 비교값을 기준으로 위·아래를 구분합니다."
    : "팀별 직원 등급 분포 · 직원 결과와 팀 소속을 연결할 수 없음. 히트맵 색은 비교값을 기준으로 위·아래를 구분합니다.", "muted");
  host.replaceChildren(view, note);
}
const COLORS = ["#80d9c4","#b5a9fa","#f5bd73","#90bbf2","#f1a4ab","#afdb80","#dcc8a0","#83c7df","#e4aae5","#add1cb","#f9a977","#bec5fa","#b6c985"];
function renderTrend(teams) {
  const host = byId("trend"), months = data.months;
  if (!months.length) { info(host, emptyText + " · 월별 전체 추이를 확인할 수 없습니다."); return; }
  const values = teams.filter(t => !t.small).map((t, i) => ({
    team:t, color:COLORS[i % COLORS.length],
    points:months.map(m => t.months?.[m]?.[2] >= smallGroup ? t.months[m] : null)
  })).filter(t => t.points.some(Boolean));
  if (!values.length) { info(host, "선택 조건에서 관측이 5명 이상인 팀·월이 없습니다."); return; }
  const width = 1100, h = 276, top = 22, side = 68, right = 27, bottom = 46;
  const max = Math.max(1, ...values.flatMap(t => t.points.filter(Boolean).map(v => v[0])));
  const x = i => side + i * ((width - side - right) / Math.max(1, months.length - 1));
  const y = v => h - bottom - v / max * (h - top - bottom);
  const chart = svg("svg", {viewBox:"0 0 " + width + " " + h,role:"img","aria-labelledby":"chart-title"});
  chart.append(svg("title", {id:"chart-title"}, "기준일 소속 팀의 월별 총 초과근무 시간"));
  const cut = months.findIndex(m => m > data.cutoffMonth);
  if (cut >= 0) {
    const boundary = cut ? (x(cut - 1) + x(cut)) / 2 : x(0);
    chart.append(svg("rect",{x:boundary,y:top,width:width-right-boundary,height:h-top-bottom,class:"future"}),
      svg("line",{x1:boundary,x2:boundary,y1:top,y2:h-bottom,class:"cutoff"}),
      svg("text",{x:width-right,y:15,"text-anchor":"end"},"기준일 " + data.basis + " · 이후 관측(추이 참고)"));
  }
  if (cut < 0) chart.append(svg("text",{x:width-right,y:15,"text-anchor":"end"},"기준일 " + data.basis));
  for (let tick=0; tick<=4; tick++) {
    const v = max * tick/4, line = y(v);
    chart.append(svg("line",{x1:side,x2:width-right,y1:line,y2:line,class:"grid-line"}),
      svg("text",{x:side-9,y:line+4,"text-anchor":"end"},number(Math.round(v))));
  }
  chart.append(svg("text",{x:side-9,y:13,"text-anchor":"end"},"시간"),
    svg("line",{x1:side,x2:side,y1:top,y2:h-bottom,class:"axis"}));
  months.forEach((m,i) => {
    if (months.length <= 20 || i % Math.ceil(months.length / 16) === 0 || i === months.length-1)
      chart.append(svg("text",{x:x(i),y:h-bottom+23,"text-anchor":"middle"},m));
  });
  const legend = node("div", null, "legend"), chartBox = node("div", null, "chart-box");
  for (const value of values) {
    const key = node("span"), swatch = node("i");
    swatch.style.backgroundColor = value.color;
    key.append(swatch, document.createTextNode(value.team.name));
    legend.append(key);
    let path = "", last = false;
    value.points.forEach((v,i) => {
      if (!v) { last=false; return; }
      path += (last ? " L" : " M") + x(i) + "," + y(v[0]);
      last = true;
    });
    chart.append(svg("path",{d:path,fill:"none",stroke:value.color,"stroke-width":2.2}));
    value.points.forEach((v,i) => {
      if (!v) return;
      const point = svg("circle",{cx:x(i),cy:y(v[0]),r:3,fill:value.color});
      point.append(svg("title", {}, value.team.name + " · " + months[i] + " · " + number(v[0]) + "시간 (n=" + v[2]+")"));
      chart.append(point);
    });
  }
  chartBox.append(chart);
  const detail = node("details", null, "trend-values");
  detail.append(node("summary","월별 집계와 관측 인원 보기"));
  const [view, body] = table(["팀", ...months]);
  for (const team of teams) {
    const row = body.insertRow();
    cell(row, team.name, team.division);
    for (const m of months) {
      const v = team.months?.[m];
      cell(row, team.small || v === null || v && v[2] < smallGroup ? "표본 부족" : v ? number(v[0]) + "시간" : "관측 없음",
        !team.small && v?.[2] >= smallGroup ? "n=" + v[2] : null);
    }
  }
  detail.append(view);
  host.replaceChildren(legend, chartBox, detail, node("p", data.basis + " 소속 기준 집계 · 관측 누락과 소규모 집계는 선에서 제외됩니다.", "muted"));
}
function reviewDetails() {
  const host = byId("analysis"), box = node("div", null, "details-copy");
  const v = data.validation;
  const information = [
    ["분류 가설", "근무 예정일당 초과근무의 연속 증가와 비교 가능한 확정 평가 하락을 확인합니다. 정기 인상률은 참고 지표입니다."],
    ["검산 결과", Number.isFinite(v.seen) ? (Number.isFinite(v.cases) && Number.isFinite(v.caught) ?
      "90일 자발적 퇴사 " + v.cases + "건 중 상·중 " + v.caught + "건 · " : "") +
      "상·중 포착률 " + pct(v.seen * 100) + ". 단일 기준일의 실습 결과로 별도 시점 검증이 필요합니다." : "결과 엑셀에 검산 수치가 없습니다."],
    ["인상률 대조", Number.isFinite(v.payMismatch) ? "불일치 " + v.payMismatch + "명, 직전 기본급 비교 불가 " + v.payMissing +
      "명. 전사 평균은 대조 확인값으로 산출합니다." : "결과 엑셀에 인상률 대조 집계가 없습니다."],
    ["연결과 기간", data.mappingNotice + " 기준일 이후 근태는 추이에만 표시됩니다."]
  ];
  if (!data.shared && Number.isFinite(v.payOK)) information[2][1] += " 확인 " + v.payOK + "명.";
  for (const [label, line] of [...information, ...data.methods]) {
    const section = node("div");
    section.append(node("h3", label), node("p", line, "muted"));
    box.append(section);
  }
  host.replaceChildren(box);
}
init();
