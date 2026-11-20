// Put every site in the county the country team assigned it to
// (src/platform/siteCounties.js), instead of where its GPS point falls or the
// DHIS2 hierarchy: the GPS site list (programme map), Anchor's sites, and the
// children copied from DHIS2 (children pages, registers, map).
//
//   node scripts/assign-site-counties.js           (dry run: shows what would change)
//   node scripts/assign-site-counties.js --apply
//
// Sites that are not in a list keep their county. The DHIS2 sync applies the
// list to new records by itself.

require("dotenv").config({ quiet: true });
const { prisma } = require("../src/db");
const { LISTS, countyResolverFor } = require("../src/platform/siteCounties");

const APPLY = process.argv.includes("--apply");

(async () => {
  try {
    const implementations = await prisma.implementation.findMany({
      where: { country: { code: { in: Object.keys(LISTS) } } },
      select: { id: true, name: true, country: { select: { code: true } } },
    });
    for (const impl of implementations) {
      const countyOf = await countyResolverFor(prisma, impl.id);
      const counties = await prisma.county.findMany({ where: { implementationId: impl.id }, select: { id: true, name: true } });
      const countyId = new Map(counties.map((c) => [c.name, c.id]));
      console.log(`\n== ${impl.name} (${impl.country.code})`);

      // 1. GPS site list (programme map)
      const mapSites = await prisma.mapSite.findMany({ where: { implementationId: impl.id } });
      const mapMoves = mapSites.map((m) => ({ m, to: countyOf(m.name, m.county) })).filter((x) => x.to && x.to !== x.m.county);
      console.log(`GPS site list: ${mapMoves.length} of ${mapSites.length} sites change county`);
      for (const { m, to } of mapMoves) console.log(`  ${m.name}: ${m.county || "—"} -> ${to}`);

      // 2. Anchor sites (facilities)
      const facilities = await prisma.facility.findMany({ where: { implementationId: impl.id, type: "FACILITY" }, select: { id: true, name: true, county: { select: { name: true } } } });
      const facMoves = [];
      const noCounty = new Set();
      for (const f of facilities) {
        const to = countyOf(f.name, f.county?.name);
        if (!to || to === f.county?.name) continue;
        if (!countyId.has(to)) {
          noCounty.add(to);
          continue;
        }
        facMoves.push({ f, to });
      }
      console.log(`Anchor sites: ${facMoves.length} of ${facilities.length} change county`);
      for (const { f, to } of facMoves) console.log(`  ${f.name}: ${f.county?.name || "—"} -> ${to}`);
      if (noCounty.size) console.log(`  (not in the county list of this country, left as they are: ${[...noCounty].join(", ")})`);

      // 3. Children copied from DHIS2
      const groups = await prisma.dhis2Child.groupBy({ by: ["orgUnitName", "countyName"], where: { implementationId: impl.id }, _count: { _all: true } });
      const childMoves = groups.map((g) => ({ g, to: countyOf(g.orgUnitName, g.countyName) })).filter((x) => x.to && x.to !== x.g.countyName);
      console.log(`DHIS2 children: ${childMoves.reduce((n, x) => n + x.g._count._all, 0)} records at ${childMoves.length} site(s) change county`);
      for (const { g, to } of childMoves) console.log(`  ${g.orgUnitName}: ${g.countyName || "—"} -> ${to} (${g._count._all})`);

      if (APPLY) {
        for (const { m, to } of mapMoves) await prisma.mapSite.update({ where: { id: m.id }, data: { county: to } });
        for (const { f, to } of facMoves) await prisma.facility.update({ where: { id: f.id }, data: { countyId: countyId.get(to) } });
        for (const { g, to } of childMoves) {
          await prisma.dhis2Child.updateMany({ where: { implementationId: impl.id, orgUnitName: g.orgUnitName, countyName: g.countyName }, data: { countyName: to } });
        }
      }
    }
    console.log(APPLY ? "\nApplied." : "\nDry run: nothing changed. Run with --apply to make these changes.");
  } finally {
    await prisma.$disconnect();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
