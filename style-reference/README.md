# Avatar style reference

The approved look for the claymation avatar, built in Blender from an avatar
spec. It is the visual target for the parts kit (`kit/bake.py`, which follows these
rules). It is not the renderer: nothing in the app depends on Blender at runtime.

![front](reference/avatar_front34.png)

## What is here

| File | What it is |
|---|---|
| `build_avatar.py` | Builds the avatar from a spec, renders stills, exports `avatar.glb` with the idle loop |
| `face_colors.py` | Picks brow, mouth, cheek, nose and glasses colours from the skin tone. Pure Python, meant to be ported as is |
| `merge_clips.py` | Joins the per-part clips Blender exports into one clip named `idle` |
| `make_sheet.py` | Assembles the ten skin-tone renders into a labelled contact sheet (needs Pillow) |
| `check_clip.py` | Prints the animation table of a `.glb` |
| `fixture-avatar-spec.json` | The avatar spec the reference was built from |
| `reference/` | Approved stills, the idle clip, the `.glb`, and the skin-tone contact sheet |

## Style rules

- Every part is a sphere, capsule, torus or bevelled box. No sharp edges.
- Big head (about 45% of height), no neck, stubby limbs. Arms are one smooth
  curved sleeve here. The parts kit uses two segments meeting inside a round elbow, so they can move.
- Hair is a solid mass sunk into the scalp with a ring of clumps along the
  hairline, so it never reads as a cap.
- Clay lumps and thumb dents are real geometry, so they survive in the `.glb`.
- Materials are base colour plus high roughness only.
- Face colours follow the skin tone (`face_colors.py`). On deep skin the eyes
  get a light ring, brows lift toward a warm brown, and dark glasses rims swap
  to a brand colour.

Render-only, so not in the `.glb`: fine bump grain, subsurface scattering,
area lights, backdrop and contact shadows.

## Idle loop

5 seconds, authored at 30 fps, object transforms only (no skeleton): two
breaths, a head tilt and nod, two blinks, a double tap on the laptop. The parts
hang off a `body_group` and a `head_group` node.

## Run it

Needs Blender 5.2. For the preview clip, ffmpeg.

```
blender --background --factory-startup --python build_avatar.py -- fixture-avatar-spec.json out 128
python merge_clips.py out/avatar.glb idle
ffmpeg -framerate 30 -start_number 1 -i out/idle_frames/f%03d.png -pix_fmt yuv420p out/avatar_idle.mp4
```

`out` must be an absolute path or relative to where Blender is started.

Skin-tone sheet: run once per tone into `out/monk/m01` … `m10`, then
`python make_sheet.py out/monk`:

```
blender --background --factory-startup --python build_avatar.py -- fixture-avatar-spec.json out/monk/m01 48 "#f6ede4" sheet
```

## Limits

- Only one combination of parts is built: bean body, round head, short hair,
  glasses, curious expression, plain hoodie, laptop, holding-prop pose,
  headphones, lanyard, watch. Other spec options stop with a clear message.
- The `.glb` is unoptimised (about 100k triangles, 3 MB).
- The lanyard strap ends are slightly visible where they meet the collar.
