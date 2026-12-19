#!/usr/bin/env python3
"""把 Overpass Turbo 匯出的道路 GeoJSON 縮成專案用的 data/osm_roads.geojson（只留大條的路）。
用法（在專案資料夾下）：
    python3 scripts/trim_roads.py data/road_raw.geojson data/osm_roads.geojson
只保留 highway = motorway / trunk / primary（快速道路與主要幹道），座標取到小數 5 位。
資料來源：© OpenStreetMap contributors（ODbL），報告與簡報要註明。
"""
import json, os, sys

KEEP = {"motorway", "trunk", "primary"}          # 想再多一點小路，可加上 "secondary"（會變雜）
BBOX = (121.44, 24.95, 121.67, 25.22)

def lines(g):
    if g.get("type") == "LineString": return [g["coordinates"]]
    if g.get("type") == "MultiLineString": return g["coordinates"]
    return []

def main(src, dst):
    gj = json.load(open(src, encoding="utf8"))
    feats, kept = [], {}
    for f in gj.get("features", []):
        p, g = f.get("properties") or {}, f.get("geometry") or {}
        hw = p.get("highway")
        if hw not in KEEP: continue
        out = []
        for ln in lines(g):
            pts, last = [], None
            for x, y in (c[:2] for c in ln):
                q = (round(x, 5), round(y, 5))
                if q != last: pts.append(list(q))
                last = q
            if len(pts) >= 2 and any(BBOX[0] <= x <= BBOX[2] and BBOX[1] <= y <= BBOX[3] for x, y in pts): out.append(pts)
        if not out: continue
        geom = {"type": "LineString", "coordinates": out[0]} if len(out) == 1 else {"type": "MultiLineString", "coordinates": out}
        feats.append({"type": "Feature", "properties": {"kind": "road", "name": p.get("name") or "", "hw": hw}, "geometry": geom})
        kept[hw] = kept.get(hw, 0) + 1
    json.dump({"type": "FeatureCollection", "features": feats}, open(dst, "w", encoding="utf8"), ensure_ascii=False, separators=(",", ":"))
    print("保留：", kept, "| 檔案大小：%.0f KB" % (os.path.getsize(dst) / 1024))

if __name__ == "__main__":
    if len(sys.argv) != 3: sys.exit("用法：python3 scripts/trim_roads.py 輸入.geojson 輸出.geojson")
    main(sys.argv[1], sys.argv[2])
