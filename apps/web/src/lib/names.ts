/**
 * True when typed text reads like a business name rather than a person's name, so forms can offer to add it as a company.
 * Only a hint: nothing is decided from it without the person's click.
 */
export function looksLikeCompany(text: string): boolean {
  const t = text.trim();
  if (t.length < 3) return false;
  if (/[,&]|\b\d/.test(t)) return true;
  return /\b(inc|llc|llp|ltd|co|corp|corporation|company|p\.?a\.?|p\.?c\.?|pllc|associates|group|partners|studio|bank|church|school|dental|law|legal)\.?$/i.test(t);
}
