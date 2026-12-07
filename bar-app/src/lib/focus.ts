// Starts a focus block on the Bar itself. See docs/contract.md, "Starting the next block from the app".
import { device } from "@shared/device";
import manifest from "../appmeta/manifest.json";

/**
 * Starts BUSY for `minutes` with the look of the user's own BUSY profile, without writing any profile.
 *
 * PUT /api/busy/snapshot launches the BUSY program, which replaces this app: on success the app is stopped by the
 * firmware, usually before this promise settles. Resolves false when the Bar refused.
 */
export async function startBlock(minutes: number): Promise<boolean> {
  try {
    const profile = await device.BusyProfileGet({ slot: "busy" });
    // The firmware silently ignores a snapshot older than the current one, and refuses one from the future.
    const current = await device.BusySnapshotGet();
    const timestamp = Math.max(Date.now() - 1000, (current.snapshot_timestamp_ms ?? 0) + 1);
    await device.BusySnapshotSet({
      snapshot: {
        type: "SIMPLE",
        card_id: profile.id,
        time_left_ms: minutes * 60 * 1000,
        is_paused: false,
        busy_bar_settings: profile.busy_bar_settings,
      },
      snapshot_timestamp_ms: timestamp,
    });
    return true;
  } catch (err) {
    console.error(`${manifest.id}: could not start the block: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
