/**
 * Spiral NY's four plans (Plan of Action, 2026-11-19) and how free text becomes one of them.
 * Used by the lead sheet parser, the form entries, Analytics and Leads, so every tool agrees.
 */
export const PLANS = ["100%", "90%", "Referral", "Park Your License"] as const;
export type Plan = (typeof PLANS)[number];

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * "Platinum 100% Commission Package - $498.16" -> "100%", "Platinum No Commission Splits - $498.16" ->
 * "100%", "Park your License Agent Package" -> "Park Your License". A percentage written with "%" wins over other numbers in the text (a price
 * like "$100" never makes a 90% plan look like 100%).
 */
export function normalizePlan(value: unknown): Plan | null {
  // A sheet cell formatted as a percentage arrives unformatted as a fraction: 90% -> 0.9, 100% -> 1.
  const n = typeof value === "number" ? value : /^\d*\.?\d+$/.test(String(value ?? "").trim()) ? Number(value) : NaN;
  if (n === 1) return "100%";
  if (n === 0.9) return "90%";
  const s = norm(value);
  if (/100\s*%/.test(s)) return "100%";
  if (/(^|[^0-9])90\s*%/.test(s)) return "90%";
  // The package names alone: the no-splits page sells "Platinum No Commission Splits - $498.16".
  if (/platinum|no (commission )?splits?/.test(s)) return "100%";
  if (s.includes("premium")) return "90%";
  if (s.includes("100")) return "100%";
  if (s.includes("90")) return "90%";
  if (s.includes("referral")) return "Referral";
  if (s.includes("park")) return "Park Your License";
  return null;
}

/**
 * The same rule in SQL, for migrations and queries over stored text (form entries keep the plan
 * exactly as the form sent it). Tested against normalizePlan.
 */
export function planCaseSql(column: string): string {
  // Text patterns rather than a numeric cast: Postgres may evaluate both sides of an AND, and a
  // cast of ordinary text would fail.
  const c = `lower(btrim(${column}))`;
  return `case
    when ${c} ~ '^0*1(\\.0+)?$' then '100%'
    when ${c} ~ '^0*\\.90*$' then '90%'
    when ${c} ~ '100\\s*%' then '100%'
    when ${c} ~ '(^|[^0-9])90\\s*%' then '90%'
    when ${c} ~ 'platinum|no (commission )?splits?' then '100%'
    when strpos(${c}, 'premium') > 0 then '90%'
    when strpos(${c}, '100') > 0 then '100%'
    when strpos(${c}, '90') > 0 then '90%'
    when strpos(${c}, 'referral') > 0 then 'Referral'
    when strpos(${c}, 'park') > 0 then 'Park Your License'
  end`;
}
