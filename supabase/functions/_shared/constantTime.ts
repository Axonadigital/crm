/**
 * Jämförelse av hemligheter i konstant tid.
 *
 * Varför en egen funktion: `crypto.subtle.timingSafeEqual` finns i Node men
 * INTE i Deno/Supabase edge runtime. discord_bot använde den och kraschade med
 * "crypto.subtle.timingSafeEqual is not a function" på varje korrekt
 * autentiserat anrop (500 i prod 2026-12-10 och 2026-12-14).
 *
 * Funktionen går alltid igenom den längsta av de två strängarna och avbryter
 * inte vid första olika byte, så tiden avslöjar inte hur stor del som stämde.
 * Olika längd ger alltid false.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  const length = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < length; i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}
