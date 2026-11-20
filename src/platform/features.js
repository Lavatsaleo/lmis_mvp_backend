// Features still being built. While a feature is not released only Super
// Admins can use it, so the code can ship without other users seeing it.
// Turn a flag on (true) when the feature is finished.
const RELEASED = {
  // Research samples (swabs) from the sites to the laboratory, and the
  // Researcher (laboratory) role.
  researchSamples: false,
};

const isReleased = (feature) => !!RELEASED[feature];

/** True when this user may use the feature now. */
const canUseFeature = (user, feature) => isReleased(feature) || user?.role === "SUPER_ADMIN";

module.exports = { RELEASED, isReleased, canUseFeature };
