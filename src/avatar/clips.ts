/**
 * The clips behind the behaviour ids in src/motion/library.ts.
 *
 * A clip is a handful of keyed curves over 0..1 of its length, eased between keys and
 * evaluated at display rate, so it plays at whatever the screen runs at and exports at
 * any frame rate. Curves are offsets from rest and must start and end at 0.
 *
 * They are data and not baked transforms because arms have to reach: `hand_R.reach`
 * blends a hand toward an anchor (glasses, watch, headphone cup), and where that anchor
 * sits depends on this avatar's body and head. One clip fits them all.
 *
 *   rx ry rz   degrees; +rx nods forward, +ry turns to the avatar's left, +rz tilts to its right
 *   px py pz   units (the avatar is about 2.4 tall); +x is the avatar's left, +z is forward
 *   sx sy      scale offsets; root, torso and mouth only
 *   eyes.open, eyes.openL, eyes.openR   0 is open, -1 is closed
 *   brows.L brows.R (height), brows.tilt (+ is worried, - is stern)
 *   torso.shoulders   height of both shoulders
 */
export interface Clip {
  /** Where a hand goes when `reach` is 1, when the behaviour names no IK anchor. */
  to?: Partial<Record<"hand_L" | "hand_R", string>>;
  tracks: Record<string, readonly (readonly [number, number])[]>;
}

type Curves = Record<string, string>;

/** "0:0 .3:8 1:0" -> [[0,0],[.3,8],[1,0]] */
function clip(curves: Curves, to?: Clip["to"]): Clip {
  const tracks: Clip["tracks"] = {};
  for (const [name, text] of Object.entries(curves)) {
    tracks[name] = text.split(" ").map((k) => k.split(":").map(Number) as [number, number]);
  }
  return to ? { to, tracks } : { tracks };
}

const REACH = "0:0 .35:1 .66:1 1:0";
/** Small repeated taps between `a` and `b` of the clip. */
function taps(count: number, height: number, a: number, b: number): string {
  const keys = [`0:0`, `${a}:0`];
  for (let i = 0; i < count; i++) {
    const w = (b - a) / count;
    keys.push(`${(a + w * (i + 0.5)).toFixed(3)}:${height}`, `${(a + w * (i + 1)).toFixed(3)}:0`);
  }
  return [...keys, ...(b < 1 ? ["1:0"] : [])].join(" ");
}

