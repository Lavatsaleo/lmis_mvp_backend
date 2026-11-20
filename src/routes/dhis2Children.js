// Children copied from DHIS2 tracker programs (OTP, ...), for support officers
// comparing patient-level data with facility registers. Read-only.
//
//   GET /api/dhis2-children/programs?implementationId=
//   GET /api/dhis2-children/sites?implementationId=&programId=
//   GET /api/dhis2-children?programId=&orgUnit=&status=&q=&enrolledFrom=&enrolledTo=&visitFrom=&visitTo=&page=&pageSize=
//   GET /api/dhis2-children/export.csv?...same filters...&level=children|visits
//   GET /api/dhis2-children/:id

const express = require("express");

const prisma = require("../lib/prisma");
const { requireAuth } = require("../middleware/auth");
const { isSuperAdmin, countryWideImplementationId, locationWithDescendants, hasSection } = require("../auth/access");
const { audit } = require("../auth/audit");
const { optionName } = require("../dhis2/tracker");
const { siteMatcher } = require("../dhis2/siteMatch");
const { Prisma } = require("@prisma/client");
const { buildRegister } = require("../reports/registers");

const router = express.Router();
router.use(requireAuth);
// Sections: the programme map needs "Outcomes", everything else the Digital
// register ("Clinical"); the program list serves both.
router.use((req, res, next) => {
  const path = req.path.replace(/\/+$/, "");
  const section = path === "/map" ? "OUTCOMES" : path === "/programs" ? null : "CLINICAL";
  if (section && !hasSection(req.user, section)) return res.status(403).json({ message: "Your account cannot open this section" });
  if (!section && !hasSection(req.user, "CLINICAL") && !hasSection(req.user, "OUTCOMES")) return res.status(403).json({ message: "Your account cannot open this section" });
  return next();
});

const DAY = 86400000;
const startOfTodayUtc = () => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
};

// Research programs (trials and sample collection: OTP RCT, RAMP RCT, RAMP RCT
// (Non Response), Specimen / Sample collection) are listed on the Research
// register, not the Digital register, and only for users allowed to see research.
const isResearchProgram = (p) => /\bRCT\b|non.?respon|specimen|sample/i.test(`${p.code} ${p.name}`);
const canSeeResearch = (u) => hasSection(u, "RESEARCH");

/** What this user may see: a where-fragment, or null for nothing. */
async function childScope(req) {
  const area = await areaScope(req);
  if (!area || canSeeResearch(req.user)) return area;
  const programs = await prisma.dhis2TrackerProgram.findMany({ select: { id: true, code: true, name: true } });
  const hidden = programs.filter(isResearchProgram).map((p) => p.id);
  return hidden.length ? { ...area, programConfigId: { notIn: hidden } } : area;
}

/** The sites this user may see. */
async function areaScope(req) {
  const u = req.user;
  if (isSuperAdmin(u)) return req.query.implementationId ? { implementationId: String(req.query.implementationId) } : {};
  // An area: its Anchor sites, and DHIS2 sites of its counties not in Anchor.
  if (u.area) {
    return {
      implementationId: u.implementationId || "__none__",
      OR: [{ facilityId: { in: u.area.locationIds } }, ...(u.area.countyNames.length ? [{ countyName: { in: u.area.countyNames } }] : [])],
    };
  }
  const countryId = countryWideImplementationId(u);
  if (countryId) return { implementationId: countryId };
  if (u.facilityType === "WAREHOUSE" && u.facilityId) {
    return { facilityId: { in: await locationWithDescendants(u.facilityId) } };
  }
  if (u.facilityId && ["FACILITY_OFFICER", "VIEWER"].includes(u.role)) return { facilityId: u.facilityId };
  return null;
}

const dayStart = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? new Date(`${v}T00:00:00Z`) : null);
const dayEnd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? new Date(`${v}T23:59:59.999Z`) : null);

/** Status filters, in plain words. */
function statusWhere(status) {
  const today = startOfTodayUtc();
  switch (String(status || "").toUpperCase()) {
    case "IN_TREATMENT":
      return { outcome: null, enrollmentStatus: "ACTIVE" };
    case "MISSED":
      return { outcome: null, enrollmentStatus: "ACTIVE", nextVisitDate: { lt: today } };
    case "DISCHARGED":
      return { OR: [{ outcome: { not: null } }, { enrollmentStatus: "COMPLETED" }] };
    case "CANCELLED":
      return { enrollmentStatus: "CANCELLED" };
    case "":
      return {};
    default:
      return { outcome: String(status) };
  }
}

