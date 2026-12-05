/**
 * Accent-, case- and punctuation-insensitive form of a text, used to check that a quote really occurs in a passage.
 * Kept in its own module so both the brief service and the audio library can use it without importing each other.
 */
export function normalizeForSourceMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
