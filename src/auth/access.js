// Who may administer what, and how far a user's read access reaches.
//
//  - SUPER_ADMIN: global. Every implementation (country/programme).
//  - COUNTRY_ADMIN: one implementation. Its users, supply configuration and
//    all of its data, never another country's.
//  - Country-wide VIEWER: a viewer with an implementation but no location
//    reads everything in that implementation.
//  - Users with an area (programme manager / officer, logistics manager, a
//    viewer given counties or sites) see the locations of that area only
//    (user.area, loaded at sign-in by loadArea).
//  - Everyone else is scoped by their assigned location (see dashboard
//    getScope and inventory/scope.js). A warehouse assignment reaches every
//    location below it (main warehouse -> field bases -> sites).
//
// Permission roles: the checks across the API use req.user.role, the role a
// user acts as. A programme manager / officer acts as a VIEWER (read-only) on
// their area; a logistics manager as a WAREHOUSE_OFFICER at the warehouse they
// are working at; Clinician is the old name of Facility Staff (FACILITY_OFFICER).
// req.user.accountRole keeps the role the account was given.

const prisma = require("../lib/prisma");

const isSuperAdmin = (user) => user?.role === "SUPER_ADMIN";
const isCountryAdmin = (user) => user?.role === "COUNTRY_ADMIN";
const isAdmin = (user) => isSuperAdmin(user) || isCountryAdmin(user);

/** Reads every location of one implementation (country admin, country-wide viewer). */
function countryWideImplementationId(user) {
  if (!user?.implementationId) return null;
  if (user.area) return null;
  if (isCountryAdmin(user)) return String(user.implementationId);
  if (user.role === "VIEWER" && !user.facilityId) return String(user.implementationId);
  return null;
}

/**
 * The implementation an admin request applies to. SUPER_ADMIN may name one
 * (or none = all); a COUNTRY_ADMIN is always pinned to their own, whatever
 * they ask for.
 */
function adminImplementationId(req, requested) {
  if (isCountryAdmin(req.user)) return req.user.implementationId ? String(req.user.implementationId) : "__none__";
  const value = requested ?? req.query?.implementationId ?? null;
  return value ? String(value) : null;
}

/** May this user administer a record that belongs to `implementationId`? */
function canAdministerImplementation(user, implementationId) {
  if (isSuperAdmin(user)) return true;
  if (isCountryAdmin(user)) return !!implementationId && String(implementationId) === String(user.implementationId);
  return false;
}

/** Express guard: SUPER_ADMIN or COUNTRY_ADMIN (use after requireAuth). */
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ message: "Unauthorized" });
  if (!isAdmin(req.user)) return res.status(403).json({ message: "Forbidden" });
  if (isCountryAdmin(req.user) && !req.user.implementationId) {
    return res.status(403).json({ message: "Country admin account is not linked to a country" });
  }
  return next();
}

/**
 * A location and every location below it, following the stock-location
 * parent or the legacy warehouseId link. Kenya's one-level hierarchy gives the
 * same result as before (warehouse + its facilities).
 */
async function locationWithDescendants(rootId) {
  const ids = new Set([String(rootId)]);
  let frontier = [String(rootId)];
  for (let depth = 0; depth < 6 && frontier.length; depth += 1) {
    const children = await prisma.facility.findMany({
      where: {
        OR: [{ parentStockLocationId: { in: frontier } }, { warehouseId: { in: frontier } }],
        id: { notIn: [...ids] },
      },
      select: { id: true },
    });
    frontier = children.map((c) => c.id).filter((id) => !ids.has(id));
    frontier.forEach((id) => ids.add(id));
  }
  return [...ids];
}

// ---------------------------------------------------------------------------
// Roles with an area, permission roles and dashboard sections
// ---------------------------------------------------------------------------
const AREA_ROLES = new Set(["PROGRAM_MANAGER", "PROGRAM_OFFICER", "LOGISTICS_MANAGER"]);
const PERMISSION_ROLE = { CLINICIAN: "FACILITY_OFFICER", PROGRAM_MANAGER: "VIEWER", PROGRAM_OFFICER: "VIEWER", LOGISTICS_MANAGER: "WAREHOUSE_OFFICER" };
const permissionRole = (role) => PERMISSION_ROLE[role] || role;

// Parts of the dashboard. Viewers and programme managers / officers can be
// limited to some (User.sections); research is only for those given it.
const SECTIONS = ["LOGISTICS", "CLINICAL", "OUTCOMES", "RESEARCH"];
const DEFAULT_SECTIONS = ["LOGISTICS", "CLINICAL", "OUTCOMES"];
const SECTION_ROLES = new Set(["VIEWER", "PROGRAM_MANAGER", "PROGRAM_OFFICER"]);

/** Sections this account may open, or null for no limit (admins, staff roles). */
function userSections(accountRole, stored) {
  if (!SECTION_ROLES.has(accountRole)) return null;
  const list = Array.isArray(stored) ? stored.filter((x) => SECTIONS.includes(x)) : null;
  return list && list.length ? list : DEFAULT_SECTIONS;
}

/** May this user open a section? (req.user) */
function hasSection(user, section) {
  if (!user) return false;
  if (isSuperAdmin(user) || isCountryAdmin(user)) return true;
  if (!user.sections) return section !== "RESEARCH";
  return user.sections.includes(section);
}

/**
 * The area of a user with counties / locations: every location id it covers
 * (a warehouse reaches every location below it) and the counties' names (for
 * DHIS2 records at sites that are not in Anchor). null = no area.
 */
async function loadArea(dbUser) {
  const rows = dbUser.areas || (await prisma.userArea.findMany({ where: { userId: dbUser.id } }));
  if (!rows.length && !AREA_ROLES.has(dbUser.role)) return null;
  const implementationId = dbUser.implementationId || "__none__";
  const countyIds = rows.map((r) => r.countyId).filter(Boolean);
  const pickedIds = rows.map((r) => r.facilityId).filter(Boolean);
  const ids = new Set();
  const counties = countyIds.length ? await prisma.county.findMany({ where: { id: { in: countyIds }, implementationId }, select: { id: true, name: true } }) : [];
  if (counties.length) {
    const inCounties = await prisma.facility.findMany({ where: { implementationId, countyId: { in: counties.map((c) => c.id) } }, select: { id: true } });
    inCounties.forEach((f) => ids.add(f.id));
  }
  const picked = pickedIds.length ? await prisma.facility.findMany({ where: { id: { in: pickedIds }, implementationId }, select: { id: true, type: true } }) : [];
  for (const f of picked) {
    if (f.type === "WAREHOUSE") (await locationWithDescendants(f.id)).forEach((id) => ids.add(id));
    else ids.add(f.id);
  }
  return {
    locationIds: [...ids],
    countyIds: counties.map((c) => c.id),
    countyNames: counties.map((c) => c.name),
    // The locations named one by one (a logistics manager's warehouses).
    pickedIds: picked.map((f) => f.id),
  };
}

/** Client IP for audit entries (Express sets req.ip; honours a proxy if trusted). */
function clientIp(req) {
  return String(req.ip || req.headers?.["x-forwarded-for"] || req.socket?.remoteAddress || "").slice(0, 100) || null;
}

module.exports = {
  isSuperAdmin,
  isCountryAdmin,
  isAdmin,
  countryWideImplementationId,
  adminImplementationId,
  canAdministerImplementation,
  requireAdmin,
  locationWithDescendants,
  clientIp,
  AREA_ROLES,
  SECTIONS,
  DEFAULT_SECTIONS,
  SECTION_ROLES,
  permissionRole,
  userSections,
  hasSection,
  loadArea,
};
