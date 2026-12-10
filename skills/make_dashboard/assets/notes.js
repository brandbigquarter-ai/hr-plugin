"use strict";
window.initNotes = (basis, employees, onChange) => {
  const fields = ["미확인", "확인 중", "확인 완료"];
  const ids = new Set(employees.map(row => row.id));
  const items = new Map();
  const legacyKey = "make-dashboard:v1:" + basis;
  const storageKey = id => "make-dashboard:v2:" + basis + ":" + encodeURIComponent(id);
  const banner = document.createElement("p");
  banner.className = "muted";
  banner.setAttribute("role", "status");
  const announce = message => { banner.textContent = message; };
  const dateValid = value => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + "T00:00:00Z");
    return !Number.isNaN(+parsed) && parsed.toISOString().slice(0,10) === value;
  };
  function parse(payload) {
    if (payload?.schemaVersion !== 1 || !Array.isArray(payload.records)) throw new Error("지원하는 메모 JSON 형식이 아닙니다.");
    const found = new Map(), duplicates = new Set();
    let invalid = 0, unmatched = 0;
    for (const record of payload.records) {
      if (!record || typeof record.reviewNumber !== "string" || typeof record.assignee !== "string" ||
          record.assignee.length > 80 || !fields.includes(record.reviewStatus) ||
          !(record.nextReviewDate === null || dateValid(record.nextReviewDate))) { invalid++; continue; }
      if (record.basisDate !== basis || !ids.has(record.reviewNumber)) { unmatched++; continue; }
      const id = record.reviewNumber;
      if (found.has(id) || duplicates.has(id)) { duplicates.add(id); found.delete(id); continue; }
      found.set(id, {assignee: record.assignee, reviewStatus: record.reviewStatus, nextReviewDate: record.nextReviewDate});
    }
    return {found, invalid, unmatched, duplicates: duplicates.size};
  }
  function payload() {
    return {schemaVersion:1, records:[...items].map(([id, values]) =>
      ({basisDate:basis, reviewNumber:id, ...values, employeeLinkKey:null}))};
  }
  function persist(message, changedIds) {
    try {
      for (const id of changedIds) {
        localStorage.setItem(storageKey(id), JSON.stringify(
          {basisDate:basis, reviewNumber:id, ...items.get(id), employeeLinkKey:null}));
      }
      announce(message || "이 브라우저에 저장했습니다. 다른 환경으로 옮길 때는 JSON을 내보내세요.");
    } catch {
      announce((message ? message + " " : "") + "브라우저 저장을 사용할 수 없습니다. JSON으로 내보내 보관하세요.");
    }
  }
  const toolbar = document.createElement("div");
  toolbar.className = "notes-toolbar";
  const exportButton = document.createElement("button");
  exportButton.type = "button";
  exportButton.id = "export-notes";
  exportButton.textContent = "메모 JSON 내보내기";
  exportButton.addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload(), null, 2)], {type:"application/json"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = "HR-메모-" + basis + ".json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const upload = document.createElement("input");
  upload.type = "file";
  upload.accept = ".json,application/json";
  upload.id = "import-notes";
  upload.hidden = true;
  const importButton = document.createElement("button");
  importButton.type = "button";
  importButton.textContent = "메모 JSON 불러오기";
  importButton.addEventListener("click", () => upload.click());
  upload.addEventListener("change", async () => {
    const file = upload.files[0];
    if (!file) return;
    try {
      const result = parse(JSON.parse(await file.text()));
      let applied = 0, conflicts = 0;
      const edited = [];
      for (const [id, incoming] of result.found) {
        const current = items.get(id);
        if (current && JSON.stringify(current) !== JSON.stringify(incoming)) { conflicts++; continue; }
        items.set(id, incoming); edited.push(id); applied++;
      }
      persist("적용 " + applied + "건 · 기준일/번호 불일치 " + result.unmatched + "건 · 형식 오류 " + result.invalid +
        "건 · 중복 " + result.duplicates + "건 · 기존 메모 충돌 " + conflicts + "건 (기존값 유지)", edited);
      onChange();
    } catch (error) {
      announce(error instanceof SyntaxError ? "올바른 JSON 파일을 선택하세요." : error.message);
    } finally { upload.value = ""; }
  });
  toolbar.append(exportButton, importButton, upload, banner);
  document.getElementById("benchmarks").before(toolbar);
  const field = document.createElement("label");
  field.textContent = "확인 상태";
  const menu = document.createElement("select");
  menu.id = "verify";
  menu.add(new Option("전체 상태", ""));
  for (const state of fields) menu.add(new Option(state, state));
  field.append(menu);
  const form = document.getElementById("filters");
  form.insertBefore(field, form.querySelector("button[type=reset]"));
  try {
    const previous = localStorage.getItem(legacyKey);
    if (previous) {
      const loaded = parse(JSON.parse(previous));
      for (const [id, note] of loaded.found) items.set(id, note);
    }
    for (const id of ids) {
      const saved = localStorage.getItem(storageKey(id));
      if (saved) {
        const loaded = parse({schemaVersion:1, records:[JSON.parse(saved)]});
        if (loaded.found.has(id)) items.set(id, loaded.found.get(id));
      }
    }
    announce(items.size ? "이 기준일에 저장된 메모 " + items.size + "건을 불러왔습니다."
      : "메모는 이 브라우저에 기준일과 검토번호별로 저장됩니다.");
  } catch { announce("저장된 메모를 읽을 수 없습니다. 기존 JSON을 불러올 수 있습니다."); }
  const valuesFor = id => items.get(id) || {assignee:"", reviewStatus:"미확인", nextReviewDate:null};
  function editor(id) {
    const values = valuesFor(id);
    const wrap = document.createElement("div");
    wrap.className = "memo-editor";
    for (const [key, name, type] of [["assignee","담당자","text"], ["reviewStatus","상태","select"], ["nextReviewDate","차기 확인","date"]]) {
      const label = document.createElement("label");
      label.textContent = name;
      const control = document.createElement(type === "select" ? "select" : "input");
      control.setAttribute("aria-label", name + " · " + id);
      control.dataset.note = key;
      if (type === "select") for (const state of fields) control.add(new Option(state, state));
      else control.type = type;
      if (type === "text") control.maxLength = 80;
      control.value = values[key] || "";
      control.addEventListener(type === "text" ? "input" : "change", () => {
        items.set(id, {...valuesFor(id), [key]: key === "nextReviewDate" ? (dateValid(control.value) ? control.value : null) : control.value});
        persist(null, [id]);
        if (key === "reviewStatus" && menu.value) onChange();
      });
      label.append(control);
      wrap.append(label);
    }
    return wrap;
  }
  return {status: id => valuesFor(id).reviewStatus, editor};
};
