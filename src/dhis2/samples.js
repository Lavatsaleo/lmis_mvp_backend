// Research samples read from DHIS2 (e.g. the "Specimen Tracker" program).
//
// Each collection event can carry several swabs (nasal, rectal...), each with
// its own sample number (the barcode on the tube) and collection time. Anchor
// keeps one Sample per number with the child's Study ID and Patient ID (never
// names) and where it was collected; the chain of custody after that is
// recorded in Anchor (see routes/samples.js).

const prisma = require("../lib/prisma");
const client = require("./client");
const { wallTime, dayAsDate, visitDay, serverWallNow } = require("./sync");

const OVERLAP_MS = 5 * 60 * 1000;
const running = new Set();

/** "Sample number (nasal swab)" -> NASAL */
function swabTypeOf(name) {
  const m = String(name || "").match(/\(([^)]+)\)/) || String(name || "").match(/(nasal|rectal|oral|throat|stool|blood|urine|nasopharyngeal|oropharyngeal)/i);
  if (!m) return "SAMPLE";
  return m[1].replace(/\b(swab|sample|specimen)\b/gi, "").trim().toUpperCase().replace(/\s+/g, "_") || "SAMPLE";
}

/**
 * Find the sample fields in a DHIS2 program by their names: every data
 * element called "Sample number (...)" (with its "Time of ... collection"),
 * and the Study ID / Patient ID attributes.
 */
async function detectSampleMapping(programId) {
  const p = await client.request(`programs/${encodeURIComponent(programId)}`, {
    query: {
      fields:
        "id,displayName,programTrackedEntityAttributes[trackedEntityAttribute[id,displayName]]," +
        "programStages[id,displayName,programStageDataElements[dataElement[id,displayName,valueType]]]",
    },
  });
  let best = null;
  for (const st of p.programStages || []) {
    const des = (st.programStageDataElements || []).map((x) => x.dataElement);
    const numbers = des.filter((d) => /sample\s*(number|no\.?|id|barcode)/i.test(d.displayName));
    if (!numbers.length) continue;
    const samples = numbers.map((n) => {
      const type = swabTypeOf(n.displayName);
      const time = des.find((d) => /time|date/i.test(d.displayName) && /collect/i.test(d.displayName) && swabTypeOf(d.displayName) === type);
      return { type, numberDe: n.id, numberName: n.displayName, timeDe: time?.id || null, timeName: time?.displayName || null };
    });
    if (!best || samples.length > best.samples.length) best = { stageId: st.id, stageName: st.displayName, samples };
  }
  if (!best) throw new Error(`No "Sample number" field found in ${p.displayName}`);
  const attrs = (p.programTrackedEntityAttributes || []).map((x) => x.trackedEntityAttribute);
  const studyId = attrs.find((a) => /study\s*id/i.test(a.displayName));
  const patientId = attrs.find((a) => /patient\s*id/i.test(a.displayName));
  return {
    programName: p.displayName,
    mapping: {
      stageId: best.stageId,
      stageName: best.stageName,
      samples: best.samples,
      studyIdAttr: studyId?.id || null,
      patientIdAttr: patientId?.id || null,
    },
  };
}

async function orgUnitNames(uids, cache) {
  const missing = [...uids].filter((u) => !cache.has(u));
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    try {
      const r = await client.request("organisationUnits", { query: { filter: `id:in:[${chunk.join(",")}]`, fields: "id,displayName", paging: "false" } });
      for (const ou of r.organisationUnits || []) cache.set(ou.id, ou.displayName);
    } catch {
      // names stay unknown
    }
    for (const u of chunk) if (!cache.has(u)) cache.set(u, null);
  }
}

/** Study ID and Patient ID of these children (DHIS2 tracked entities). */
async function childIds(programId, mapping, teUids) {
  const out = new Map();
  if (!mapping.studyIdAttr && !mapping.patientIdAttr) return out;
  const uids = [...teUids];
  for (let i = 0; i < uids.length; i += 50) {
    const r = await client.request("tracker/trackedEntities", {
      query: { program: programId, trackedEntities: uids.slice(i, i + 50).join(","), ouMode: "ACCESSIBLE", fields: "trackedEntity,attributes[attribute,value]", pageSize: 50 },
    });
    for (const te of r.trackedEntities || r.instances || []) {
      const a = Object.fromEntries((te.attributes || []).map((x) => [x.attribute, x.value]));
      out.set(te.trackedEntity, { studyId: a[mapping.studyIdAttr] || null, patientId: a[mapping.patientIdAttr] || null });
    }
  }
  return out;
}

