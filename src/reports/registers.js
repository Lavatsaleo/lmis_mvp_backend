// Facility registers (South Sudan) filled from the DHIS2 tracker programs,
// in the layout of the paper register books:
//   SAM register  <- OTP           (sheet "SAM Register")
//   MAM register  <- TSFP U5 / PBW (sheets "MAM- U5" and "MAM-PLW")
// One row per child admitted in the period, with the admission, every
// follow-up visit and the discharge. Like the paper book, each sheet page
// holds about 20 children; more children continue on page 2, 3...

const path = require("path");
const ExcelJS = require("exceljs");
const { optionName } = require("../dhis2/tracker");

const TEMPLATE = path.join(__dirname, "..", "..", "templates", "registers", "register-book.xlsx");

// ---------------------------------------------------------------------------
// Sheet layouts (columns as in the register book)
// ---------------------------------------------------------------------------
const LAYOUTS = {
  SAM: {
    sheet: "SAM Register  ",
    title: { cell: "B1", text: "OTP Registration Book" },
    // Row 5 is numbered "1" in the book but most headers are merged down into
    // it, so it cannot hold values: children start on row 6.
    firstRow: 6,
    rows: 20,
    clear: ["A5"],
    ration: /RUTF/i,
    cols: {
      no: "A", reg: "B", admDate: "C", name: "D", caregiver: "E", address: "F", age: "G", sex: "H",
      type: { NEW: "I", RELAPSE: "J", TRANSFER_SC: "K", RETURN_REFERRAL: "L", RETURN_DEFAULTER: "M", TRANSFER_SAME: "N" },
      oedema: "O", muac: "P", weight: "Q", height: "R", whz: "S", ration: "T",
      amoxicillin: "U", measles: "V", antimalarial: "W", soap: "X", bednet: "Y", education: "Z",
      exitDate: "CV", exitWeight: "CW", exitHeight: "CX", exitMuac: "CY", outcome: "CZ", stay: "DA", comments: "DB",
    },
    // Visit 2, 3, ... 13: [date, oedema, weight, MUAC/WHZ, (anthelminth on visit 2), education, ration]
    visits: [
      ["AA", "AB", "AC", "AD", "AE", "AF", "AG"],
      ...["AH", "AN", "AT", "AZ", "BF", "BL", "BR", "BX", "CD", "CJ", "CP"].map((c) => {
        const i = colIndex(c);
        return [c, colName(i + 1), colName(i + 2), colName(i + 3), null, colName(i + 4), colName(i + 5)];
      }),
    ],
    visitFields: ["date", "oedema", "weight", "muacOrWhz", "anthelminth", "education", "ration"],
  },
  MAM_U5: {
    sheet: "MAM- U5",
    title: { cell: "B2", text: "TSFP REGISTER FOR CHILDREN 6-59 MONTHS" },
    firstRow: 7,
    rows: 21,
    ration: /RUSF/i,
    cols: {
      no: "A", reg: "B", admDate: "C", name: "D", caregiver: "E", address: "F", age: "G", sex: "H", gfd: "I",
      type: { NEW: "J", RELAPSE: "K", TRANSFER_SC: "L", RETURN_REFERRAL: "M", RETURN_DEFAULTER: "N", TRANSFER_SAME: "O" },
      muac: "P", weight: "Q", height: "R", whz: "S", ration: "T", measles: "U", vitaminA: "V", soap: "W", bednet: "X", education: "Y",
      exitDate: "BJ", exitWeight: "BK", exitHeight: "BL", exitMuac: "BM", outcome: "BN", stay: "BO", comments: "BP",
    },
    // Visit 2: [date, weight, MUAC/WHZ, ration, anthelminth, education]; visits 3-8 without the anthelminth.
    visits: [
      ["Z", "AA", "AB", "AC", "AD", "AE"],
      ...["AF", "AK", "AP", "AU", "AZ", "BE"].map((c) => {
        const i = colIndex(c);
        return [c, colName(i + 1), colName(i + 2), colName(i + 3), null, colName(i + 4)];
      }),
    ],
    visitFields: ["date", "weight", "muacOrWhz", "ration", "anthelminth", "education"],
  },
  MAM_PLW: {
    sheet: "MAM-PLW",
    title: { cell: "B2", text: "TSFP REGISTER FOR PLW" },
    firstRow: 8,
    rows: 20,
    ration: /RUSF|CSB/i,
    ageInYears: true,
    cols: {
      no: "A", reg: "B", admDate: "C", name: "D", address: "E", age: "F", gfd: "G", muac: "H", hiv: "I",
      type: { NEW: "J", RELAPSE: "K", TRANSFER_SC: "L", RETURN_REFERRAL: "M", RETURN_DEFAULTER: "N" },
      ironFolate: "O", soap: "P", bednet: "Q", education: "R",
      exitDate: "AN", exitMuac: "AO", outcome: "AP", comments: "AQ",
    },
    // Visits 2-8: [date, MUAC, education]
    visits: ["S", "V", "Y", "AB", "AE", "AH", "AK"].map((c) => {
      const i = colIndex(c);
      return [c, colName(i + 1), colName(i + 2)];
    }),
    visitFields: ["date", "muac", "education"],
  },
};

