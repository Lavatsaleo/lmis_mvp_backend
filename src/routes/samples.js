// Research samples: chain of custody from the site to the laboratory.
//
//   site (collected, in DHIS2) -> field base: tubes scanned in, packed into a
//   consignment (QR label) -> sent to the main warehouse (Juba): consignment
//   scanned in -> shipped to the laboratory -> laboratory: consignment scanned
//   in, then each tube checked (missing / unexpected tubes flagged).
//
// Who does what (from the signed-in user):
//   BASE  warehouse officer at a field base: receive tubes, pack, send to Juba
//   HUB   warehouse officer at the main warehouse: receive, ship to the laboratory
//   LAB   RESEARCHER: receive at the laboratory, check tubes
//   VIEW  Super Admin / Country Admin / country-wide viewer: read only
// Samples carry the Study ID and Patient ID, never names.

const express = require("express");
const router = express.Router();

const prisma = require("../lib/prisma");
const { requireAuth } = require("../middleware/auth");
const { writeConsignmentLabels } = require("../utils/consignmentLabel");
const { canUseFeature } = require("../platform/features");

router.use(requireAuth);
// Still being built: Super Admins only until the feature is released.
router.use((req, res, next) =>
  canUseFeature(req.user, "researchSamples") ? next() : res.status(403).json({ message: "Research samples are not available yet." })
);

const STATUS_ORDER = ["COLLECTED", "AT_BASE", "PACKED", "TO_JUBA", "AT_JUBA", "TO_LAB", "ARRIVED", "MISSING"];
const CONSIGNMENT_ORDER = ["PACKING", "TO_JUBA", "AT_JUBA", "TO_LAB", "AT_LAB", "CHECKED"];
const SAMPLE_LABEL = {
  COLLECTED: "Collected (at the site)",
  AT_BASE: "At the field base",
  PACKED: "Packed in a consignment",
  TO_JUBA: "On the way to Juba",
  AT_JUBA: "In Juba",
  TO_LAB: "On the way to the laboratory",
  ARRIVED: "Arrived at the laboratory",
  MISSING: "Missing at the laboratory",
};
const CONSIGNMENT_LABEL = {
  PACKING: "Being packed",
  TO_JUBA: "On the way to Juba",
  AT_JUBA: "In Juba",
  TO_LAB: "On the way to the laboratory",
  AT_LAB: "At the laboratory, checking tubes",
  CHECKED: "Checked at the laboratory",
};

class Refused extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
const fail = (res, err) => {
  if (err instanceof Refused) return res.status(err.status).json({ message: err.message, ...(err.extra || {}) });
  console.error(err);
  return res.status(500).json({ message: "Server error", error: String(err.message || err) });
};

/** What this user does with samples, and in which country. */
async function contextOf(req) {
  const u = req.user;
  const type = u.facility?.stockLocationType;
  let kind = null;
  if (u.role === "WAREHOUSE_OFFICER" && type === "FIELD_BASE_WAREHOUSE") kind = "BASE";
  else if (u.role === "WAREHOUSE_OFFICER" && type === "CENTRAL_WAREHOUSE") kind = "HUB";
  else if (u.role === "RESEARCHER") kind = "LAB";
  else if (u.role === "SUPER_ADMIN" || u.role === "COUNTRY_ADMIN" || (u.role === "VIEWER" && !u.facilityId)) kind = "VIEW";
  let implementationId = u.implementationId || null;
  if (u.role === "SUPER_ADMIN") {
    implementationId = req.query.implementationId || req.body?.implementationId || null;
    if (!implementationId) {
      const programs = await prisma.sampleProgram.findMany({ select: { implementationId: true } });
      if (programs.length === 1) implementationId = programs[0].implementationId;
    }
  }
  return { kind, implementationId: implementationId ? String(implementationId) : null, location: u.facility ? { id: u.facility.id, name: u.facility.name, code: u.facility.code } : null, user: { id: u.id, name: u.fullName || u.email } };
}