export const CLIPS: Readonly<Record<string, Clip>> = {
  // ------------------------------------------------------------ any avatar
  weight_shift: clip({ "root.rz": "0:0 .3:3.2 .7:3.2 1:0", "root.px": "0:0 .3:-.03 .7:-.03 1:0" }),
  look_around: clip({ "head.ry": "0:0 .2:24 .42:24 .62:-20 .82:-20 1:0", "head.rx": "0:0 .2:-2 .52:3 .82:-2 1:0", "eyes.ry": "0:0 .1:8 .42:5 .52:-8 .82:-5 1:0" }),
  look_up_think: clip({ "head.rx": "0:0 .25:-11 .75:-11 1:0", "head.rz": "0:0 .3:6 .75:6 1:0", "eyes.rx": "0:0 .18:-7 .78:-7 1:0", "eyes.ry": "0:0 .2:6 .5:6 .6:-5 .78:-5 1:0", "brows.L": "0:0 .25:.03 .75:.03 1:0", "brows.R": "0:0 .25:.03 .75:.03 1:0" }),
  glance_camera: clip({ "head.ry": "0:0 .3:-9 .75:-9 1:0", "head.rz": "0:0 .3:4 .75:4 1:0", "eyes.ry": "0:0 .2:-5 .75:-5 1:0", "mouth.sx": "0:0 .4:.25 .75:.25 1:0" }),
  double_take: clip({ "head.ry": "0:0 .18:14 .34:14 .46:-12 .8:-10 1:0", "eyes.ry": "0:0 .14:7 .34:4 .42:-7 .8:-4 1:0", "brows.L": "0:0 .4:0 .5:.055 .8:.045 1:0", "brows.R": "0:0 .4:0 .5:.055 .8:.045 1:0", "head.rx": "0:0 .4:0 .5:-5 .8:-3 1:0" }),
  stretch_arms: clip({ "hand_L.reach": "0:0 .3:1 .65:1 1:0", "hand_R.reach": "0:0 .3:1 .65:1 1:0", "torso.sy": "0:0 .4:.06 .65:.06 1:0", "torso.rx": "0:0 .4:-6 .65:-6 1:0", "mouth.sy": "0:0 .4:.7 .65:.7 1:0" }, { hand_L: "up_L", hand_R: "up_R" }),
  yawn: clip({ "head.rx": "0:0 .35:-10 .65:-10 1:0", "mouth.sy": "0:0 .3:1.5 .65:1.5 .8:0 1:0", "hand_L.reach": "0:0 .3:1 .68:1 1:0" }, { hand_L: "mouth" }),
  sigh: clip({ "torso.sy": "0:0 .3:.045 .6:-.035 1:0", "torso.shoulders": "0:0 .3:.05 .6:-.03 1:0", "head.rx": "0:0 .3:-4 .65:8 1:0" }),
  shrug: clip({ "torso.shoulders": "0:0 .3:.1 .6:.1 1:0", "hand_L.px": "0:0 .3:.1 .6:.1 1:0", "hand_R.px": "0:0 .3:-.1 .6:-.1 1:0", "hand_L.py": "0:0 .3:.12 .6:.12 1:0", "hand_R.py": "0:0 .3:.12 .6:.12 1:0", "brows.L": "0:0 .3:.045 .6:.045 1:0", "brows.R": "0:0 .3:.045 .6:.045 1:0", "torso.rz": "0:0 .3:2 .6:2 1:0" }),
  small_hop: clip({ "root.sy": "0:0 .2:-.09 .4:.05 .62:.02 .74:-.08 .88:.02 1:0", "root.py": "0:0 .2:0 .46:.16 .7:0 1:0" }),
  tiny_bounce: clip({ "root.sy": "0:0 .15:-.05 .32:.03 .5:-.05 .68:.03 .85:-.03 1:0", "root.py": "0:0 .15:0 .32:.05 .5:0 .68:.05 .85:0 1:0" }),
  toe_tap: clip({ "foot_R.rx": "0:0 .15:-22 .28:0 .43:-22 .56:0 .71:-22 .85:0 1:0" }),
  heel_rock: clip({ "root.rx": "0:0 .25:3 .5:-3 .75:2.5 1:0", "foot_L.rx": "0:0 .25:0 .5:-12 .75:0 1:0", "foot_R.rx": "0:0 .25:0 .5:-12 .75:0 1:0" }),
  neck_roll: clip({ "head.rz": "0:0 .2:11 .5:0 .75:-11 1:0", "head.rx": "0:0 .2:3 .48:12 .75:3 1:0" }),
  shoulder_roll: clip({ "torso.shoulders": "0:0 .22:.075 .45:-.02 .67:.075 1:0", "torso.rx": "0:0 .22:3 .45:-3 .67:3 1:0" }),
  lean_back: clip({ "torso.rx": "0:0 .3:-8 .7:-8 1:0", "head.rx": "0:0 .35:5 .7:5 1:0" }),
  lean_in: clip({ "torso.rx": "0:0 .3:7 .7:7 1:0", "head.rx": "0:0 .35:-4 .7:-4 1:0" }),
  nod_to_self: clip({ "head.rx": "0:0 .2:9 .4:0 .6:7 1:0" }),
  smile_flash: clip({ "mouth.sx": "0:0 .3:.45 .7:.45 1:0", "brows.L": "0:0 .3:.03 .7:.03 1:0", "brows.R": "0:0 .3:.03 .7:.03 1:0" }),
  look_down_feet: clip({ "head.rx": "0:0 .3:15 .7:15 1:0", "eyes.rx": "0:0 .2:7 .7:7 1:0" }),
  settle_wiggle: clip({ "root.rz": "0:0 .15:3 .35:-3 .55:2.4 .75:-1.6 1:0", "torso.sy": "0:0 .3:-.035 .7:-.02 1:0" }),
  brow_raise: clip({ "brows.L": "0:0 .3:.055 .65:.055 1:0", "brows.R": "0:0 .3:.055 .65:.055 1:0" }),
  peek_side: clip({ "torso.rz": "0:0 .35:-7 .7:-7 1:0", "head.rz": "0:0 .35:-7 .7:-7 1:0", "head.ry": "0:0 .35:10 .7:10 1:0" }),
  tilt_listen: clip({ "head.rz": "0:0 .3:11 .75:11 1:0", "head.ry": "0:0 .3:-6 .75:-6 1:0", "eyes.ry": "0:0 .3:5 .75:5 1:0" }),
  giggle: clip({ "torso.sy": "0:0 .15:.03 .3:-.025 .45:.03 .6:-.025 .75:.02 1:0", "head.rx": "0:0 .2:-5 .8:-5 1:0", "mouth.sx": "0:0 .2:.4 .8:.4 1:0" }),
  side_bob: clip({ "root.rz": "0:0 .17:2.5 .34:-2.5 .5:2.5 .67:-2.5 .84:1.5 1:0", "head.rz": "0:0 .17:-4 .34:4 .5:-4 .67:4 .84:-2 1:0" }),
  scan_room: clip({ "torso.ry": "0:0 .3:9 .7:-9 1:0", "head.ry": "0:0 .3:18 .7:-18 1:0", "eyes.ry": "0:0 .2:6 .5:0 .6:-6 1:0" }),
  // ------------------------------------------------------------ mood
  head_tilt_peek: clip({ "head.rz": "0:0 .3:12 .7:12 1:0", "head.ry": "0:0 .3:9 .7:9 1:0", "eyes.ry": "0:0 .2:6 .7:6 1:0", "brows.L": "0:0 .3:.045 .7:.045 1:0" }),
  lean_peek: clip({ "torso.rx": "0:0 .3:7 .7:7 1:0", "torso.rz": "0:0 .3:-5 .7:-5 1:0", "head.ry": "0:0 .35:12 .7:12 1:0" }),
  brow_wiggle: clip({ "brows.L": "0:0 .2:.05 .4:0 .6:.05 .8:0 1:0", "brows.R": "0:0 .2:0 .4:.05 .6:0 .8:.05 1:0", "mouth.sx": "0:0 .3:.3 .8:.3 1:0" }),
  narrow_think: clip({ "eyes.open": "0:0 .25:-.45 .75:-.45 1:0", "eyes.ry": "0:0 .3:4 .7:4 1:0", "brows.L": "0:0 .25:-.02 .75:-.02 1:0", "brows.R": "0:0 .25:-.02 .75:-.02 1:0" }),
  resolve_nod: clip({ "head.rx": "0:0 .3:11 .6:-2 1:0" }),
  lock_in_lean: clip({ "torso.rx": "0:0 .3:6 .75:6 1:0", "head.rx": "0:0 .3:3 .75:3 1:0", "eyes.open": "0:0 .3:-.3 .75:-.3 1:0" }),
  happy_bounce: clip({ "root.sy": "0:0 .12:-.06 .27:.04 .42:-.06 .57:.04 .72:-.05 .87:.02 1:0", "root.py": "0:0 .12:0 .27:.06 .42:0 .57:.06 .72:0 .87:.03 1:0", "torso.rz": "0:0 .27:3 .57:-3 1:0" }),
  beam_at_camera: clip({ "head.rz": "0:0 .3:6 .75:6 1:0", "mouth.sx": "0:0 .3:.35 .75:.35 1:0", "mouth.sy": "0:0 .3:.3 .75:.3 1:0", "eyes.open": "0:0 .3:-.5 .75:-.5 1:0" }),
  shoulder_wiggle: clip({ "torso.rz": "0:0 .15:4 .35:-4 .55:4 .75:-3 1:0", "torso.shoulders": "0:0 .15:.03 .35:0 .55:.03 .75:0 1:0" }),
  set_jaw_nod: clip({ "head.rx": "0:0 .3:9 .6:3 1:0", "mouth.sx": "0:0 .3:-.2 .7:-.2 1:0", "brows.L": "0:0 .3:-.02 .7:-.02 1:0", "brows.R": "0:0 .3:-.02 .7:-.02 1:0" }),
  // ------------------------------------------------------------ hair and face
  pat_hair: clip({ "hand_R.reach": REACH, "hand_R.py": taps(3, 0.06, 0.3, 0.7), "head.rz": "0:0 .3:6 .7:6 1:0" }),
  scratch_head: clip({ "hand_R.reach": REACH, "hand_R.px": "0:0 .3:0 .38:-.05 .46:.05 .54:-.05 .62:.05 .7:0 1:0", "head.rz": "0:0 .3:8 .7:8 1:0" }),
  adjust_headwear: clip({ "hand_R.reach": REACH, "head.rx": "0:0 .35:7 .55:-3 .72:0 1:0" }),
  // A short clip: the hand spends more of it on the way, or the arm snaps up.
  brim_tip: clip({ "hand_R.reach": "0:0 .44:1 .6:1 1:0", "head.rx": "0:0 .4:11 .65:8 1:0" }),
  puff_adjust: clip({ "hand_L.reach": REACH, "hand_R.reach": REACH, "hand_L.px": "0:0 .3:0 .4:-.05 .5:0 .6:-.05 .7:0 1:0", "hand_R.px": "0:0 .3:0 .4:.05 .5:0 .6:.05 .7:0 1:0" }),
  textured_pat: clip({ "hand_R.reach": REACH, "hand_R.py": taps(2, 0.05, 0.34, 0.68), "head.rz": "0:0 .3:5 .7:5 1:0" }),
  push_glasses_up: clip({ "hand_R.reach": "0:0 .35:1 .6:1 1:0", "hand_R.py": "0:0 .35:-.03 .5:.03 .65:0 1:0", "head.rx": "0:0 .35:5 .52:-3 .7:0 1:0" }),
  peer_over_glasses: clip({ "head.rx": "0:0 .3:13 .75:13 1:0", "brows.L": "0:0 .3:.05 .75:.05 1:0", "brows.R": "0:0 .3:.05 .75:.05 1:0" }),
  hair_flip: clip({ "head.rz": "0:0 .22:9 .48:-10 .7:-3 1:0", "head.ry": "0:0 .22:8 .48:-12 .7:-4 1:0", "torso.rz": "0:0 .25:2 .5:-3 1:0" }),
  hair_tuck: clip({ "hand_L.reach": REACH, "hand_L.pz": "0:0 .3:.05 .6:-.04 .75:0 1:0", "head.rz": "0:0 .3:-6 .7:-6 1:0" }),
  twirl_loc: clip({ "hand_L.reach": REACH, "hand_L.px": "0:0 .32:0 .4:.03 .5:-.02 .6:.03 .68:0 1:0", "hand_L.py": "0:0 .32:0 .45:.03 .55:-.02 .68:0 1:0", "head.rz": "0:0 .3:-5 .7:-5 1:0" }),
  adjust_covering: clip({ "hand_R.reach": REACH, "hand_R.py": "0:0 .34:0 .48:.05 .62:0 1:0", "head.rz": "0:0 .3:5 .7:5 1:0" }),
  stroke_beard: clip({ "hand_R.reach": "0:0 .28:1 .72:1 1:0", "hand_R.py": "0:0 .28:.03 .4:-.05 .52:.02 .64:-.05 .74:0 1:0", "head.rx": "0:0 .3:-4 .72:-4 1:0", "head.rz": "0:0 .3:4 .72:4 1:0" }),
  // ------------------------------------------------------------ access
  wheel_nudge: clip({ "hand_L.reach": "0:0 .3:1 .72:1 1:0", "hand_R.reach": "0:0 .3:1 .72:1 1:0", "hand_L.pz": "0:0 .3:-.06 .48:.12 .6:.08 .74:-.02 1:0", "hand_R.pz": "0:0 .3:-.06 .48:.12 .6:.08 .74:-.02 1:0", "root.pz": "0:0 .3:0 .5:.16 .62:.16 .9:0 1:0" }),
  seated_lean_back: clip({ "torso.rx": "0:0 .3:-5 .7:-5 1:0", "head.rx": "0:0 .35:-3 .7:-3 1:0" }),
  seated_shoulder_shift: clip({ "torso.rz": "0:0 .3:4 .55:-2 1:0", "torso.shoulders": "0:0 .3:.05 .6:0 1:0" }),
  seated_sway: clip({ "torso.rz": "0:0 .25:3.5 .7:-3.5 1:0" }),
  armrest_tap: clip({ "hand_R.py": taps(3, 0.05, 0.15, 0.85) }),
  cane_shift: clip({ "hand_L.py": "0:0 .2:.05 .45:.05 .6:0 .72:.04 .88:0 1:0", "hand_L.pz": "0:0 .2:.02 .45:.09 .6:.09 .72:.05 1:0", "root.rz": "0:0 .3:-2 .7:-2 1:0" }),
  cane_tap: clip({ "hand_L.py": taps(2, 0.06, 0.15, 0.85) }),
  hearing_aid_adjust: clip({ "hand_R.reach": REACH, "head.rz": "0:0 .3:6 .7:6 1:0", "head.ry": "0:0 .3:5 .7:5 1:0" }),
  // ------------------------------------------------------------ clothing and accessories
  tug_collar: clip({ "hand_R.reach": REACH, "hand_R.py": "0:0 .35:0 .48:.04 .6:-.02 .7:0 1:0", "head.rx": "0:0 .3:-5 .7:-5 1:0", "head.ry": "0:0 .3:7 .7:7 1:0" }),
  zip_fidget: clip({ "hand_R.reach": REACH, "hand_R.py": "0:0 .34:.06 .45:-.08 .55:.05 .68:-.03 1:0" }, { hand_R: "chest" }),
  check_watch: clip({ "hand_L.reach": "0:0 .3:1 .75:1 1:0", "head.rx": "0:0 .3:11 .75:11 1:0", "head.ry": "0:0 .3:13 .75:13 1:0", "eyes.rx": "0:0 .3:5 .75:5 1:0" }),
  headphone_press: clip({ "hand_R.reach": REACH, "head.rz": "0:0 .3:9 .72:9 1:0", "eyes.open": "0:0 .35:-.85 .68:-.85 .9:0 1:0" }),
  headphone_adjust: clip({ "hand_L.reach": REACH, "hand_R.reach": REACH, "hand_L.py": "0:0 .35:.04 .55:-.03 .72:0 1:0", "hand_R.py": "0:0 .35:.04 .55:-.03 .72:0 1:0" }, { hand_L: "cup", hand_R: "cup" }),
  badge_flip: clip({ "hand_R.reach": REACH, "badge.rx": "0:0 .32:0 .45:-55 .65:-55 .76:0 1:0", "head.rx": "0:0 .3:13 .72:13 1:0" }),
  badge_to_camera: clip({ "hand_L.reach": REACH, "badge.rx": "0:0 .32:0 .45:-28 .7:-28 .8:0 1:0", "head.rz": "0:0 .35:-6 .7:-6 1:0", "mouth.sx": "0:0 .35:.35 .7:.35 1:0" }, { hand_L: "badge" }),
  strap_hitch: clip({ "hand_R.py": "0:0 .35:.12 .6:.08 1:0", "torso.shoulders": "0:0 .35:.05 .6:.03 1:0", "torso.rz": "0:0 .35:3 .6:3 1:0" }),
  // ------------------------------------------------------------ props
  look_at_held: clip({ "hand_R.reach": REACH, "head.rx": "0:0 .3:9 .72:9 1:0", "head.ry": "0:0 .3:-11 .72:-11 1:0", "eyes.rx": "0:0 .3:4 .72:4 1:0" }),
  curious_inspect: clip({ "hand_R.reach": REACH, "head.rx": "0:0 .3:9 .72:9 1:0", "head.ry": "0:0 .3:-11 .72:-11 1:0", "head.rz": "0:0 .4:8 .7:8 1:0", "brows.L": "0:0 .3:.045 .72:.045 1:0" }),
  lift_held: clip({ "hand_R.py": "0:0 .3:.16 .6:.13 1:0", "torso.rz": "0:0 .3:-3 .6:-3 1:0" }),
  show_prop_camera: clip({ "hand_R.reach": REACH, "hand_R.pz": "0:0 .3:.05 .5:.12 .7:.05 1:0", "head.rz": "0:0 .35:7 .7:7 1:0", "mouth.sx": "0:0 .35:.35 .7:.35 1:0" }, { hand_R: "view" }),
  scroll_thumb: clip({ "hand_R.py": taps(4, 0.022, 0.1, 0.9), "eyes.rx": "0:0 .1:6 .9:6 1:0", "eyes.ry": "0:0 .1:-4 .9:-4 1:0" }),
  glance_screen: clip({ "head.rx": "0:0 .25:10 .75:10 1:0", "eyes.rx": "0:0 .2:6 .78:6 1:0" }),
  deep_focus_screen: clip({ "head.rx": "0:0 .25:11 .8:11 1:0", "torso.rx": "0:0 .3:5 .8:5 1:0", "eyes.open": "0:0 .3:-.3 .8:-.3 1:0", "brows.L": "0:0 .3:-.02 .8:-.02 1:0", "brows.R": "0:0 .3:-.02 .8:-.02 1:0" }),
  flip_page: clip({ "hand_L.px": "0:0 .3:-.03 .6:-.14 .75:-.06 1:0", "hand_L.py": "0:0 .3:.1 .6:.17 .75:.12 1:0", "hand_L.pz": "0:0 .3:-.04 .6:-.04 1:0", "hand_R.py": "0:0 .4:.02 1:0", "eyes.rx": "0:0 .2:6 .85:6 1:0", "eyes.ry": "0:0 .3:4 .7:-4 1:0" }),
  jot_note: clip({ "hand_L.px": "0:0 .2:-.12 .32:-.08 .44:-.14 .56:-.08 .68:-.14 .8:-.1 1:0", "hand_L.py": taps(5, 0.03, 0.2, 0.85), "hand_L.pz": "0:0 .2:.03 .85:.03 1:0", "head.rx": "0:0 .2:10 .85:10 1:0" }),
  point_chart: clip({ "hand_L.px": "0:0 .25:-.16 .45:-.22 .6:-.14 .8:-.16 1:0", "hand_L.py": "0:0 .25:.10 .45:.03 .6:.16 .8:.12 1:0", "hand_L.pz": "0:0 .22:.2 .8:.2 1:0", "head.rx": "0:0 .3:7 .5:7 .7:-2 1:0", "head.ry": "0:0 .3:6 .5:6 .75:-5 1:0" }),
  type_burst: clip({ "hand_L.reach": "0:0 .14:1 .88:1 1:0", "hand_R.reach": "0:0 .14:1 .88:1 1:0", "hand_L.py": taps(7, 0.05, 0.14, 0.82), "hand_R.py": taps(7, 0.05, 0.2, 0.88), "eyes.rx": "0:0 .15:7 .88:7 1:0", "eyes.ry": "0:0 .15:-3 .5:3 .88:-3 1:0" }, { hand_L: "keys", hand_R: "keys" }),
  lid_adjust: clip({ "hand_L.py": "0:0 .3:.07 .65:.05 1:0", "hand_R.py": "0:0 .3:.07 .65:.05 1:0" }),
};

/** Value of a curve at u in 0..1, eased between keys. */
export function curve(keys: readonly (readonly [number, number])[], u: number): number {
  if (u <= keys[0]![0]) return keys[0]![1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1] = keys[i]!;
    if (u <= t1) {
      const [t0, v0] = keys[i - 1]!;
      const x = t1 === t0 ? 1 : (u - t0) / (t1 - t0);
      return v0 + (v1 - v0) * x * x * (3 - 2 * x);
    }
  }
  return keys[keys.length - 1]![1];
}
