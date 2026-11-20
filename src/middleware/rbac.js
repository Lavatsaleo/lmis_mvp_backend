function requireRole(...args) {
  // allow: requireRole("SUPER_ADMIN","WAREHOUSE_OFFICER")
  // allow: requireRole(["SUPER_ADMIN","WAREHOUSE_OFFICER"])
  const roles = Array.isArray(args[0]) ? args[0] : args;

  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });

    // Clinician is the old name of Facility Staff (FACILITY_OFFICER): a route
    // open to either is open to both.
    const allowed = roles.includes(req.user.role) || (req.user.role === "FACILITY_OFFICER" && roles.includes("CLINICIAN"));
    if (!allowed) {
      return res.status(403).json({ message: "Forbidden" });
    }

    next();
  };
}

module.exports = { requireRole };
