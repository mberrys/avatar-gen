import json, struct, sys
b = open(sys.argv[1], "rb").read()
n = struct.unpack("<I", b[12:16])[0]
g = json.loads(b[20:20 + n])
names = [x.get("name") for x in g["nodes"]]
for a in g.get("animations", []):
    tg = {}
    for c in a["channels"]:
        tg.setdefault(names[c["target"]["node"]], []).append(c["target"]["path"])
    times = [g["accessors"][s["input"]] for s in a["samplers"]]
    print("CLIP", a.get("name"), "channels", len(a["channels"]), "length %.2fs" % max(t["max"][0] for t in times), tg)
print("CLIPS", len(g.get("animations", [])), "nodes", len(names))
