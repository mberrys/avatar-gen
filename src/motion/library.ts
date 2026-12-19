import type { Behaviour, Channel } from "./types.js";

/**
 * The behaviour library: about 100 clips, grouped by the family that shares them.
 *
 * Clip names are the ones the Blender bake must export. Until those exist this is
 * the authoring checklist and the input to the resolver tests.
 */

type Opts = Partial<Omit<Behaviour, "id" | "kind" | "layer" | "requires" | "channels" | "energy">>;
type E = 1 | 2 | 3;

const H2: Channel[] = ["hand_L", "hand_R"];

function ev(id: string, requires: string[], channels: Channel[], durationSec: number, energy: E, o: Opts = {}): Behaviour {
  return {
    id, clip: id, kind: "event", layer: "override", requires, channels, durationSec, energy,
    weight: 1, cooldownSec: 20, ...o,
  };
}
function add(id: string, requires: string[], channels: Channel[], energy: E, o: Opts = {}): Behaviour {
  return { id, clip: id, kind: "loop", layer: "additive", requires, channels, energy, weight: 1, ...o };
}
function base(id: string, energy: E, beats: number): Behaviour {
  return { id, clip: id, kind: "loop", layer: "base", requires: [], channels: ["torso"], energy, weight: 1, beats };
}
function proc(id: string, requires: string[], channels: Channel[], o: Opts = {}): Behaviour {
  return { id, kind: "procedural", layer: "additive", requires, channels, energy: 2, weight: 1, ...o };
}

