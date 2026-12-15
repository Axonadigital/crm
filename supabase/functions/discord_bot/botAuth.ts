import { constantTimeEqual } from "../_shared/constantTime.ts";

/**
 * Stämmer `x-bot-secret` från Gideon med DISCORD_BOT_SECRET?
 *
 * Saknad eller tom hemlighet på serversidan ger alltid false, så att en
 * felkonfigurerad funktion aldrig släpper igenom anrop.
 */
export function isValidBotSecret(
  expected: string | null | undefined,
  provided: string | null | undefined,
): boolean {
  if (!expected || !provided) return false;
  return constantTimeEqual(provided, expected);
}
