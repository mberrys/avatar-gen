import type { Channel } from "./types.js";

const swap = (name: string) =>
  name.endsWith("_L") ? `${name.slice(0, -2)}_R` : name.endsWith("_R") ? `${name.slice(0, -2)}_L` : name;

/** Left/right swap of channel names. Centre channels (head, torso, root) are unchanged by name. */
export function mirrorChannels(channels: readonly Channel[]): Channel[] {
  return channels.map((c) => swap(c) as Channel);
}

/** Swaps side-specific anchor targets too (`ear_L` -> `ear_R`); centre anchors (`bridge`, `grip`) stay. */
export function mirrorIk(ik: Partial<Record<Channel, string>>): Partial<Record<Channel, string>> {
  const out: Partial<Record<Channel, string>> = {};
  for (const [c, anchor] of Object.entries(ik)) out[swap(c) as Channel] = swap(anchor!);
  return out;
}

/**
 * A mirrored play is a reflection across the body's mid-plane, not only a name swap:
 * every track is reflected, centre nodes included. For a glTF node track that means
 * position (x, y, z) -> (-x, y, z) and rotation quaternion (x, y, z, w) -> (x, -y, -z, w),
 * applied to the side-swapped track. The player builds this copy once per clip and caches it.
 */
export const MIRROR_RULE = "swap _L/_R tracks; position x -> -x; quaternion y,z -> -y,-z (glTF axes)";
