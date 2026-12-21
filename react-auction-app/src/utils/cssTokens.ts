/** Reads a CSS colour token (custom property) as #rrggbb, e.g. for `<input type="color">` defaults. Empty if unset or not hex. */
export function cssColorToken(name: string): string {
  if (typeof document === 'undefined') return '';
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(raw);
  return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : '';
}