function colIndex(letters) {
  return letters.split("").reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0);
}
function colName(index) {
  let s = "";
  for (let n = index; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// ---------------------------------------------------------------------------
// Reading a child's DHIS2 record
// ---------------------------------------------------------------------------
const ddmmyy = (d) => {
  if (!d) return null;
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return null;
  return `${String(x.getUTCDate()).padStart(2, "0")}/${String(x.getUTCMonth() + 1).padStart(2, "0")}/${String(x.getUTCFullYear()).slice(2)}`;
};
const round1 = (n) => (n === null || n === undefined || n === "" || Number.isNaN(Number(n)) ? null : Math.round(Number(n) * 10) / 10);
const TICK = "✓";
const yes = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v).trim();
  if (/^(true|yes|y|1)$/i.test(s)) return TICK;
  if (/^(false|no|n|0)$/i.test(s)) return null;
  return s;
};

/** Value of the first data element (by name) recorded on a visit, as people read it. */
function valueOf(labels, visit, pattern) {
  if (!visit?.dataValues) return null;
  const names = labels?.dataElements || {};
  for (const [id, value] of Object.entries(visit.dataValues)) {
    if (value === null || value === undefined || value === "") continue;
    const n = typeof names[id] === "string" ? names[id] : names[id]?.name;
    if (n && pattern.test(n)) return optionName(labels, id, value);
  }
  return null;
}
const firstOf = (labels, visits, pattern) => {
  for (const v of visits) {
    const x = valueOf(labels, v, pattern);
    if (x !== null) return x;
  }
  return null;
};

/** Admission type -> register column key. */
function admissionKind(text) {
  const t = String(text || "").toLowerCase();
  if (!t) return null;
  if (/relapse/.test(t)) return "RELAPSE";
  if (/return.*referr|referr.*return/.test(t)) return "RETURN_REFERRAL";
  if (/return.*default|default.*return|readmi/.test(t)) return "RETURN_DEFAULTER";
  if (/transfer/.test(t) && /(sc|itp|stabili|tsfp|otp from sc)/.test(t) && !/other\s+(otp|tsfp)/.test(t)) return "TRANSFER_SC";
  if (/transfer/.test(t)) return "TRANSFER_SAME";
  if (/new/.test(t)) return "NEW";
  return null;
}

/** Discharge outcome -> register code (C, DEF, D, NR, TO). */
function outcomeCode(text) {
  const t = String(text || "").toLowerCase();
  if (!t) return null;
  if (/cured|recovered/.test(t)) return "C";
  if (/default/.test(t)) return "DEF";
  if (/died|death|dead/.test(t)) return "D";
  if (/non.?respon/.test(t)) return "NR";
  if (/transfer|referr|regress|moved/.test(t)) return "TO";
  return null;
}

const muacOrWhz = (v) => (v.muacCm !== null && v.muacCm !== undefined ? round1(v.muacCm) : v.whz !== null && v.whz !== undefined ? `${round1(v.whz)} z` : null);

