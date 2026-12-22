// Wire format for core money fields: rupees as a decimal string. Parsed with string arithmetic so
// values like "1234.56" never pass through binary floating point.
export function parseRupeesToPaise(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const cleaned = raw.replace(/₹|INR|Rs\.?|,|\s/gi, "");
  if (cleaned === "") return null;
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (!m || (m[2] === "" && !m[3])) throw new Error(`unparseable core amount: ${JSON.stringify(raw)}`);
  const [, sign, whole, frac = ""] = m;
  const fracPaise = Number((frac + "00").slice(0, 2)) + (Number(frac[2] ?? "0") >= 5 ? 1 : 0);
  const paise = Number(whole || "0") * 100 + fracPaise;
  return sign ? -paise : paise;
}

export function formatRupees(paise: number): string {
  if (!Number.isInteger(paise)) throw new Error(`paise must be an integer, got ${paise}`);
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