async function buildWhere(req) {
  const scope = await childScope(req);
  if (!scope) return null;
  const q = req.query;
  const and = [{ deleted: false }, scope];
  if (q.programId) and.push({ programConfigId: String(q.programId) });
  if (q.county) and.push({ countyName: String(q.county) });
  if (q.orgUnit) and.push({ orgUnitUid: String(q.orgUnit) });
  if (q.status) and.push(statusWhere(q.status));
  const ef = dayStart(q.enrolledFrom);
  const et = dayEnd(q.enrolledTo);
  if (ef || et) and.push({ enrolledAt: { ...(ef ? { gte: ef } : {}), ...(et ? { lte: et } : {}) } });
  const vf = dayStart(q.visitFrom);
  const vt = dayEnd(q.visitTo);
  if (vf || vt) {
    and.push({ visits: { some: { deleted: false, status: { in: ["ACTIVE", "COMPLETED"] }, occurredAt: { ...(vf ? { gte: vf } : {}), ...(vt ? { lte: vt } : {}) } } } });
  }
  const term = String(q.q || "").trim();
  if (term) and.push({ OR: [{ childName: { contains: term } }, { patientId: { contains: term } }, { caregiverName: { contains: term } }] });
  return { AND: and };
}

const childSelect = {
  id: true,
  programConfigId: true,
  patientId: true,
  childName: true,
  caregiverName: true,
  sex: true,
  dateOfBirth: true,
  ageMonths: true,
  addressPayam: true,
  addressVillage: true,
  orgUnitUid: true,
  orgUnitName: true,
  orgUnitParentName: true,
  countyName: true,
  facilityId: true,
  enrolledAt: true,
  enrollmentStatus: true,
  admissionType: true,
  outcome: true,
  outcomeDate: true,
  visitCount: true,
  lastVisitDate: true,
  nextVisitDate: true,
  sachetsTotal: true,
  commodityTotals: true,
  lastWeightKg: true,
  lastMuacCm: true,
  lastWhz: true,
  enrollmentUid: true,
  trackedEntityUid: true,
};

/** "RUTF 130 sachets · CSB++ 4.5 kg" */
const givenText = (items) => (items || []).map((g) => `${g.commodity} ${Number(g.amount).toLocaleString("en")} ${g.unit}`).join(" · ");

/** Plain status of one child for the list. */
function statusOf(c) {
  if (c.outcome) return c.outcome;
  if (c.enrollmentStatus === "CANCELLED") return "Cancelled";
  if (c.enrollmentStatus === "COMPLETED") return "Discharged";
  if (c.nextVisitDate && c.nextVisitDate < startOfTodayUtc()) return "Missed appointment";
  return "In treatment";
}

const fail = (res, err) => {
  console.error(err);
  return res.status(500).json({ message: "Server error", error: String(err.message || err) });
};

router.get("/programs", async (req, res) => {
  try {
    const scope = await childScope(req);
    if (!scope) return res.json([]);
    const implWhere = scope.implementationId ? { implementationId: scope.implementationId } : isSuperAdmin(req.user) ? {} : { implementationId: req.user.implementationId || "__none__" };
    const research = canSeeResearch(req.user);
    const programs = (await prisma.dhis2TrackerProgram.findMany({ where: implWhere, orderBy: { code: "asc" } })).filter((p) => research || !isResearchProgram(p));
    const counts = await prisma.dhis2Child.groupBy({ by: ["programConfigId"], where: { AND: [{ deleted: false }, scope] }, _count: { _all: true } });
    const byProgram = new Map(counts.map((c) => [c.programConfigId, c._count._all]));
    return res.json(
      programs
        .filter((p) => p.enabled || byProgram.get(p.id))
        .map((p) => ({ id: p.id, implementationId: p.implementationId, code: p.code, name: p.name, commodity: p.commodity, research: isResearchProgram(p), children: byProgram.get(p.id) || 0, lastPullAt: p.lastPullAt, startDate: p.startDate }))
    );
  } catch (err) {
    return fail(res, err);
  }
});

