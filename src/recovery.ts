// Compact, safe descriptions of failed bot actions for the recovery advisor.
// Never send raw coordinates, chat text or server messages to the model.
export function failureCategory(action: string, error: unknown) {
  const s = String(error ?? "").toLowerCase();
  if (/scaffold inaccessible/.test(s)) return "scaffold_inaccessible";
  if (/site clearance|cabin clearance|clearance pending|site-clear/.test(s))
    return "site_blocked";
  if (
    /no legal placement|reachable support face|target out of reach|placement unconfirmed|place.*unconfirmed/.test(
      s,
    )
  )
    return "placement_blocked";
  if (
    /chest stand unreachable|missing own chest|storage_access|some storage inaccessible|storage.*inaccessible/.test(
      s,
    )
  )
    return "storage_unreachable";
  if (
    /chest transfer unconfirmed|unconfirmed withdrawal|unable to withdraw|chest.*full|stale chest/.test(
      s,
    )
  )
    return "storage_transfer";
  if (
    /no clear station outside house|workbench unavailable|missing shaped recipe|craft result not received|missing .* face/.test(
      s,
    )
  )
    return "crafting_station";
  if (/inventory is full|inventory almost full/.test(s)) return "inventory_full";
  if (/stalled|no progress|unchanged/.test(s)) return "no_progress";
  if (
    /path nopath|path timeout|path unavailable|no dry stand|\bno ?path\b|route|walk stopped|unreachable|no mining frontier/.test(
      s,
    )
  )
    return "path_blocked";
  if (/outside zone|outside plot|protected|land_denied|forbidden/.test(s))
    return "zone_blocked";
  if (
    /missing|need |no stored|no reachable|shortfall|deficit|insufficient|not enough/.test(
      s,
    )
  )
    return "missing_resource";
  if (/threat|danger|hostile|combat/.test(s)) return "danger";
  if (action === "farm" && /path|blocked|timeout/.test(s)) return "path_blocked";
  return "failed";
}

/** Keep an internal error hint without numbers/coordinates or chat content. */
export function failureDetail(error: unknown) {
  return String(error ?? "")
    .replace(/[-+]?\d+(?:[.,]\d+)*/g, "N")
    .replace(/[^\p{L}\p{N} .,:;()_\-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}
