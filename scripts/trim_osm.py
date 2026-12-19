#!/usr/bin/env python3
"""把 Overpass Turbo 匯出的 GeoJSON 縮成專案用的簡化底圖（離線也能載入）。
用法（在專案資料夾下）：
    python3 scripts/trim_osm.py data/osm_raw.geojson data/osm_base.geojson
保留：水域(water)、綠地(green)、捷運/輕軌(metro)、快速道路(highway)；
太小的水域／綠地會丟掉，座標取到小數 4～5 位，並把多邊形轉成 D3 需要的繞行方向。
資料來源：© OpenStreetMap contributors（ODbL），報告與簡報要註明。
"""
import json, os, sys

MIN_AREA = {"water": 5e-8, "green": 1.5e-7}      # 平方度；約 0.5 公頃／1.7 公頃，更小的在全市地圖上看不到
MAX_AREA = {"water": 0.004, "green": 0.02}       # 太大的多半是「被查詢範圍切斷的海或大型關係」，畫出來會蓋滿整張地圖，直接丟掉
LABEL_AREA = 2e-6                                # 綠地大於這個面積（約 22 公頃，例如大安森林公園）才保留名稱，地圖上會標出來
BBOX = (121.44, 24.95, 121.67, 25.22)            # 查詢範圍；多邊形若幾乎蓋滿整個範圍，一定是壞資料

def kind(p):
    if p.get("natural") == "water" or p.get("waterway") == "riverbank": return "water"
    if p.get("leisure") in ("park", "garden", "nature_reserve") \
       or p.get("landuse") in ("forest", "grass", "recreation_ground", "village_green") \
       or p.get("natural") in ("wood", "scrub", "grassland"): return "green"
    if p.get("railway") in ("subway", "light_rail", "monorail"): return "metro"
    if p.get("highway") in ("motorway", "trunk"): return "highway"
    return None

def rnd(ring, nd):
    out = []
    for x, y, *_ in ring:
        pt = [round(x, nd), round(y, nd)]
        if not out or out[-1] != pt: out.append(pt)
    return out

def area(ring):                                   # 正值＝逆時針（x 向東、y 向北）
    return sum(ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1] for i in range(len(ring) - 1)) / 2

def orient(ring, clockwise):                      # D3：外框順時針、洞逆時針
    return ring if (area(ring) < 0) == clockwise else ring[::-1]

def polys_of(g):
    t, c = g.get("type"), g.get("coordinates")
    if t == "Polygon": return [c]
    if t == "MultiPolygon": return c
    return []

def lines_of(g):
    t, c = g.get("type"), g.get("coordinates")
    if t == "LineString": return [c]
    if t == "MultiLineString": return c
    if t == "Polygon": return c
    if t == "MultiPolygon": return [r for poly in c for r in poly]
    return []

def main(src, dst):
    gj = json.load(open(src, encoding="utf8"))
    feats, kept, dropped_big = [], {}, {}
    for f in gj.get("features", []):
        g, p = f.get("geometry") or {}, f.get("properties") or {}
        k = kind(p)
        if not k: continue
        if k in ("water", "green"):
            polys = []
            for poly in polys_of(g):
                rings = [rnd(r, 4) for r in poly]
                rings = [r for r in rings if len(r) >= 4]
                if not rings: continue
                polys.append([orient(r, i == 0) for i, r in enumerate(rings)])
            def spans_all(pl):                                         # 外框幾乎涵蓋整個查詢範圍
                xs = [pt[0] for pt in pl[0]]; ys = [pt[1] for pt in pl[0]]
                return (max(xs) - min(xs)) > 0.8 * (BBOX[2] - BBOX[0]) and (max(ys) - min(ys)) > 0.8 * (BBOX[3] - BBOX[1])
            before = len(polys)
            polys = [pl for pl in polys if MIN_AREA[k] <= abs(area(pl[0])) <= MAX_AREA[k] and not spans_all(pl)]
            dropped_big[k] = dropped_big.get(k, 0) + (before - len(polys))
            if not polys: continue
            geom = {"type": "Polygon", "coordinates": polys[0]} if len(polys) == 1 else {"type": "MultiPolygon", "coordinates": polys}
            props = {"kind": k}
            nm = p.get("name") or p.get("name:zh")
            if k == "green" and nm and sum(abs(area(pl[0])) for pl in polys) >= LABEL_AREA: props["name"] = nm
        else:
            lines = [l for l in (rnd(l, 5) for l in lines_of(g)) if len(l) >= 2]
            if not lines: continue
            geom = {"type": "LineString", "coordinates": lines[0]} if len(lines) == 1 else {"type": "MultiLineString", "coordinates": lines}
            props = {"kind": k}
            col = p.get("colour") or p.get("color")
            if k == "metro" and col: props["colour"] = col
        feats.append({"type": "Feature", "properties": props, "geometry": geom})
        kept[k] = kept.get(k, 0) + 1
    json.dump({"type": "FeatureCollection", "features": feats}, open(dst, "w", encoding="utf8"), ensure_ascii=False, separators=(",", ":"))
    print("（太小或過大而丟掉的面：", dropped_big, "）")
    print("保留：", kept, "| 檔案大小：%.0f KB" % (os.path.getsize(dst) / 1024))

if __name__ == "__main__":
    if len(sys.argv) != 3: sys.exit("用法：python3 scripts/trim_osm.py 輸入.geojson 輸出.geojson")
    main(sys.argv[1], sys.argv[2])