router.get("/sites", async (req, res) => {
  try {
    const scope = await childScope(req);
    if (!scope) return res.json([]);
    const where = { AND: [{ deleted: false }, scope, ...(req.query.programId ? [{ programConfigId: String(req.query.programId) }] : [])] };
    const rows = await prisma.dhis2Child.groupBy({
      by: ["orgUnitUid", "orgUnitName", "orgUnitParentName", "countyName", "facilityId"],
      where,
      _count: { _all: true },
    });
    return res.json(
      rows
        .map((r) => ({ orgUnitUid: r.orgUnitUid, name: r.orgUnitName, payam: r.orgUnitParentName, county: r.countyName, inAnchor: !!r.facilityId, children: r._count._all }))
        .sort((a, b) => String(a.county || "").localeCompare(String(b.county || "")) || String(a.name).localeCompare(String(b.name)))
    );
  } catch (err) {
    return fail(res, err);
  }
});

router.get("/", async (req, res) => {
  try {
    const where = await buildWhere(req);
    if (!where) return res.status(403).json({ message: "Your account cannot view children" });
    const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize) || 50));
    const page = Math.max(1, Number(req.query.page) || 1);
    const today = startOfTodayUtc();
    const [total, rows, sachets, inTreatment, missed, outcomes] = await Promise.all([
      prisma.dhis2Child.count({ where }),
      prisma.dhis2Child.findMany({
        where,
        select: childSelect,
        orderBy: [{ enrolledAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.dhis2Child.aggregate({ where, _sum: { sachetsTotal: true, visitCount: true } }),
      prisma.dhis2Child.count({ where: { AND: [where, { outcome: null, enrollmentStatus: "ACTIVE" }] } }),
      prisma.dhis2Child.count({ where: { AND: [where, { outcome: null, enrollmentStatus: "ACTIVE", nextVisitDate: { lt: today } }] } }),
      prisma.dhis2Child.groupBy({ by: ["outcome"], where: { AND: [where, { outcome: { not: null } }] }, _count: { _all: true } }),
    ]);
    const vf = dayStart(req.query.visitFrom);
    const vt = dayEnd(req.query.visitTo);
    const givenRows = await prisma.dhis2VisitCommodity.groupBy({
      by: ["commodity", "unit"],
      where: { child: where, ...(vf || vt ? { occurredAt: { ...(vf ? { gte: vf } : {}), ...(vt ? { lte: vt } : {}) } } : {}) },
      _sum: { amount: true },
      _count: { _all: true },
    });
    return res.json({
      total,
      page,
      pageSize,
      rows: rows.map((c) => ({ ...c, status: statusOf(c) })),
      summary: {
        children: total,
        inTreatment,
        missed,
        discharged: outcomes.reduce((n, o) => n + o._count._all, 0),
        outcomes: outcomes.map((o) => ({ outcome: o.outcome, children: o._count._all })).sort((a, b) => b.children - a.children),
        sachets: sachets._sum.sachetsTotal || 0,
        visits: sachets._sum.visitCount || 0,
        // Given, per commodity and unit (units are never added together).
        given: givenRows
          .map((g) => ({ commodity: g.commodity, unit: g.unit, amount: Math.round((g._sum.amount || 0) * 100) / 100, visits: g._count._all }))
          .sort((a, b) => a.commodity.localeCompare(b.commodity)),
      },
    });
  } catch (err) {
    return fail(res, err);
  }
});

const csvCell = (v) => {
  if (v === null || v === undefined) return "";
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// Exports carry no personal identifiers: only the Patient ID identifies a child
// (no child or caregiver names, date of birth or home address). Names stay on
// screen, for register checks, but never leave Anchor in a file.
router.get("/export.csv", async (req, res) => {
  try {
    const where = await buildWhere(req);
    if (!where) return res.status(403).json({ message: "Your account cannot view children" });
    const visitsLevel = req.query.level === "visits";
    const children = await prisma.dhis2Child.findMany({
      where,
      select: { ...childSelect, programConfig: { select: { code: true, commodity: true } }, ...(visitsLevel ? { visits: { where: { deleted: false }, orderBy: { occurredAt: "asc" } } } : {}) },
      orderBy: [{ orgUnitName: "asc" }, { enrolledAt: "asc" }],
      take: 50000,
    });
    const lines = [];
    if (visitsLevel) {
      lines.push(["Program", "Site", "Payam", "County", "Patient ID", "Sex", "Age at admission (months)", "Visit type", "Status", "Date", "Scheduled", "Weight (kg)", "Height (cm)", "MUAC (cm)", "WHZ", "Oedema", "Treatment given", "Commodity", "Amount", "Unit", "Nutrition status", "Visit status", "Next visit", "Outcome"].join(","));
      for (const c of children) {
        for (const v of c.visits) {
          lines.push(
            [c.programConfig.code, c.orgUnitName, c.orgUnitParentName, c.countyName, c.patientId, c.sex, c.ageMonths, v.stage, v.status, v.occurredAt, v.scheduledAt, v.weightKg, v.heightCm, v.muacCm, v.whz, v.oedema, v.treatment, (v.commodities || [])[0]?.commodity, (v.commodities || [])[0]?.amount, (v.commodities || [])[0]?.unit, v.nutritionStatus, v.visitStatus, v.nextVisitDate, v.outcome]
              .map(csvCell)
              .join(",")
          );
        }
      }
    } else {
      lines.push(["Program", "Site", "Payam", "County", "Patient ID", "Sex", "Age at admission (months)", "Admitted", "Admission type", "Visits", "Last visit", "Next visit", "Status", "Outcome date", "Given in total", "Last weight (kg)", "Last MUAC (cm)", "Last WHZ"].join(","));
      for (const c of children) {
        lines.push(
          [c.programConfig.code, c.orgUnitName, c.orgUnitParentName, c.countyName, c.patientId, c.sex, c.ageMonths, c.enrolledAt, c.admissionType, c.visitCount, c.lastVisitDate, c.nextVisitDate, statusOf(c), c.outcomeDate, givenText(c.commodityTotals), c.lastWeightKg, c.lastMuacCm, c.lastWhz]
            .map(csvCell)
            .join(",")
        );
      }
    }
    await audit(req, {
      action: "CHILDREN_EXPORTED",
      targetType: "IMPLEMENTATION",
      target: { id: req.query.implementationId || req.user.implementationId || "all", name: "DHIS2 children" },
      // The country exported (not the Super Admin's own), so the entry shows in that country's audit log.
      implementationId: (req.user.role === "SUPER_ADMIN" ? req.query.implementationId : req.user.implementationId) || null,
      details: { level: visitsLevel ? "visits" : "children", children: children.length, filters: { ...req.query, q: req.query.q ? "(search)" : undefined } },
    });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="children-${visitsLevel ? "visits" : "list"}-${new Date().toISOString().slice(0, 10)}.csv"`);
    // BOM so Excel opens names with accents correctly.
    return res.send("﻿" + lines.join("\r\n"));
  } catch (err) {
    return fail(res, err);
  }
});

// ---------------------------------------------------------------------------
// GET /api/dhis2-children/map?implementationId=&programIds=a,b&from=&to=
// Workload and results per site for the programme map: admissions in the
// period, children in treatment now, discharges by outcome in the period and
// commodities given in the period, with each site's coordinates.
// ---------------------------------------------------------------------------
// Order matters: the first group that matches wins.
const OUTCOME_GROUPS = [
  // Enrolled by mistake: not a programme result, left out of the rates.
  ["incorrect", /incorrect|wrong(ly)? (enrol|admit)/i],
  // RAMP (after treatment): sustained recovery or relapse.
  ["sustained", /sustained/i],
  ["relapsed", /relapse/i],
  ["cured", /cured|recovered/i],
  ["died", /died|death|dead/i],
  ["defaulted", /default|lost to follow/i],
  ["nonResponse", /non.?respon/i],
  // Hospitalised: referred to the SC / hospital, or back to OTP (regressed).
  ["referred", /referr|hospital|transfer(red)? to sc|t-sc|regress/i],
];
const outcomeGroup = (o) => OUTCOME_GROUPS.find(([, re]) => re.test(String(o || "")))?.[0] || "otherExits";

router.get("/map", async (req, res) => {
  try {
    const scope = await childScope(req);
    if (!scope) return res.status(403).json({ message: "Your account cannot view children" });
    const implWhere = scope.implementationId ? { implementationId: scope.implementationId } : isSuperAdmin(req.user) ? {} : { implementationId: req.user.implementationId || "__none__" };
    const programs = (await prisma.dhis2TrackerProgram.findMany({ where: implWhere, select: { id: true, code: true, name: true, implementationId: true }, orderBy: { code: "asc" } })).filter(
      (p) => canSeeResearch(req.user) || !isResearchProgram(p)
    );
    const wanted = String(req.query.programIds || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    const programIds = wanted.length ? programs.filter((p) => wanted.includes(p.id)).map((p) => p.id) : programs.map((p) => p.id);
    const from = dayStart(req.query.from);
    const to = dayEnd(req.query.to);
    const inPeriod = from || to ? { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } : null;
    const base = { AND: [{ deleted: false }, scope, { programConfigId: { in: programIds } }] };
    const today = startOfTodayUtc();

    const by = ["orgUnitUid", "programConfigId"];
    const [meta, admissions, active, missed, exits] = await Promise.all([
      prisma.dhis2Child.groupBy({ by: ["orgUnitUid", "orgUnitName", "orgUnitParentName", "countyName", "facilityId"], where: base, _count: { _all: true } }),
      prisma.dhis2Child.groupBy({ by, where: { AND: [base, ...(inPeriod ? [{ enrolledAt: inPeriod }] : [])] }, _count: { _all: true } }),
      prisma.dhis2Child.groupBy({ by, where: { AND: [base, { outcome: null, enrollmentStatus: "ACTIVE" }] }, _count: { _all: true } }),
      prisma.dhis2Child.groupBy({ by, where: { AND: [base, { outcome: null, enrollmentStatus: "ACTIVE", nextVisitDate: { lt: today } }] }, _count: { _all: true } }),
      prisma.dhis2Child.groupBy({ by: [...by, "outcome"], where: { AND: [base, { outcome: { not: null } }, ...(inPeriod ? [{ outcomeDate: inPeriod }] : [])] }, _count: { _all: true } }),
    ]);

    // Commodities given in the period, per site and program.
    const scopeSql = [];
    if (scope.implementationId) scopeSql.push(Prisma.sql`c.implementationId = ${scope.implementationId}`);
    if (req.user.area) {
      const { locationIds, countyNames } = req.user.area;
      const parts = [locationIds.length ? Prisma.sql`c.facilityId IN (${Prisma.join(locationIds)})` : Prisma.sql`1 = 0`];
      if (countyNames.length) parts.push(Prisma.sql`c.countyName IN (${Prisma.join(countyNames)})`);
      scopeSql.push(Prisma.sql`(${Prisma.join(parts, " OR ")})`);
    }
    if (scope.facilityId?.in) scopeSql.push(scope.facilityId.in.length ? Prisma.sql`c.facilityId IN (${Prisma.join(scope.facilityId.in)})` : Prisma.sql`1 = 0`);
    else if (typeof scope.facilityId === "string") scopeSql.push(Prisma.sql`c.facilityId = ${scope.facilityId}`);
    const given = programIds.length
      ? await prisma.$queryRaw`
          SELECT c.orgUnitUid AS orgUnitUid, c.programConfigId AS programConfigId, g.commodity AS commodity, g.unit AS unit, SUM(g.amount) AS amount
          FROM \`Dhis2VisitCommodity\` g JOIN \`Dhis2Child\` c ON c.id = g.childId
          WHERE c.deleted = false AND c.programConfigId IN (${Prisma.join(programIds)})
            ${scopeSql.length ? Prisma.sql`AND ${Prisma.join(scopeSql, " AND ")}` : Prisma.empty}
            ${from ? Prisma.sql`AND g.occurredAt >= ${from}` : Prisma.empty}
            ${to ? Prisma.sql`AND g.occurredAt <= ${to}` : Prisma.empty}
          GROUP BY c.orgUnitUid, c.programConfigId, g.commodity, g.unit`
      : [];

    // Coordinates from the GPS list, matched by name.
    const implIds = [...new Set(programs.map((p) => p.implementationId))];
    const mapSites = await prisma.mapSite.findMany({ where: { implementationId: { in: implIds.length ? implIds : [scope.implementationId || "__none__"] } } });
    const match = siteMatcher(mapSites);

    const sites = new Map();
    for (const m of meta) {
      const prev = sites.get(m.orgUnitUid);
      if (prev) continue;
      const loc = match(m.orgUnitName, m.countyName);
      sites.set(m.orgUnitUid, {
        key: m.orgUnitUid,
        name: m.orgUnitName,
        payam: m.orgUnitParentName,
        county: (m.countyName || loc?.county || "").replace(/\s+county$/i, "") || null,
        state: loc?.state || null,
        latitude: loc?.latitude ?? null,
        longitude: loc?.longitude ?? null,
        gpsName: loc?.name || null,
        issues: loc?.issues || null,
        inAnchor: !!m.facilityId,
        programs: {},
        given: [],
      });
    }
    const slot = (orgUnitUid, programConfigId) => {
      const site = sites.get(orgUnitUid);
      if (!site) return null;
      site.programs[programConfigId] = site.programs[programConfigId] || { admissions: 0, inTreatment: 0, missed: 0, cured: 0, died: 0, defaulted: 0, nonResponse: 0, referred: 0, sustained: 0, relapsed: 0, incorrect: 0, otherExits: 0 };
      return site.programs[programConfigId];
    };
    for (const r of admissions) { const x = slot(r.orgUnitUid, r.programConfigId); if (x) x.admissions = r._count._all; }
    for (const r of active) { const x = slot(r.orgUnitUid, r.programConfigId); if (x) x.inTreatment = r._count._all; }
    for (const r of missed) { const x = slot(r.orgUnitUid, r.programConfigId); if (x) x.missed = r._count._all; }
    for (const r of exits) { const x = slot(r.orgUnitUid, r.programConfigId); if (x) x[outcomeGroup(r.outcome)] += r._count._all; }
    for (const r of given) {
      const site = sites.get(r.orgUnitUid);
      if (site) site.given.push({ programConfigId: r.programConfigId, commodity: r.commodity, unit: r.unit, amount: Math.round(Number(r.amount) * 100) / 100 });
    }

    // GPS-list sites with no records yet (country-wide views only).
    const usedGps = new Set([...sites.values()].map((x) => x.gpsName).filter(Boolean));
    const countryWide = !scope.facilityId && !req.user.area;
    const idleSites = countryWide
      ? mapSites.filter((m) => !usedGps.has(m.name)).map((m) => ({ name: m.name, state: m.state, county: m.county, payam: m.payam, latitude: m.latitude, longitude: m.longitude, issues: m.issues }))
      : [];

    return res.json({
      period: { from: req.query.from || null, to: req.query.to || null },
      programs: programs.map(({ id, code, name }) => ({ id, code, name, selected: programIds.includes(id) })),
      sites: [...sites.values()],
      idleSites,
      gpsIssues: countryWide ? mapSites.filter((m) => Array.isArray(m.issues) && m.issues.length).map((m) => ({ name: m.name, county: m.county, issues: m.issues })) : [],
    });
  } catch (err) {
    return fail(res, err);
  }
});

// ---------------------------------------------------------------------------
// GET /api/dhis2-children/registers/:kind?site=<orgUnitUid>&from=&to=&implementationId=
// The facility register (SAM from OTP, MAM from TSFP U5 / PBW) for one site, as
// the Excel register book: children admitted in the period with every visit and
// the discharge. It carries names, like the paper book; each download is audited.
// ---------------------------------------------------------------------------
const REGISTER_PROGRAMS = {
  // Which tracker programs fill which sheet (by program code or name).
  SAM: [["SAM", (p) => /\b(OTP|SAM)\b/i.test(`${p.code} ${p.name}`) && !/TSFP/i.test(`${p.code} ${p.name}`)]],
  MAM: [
    ["MAM_U5", (p) => /TSFP/i.test(`${p.code} ${p.name}`) && !/PBW|PLW|pregnan|lactat/i.test(`${p.code} ${p.name}`)],
    ["MAM_PLW", (p) => /PBW|PLW|pregnan|lactat/i.test(`${p.code} ${p.name}`)],
  ],
};

router.get("/registers/:kind", async (req, res) => {
  try {
    const kind = String(req.params.kind || "").toUpperCase().replace(/\.XLSX$/, "");
    if (!REGISTER_PROGRAMS[kind]) return res.status(404).json({ message: "Unknown register (use sam or mam)" });
    const scope = await childScope(req);
    if (!scope) return res.status(403).json({ message: "Your account cannot view children" });
    const site = String(req.query.site || "").trim();
    if (!site) return res.status(400).json({ message: "Choose the site" });
    const from = dayStart(req.query.from);
    const to = dayEnd(req.query.to);
    if (!from || !to) return res.status(400).json({ message: "Choose the admission period (from and to)" });

    // The site's country, within what this user may see.
    const any = await prisma.dhis2Child.findFirst({ where: { AND: [{ deleted: false }, scope, { orgUnitUid: site }] }, select: { implementationId: true, orgUnitName: true } });
    if (!any) return res.status(404).json({ message: "No children from this site" });
    const programs = await prisma.dhis2TrackerProgram.findMany({ where: { implementationId: any.implementationId }, select: { id: true, code: true, name: true, labels: true } });

    const sheets = [];
    for (const [layoutKey, matches] of REGISTER_PROGRAMS[kind]) {
      const mine = programs.filter(matches);
      const children = mine.length
        ? await prisma.dhis2Child.findMany({
            where: { AND: [{ deleted: false }, scope, { orgUnitUid: site, programConfigId: { in: mine.map((p) => p.id) }, enrolledAt: { gte: from, lte: to } }] },
            include: { visits: { where: { deleted: false }, orderBy: { occurredAt: "asc" } } },
            orderBy: [{ enrolledAt: "asc" }, { patientId: "asc" }],
          })
        : [];
      // One program per sheet in practice; labels of the first serve the sheet.
      sheets.push({ layoutKey, children, labels: mine[0]?.labels || {}, missing: !mine.length });
    }

    const fmt = (d) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
    const wb = await buildRegister(kind, { siteName: any.orgUnitName || site, period: `${fmt(from)} to ${fmt(to)}`, sheets });
    await audit(req, {
      action: "REGISTER_DOWNLOADED",
      targetType: "IMPLEMENTATION",
      target: { id: any.implementationId, name: `${kind} register` },
      implementationId: any.implementationId,
      details: { register: kind, site: any.orgUnitName || site, from: req.query.from, to: req.query.to, children: sheets.reduce((n, s) => n + s.children.length, 0) },
    });
    const safe = String(any.orgUnitName || site).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${kind}-register-${safe}-${req.query.from}-to-${req.query.to}.xlsx"`);
    await wb.xlsx.write(res);
    return res.end();
  } catch (err) {
    return fail(res, err);
  }
});

// ---------------------------------------------------------------------------
// A child's visits for the screen: in order, numbered, with the next visit and
// every recorded field grouped by the sections of the DHIS2 form.
// ---------------------------------------------------------------------------
const STAGE_RANK = { ADMISSION: 0, FOLLOW_UP: 1, OTHER: 1, DISCHARGE: 2 };
const isDone = (v) => ["ACTIVE", "COMPLETED"].includes(String(v.status || "").toUpperCase()) && !!v.occurredAt;
const whenOf = (v) => (isDone(v) ? v.occurredAt : v.scheduledAt || v.occurredAt);

function visitsForScreen(visits, labels, mapping) {
  const deNames = labels?.dataElements || {};
  const stageNames = labels?.stages || {};
  const roles = mapping?.dataElements || {};
  // Fields already shown as columns of the visit row (not repeated below it).
  const inRow = new Set(["weight", "height", "muac", "whz", "oedema", "nutritionStatus", "visitStatus", "nextVisit", "outcome", "sachets", "treatment"].flatMap((r) => roles[r] || []));
  for (const q of mapping?.quantities || []) inRow.add(q.id);
  for (const [id, name] of Object.entries(deNames)) if (/^visit number$/i.test(String(name).trim())) inRow.add(id);
  const visitNumberIds = Object.entries(deNames).filter(([, n]) => /^visit number$/i.test(String(n).trim())).map(([id]) => id);

  // Admission first, discharge last, everything else by date (appointments
  // included, on their due date).
  const time = (d) => (d ? new Date(d).getTime() : Number.MAX_SAFE_INTEGER);
  const ordered = [...visits].sort((a, b) => {
    const ra = a.stage === "ADMISSION" ? -1 : a.stage === "DISCHARGE" && isDone(a) ? 1 : 0;
    const rb = b.stage === "ADMISSION" ? -1 : b.stage === "DISCHARGE" && isDone(b) ? 1 : 0;
    return ra - rb || time(whenOf(a)) - time(whenOf(b)) || (STAGE_RANK[a.stage] ?? 1) - (STAGE_RANK[b.stage] ?? 1);
  });

  // Visit numbers: one per date of an attended follow-up; 0 when the first is on
  // the admission day (as the DHIS2 form counts). DHIS2's own number wins.
  const admissionDay = ordered.find((v) => v.stage === "ADMISSION" && v.occurredAt)?.occurredAt?.getTime();
  const days = [...new Set(ordered.filter((v) => isDone(v) && v.stage !== "ADMISSION" && v.stage !== "DISCHARGE").map((v) => v.occurredAt.getTime()))].sort((a, b) => a - b);
  const offset = days.length && admissionDay !== undefined && days[0] <= admissionDay ? 0 : 1;

  return ordered.map((v, i) => {
    const done = isDone(v);
    const treatmentVisit = done && v.stage !== "ADMISSION" && v.stage !== "DISCHARGE";
    const recorded = visitNumberIds.map((id) => v.dataValues?.[id]).find((x) => x !== undefined && x !== null && x !== "");
    // Next visit: the date given at the visit, else the next appointment or visit after it.
    let nextVisitDate = v.nextVisitDate;
    if (treatmentVisit && !nextVisitDate) {
      const later = ordered.slice(i + 1).find((x) => x.stage !== "ADMISSION" && x.stage !== "DISCHARGE" && whenOf(x) && whenOf(x) > v.occurredAt);
      nextVisitDate = later ? whenOf(later) : null;
    }
    // Fields in the form's sections; values outside them under "Other".
    const values = v.dataValues || {};
    const shown = (id) => values[id] !== undefined && values[id] !== null && values[id] !== "" && !inRow.has(id);
    const field = (id) => ({ name: deNames[id] || id, value: optionName(labels, id, values[id]) });
    const formSections = labels?.sections?.[v.programStageUid];
    let sections;
    if (formSections) {
      const placed = new Set(formSections.flatMap((x) => x.dataElements));
      sections = formSections.map((x) => ({ name: x.name, fields: x.dataElements.filter(shown).map(field) }));
      const extra = Object.keys(values).filter((id) => !placed.has(id) && shown(id));
      if (extra.length) sections.push({ name: "Other", fields: extra.map(field) });
    } else {
      sections = [{ name: "", fields: Object.keys(values).filter(shown).map(field).sort((a, b) => a.name.localeCompare(b.name)) }];
    }
    return {
      ...v,
      dataValues: undefined,
      stageName: stageNames[v.programStageUid] || v.stage,
      done,
      visitNumber: treatmentVisit ? (recorded !== undefined ? Number(recorded) : days.indexOf(v.occurredAt.getTime()) + offset) : null,
      nextVisitDate,
      sections: sections.filter((x) => x.fields.length),
    };
  });
}

router.get("/:id", async (req, res) => {
  try {
    const scope = await childScope(req);
    if (!scope) return res.status(403).json({ message: "Your account cannot view children" });
    const child = await prisma.dhis2Child.findFirst({
      where: { AND: [{ id: String(req.params.id), deleted: false }, scope] },
      select: {
        ...childSelect,
        programConfig: { select: { code: true, name: true, commodity: true, labels: true, mapping: true } },
        visits: { where: { deleted: false }, orderBy: [{ occurredAt: "asc" }, { scheduledAt: "asc" }] },
      },
    });
    if (!child) return res.status(404).json({ message: "Child not found" });
    const { labels, mapping, ...program } = child.programConfig;
    return res.json({
      ...child,
      status: statusOf(child),
      programConfig: program,
      visits: visitsForScreen(child.visits, labels, mapping),
      mappingFound: Object.keys(mapping?.dataElements || {}),
    });
  } catch (err) {
    return fail(res, err);
  }
});

module.exports = router;
