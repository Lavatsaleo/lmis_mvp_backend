// Dashboard sections a viewer / programme manager / officer may be limited to
// (User.sections): Logistics, Clinical (digital register, children, reports),
// Outcomes (programme map) and Research. Admins and staff roles have no limit.

const { requireAuth } = require("./auth");
const { hasSection } = require("../auth/access");

const refuse = (res) => res.status(403).json({ message: "Your account cannot open this section" });

/** Guard a whole router: the user must have `section`. */
function requireSection(section) {
  return (req, res, next) =>
    requireAuth(req, res, () => (hasSection(req.user, section) ? next() : refuse(res)));
}

// /api/dashboard serves several sections: decide by path.
const DASHBOARD_SECTIONS = [
  [/^\/programme-map/, "OUTCOMES"],
  [/^\/(children|reports|duplicate-cases)/, "CLINICAL"],
  [/^\/(alerts|facility-list|facilities\/)/, "LOGISTICS"],
];
function dashboardSections(req, res, next) {
  const section = DASHBOARD_SECTIONS.find(([re]) => re.test(req.path))?.[1];
  if (!section) return next();
  return requireAuth(req, res, () => (hasSection(req.user, section) ? next() : refuse(res)));
}

module.exports = { requireSection, dashboardSections };
