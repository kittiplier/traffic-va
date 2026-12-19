#!/usr/bin/env python3
"""把 Overpass Turbo 匯出的地標 GeoJSON 縮成專案用的 data/osm_poi.geojson。
用法（在專案資料夾下）：
    python3 scripts/trim_poi.py data/poi_raw.geojson data/osm_poi.geojson
只保留：捷運站(station)、大學(university)、博物館(museum)、醫院(hospital)、
中小學(school)、教會(church)、市場(market)，
每個點只有 kind 和 name；同名的會合併，座標取到小數 5 位。
資料來源：© OpenStreetMap contributors（ODbL），報告與簡報要註明。
"""
import json, os, sys

BBOX = (121.44, 24.95, 121.67, 25.22)

def kind(p):
    n = p.get("name") or ""
    if not n: return None
    if p.get("station") == "subway" or (p.get("railway") == "station" and p.get("subway") == "yes") \
       or (p.get("railway") == "station" and "捷運" in (p.get("network") or "")) \
       or (p.get("public_transport") == "station" and p.get("subway") == "yes"): return "station"
    if p.get("amenity") == "university" and n.endswith(("大學", "學院")) and not any(w in n for w in ("社區", "校區", "老人", "進修", "推廣")): return "university"
    if p.get("tourism") == "museum": return "museum"          # 只留博物館；畫廊、藝廊太多太雜，不放
    if p.get("amenity") == "hospital" and n.endswith("醫院") and not any(w in n for w in ("診所", "牙醫", "中醫", "動物")): return "hospital"
    if p.get("amenity") == "school" and n.endswith(("國小", "國中", "高中", "高職", "中學", "小學", "附小", "附中", "學校", "工商", "商職", "工職", "家商", "女中")) \
       and not any(w in n for w in ("幼", "補習", "安親", "才藝", "語文", "駕駛", "訓練")): return "school"
    if p.get("amenity") == "place_of_worship" and p.get("religion") == "christian": return "church"   # 基督教、天主教教堂／教會
    if p.get("amenity") == "marketplace" and ("市場" in n or "夜市" in n) and "超級" not in n: return "market"
    return None

def center(g):
    t, c = g.get("type"), g.get("coordinates")
    if t == "Point": return c
    pts = []
    def walk(a):
        if a and isinstance(a[0], (int, float)): pts.append(a)
        else:
            for b in a: walk(b)
    walk(c)
    if not pts: return None
    return [sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)]

def main(src, dst):
    gj = json.load(open(src, encoding="utf8"))
    seen, feats, kept = {}, [], {}
    for f in gj.get("features", []):
        p, g = f.get("properties") or {}, f.get("geometry") or {}
        k = kind(p)
        if not k: continue
        c = center(g)
        if not c or not (BBOX[0] <= c[0] <= BBOX[2] and BBOX[1] <= c[1] <= BBOX[3]): continue
        nm = (p.get("name") or "").strip()
        key = (k, nm)
        if key in seen: continue
        seen[key] = 1
        feats.append({"type": "Feature", "properties": {"kind": k, "name": nm},
                      "geometry": {"type": "Point", "coordinates": [round(c[0], 5), round(c[1], 5)]}})
        kept[k] = kept.get(k, 0) + 1
    json.dump({"type": "FeatureCollection", "features": feats}, open(dst, "w", encoding="utf8"), ensure_ascii=False, separators=(",", ":"))
    print("保留：", kept, "| 檔案大小：%.0f KB" % (os.path.getsize(dst) / 1024))

if __name__ == "__main__":
    if len(sys.argv) != 3: sys.exit("用法：python3 scripts/trim_poi.py 輸入.geojson 輸出.geojson")
    main(sys.argv[1], sys.argv[2])
