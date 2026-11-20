// One-off correction: audit entries written by a Super Admin were filed under
// the Super Admin's own country when the action did not name one, so another
// country's Country Admin could read them (e.g. South Sudan children exports
// shown in Kenya's audit log). Fixed in src/auth/audit.js; this moves the
// existing entries to the country they are about.
//
//   node scripts/fix-audit-countries.js           (dry run: shows what would change)
//   node scripts/fix-audit-countries.js --apply

require("dotenv").config({ quiet: true });
const { prisma } = require("../src/db");

const APPLY = process.argv.includes("--apply");

(async () => {
  try {
    const implementations = await prisma.implementation.findMany({ select: { id: true, name: true } });
    const ids = new Set(implementations.map((i) => i.id));
    const name = new Map(implementations.map((i) => [i.id, i.name]));
    const superAdmins = (await prisma.user.findMany({ where: { role: "SUPER_ADMIN" }, select: { id: true } })).map((u) => u.id);

    // Entries about a whole implementation: their target is that implementation.
    const entries = await prisma.auditLog.findMany({
      where: { targetType: "IMPLEMENTATION", targetId: { in: [...ids] } },
      select: { id: true, action: true, targetId: true, implementationId: true, actorId: true },
    });
    const wrong = entries.filter((e) => e.implementationId !== e.targetId);
    // Children exports for "all" countries by a Super Admin belong to no single country.
    const allCountries = await prisma.auditLog.findMany({
      where: { action: "CHILDREN_EXPORTED", targetId: "all", actorId: { in: superAdmins }, implementationId: { not: null } },
      select: { id: true },
    });

    const summary = {};
    for (const e of wrong) {
      const k = `${e.action}: ${name.get(e.implementationId) || e.implementationId || "(none)"} -> ${name.get(e.targetId)}`;
      summary[k] = (summary[k] || 0) + 1;
    }
    for (const [k, n] of Object.entries(summary)) console.log(`- ${n} x ${k}`);
    if (allCountries.length) console.log(`- ${allCountries.length} x CHILDREN_EXPORTED for all countries by a Super Admin -> visible to Super Admins only`);
    if (!wrong.length && !allCountries.length) console.log("Nothing to correct.");

    if (APPLY) {
      for (const e of wrong) await prisma.auditLog.update({ where: { id: e.id }, data: { implementationId: e.targetId } });
      if (allCountries.length) await prisma.auditLog.updateMany({ where: { id: { in: allCountries.map((x) => x.id) } }, data: { implementationId: null } });
      console.log(`Corrected ${wrong.length + allCountries.length} entr${wrong.length + allCountries.length === 1 ? "y" : "ies"}.`);
    } else if (wrong.length || allCountries.length) {
      console.log("Dry run: nothing changed. Re-run with --apply.");
    }
  } catch (err) {
    console.error("STOPPED:", err.message || err);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
})();