/** What a visit gave of this register's ration (other commodities are written out). */
function rationAt(v, ration) {
  const items = Array.isArray(v.commodities) ? v.commodities : [];
  const mine = items.filter((g) => ration.test(g.commodity));
  if (mine.length) return mine.reduce((n, g) => n + Number(g.amount || 0), 0);
  if (items.length) return items.map((g) => `${g.commodity} ${g.amount}${g.unit === "kg" ? " kg" : ""}`).join(", ");
  return v.sachets ?? null;
}

/** One child as a register row. */
function rowOf(child, labels, layout) {
  const visits = (child.visits || []).filter((v) => !v.deleted);
  const admission = visits.filter((v) => v.stage === "ADMISSION").sort((a, b) => (a.occurredAt || 0) - (b.occurredAt || 0))[0] || null;
  const followUps = visits
    .filter((v) => v.stage === "FOLLOW_UP" && v.occurredAt && v.status !== "SCHEDULE" && v.status !== "SKIPPED")
    .sort((a, b) => a.occurredAt - b.occurredAt);
  const discharge = visits.filter((v) => v.stage === "DISCHARGE").sort((a, b) => (b.occurredAt || 0) - (a.occurredAt || 0))[0] || null;
  // DHIS2 records the admission measurements on the first follow-up visit.
  const first = followUps[0] || null;
  const later = followUps.slice(1);
  const last = followUps[followUps.length - 1] || null;
  const early = [admission, first].filter(Boolean);

  const ageYears = child.dateOfBirth && child.enrolledAt ? Math.floor((new Date(child.enrolledAt) - new Date(child.dateOfBirth)) / (365.25 * 864e5)) : child.ageMonths !== null ? Math.floor(child.ageMonths / 12) : null;
  const typeText = child.admissionType || valueOf(labels, admission, /type of admission/i);
  const outcomeText = child.outcome || valueOf(labels, discharge, /outcome/i);
  const code = outcomeCode(outcomeText);
  const exitAt = child.outcomeDate || discharge?.occurredAt || null;
  const stay = code === "C" && exitAt && child.enrolledAt ? Math.round((new Date(exitAt) - new Date(child.enrolledAt)) / 864e5) : null;

  return {
    reg: child.patientId,
    admDate: ddmmyy(child.enrolledAt),
    name: child.childName,
    caregiver: child.caregiverName,
    address: [child.addressVillage, child.addressPayam].filter(Boolean).join(", ") || null,
    age: layout.ageInYears ? ageYears : child.ageMonths,
    sex: child.sex ? String(child.sex).charAt(0).toUpperCase() : null,
    type: admissionKind(typeText),
    typeText,
    gfd: yes(firstOf(labels, early, /\bGFD\b|general food/i)),
    oedema: first?.oedema || valueOf(labels, first, /oedema/i),
    muac: round1(first?.muacCm),
    weight: round1(first?.weightKg),
    height: round1(first?.heightCm),
    whz: round1(first?.whz),
    ration: first ? rationAt(first, layout.ration) : null,
    amoxicillin: yes(firstOf(labels, early, /amoxicillin/i)),
    measles: yes(firstOf(labels, early, /measles/i)),
    antimalarial: yes(firstOf(labels, early, /antimalaria/i)),
    vitaminA: yes(firstOf(labels, early, /vitamin\s*a/i)),
    soap: firstOf(labels, early, /soap/i),
    bednet: yes(firstOf(labels, early, /bed\s*net|LLIN/i)),
    education: yes(firstOf(labels, early, /education/i)),
    hiv: firstOf(labels, early, /hiv/i),
    ironFolate: yes(firstOf(labels, early, /iron|folate|folic/i)),
    visits: later.map((v) => ({
      date: ddmmyy(v.occurredAt),
      oedema: v.oedema || valueOf(labels, v, /oedema/i),
      weight: round1(v.weightKg),
      muac: round1(v.muacCm),
      muacOrWhz: muacOrWhz(v),
      anthelminth: yes(valueOf(labels, v, /albendazole|mebendazole|anthelm/i)),
      education: yes(valueOf(labels, v, /education/i)),
      ration: rationAt(v, layout.ration),
    })),
    exitDate: outcomeText ? ddmmyy(exitAt) : null,
    exitWeight: outcomeText && last ? round1(last.weightKg) : null,
    exitHeight: outcomeText && last ? round1(last.heightCm) : null,
    exitMuac: outcomeText && last ? (layout.ageInYears ? round1(last.muacCm) : muacOrWhz(last)) : null,
    outcome: code,
    stay,
    comments: outcomeText && (!code || code === "TO") ? outcomeText : null,
  };
}

