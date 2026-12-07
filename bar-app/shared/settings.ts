// Reads the app's settings from the Bar's own HTTP API (GET /api/apps/settings), which an app may do for its own id.
// Firmware 1.3.1 has no global `Settings` object, so the template's first version of this file always gave null.
import { device } from "@shared/device";
import manifest from "../src/appmeta/manifest.json";

/** Stored values: a flat field id -> value map, as src/appmeta/settings.json names the fields. */
export type SettingsValues = Record<string, unknown>;

/**
 * The values saved on the app's settings page (the Bar's web page, Apps, this app), or null when the Bar does not
 * answer. Read once at start; the settings page offers Restart after a save.
 */
export async function loadValues(): Promise<SettingsValues | null> {
  try {
    const document = await device.AppsSettingsGet({ app_id: manifest.id });
    return (document.values ?? null) as SettingsValues | null;
  } catch (err) {
    console.error(`${manifest.id}: settings unavailable, using defaults: ${String(err)}`);
    return null;
  }
}

/** A trimmed string, or the fallback. */
export function text(values: SettingsValues | null, key: string, fallback: string): string {
  const value = values?.[key];
  return typeof value === "string" ? value.trim() : fallback;
}

/** A boolean, or the fallback. */
export function flag(values: SettingsValues | null, key: string, fallback: boolean): boolean {
  const value = values?.[key];
  return typeof value === "boolean" ? value : fallback;
}

/** One of the given options, or the fallback. */
export function choice<T extends string>(values: SettingsValues | null, key: string, options: readonly T[], fallback: T): T {
  const value = values?.[key];
  return typeof value === "string" && (options as readonly string[]).includes(value) ? (value as T) : fallback;
}