/** Express guard: one of these kinds, with a country. */
const allow = (...kinds) => async (req, res, next) => {
  try {
    const ctx = await contextOf(req);
    if (!ctx.kind || !kinds.includes(ctx.kind)) return res.status(403).json({ message: "Your account cannot do this with samples" });
    if (!ctx.implementationId) return res.status(400).json({ message: "Choose the country (implementationId)" });
    req.samples = ctx;
    return next();
  } catch (err) {
    return fail(res, err);
  }
};

const wall = (d) => (d ? new Date(d).toISOString().slice(0, 19) : null);
const cleanBarcode = (v) => String(v || "").trim().replace(/\s+/g, "");
const parseConsignmentCode = (v) => {
  const raw = String(v || "").trim();
  try {
    const j = JSON.parse(raw);
    if (j && j.consignment) return String(j.consignment).trim();
  } catch {
    // a plain code
  }
  return raw;
};

function sampleRow(s) {
  return {
    id: s.id,
    barcode: s.barcode,
    swabType: s.swabType,
    studyId: s.studyId,
    patientId: s.patientId,
    site: s.orgUnitName,
    siteUid: s.orgUnitUid,
    collectedAt: wall(s.collectedAt),
    inDhis2: s.inDhis2,
    deletedInDhis2: s.deleted,
    status: s.status,
    statusLabel: SAMPLE_LABEL[s.status] || s.status,
    location: s.currentLocation?.name || null,
    consignment: s.consignment ? { id: s.consignment.id, code: s.consignment.code, status: s.consignment.status } : null,
    receivedAtBaseAt: s.receivedAtBaseAt,
    labCheckedAt: s.labCheckedAt,
  };
}
const sampleInclude = { currentLocation: { select: { name: true } }, consignment: { select: { id: true, code: true, status: true } } };

function consignmentRow(c) {
  const count = (st) => (c.samples || []).filter((s) => !st || st.includes(s.status)).length;
  return {
    id: c.id,
    code: c.code,
    status: c.status,
    statusLabel: CONSIGNMENT_LABEL[c.status] || c.status,
    origin: c.origin ? { id: c.origin.id, name: c.origin.name } : null,
    location: c.currentLocation?.name || null,
    trackingNumber: c.trackingNumber,
    note: c.note,
    tubes: c._count?.samples ?? count(),
    arrived: c.samples ? count(["ARRIVED"]) : undefined,
    missing: c.samples ? count(["MISSING"]) : undefined,
    createdAt: c.createdAt,
    sentToJubaAt: c.sentToJubaAt,
    receivedAtJubaAt: c.receivedAtJubaAt,
    sentToLabAt: c.sentToLabAt,
    receivedAtLabAt: c.receivedAtLabAt,
    checkedAt: c.checkedAt,
  };
}

async function logEvent(tx, ctx, { sampleId = null, consignmentId = null, type, note = null, location = undefined }) {
  const loc = location === undefined ? ctx.location : location;
  return tx.sampleEvent.create({
    data: { implementationId: ctx.implementationId, sampleId, consignmentId, type, note, locationId: loc?.id || null, locationName: loc?.name || (ctx.kind === "LAB" ? "Laboratory" : null), userId: ctx.user.id, userName: ctx.user.name },
  });
}

async function baseOfSite(orgUnitUid, implementationId) {
  if (!orgUnitUid) return null;
  const site = await prisma.facility.findFirst({ where: { implementationId, dhis2OrgUnitId: orgUnitUid }, select: { parentStockLocationId: true, parentStockLocation: { select: { name: true } } } });
  return site?.parentStockLocationId ? { id: site.parentStockLocationId, name: site.parentStockLocation?.name } : null;
}