export const FAMILIES = {
  universal: [
    base("breathe_slow", 1, 6), base("breathe_soft", 2, 5), base("breathe_bouncy", 3, 4),
    add("sway_idle", [], ["root"], 1), add("head_drift", [], ["head"], 2, { beats: 12 }),
    ev("weight_shift", [], ["root", "foot_L", "foot_R"], 2.4, 1, { mirrorable: true, weight: 1.4, cooldownSec: 8 }),
    ev("look_around", [], ["head", "eyes"], 3.0, 2, { mirrorable: true, weight: 1.3, cooldownSec: 10 }),
    ev("look_up_think", [], ["head", "eyes", "brows"], 2.6, 1),
    ev("glance_camera", [], ["head", "eyes", "mouth"], 1.8, 2, { weight: 1.2, cooldownSec: 15 }),
    ev("double_take", [], ["head", "eyes", "brows"], 1.6, 3, { cooldownSec: 60 }),
    ev("stretch_arms", [], ["torso", ...H2, "mouth"], 3.6, 2, { cooldownSec: 90 }),
    ev("yawn", [], ["head", "mouth", "hand_L"], 3.2, 1, { cooldownSec: 120 }),
    ev("sigh", [], ["torso", "head"], 2.2, 1, { cooldownSec: 40 }),
    ev("shrug", [], ["torso", ...H2, "brows"], 1.6, 2, { cooldownSec: 45 }),
    ev("small_hop", [], ["root", "torso"], 1.2, 3, { cooldownSec: 45 }),
    ev("toe_tap", [], ["foot_R"], 2.0, 2, { mirrorable: true, cooldownSec: 15 }),
    ev("heel_rock", [], ["root", "foot_L", "foot_R"], 2.4, 2),
    ev("neck_roll", [], ["head"], 2.8, 1, { cooldownSec: 60 }),
    ev("shoulder_roll", [], ["torso"], 2.0, 2, { cooldownSec: 40 }),
    ev("lean_back", [], ["torso", "head"], 2.6, 1),
    ev("lean_in", [], ["torso", "head"], 2.2, 2),
    ev("nod_to_self", [], ["head"], 1.4, 2, { cooldownSec: 15 }),
    ev("smile_flash", [], ["mouth", "brows"], 1.2, 2, { cooldownSec: 15 }),
    ev("hum", [], ["mouth", "head"], 3.0, 2),
    ev("look_down_feet", [], ["head", "eyes"], 1.8, 1),
    ev("scan_room", [], ["head", "eyes", "torso"], 3.8, 1, { mirrorable: true }),
    ev("settle_wiggle", [], ["root", "torso"], 1.6, 3),
    ev("cheek_puff", [], ["mouth"], 1.4, 2, { cooldownSec: 60 }),
    ev("brow_raise", [], ["brows"], 1.0, 2, { cooldownSec: 12 }),
    ev("tiny_bounce", [], ["root"], 1.2, 3, { cooldownSec: 20 }),
  ],
  pose: [
    ev("wave_settle", ["pose:wave"], ["hand_R", "head"], 2.4, 3, { mirrorable: true, weight: 1.6 }),
    ev("wave_again", ["pose:wave"], ["hand_R", "torso"], 2.0, 3, { cooldownSec: 40 }),
    ev("thumbs_pump", ["pose:thumbs-up"], ["hand_R"], 1.4, 3, { weight: 1.4 }),
    ev("hips_rock", ["pose:hands-on-hips"], ["root", "torso"], 2.4, 2, { weight: 1.4 }),
    ev("hips_nod", ["pose:hands-on-hips"], ["head", "torso"], 1.6, 2),
    ev("chin_rub", ["pose:thinking"], ["hand_R", "head", "brows"], 3.0, 1, { weight: 1.6 }),
    ev("think_tap_temple", ["pose:thinking"], ["hand_R", "head"], 2.0, 2),
    ev("jump_land_wobble", ["pose:jump"], ["root", "torso"], 1.4, 3, { weight: 1.6 }),
  ],
  hair: [
    ev("hair_tuck", ["dangle"], ["hand_L", "head"], 2.0, 2, { excludes: ["headwear"], ik: { hand_L: "ear_L" }, mirrorable: true }),
    ev("hair_flip", ["long-hair"], ["head", "torso"], 1.6, 3, { cooldownSec: 60 }),
    ev("ponytail_tighten", ["ponytail"], H2, 2.8, 2, { cooldownSec: 120 }),
    ev("scratch_head", [], ["hand_R", "head"], 2.2, 2, { excludes: ["headwear"], ik: { hand_R: "crown" }, cooldownSec: 60 }),
    ev("pat_hair", ["short-hair"], ["hand_R", "head"], 1.6, 2, { ik: { hand_R: "crown" } }),
    ev("bun_check", ["bun"], ["hand_L", "head"], 1.8, 2, { ik: { hand_L: "bun" } }),
    ev("adjust_headwear", ["headwear"], ["hand_R", "head"], 1.8, 2, { ik: { hand_R: "brim" }, weight: 1.3 }),
    proc("hair_spring", ["dangle"], ["head"]),
  ],
  face: [
    ev("push_glasses_up", ["eyewear"], ["hand_R", "head"], 1.4, 2, { ik: { hand_R: "bridge" }, weight: 1.6, cooldownSec: 25 }),
    ev("clean_glasses", ["eyewear"], [...H2, "head", "eyes"], 4.0, 1, { ik: { hand_L: "bridge" }, cooldownSec: 150 }),
    ev("peer_over_glasses", ["eyewear"], ["head", "brows"], 1.8, 2),
    ev("rub_eyes", ["sleepy"], ["hand_L", "hand_R", "eyes"], 2.4, 1, { weight: 1.5 }),
    ev("slow_blink_nod", ["sleepy"], ["eyes", "head"], 2.0, 1, { weight: 1.3 }),
    ev("sparkle_squint", ["sparkle"], ["eyes", "mouth"], 1.2, 3, { weight: 1.4 }),
    proc("blink", [], ["eyes"]),
    proc("saccade", [], ["eyes"]),
  ],
  clothing: [
    ev("tug_collar", ["collar"], ["hand_R", "head"], 1.6, 2, { ik: { hand_R: "collar" } }),
    ev("straighten_lapels", ["lapels"], H2, 2.0, 2, { weight: 1.3 }),
    ev("roll_sleeve", ["sleeves"], H2, 2.8, 2, { mirrorable: true, cooldownSec: 120 }),
    ev("hands_in_pockets", ["pockets"], [...H2, "torso"], 3.6, 1, { cooldownSec: 60 }),
    ev("hood_pull", ["hood"], [...H2, "head"], 2.4, 2, { cooldownSec: 150 }),
    ev("brush_off_coat", ["coat"], ["hand_R", "torso"], 1.8, 2, { mirrorable: true }),
    ev("zip_fidget", ["zip"], ["hand_R"], 1.6, 2),
    ev("snap_straps", ["straps"], H2, 1.4, 3),
    ev("wipe_hands_apron", ["apron"], H2, 2.2, 2, { weight: 1.4 }),
    ev("tug_hem", ["short-sleeves"], H2, 1.6, 2),
  ],
  accessories: [
    ev("check_watch", ["wrist"], ["hand_L", "head", "eyes"], 1.8, 2, { ik: { hand_L: "wrist_face" }, weight: 1.5, cooldownSec: 30 }),
    ev("tap_watch", ["wrist"], ["hand_L", "hand_R"], 1.4, 3, { cooldownSec: 45 }),
    ev("headphone_press", ["audio"], ["hand_R", "head", "eyes"], 2.0, 2, { ik: { hand_R: "cup_R" }, weight: 1.3, mirrorable: true }),
    ev("headphone_adjust", ["audio"], H2, 1.8, 2, { cooldownSec: 60 }),
    add("music_bob", ["audio"], ["head"], 2, { weight: 0.6, beats: 1 }),
    ev("badge_flip", ["badge"], ["hand_R", "head"], 1.8, 2, { ik: { hand_R: "badge" } }),
    ev("strap_hitch", ["bag"], ["hand_R", "torso"], 1.4, 2, { mirrorable: true, weight: 1.2 }),
    ev("scarf_fix", ["scarf"], H2, 2.0, 1),
    ev("earring_touch", ["earrings"], ["hand_L", "head"], 1.4, 1, { ik: { hand_L: "ear_L" } }),
    ev("brim_tip", ["brim"], ["hand_R", "head"], 1.2, 3, { ik: { hand_R: "brim" } }),
    ev("mic_check", ["mic"], ["hand_R", "mouth"], 1.6, 3, { ik: { hand_R: "mic" } }),
    proc("dangle_spring", ["dangle"], ["torso"]),
  ],
  props: [
    ev("look_at_held", ["handheld"], ["hand_R", "head", "eyes"], 2.2, 1, { ik: { hand_R: "grip" }, weight: 1.3 }),
    ev("turn_over_held", ["handheld"], ["hand_R", "eyes"], 2.4, 2, { excludes: ["heavy", "drink"] }),
    ev("lift_held", ["handheld"], ["hand_R", "torso"], 1.6, 2, { excludes: ["two-hand"] }),
    ev("type_burst", ["typing"], [...H2, "eyes"], 3.0, 2, { weight: 1.6, cooldownSec: 6 }),
    ev("lid_adjust", ["typing"], H2, 1.6, 1, { cooldownSec: 60 }),
    ev("scroll_thumb", ["scroll"], ["hand_R", "eyes"], 2.6, 2, { weight: 1.5, cooldownSec: 8 }),
    ev("sip", ["drink"], ["hand_R", "head", "mouth"], 2.6, 1, { ik: { hand_R: "rim" }, weight: 1.6, cooldownSec: 25 }),
    ev("blow_on_drink", ["drink"], ["hand_R", "mouth"], 2.0, 1, { cooldownSec: 90 }),
    ev("flip_page", ["read"], [...H2, "eyes"], 1.6, 2, { weight: 1.4, cooldownSec: 10 }),
    ev("jot_note", ["write"], [...H2, "head"], 2.8, 2, { cooldownSec: 20 }),
    ev("point_chart", ["present"], ["hand_L", "head"], 2.0, 3, { weight: 1.5, mirrorable: true }),
    ev("spin_tool", ["tool"], ["hand_R"], 1.6, 3, { excludes: ["heavy"], weight: 1.3 }),
    ev("heft_heavy", ["heavy"], ["hand_R", "torso"], 2.0, 2, { weight: 1.3 }),
    ev("curl_rep", ["fitness"], ["hand_R", "torso"], 2.4, 3, { weight: 1.4, cooldownSec: 15 }),
    ev("snap_photo", ["camera"], [...H2, "head"], 1.8, 3, { cooldownSec: 30 }),
    ev("game_mash", ["gaming"], [...H2, "eyes"], 2.6, 3, { weight: 1.6, cooldownSec: 6 }),
    ev("swoosh_toy", ["toy"], ["hand_R", "torso"], 2.2, 3, { weight: 1.4 }),
    ev("inspect_close", ["inspect"], ["hand_R", "head", "eyes"], 2.4, 1, { weight: 1.4 }),
    ev("water_plant", ["nurture"], [...H2, "head"], 2.6, 1, { weight: 1.3 }),
  ],
  combos: [
    add("type_on_beat", ["audio", "typing"], [...H2, "head"], 2, { weight: 0.8, beats: 2, supersedes: ["music_bob"] }),
    ev("sip_then_screen", ["drink", "screen"], ["hand_R", "head", "eyes"], 3.4, 1, { weight: 1.8, supersedes: ["sip"] }),
    ev("watch_then_sigh", ["wrist", "screen"], ["hand_L", "head", "torso"], 3.0, 1, { weight: 1.4, supersedes: ["check_watch"] }),
    ev("headphones_off_think", ["audio", "eyewear"], [...H2, "head"], 3.6, 1, { weight: 1.2, cooldownSec: 120 }),
    ev("badge_to_camera", ["badge", "pose:holding-prop"], ["hand_L", "head", "mouth"], 2.2, 2, { weight: 1.2, supersedes: ["badge_flip"] }),
    ev("game_win_hop", ["gaming", "mood:grin"], ["root", ...H2, "mouth"], 2.0, 3, { weight: 1.8, cooldownSec: 60 }),
  ],
} satisfies Record<string, Behaviour[]>;

export const LIBRARY: readonly Behaviour[] = Object.values(FAMILIES).flat();
