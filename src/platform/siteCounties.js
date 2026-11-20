// The county each site belongs to, as the country team assigned them (not
// where the GPS point falls, nor the DHIS2 hierarchy, which disagree in places).
// Used for the county shown and filtered on the children pages, registers and
// the programme map. Sites not in a list keep the county from DHIS2.
//
// To move a site: edit the list below, then run
//   node scripts/assign-site-counties.js --apply
// (the next DHIS2 sync also applies it to new records).

const { siteMatcher, countyKey } = require("../dhis2/siteMatch");

const LISTS = {
  // South Sudan, from the programme team (Nov 2026).
  SS: {
    "Gogrial West": [
      "Agei", "Ajiep", "Akhon", "Alek", "Ariang", "Atukuel", "Gogrial", "Keet", "Kuajok", "Lukluk", "Mabil",
      "Mabior-Atuot", "Madol", "Magai", "Majak Bol", "Maluil-Ajak", "Mandeng", "Mangar", "Mankuac", "Mathiangdit",
      "Mayen Pajok", "Mayen-Gumel", "Mayom", "Ngapathian", "Nyiel-Kou", "Pajok Bek", "Panliet", "Peth", "Rumameeth",
      "Thurnyior", "Wunkueldit",
    ],
    "Aweil Center": [
      "Akuangkar", "Alok", "Aroyo", "Aulic", "Awoda", "Baau", "Barlana", "Barmayen", "Gabat", "Kabat", "Kuom",
      "Longruwec", "Mabong Akot", "Machot", "Maluil Akot", "Nyalath", "Panjap",
    ],
    "Aweil East": [
      "Malualkon", "Malualbai", "Akong", "Yargot", "Mabil Biet", "Lieth", "Omdurman", "Warbekdit", "Warawar",
      "Warmalual", "Bakou", "Angot", "Mathiang Nientok", "Wanjok", "Akuem", "Ameth Gol Duang", "Rumwetkor",
      "Mabior Wundiing", "Mabok Tong", "Madhol", "Majok Yith Thiou", "Majok Akeen", "Malith", "Malualdit",
      "Mangartong", "Mangok", "Mayom Wel", "Peth Lou", "Titchok", "Warlang", "Wunlang",
    ],
  },
};

// The list only moves sites between the counties it covers (and the ones they
// were wrongly put in, e.g. Aweil South / North / West): a site in another
// county (Fangak, Duk...) is never moved because its name looks like one here.
const AREAS = { SS: /aweil|gogrial/i };

function listFor(countryCode) {
  const list = LISTS[String(countryCode || "").toUpperCase()];
  if (!list) return null;
  return Object.entries(list).flatMap(([county, names]) => names.map((name) => ({ name, county })));
}

// Names that are the start of another site's name in another county ("Peth" /
// "Peth Lou", "Mabil" / "Mabil Biet", "Mayom" / "Mayom Wel"): a site already in
// one of the list's counties keeps it, as "Peth OTP" may be either.
const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
function ambiguousNames(sites) {
  return new Set(sites.filter((a) => sites.some((b) => b.county !== a.county && squash(b.name) !== squash(a.name) && squash(b.name).startsWith(squash(a.name)))).map((a) => a.name));
}

/**
 * A resolver for one country: (siteName, dhis2County) -> county name.
 * Order: the assigned list, then the DHIS2 county written like Anchor's
 * county names ("Aweil Centre County" -> "Aweil Center").
 */
function countyResolver(countryCode, knownCounties = []) {
  const sites = listFor(countryCode);
  const match = sites ? siteMatcher(sites) : null;
  const area = AREAS[String(countryCode || "").toUpperCase()] || null;
  const ambiguous = sites ? ambiguousNames(sites) : new Set();
  const listCounties = new Set((sites || []).map((x) => x.county));
  const known = new Map(knownCounties.map((c) => [norm(c), c]));
  return (siteName, currentCounty) => {
    const current = currentCounty ? known.get(norm(currentCounty)) || String(currentCounty).replace(/\s+county$/i, "").trim() : null;
    if (!match || (current && area && !area.test(current))) return current;
    const hit = match(siteName, currentCounty);
    if (!hit) return current;
    if (ambiguous.has(hit.name) && current && listCounties.has(current)) return current;
    return hit.county;
  };
}
const norm = (s) => countyKey(s).replace(/centre/g, "center");

/** Resolver for an implementation (reads its country and county names). */
async function countyResolverFor(prisma, implementationId) {
  const impl = await prisma.implementation.findUnique({ where: { id: implementationId }, select: { country: { select: { code: true } } } });
  const counties = await prisma.county.findMany({ where: { implementationId }, select: { name: true } });
  return countyResolver(impl?.country?.code, counties.map((c) => c.name));
}

module.exports = { LISTS, countyResolver, countyResolverFor };
