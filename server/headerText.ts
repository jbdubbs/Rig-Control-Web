// Admin-set header text (#136): a short radio name/location string shown in the header for all
// users. Pure so it can be unit tested; the socket handler lives in auth.ts.

export const HEADER_TEXT_MAX = 50;

// C0/C1 controls (incl. ESC, newline, tab). Replaced with a space so "a\nb" reads "a b".
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/g;
// Zero-width, bidi-override/isolate characters and BOM: invisible, and could be used to spoof or
// reorder what other users read.
const INVISIBLE_CHARS_RE = /[​-‏‪-‮⁦-⁩﻿]/g;

/**
 * Returns the cleaned string (possibly empty, meaning "cleared"), or null when `value` is not a
 * string at all. Truncates by code point so a surrogate pair is never split.
 */
export function sanitizeHeaderText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .normalize("NFC")
    .replace(CONTROL_CHARS_RE, " ")
    .replace(INVISIBLE_CHARS_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(cleaned).slice(0, HEADER_TEXT_MAX).join("").trim();
}
