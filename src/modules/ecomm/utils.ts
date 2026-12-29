export function generateSlug(text: string): string {
  return text
    .toString()
    .normalize('NFD')                   // Split accented characters into base letters and diacritics
    .replace(/[\u0300-\u036f]/g, '')    // Remove diacritics/accents
    .toLowerCase()                      // Convert to lowercase
    .trim()                             // Trim leading and trailing whitespace
    .replace(/[^a-z0-9\s-]/g, '')       // Remove non-alphanumeric characters (except spaces and hyphens)
    .replace(/[\s_-]+/g, '-')           // Replace spaces, underscores, and multiple hyphens with a single hyphen
    .replace(/^-+|-+$/g, '');           // Remove leading or trailing hyphens
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function isNonNegativeInteger(value: unknown) {
  return isPositiveInteger(value) || value === 0;
}

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}