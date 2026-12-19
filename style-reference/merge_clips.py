"""Merge every animation in a .glb into one clip, so a viewer plays the idle with a single action."""
import json, struct, sys
path, name = sys.argv[1], sys.argv[2]
b = open(path, "rb").read()
n = struct.unpack("<I", b[12:16])[0]
g = json.loads(b[20:20 + n])
rest = b[20 + n:]
merged = {"name": name, "samplers": [], "channels": []}
for a in g.get("animations", []):
    off = len(merged["samplers"])
    merged["samplers"] += a["samplers"]
    merged["channels"] += [{**c, "sampler": c["sampler"] + off} for c in a["channels"]]
g["animations"] = [merged]
j = json.dumps(g, separators=(",", ":")).encode()
j += b" " * (-len(j) % 4)
out = b[:8] + struct.pack("<I", 12 + 8 + len(j) + len(rest)) + struct.pack("<I", len(j)) + b"JSON" + j + rest
open(path, "wb").write(out)
print("MERGED", len(merged["channels"]), "channels into clip", name)