/** Take a tube into the base's custody (creates it when DHIS2 has not sent it yet). */
async function receiveAtBase(tx, ctx, barcode) {
  const notices = [];
  let s = await tx.sample.findUnique({ where: { implementationId_barcode: { implementationId: ctx.implementationId, barcode } }, include: sampleInclude });
  if (!s) {
    s = await tx.sample.create({
      data: { implementationId: ctx.implementationId, barcode, inDhis2: false, status: "AT_BASE", currentLocationId: ctx.location.id, receivedAtBaseAt: new Date() },
      include: sampleInclude,
    });
    await logEvent(tx, ctx, { sampleId: s.id, type: "RECEIVED_AT_BASE", note: "Not in DHIS2 yet" });
    notices.push("This number is not in DHIS2 yet. It is received; Anchor matches it when the site's tablet syncs.");
    return { sample: s, created: true, already: false, notices };
  }
  if (s.status === "AT_BASE" && s.currentLocationId === ctx.location.id) return { sample: s, already: true, notices };
  if (s.status !== "COLLECTED") {
    const where = s.consignment ? `${SAMPLE_LABEL[s.status]} (${s.consignment.code})` : `${SAMPLE_LABEL[s.status]}${s.currentLocation ? ` at ${s.currentLocation.name}` : ""}`;
    throw new Refused(409, `Tube ${barcode} is already ${where.charAt(0).toLowerCase()}${where.slice(1)}.`, { sample: sampleRow(s) });
  }
  if (s.deleted) notices.push("This sample was deleted in DHIS2. Check with the site before sending it on.");
  const home = await baseOfSite(s.orgUnitUid, ctx.implementationId);
  if (home && home.id !== ctx.location.id) notices.push(`Collected at ${s.orgUnitName}, which is normally served by ${home.name}.`);
  s = await tx.sample.update({ where: { id: s.id }, data: { status: "AT_BASE", currentLocationId: ctx.location.id, receivedAtBaseAt: new Date() }, include: sampleInclude });
  await logEvent(tx, ctx, { sampleId: s.id, type: "RECEIVED_AT_BASE" });
  return { sample: s, already: false, notices };
}

const tx = (fn) => prisma.$transaction(fn, { timeout: 20000 });

// ---------------------------------------------------------------------------
// Samples
// ---------------------------------------------------------------------------

// GET /api/samples/summary  Counts for the dashboard and the app.
router.get("/summary", allow("BASE", "HUB", "LAB", "VIEW"), async (req, res) => {
  try {
    const { implementationId } = req.samples;
    const [bySample, byConsignment, program] = await Promise.all([
      prisma.sample.groupBy({ by: ["status"], where: { implementationId, deleted: false }, _count: { _all: true } }),
      prisma.sampleConsignment.groupBy({ by: ["status"], where: { implementationId }, _count: { _all: true } }),
      prisma.sampleProgram.findUnique({ where: { implementationId }, select: { enabled: true, programName: true, lastPullAt: true } }),
    ]);
    const notInDhis2 = await prisma.sample.count({ where: { implementationId, inDhis2: false } });
    return res.json({
      program,
      samples: Object.fromEntries(STATUS_ORDER.map((s) => [s, bySample.find((r) => r.status === s)?._count._all || 0])),
      consignments: Object.fromEntries(CONSIGNMENT_ORDER.map((s) => [s, byConsignment.find((r) => r.status === s)?._count._all || 0])),
      notInDhis2,
      labels: { samples: SAMPLE_LABEL, consignments: CONSIGNMENT_LABEL },
    });
  } catch (err) {
    return fail(res, err);
  }
});

function listWhere(ctx, q) {
  const and = [{ implementationId: ctx.implementationId }, { deleted: false }];
  if (q.status) and.push({ status: { in: String(q.status).split(",") } });
  if (q.site) and.push({ orgUnitUid: String(q.site) });
  if (q.consignment) and.push({ consignment: { code: String(q.consignment) } });
  if (q.notInDhis2 === "1") and.push({ inDhis2: false });
  const term = String(q.q || "").trim();
  if (term) and.push({ OR: [{ barcode: { contains: term } }, { studyId: { contains: term } }, { patientId: { contains: term } }] });
  return { AND: and };
}