// ---------------------------------------------------------------------------
// Writing the workbook
// ---------------------------------------------------------------------------
function copySheet(out, template, name) {
  const ws = out.addWorksheet(name);
  // exceljs drops merged cells when copying a model: copy without them, then merge again.
  ws.model = Object.assign({}, template.model, { name, merges: [] });
  for (const m of template.model.merges) ws.mergeCells(m);
  return ws;
}

function fillPage(ws, layout, rows, startNumber) {
  const c = layout.cols;
  for (const cell of layout.clear || []) ws.getCell(cell).value = null;
  for (let i = 0; i < layout.rows; i += 1) {
    const r = layout.firstRow + i;
    const set = (col, value) => {
      if (col && value !== null && value !== undefined && value !== "") ws.getCell(`${col}${r}`).value = value;
    };
    ws.getCell(`${c.no}${r}`).value = startNumber + i;
    const row = rows[i];
    if (!row) continue;
    set(c.reg, row.reg);
    set(c.admDate, row.admDate);
    set(c.name, row.name);
    set(c.caregiver, row.caregiver);
    set(c.address, row.address);
    set(c.age, row.age);
    set(c.sex, row.sex);
    set(c.gfd, row.gfd);
    if (row.type && c.type[row.type]) set(c.type[row.type], TICK);
    for (const k of ["oedema", "muac", "weight", "height", "whz", "ration", "amoxicillin", "measles", "antimalarial", "vitaminA", "soap", "bednet", "education", "hiv", "ironFolate"]) set(c[k], row[k]);
    layout.visits.forEach((cols, vi) => {
      const v = row.visits[vi];
      if (!v) return;
      layout.visitFields.forEach((field, fi) => set(cols[fi], v[field]));
    });
    for (const k of ["exitDate", "exitWeight", "exitHeight", "exitMuac", "outcome", "stay"]) set(c[k], row[k]);
    // Visits beyond the register's columns, and admission types without a column, go in the comments.
    const extra = [];
    if (row.visits.length > layout.visits.length) extra.push(`${row.visits.length - layout.visits.length} more visit(s) after visit ${layout.visits.length + 1}`);
    if (row.typeText && !row.type) extra.push(`Admission: ${row.typeText}`);
    set(c.comments, [row.comments, ...extra].filter(Boolean).join("; "));
  }
}

/**
 * Build a register workbook.
 * @param {"SAM"|"MAM"} kind
 * @param {{ siteName, period, sheets: [{ layoutKey, children, labels, missing }] }} data
 */
async function buildRegister(kind, data) {
  const template = new ExcelJS.Workbook();
  await template.xlsx.readFile(TEMPLATE);
  const out = new ExcelJS.Workbook();
  out.creator = "Anchor";
  out.created = new Date();
  for (const part of data.sheets) {
    const layout = LAYOUTS[part.layoutKey];
    const src = template.getWorksheet(layout.sheet);
    const rows = part.children.map((ch) => rowOf(ch, part.labels, layout));
    const pages = Math.max(1, Math.ceil(rows.length / layout.rows));
    const short = { SAM: "SAM", MAM_U5: "MAM U5", MAM_PLW: "MAM PLW" }[part.layoutKey];
    for (let p = 0; p < pages; p += 1) {
      const ws = copySheet(out, src, pages > 1 ? `${short} p${p + 1}` : short);
      const note = part.missing ? " (program not set up in Anchor)" : "";
      ws.getCell(layout.title.cell).value = `${layout.title.text} · ${data.siteName} · admitted ${data.period}${pages > 1 ? ` · page ${p + 1} of ${pages}` : ""}${note}`;
      fillPage(ws, layout, rows.slice(p * layout.rows, (p + 1) * layout.rows), p * layout.rows + 1);
    }
  }
  return out;
}

module.exports = { buildRegister, rowOf, outcomeCode, admissionKind, LAYOUTS };
