"""Face colours that follow skin tone, so features stay readable on every skin.

Pure Python (no bpy), so the Three.js kit can port it line for line.
"""


def _rgb(h):
    h = h.lstrip("#")
    return [int(h[i:i + 2], 16) for i in (0, 2, 4)]


def _hex(rgb):
    return "#%02x%02x%02x" % tuple(max(0, min(255, round(c))) for c in rgb)


def _lin(c):
    c /= 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def luminance(h):
    r, g, b = _rgb(h)
    return 0.2126 * _lin(r) + 0.7152 * _lin(g) + 0.0722 * _lin(b)


def contrast(a, b):
    x, y = sorted((luminance(a), luminance(b)), reverse=True)
    return (x + 0.05) / (y + 0.05)


def mix(a, b, t):
    return _hex([p + (q - p) * t for p, q in zip(_rgb(a), _rgb(b))])


def _push(color, skin, floor, toward):
    for i in range(21):
        c = mix(color, toward, i / 20)
        if contrast(c, skin) >= floor:
            return c
    return mix(color, toward, 1.0)


EYE = "#1b1420"
LIGHT = "#f4ece2"
DARK = "#1e1a1c"
WARM_BROW = "#d2a67c"


def face_colors(skin, hair, palette):
    deep = luminance(skin) < 0.18
    away = LIGHT if deep else DARK
    out = {"eye": EYE, "glint": "#ffffff"}
    out["eye_ring"] = _push(mix(skin, LIGHT, 0.45), EYE, 3.0, LIGHT) if deep else None
    # on deep skin, lift brows toward a warm brown (lifting toward white reads as grey hair)
    out["brow"] = _push(hair, skin, 2.0, WARM_BROW if deep else DARK)
    if deep:
        out["mouth"] = _push(mix(skin, "#d88a78", 0.5), skin, 2.0, "#f0b4a4")
    else:
        out["mouth"] = _push(mix(skin, "#6a2a28", 0.7), skin, 3.0, "#4a1e1e")
    # blush strong enough to read as blush on every tone
    out["cheek"] = mix(skin, "#e8604f" if not deep else "#c9523f", 0.5 if not deep else 0.42)
    # nose: a touch darker than light skin, a touch lighter than deep skin, never lost against it
    out["nose"] = _push(skin, skin, 1.16, "#8a4a3a" if not deep else LIGHT)
    for rim in ("#242430", palette.get("secondary", "#242430"), palette.get("accent", "#242430"), "#d9d2c8"):
        if contrast(rim, skin) >= 2.5:
            out["glasses"] = rim
            break
    else:
        out["glasses"] = away
    return out