// GET /api/samples?status=&site=&q=&page=&pageSize=
router.get("/", allow("BASE", "HUB", "LAB", "VIEW"), async (req, res) => {
  try {
    const where = listWhere(req.samples, req.query);
    const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize) || 50));
    const page = Math.max(1, Number(req.query.page) || 1);
    const [total, rows, sites] = await Promise.all([
      prisma.sample.count({ where }),
      prisma.sample.findMany({ where, include: sampleInclude, orderBy: [{ collectedAt: "desc" }, { createdAt: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
      prisma.sample.groupBy({ by: ["orgUnitUid", "orgUnitName"], where: { implementationId: req.samples.implementationId, deleted: false, orgUnitUid: { not: null } }, _count: { _all: true } }),
    ]);
    return res.json({ total, page, pageSize, rows: rows.map(sampleRow), sites: sites.map((s) => ({ uid: s.orgUnitUid, name: s.orgUnitName, samples: s._count._all })).sort((a, b) => String(a.name).localeCompare(String(b.name))) });
  } catch (err) {
    return fail(res, err);
  }
});

// GET /api/samples/export.csv  (Study ID and Patient ID, no names)
router.get("/export.csv", allow("LAB", "VIEW"), async (req, res) => {
  try {
    const rows = await prisma.sample.findMany({
      where: listWhere(req.samples, req.query),
      include: { ...sampleInclude, consignment: { select: { code: true, trackingNumber: true, sentToJubaAt: true, receivedAtJubaAt: true, sentToLabAt: true, receivedAtLabAt: true } } },
      orderBy: [{ collectedAt: "asc" }],
    });
    const head = ["Sample number", "Swab", "Study ID", "Patient ID", "Site", "Collected", "Status", "Consignment", "Received at base", "Sent to Juba", "Received in Juba", "Sent to laboratory", "Tracking number", "Received at laboratory", "Tube checked"];
    const iso = (d) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") : "");
    const esc = (v) => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [head.join(",")];
    for (const s of rows) {
      const c = s.consignment || {};
      lines.push([s.barcode, s.swabType, s.studyId, s.patientId, s.orgUnitName, iso(s.collectedAt), SAMPLE_LABEL[s.status] || s.status, c.code, iso(s.receivedAtBaseAt), iso(c.sentToJubaAt), iso(c.receivedAtJubaAt), iso(c.sentToLabAt), c.trackingNumber, iso(c.receivedAtLabAt), iso(s.labCheckedAt)].map(esc).join(","));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="samples-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.send(`﻿${lines.join("\n")}\n`);
  } catch (err) {
    return fail(res, err);
  }
});

// GET /api/samples/lookup/:barcode  One tube and its full chain of custody.
router.get("/lookup/:barcode", allow("BASE", "HUB", "LAB", "VIEW"), async (req, res) => {
  try {
    const barcode = cleanBarcode(req.params.barcode);
    const s = await prisma.sample.findUnique({ where: { implementationId_barcode: { implementationId: req.samples.implementationId, barcode } }, include: sampleInclude });
    if (!s) return res.status(404).json({ message: `No sample ${barcode} in Anchor yet` });
    const events = await prisma.sampleEvent.findMany({
      where: { OR: [{ sampleId: s.id }, ...(s.consignmentId ? [{ consignmentId: s.consignmentId, sampleId: null }] : [])] },
      orderBy: { createdAt: "asc" },
    });
    return res.json({ sample: sampleRow(s), events });
  } catch (err) {
    return fail(res, err);
  }
});

// GET /api/samples/expected  Base: tubes collected at its sites, not received yet.
router.get("/expected", allow("BASE"), async (req, res) => {
  try {
    const ctx = req.samples;
    const sites = await prisma.facility.findMany({ where: { parentStockLocationId: ctx.location.id, dhis2OrgUnitId: { not: null } }, select: { dhis2OrgUnitId: true } });
    const [expected, atBase] = await Promise.all([
      prisma.sample.findMany({
        where: { implementationId: ctx.implementationId, deleted: false, status: "COLLECTED", orgUnitUid: { in: sites.map((s) => s.dhis2OrgUnitId) } },
        include: sampleInclude,
        orderBy: { collectedAt: "asc" },
        take: 500,
      }),
      prisma.sample.findMany({ where: { implementationId: ctx.implementationId, status: "AT_BASE", currentLocationId: ctx.location.id }, include: sampleInclude, orderBy: { receivedAtBaseAt: "desc" }, take: 500 }),
    ]);
    return res.json({ base: ctx.location, expected: expected.map(sampleRow), atBase: atBase.map(sampleRow) });
  } catch (err) {
    return fail(res, err);
  }
});

// POST /api/samples/receive { barcode }  Base: a tube arrives from a site.
router.post("/receive", allow("BASE"), async (req, res) => {
  try {
    const barcode = cleanBarcode(req.body?.barcode);
    if (!barcode) return res.status(400).json({ message: "Scan the tube's barcode" });
    const r = await tx((t) => receiveAtBase(t, req.samples, barcode));
    return res.json({ sample: sampleRow(r.sample), already: !!r.already, created: !!r.created, notices: r.notices });
  } catch (err) {
    return fail(res, err);
  }
});

// ---------------------------------------------------------------------------
// Consignments
// ---------------------------------------------------------------------------
const consignmentInclude = { origin: { select: { id: true, name: true, code: true } }, currentLocation: { select: { name: true } } };

async function findConsignment(ctx, ref) {
  const code = parseConsignmentCode(ref);
  const c = await prisma.sampleConsignment.findFirst({ where: { implementationId: ctx.implementationId, OR: [{ id: code }, { code }] }, include: { ...consignmentInclude, samples: { include: sampleInclude, orderBy: { barcode: "asc" } } } });
  if (!c) throw new Refused(404, `No consignment ${code} found`);
  return c;
}

/** The next step this user can take with a consignment (for the app). */
function nextAction(ctx, c) {
  if (ctx.kind === "BASE" && c.originId === ctx.location?.id && c.status === "PACKING") return "PACK";
  if (ctx.kind === "HUB" && c.status === "TO_JUBA") return "RECEIVE_JUBA";
  if (ctx.kind === "HUB" && c.status === "AT_JUBA") return "SEND_TO_LAB";
  if (ctx.kind === "LAB" && c.status === "TO_LAB") return "RECEIVE_LAB";
  if (ctx.kind === "LAB" && (c.status === "AT_LAB" || c.status === "CHECKED")) return "CHECK_TUBES";
  return null;
}

async function detail(ctx, ref) {
  const c = await findConsignment(ctx, ref);
  const events = await prisma.sampleEvent.findMany({ where: { consignmentId: c.id }, orderBy: { createdAt: "asc" } });
  return { consignment: consignmentRow(c), samples: c.samples.map(sampleRow), events, nextAction: nextAction(ctx, c) };
}

// GET /api/samples/consignments?status=
router.get("/consignments", allow("BASE", "HUB", "LAB", "VIEW"), async (req, res) => {
  try {
    const ctx = req.samples;
    const and = [{ implementationId: ctx.implementationId }];
    if (ctx.kind === "BASE") and.push({ originId: ctx.location.id });
    if (ctx.kind === "HUB") and.push({ status: { in: ["TO_JUBA", "AT_JUBA", "TO_LAB"] } });
    if (ctx.kind === "LAB") and.push({ status: { in: ["TO_LAB", "AT_LAB", "CHECKED"] } });
    if (req.query.status) and.push({ status: { in: String(req.query.status).split(",") } });
    const rows = await prisma.sampleConsignment.findMany({ where: { AND: and }, include: { ...consignmentInclude, _count: { select: { samples: true } } }, orderBy: { updatedAt: "desc" }, take: 300 });
    return res.json(rows.map((c) => ({ ...consignmentRow(c), nextAction: nextAction(ctx, c) })));
  } catch (err) {
    return fail(res, err);
  }
});

// POST /api/samples/consignments  Base: start packing a new consignment.
router.post("/consignments", allow("BASE"), async (req, res) => {
  try {
    const ctx = req.samples;
    const now = new Date();
    const yymm = `${String(now.getUTCFullYear()).slice(2)}${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const tag = (String(ctx.location.code || ctx.location.name).split("-").pop() || "BASE").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) || "BASE";
    let created = null;
    for (let attempt = 0; attempt < 5 && !created; attempt += 1) {
      const n = (await prisma.sampleConsignment.count({ where: { originId: ctx.location.id, code: { startsWith: `SC-${tag}-${yymm}-` } } })) + 1 + attempt;
      const code = `SC-${tag}-${yymm}-${String(n).padStart(3, "0")}`;
      try {
        created = await tx(async (t) => {
          const c = await t.sampleConsignment.create({ data: { implementationId: ctx.implementationId, code, originId: ctx.location.id, currentLocationId: ctx.location.id, createdById: ctx.user.id, note: req.body?.note ? String(req.body.note).slice(0, 180) : null } });
          await logEvent(t, ctx, { consignmentId: c.id, type: "CONSIGNMENT_CREATED" });
          return c;
        });
      } catch (err) {
        if (err.code !== "P2002") throw err;
      }
    }
    if (!created) throw new Error("Could not number the consignment, try again");
    return res.status(201).json(await detail(ctx, created.id));
  } catch (err) {
    return fail(res, err);
  }
});

// GET /api/samples/consignments/:ref  (id, code, or the scanned QR text)
router.get("/consignments/:ref", allow("BASE", "HUB", "LAB", "VIEW"), async (req, res) => {
  try {
    return res.json(await detail(req.samples, req.params.ref));
  } catch (err) {
    return fail(res, err);
  }
});

// GET /api/samples/consignments/:ref/label.pdf
router.get("/consignments/:ref/label.pdf", allow("BASE", "HUB", "VIEW"), async (req, res) => {
  try {
    const c = await findConsignment(req.samples, req.params.ref);
    return writeConsignmentLabels(res, [{ code: c.code, originName: c.origin?.name, createdAt: c.createdAt, tubes: c.samples.length }], `${c.code}.pdf`);
  } catch (err) {
    return fail(res, err);
  }
});

// POST /api/samples/consignments/:ref/samples { barcode }  Base: pack a tube.
router.post("/consignments/:ref/samples", allow("BASE"), async (req, res) => {
  try {
    const ctx = req.samples;
    const barcode = cleanBarcode(req.body?.barcode);
    if (!barcode) return res.status(400).json({ message: "Scan the tube's barcode" });
    const c = await findConsignment(ctx, req.params.ref);
    if (c.originId !== ctx.location.id) throw new Refused(403, `${c.code} was packed at ${c.origin?.name}`);
    if (c.status !== "PACKING") throw new Refused(409, `${c.code} is already sent; tubes can no longer be added`);
    const out = await tx(async (t) => {
      let s = await t.sample.findUnique({ where: { implementationId_barcode: { implementationId: ctx.implementationId, barcode } }, include: sampleInclude });
      if (s?.consignmentId === c.id) return { sample: s, already: true, notices: [] };
      let notices = [];
      if (!s || s.status === "COLLECTED") {
        const r = await receiveAtBase(t, ctx, barcode);
        s = r.sample;
        notices = r.notices;
      }
      if (s.status !== "AT_BASE" || s.currentLocationId !== ctx.location.id) {
        const where = s.consignment ? `${SAMPLE_LABEL[s.status]} (${s.consignment.code})` : SAMPLE_LABEL[s.status];
        throw new Refused(409, `Tube ${barcode} is ${where.charAt(0).toLowerCase()}${where.slice(1)}`, { sample: sampleRow(s) });
      }
      s = await t.sample.update({ where: { id: s.id }, data: { status: "PACKED", consignmentId: c.id }, include: sampleInclude });
      await logEvent(t, ctx, { sampleId: s.id, consignmentId: c.id, type: "PACKED", note: c.code });
      return { sample: s, already: false, notices };
    });
    const tubes = await prisma.sample.count({ where: { consignmentId: c.id } });
    return res.json({ sample: sampleRow(out.sample), already: out.already, notices: out.notices, tubes });
  } catch (err) {
    return fail(res, err);
  }
});

// DELETE /api/samples/consignments/:ref/samples/:barcode  Base: take a tube out again.
router.delete("/consignments/:ref/samples/:barcode", allow("BASE"), async (req, res) => {
  try {
    const ctx = req.samples;
    const c = await findConsignment(ctx, req.params.ref);
    if (c.originId !== ctx.location.id || c.status !== "PACKING") throw new Refused(409, `${c.code} can no longer be changed`);
    const s = c.samples.find((x) => x.barcode === cleanBarcode(req.params.barcode));
    if (!s) throw new Refused(404, "That tube is not in this consignment");
    await tx(async (t) => {
      await t.sample.update({ where: { id: s.id }, data: { status: "AT_BASE", consignmentId: null } });
      await logEvent(t, ctx, { sampleId: s.id, consignmentId: c.id, type: "UNPACKED", note: c.code });
    });
    return res.json(await detail(ctx, c.id));
  } catch (err) {
    return fail(res, err);
  }
});

/** Move a consignment (and its tubes) to the next step. */
async function advance(ctx, ref, { from, to, sampleStatus, location, stamp, type, extra = {}, note = null }) {
  const c = await findConsignment(ctx, ref);
  if (!from.includes(c.status)) {
    throw new Refused(409, `${c.code} is ${CONSIGNMENT_LABEL[c.status].toLowerCase()}, so it cannot be ${type === "SENT_TO_JUBA" ? "sent to Juba" : type === "SENT_TO_LAB" ? "shipped to the laboratory" : "received here"}`, { consignment: consignmentRow(c) });
  }
  await tx(async (t) => {
    await t.sampleConsignment.update({ where: { id: c.id }, data: { status: to, currentLocationId: location?.id || null, [stamp]: new Date(), ...extra } });
    if (sampleStatus) await t.sample.updateMany({ where: { consignmentId: c.id, status: { notIn: ["ARRIVED", "MISSING"] } }, data: { status: sampleStatus, currentLocationId: location?.id || null } });
    await logEvent(t, ctx, { consignmentId: c.id, type, note, location: location === undefined ? ctx.location : location });
  });
  return detail(ctx, c.id);
}

// POST /api/samples/consignments/:ref/send  Base: closed and sent to Juba.
router.post("/consignments/:ref/send", allow("BASE"), async (req, res) => {
  try {
    const ctx = req.samples;
    const c = await findConsignment(ctx, req.params.ref);
    if (c.originId !== ctx.location.id) throw new Refused(403, `${c.code} was packed at ${c.origin?.name}`);
    if (!c.samples.length) throw new Refused(400, "Pack at least one tube before sending");
    return res.json(await advance(ctx, c.id, { from: ["PACKING"], to: "TO_JUBA", sampleStatus: "TO_JUBA", location: null, stamp: "sentToJubaAt", type: "SENT_TO_JUBA" }));
  } catch (err) {
    return fail(res, err);
  }
});

// POST /api/samples/consignments/:ref/receive  Juba or the laboratory, depending on who scans.
router.post("/consignments/:ref/receive", allow("HUB", "LAB"), async (req, res) => {
  try {
    const ctx = req.samples;
    if (ctx.kind === "HUB") {
      return res.json(await advance(ctx, req.params.ref, { from: ["TO_JUBA"], to: "AT_JUBA", sampleStatus: "AT_JUBA", location: ctx.location, stamp: "receivedAtJubaAt", type: "RECEIVED_AT_JUBA" }));
    }
    return res.json(await advance(ctx, req.params.ref, { from: ["TO_LAB"], to: "AT_LAB", sampleStatus: null, location: null, stamp: "receivedAtLabAt", type: "RECEIVED_AT_LAB" }));
  } catch (err) {
    return fail(res, err);
  }
});

// POST /api/samples/consignments/:ref/dispatch { trackingNumber }  Juba: shipped to the laboratory.
router.post("/consignments/:ref/dispatch", allow("HUB"), async (req, res) => {
  try {
    const tracking = req.body?.trackingNumber ? String(req.body.trackingNumber).trim().slice(0, 80) : null;
    return res.json(
      await advance(req.samples, req.params.ref, { from: ["AT_JUBA"], to: "TO_LAB", sampleStatus: "TO_LAB", location: null, stamp: "sentToLabAt", type: "SENT_TO_LAB", extra: { trackingNumber: tracking }, note: tracking ? `Tracking ${tracking}` : null })
    );
  } catch (err) {
    return fail(res, err);
  }
});

// POST /api/samples/consignments/:ref/check { barcode }  Laboratory: this tube is here.
router.post("/consignments/:ref/check", allow("LAB"), async (req, res) => {
  try {
    const ctx = req.samples;
    const barcode = cleanBarcode(req.body?.barcode);
    if (!barcode) return res.status(400).json({ message: "Scan the tube's barcode" });
    const c = await findConsignment(ctx, req.params.ref);
    if (!["AT_LAB", "CHECKED"].includes(c.status)) throw new Refused(409, `Receive ${c.code} first, then check its tubes`);
    const s = c.samples.find((x) => x.barcode === barcode);
    if (!s) {
      const elsewhere = await prisma.sample.findUnique({ where: { implementationId_barcode: { implementationId: ctx.implementationId, barcode } }, include: sampleInclude });
      await tx((t) => logEvent(t, ctx, { sampleId: elsewhere?.id || null, consignmentId: c.id, type: "TUBE_UNEXPECTED", note: barcode, location: null }));
      throw new Refused(409, elsewhere ? `Tube ${barcode} is not listed in ${c.code}. Anchor has it as: ${SAMPLE_LABEL[elsewhere.status].toLowerCase()}${elsewhere.consignment ? ` (${elsewhere.consignment.code})` : ""}.` : `Tube ${barcode} is not listed in ${c.code} and is unknown to Anchor.`, { unexpected: true, sample: elsewhere ? sampleRow(elsewhere) : null });
    }
    if (s.status === "ARRIVED") {
      return res.json({ sample: sampleRow(s), already: true, remaining: c.samples.filter((x) => x.status === "TO_LAB").length });
    }
    const updated = await tx(async (t) => {
      const u = await t.sample.update({ where: { id: s.id }, data: { status: "ARRIVED", labCheckedAt: new Date(), currentLocationId: null }, include: sampleInclude });
      await logEvent(t, ctx, { sampleId: s.id, consignmentId: c.id, type: "TUBE_CHECKED", note: s.status === "MISSING" ? "Found after the check" : null, location: null });
      return u;
    });
    const remaining = await prisma.sample.count({ where: { consignmentId: c.id, status: "TO_LAB" } });
    return res.json({ sample: sampleRow(updated), already: false, remaining });
  } catch (err) {
    return fail(res, err);
  }
});

// POST /api/samples/consignments/:ref/finish  Laboratory: check done; tubes not scanned are missing.
router.post("/consignments/:ref/finish", allow("LAB"), async (req, res) => {
  try {
    const ctx = req.samples;
    const c = await findConsignment(ctx, req.params.ref);
    if (c.status !== "AT_LAB") throw new Refused(409, c.status === "CHECKED" ? `${c.code} is already checked` : `Receive ${c.code} first`);
    const missing = c.samples.filter((s) => s.status === "TO_LAB");
    await tx(async (t) => {
      for (const s of missing) {
        await t.sample.update({ where: { id: s.id }, data: { status: "MISSING", labCheckedAt: new Date() } });
        await logEvent(t, ctx, { sampleId: s.id, consignmentId: c.id, type: "TUBE_MISSING", location: null });
      }
      await t.sampleConsignment.update({ where: { id: c.id }, data: { status: "CHECKED", checkedAt: new Date() } });
      await logEvent(t, ctx, { consignmentId: c.id, type: "CHECK_FINISHED", note: `${c.samples.length - missing.length} arrived, ${missing.length} missing`, location: null });
    });
    return res.json({ ...(await detail(ctx, c.id)), missing: missing.length });
  } catch (err) {
    return fail(res, err);
  }
});

module.exports = router;