/** Read new and changed sample collections (all of them with fromStart). */
async function syncSamples(implementationId, { trigger = "SCHEDULE", fromStart = false } = {}) {
  const key = `samples:${implementationId}`;
  if (running.has(key)) return { skipped: "Samples are already syncing" };
  running.add(key);
  const run = await prisma.dhis2SyncRun.create({ data: { implementationId, direction: "SAMPLES", trigger } });
  const stats = { events: 0, added: 0, updated: 0, matchedScanned: 0, renumbered: 0 };
  try {
    const config = await prisma.sampleProgram.findUnique({ where: { implementationId } });
    if (!config) throw new Error("No sample program is set up");
    const mapping = config.mapping || {};
    if (!mapping.stageId || !(mapping.samples || []).length) throw new Error("The sample fields are not detected yet");
    const startedAt = await serverWallNow();
    const since = !fromStart && config.pullCursor ? new Date(config.pullCursor.getTime() - OVERLAP_MS) : null;
    const ouNames = new Map();
    const touchedTes = new Set();

    for (let page = 1; page <= 2000; page += 1) {
      const r = await client.request("tracker/events", {
        query: {
          program: config.programId,
          programStage: mapping.stageId,
          ouMode: "ACCESSIBLE",
          includeDeleted: "true",
          order: "updatedAt:asc",
          pageSize: 500,
          page,
          ...(since ? { updatedAfter: since.toISOString().slice(0, 19) } : {}),
          fields: "event,orgUnit,trackedEntity,occurredAt,updatedAt,deleted,status,dataValues[dataElement,value]",
        },
      });
      const events = r.events || r.instances || [];
      await orgUnitNames(new Set(events.map((e) => e.orgUnit)), ouNames);
      for (const e of events) {
        stats.events += 1;
        const dv = Object.fromEntries((e.dataValues || []).map((d) => [d.dataElement, d.value]));
        for (const def of mapping.samples) {
          const barcode = String(dv[def.numberDe] || "").trim();
          // A number corrected in DHIS2: drop the old one if it never reached Anchor's custody.
          const old = await prisma.sample.findMany({ where: { implementationId, dhis2EventUid: e.event, swabType: def.type, NOT: { barcode: barcode || "__none__" }, deleted: false } });
          for (const o of old) {
            if (o.status === "COLLECTED") {
              await prisma.sample.update({ where: { id: o.id }, data: { deleted: true } });
              stats.renumbered += 1;
            }
          }
          if (!barcode) continue;
          const data = {
            swabType: def.type,
            inDhis2: true,
            dhis2EventUid: e.event,
            trackedEntityUid: e.trackedEntity || null,
            orgUnitUid: e.orgUnit,
            orgUnitName: ouNames.get(e.orgUnit) || null,
            collectedAt: (def.timeDe && wallTime(dv[def.timeDe])) || dayAsDate(visitDay(e.occurredAt)),
            dhis2UpdatedAt: wallTime(e.updatedAt),
            deleted: !!e.deleted,
          };
          const existing = await prisma.sample.findUnique({ where: { implementationId_barcode: { implementationId, barcode } } });
          if (existing) {
            if (!existing.inDhis2) stats.matchedScanned += 1;
            await prisma.sample.update({ where: { id: existing.id }, data });
            stats.updated += 1;
          } else {
            await prisma.sample.create({ data: { implementationId, barcode, ...data } });
            stats.added += 1;
          }
          if (e.trackedEntity) touchedTes.add(e.trackedEntity);
        }
      }
      if (events.length < 500) break;
    }

    const ids = await childIds(config.programId, mapping, touchedTes);
    for (const [te, v] of ids) await prisma.sample.updateMany({ where: { implementationId, trackedEntityUid: te }, data: v });

    await prisma.sampleProgram.update({ where: { id: config.id }, data: { pullCursor: startedAt, lastPullAt: new Date() } });
    await prisma.dhis2SyncRun.update({ where: { id: run.id }, data: { status: "SUCCESS", stats, finishedAt: new Date() } });
    return { ok: true, stats };
  } catch (err) {
    await prisma.dhis2SyncRun.update({ where: { id: run.id }, data: { status: "FAILED", stats, error: String(err.message || err).slice(0, 4000), finishedAt: new Date() } });
    return { ok: false, error: err.message || String(err), stats };
  } finally {
    running.delete(key);
  }
}

/** Scheduler hook: enabled sample programs, on the country's sync interval. */
async function syncDueSamplePrograms() {
  const programs = await prisma.sampleProgram.findMany({ where: { enabled: true } });
  if (!programs.length) return;
  const intervals = new Map((await prisma.dhis2Config.findMany({ select: { implementationId: true, intervalMinutes: true } })).map((c) => [c.implementationId, c.intervalMinutes]));
  for (const p of programs) {
    const minutes = intervals.get(p.implementationId) || 60;
    if (p.lastPullAt && Date.now() - p.lastPullAt.getTime() < minutes * 60000) continue;
    await syncSamples(p.implementationId);
  }
}

const isSamplesRunning = (implementationId) => running.has(`samples:${implementationId}`);

module.exports = { detectSampleMapping, syncSamples, syncDueSamplePrograms, isSamplesRunning, swabTypeOf };
