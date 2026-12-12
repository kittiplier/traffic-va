"""
前處理：114 年 A1/A2 傷亡道路交通事故資料 → 臺北市、一列一件事故
用法：
    python preprocess.py <原始 ZIP 或 CSV 或資料夾> [--out data] [--city 臺北市]
          [--hex-radius 150] [--eps 50] [--min-samples 15]
輸出（out 資料夾）：
    accidents.csv  一列一件事故，給所有視圖使用
    hexes.json     六角格彙總（中心點、頂點、件數），給地圖
    clusters.json  DBSCAN 熱點彙總，給排名表
    meta.json      各類別欄位的可能值與總數，給圖例與篩選器
"""
import argparse
import io
import json
import re
import sys
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.cluster import DBSCAN

# ---------- 原始欄位名稱（若官方改名，只要改這裡） ----------
COL = {
    "date": "發生日期",
    "time": "發生時間",
    "acc_class": "事故類別名稱",
    "police": "處理單位名稱警局層",
    "place": "發生地點",
    "weather": "天候名稱",
    "light": "光線名稱",
    "road_type": "道路型態大類別名稱",
    "acc_type": "事故類型及型態大類別名稱",
    "acc_type_sub": "事故類型及型態子類別名稱",
    "cause_main": "肇因研判大類別名稱-主要",
    "cause_main_sub": "肇因研判子類別名稱-主要",
    "casualty": "死亡受傷人數",
    "party_order": "當事者順位",
    "vehicle": "當事者區分-類別-大類別名稱-車種",
    "vehicle_sub": "當事者區分-類別-子類別名稱-車種",
    "speed_limit": "速限-第1當事者",
    "signal": "號誌-號誌種類名稱",
    "loc_type": "事故位置大類別名稱",
    "platform": "共享經濟或外送平台的名稱",
    "age": "當事者事故發生時年齡",
    "lng": "經度",
    "lat": "緯度",
}
REQUIRED = ["date", "time", "acc_class", "place", "lng", "lat", "party_order"]

WEEKDAY = ["一", "二", "三", "四", "五", "六", "日"]


# ---------- 讀檔（逐檔、分批讀，邊讀邊篩縣市，避免全國資料塞爆記憶體） ----------
def read_filtered(b, name, city_re):
    for enc in ("utf-8-sig", "cp950", "big5"):
        try:
            head = pd.read_csv(io.BytesIO(b), encoding=enc, dtype=str, nrows=0)
            break
        except UnicodeDecodeError:
            continue
    else:
        print(f"  略過 {name}：無法判斷編碼")
        return None
    cols = [x.strip().replace("﻿", "") for x in head.columns]
    if COL["date"] not in cols:                       # file.csv、manifest.csv 等說明檔
        print(f"  略過 {name}：不是事故資料")
        return None
    keep = [v for v in COL.values() if v in cols]
    parts, n = [], 0
    for chunk in pd.read_csv(io.BytesIO(b), encoding=enc, dtype=str, chunksize=200_000):
        chunk.columns = cols
        n += len(chunk)
        m = chunk[COL["place"]].astype(str).str.match(city_re) | \
            chunk[COL["police"]].astype(str).str.contains(city_re, na=False)
        parts.append(chunk.loc[m, keep])
    df = pd.concat(parts, ignore_index=True)
    print(f"  {name}：{n:,} 列 → 符合縣市 {len(df):,} 列")
    return df


def load_raw(path, city_re):
    p = Path(path)
    frames = []
    if p.is_dir():
        for f in sorted(p.rglob("*.csv")):
            frames.append(read_filtered(f.read_bytes(), f.name, city_re))
    elif p.suffix.lower() == ".zip":
        with zipfile.ZipFile(p) as z:
            for n in sorted(z.namelist()):
                if n.lower().endswith(".csv"):
                    frames.append(read_filtered(z.read(n), n, city_re))
    else:
        frames.append(read_filtered(p.read_bytes(), p.name, city_re))
    frames = [f for f in frames if f is not None]
    if not frames:
        sys.exit("找不到任何事故資料 CSV")
    df = pd.concat(frames, ignore_index=True)
    print(f"合計 {len(df):,} 列（一列＝一位當事者）")
    return df


def check_columns(df):
    missing = [COL[k] for k in COL if COL[k] not in df.columns]
    if missing:
        print("⚠ 找不到欄位：", missing)
        print("  實際欄位：", list(df.columns))
    hard = [COL[k] for k in REQUIRED if COL[k] not in df.columns]
    if hard:
        sys.exit(f"缺少必要欄位 {hard}，請修改 COL 對照表")
    for k in COL:
        if COL[k] not in df.columns:
            df[COL[k]] = np.nan
    return df


# ---------- 欄位轉換 ----------
def parse_date(s):
    s = s.astype(str).str.replace(r"\D", "", regex=True).str[:8]
    return pd.to_datetime(s, format="%Y%m%d", errors="coerce")


def parse_hour(s):
    s = s.astype(str).str.strip()
    hhmm = s.str.extract(r"^(\d{1,2}):(\d{2})")[0]          # "17:30:00"
    digits = s.str.replace(r"\D", "", regex=True).str.zfill(6).str[:2]  # "173000"
    h = pd.to_numeric(hhmm.fillna(digits), errors="coerce")
    return h.where((h >= 0) & (h <= 23))


def parse_casualty(s):
    s = s.fillna("").astype(str)
    d = pd.to_numeric(s.str.extract(r"死亡\s*(\d+)")[0], errors="coerce").fillna(0).astype(int)
    i = pd.to_numeric(s.str.extract(r"受傷\s*(\d+)")[0], errors="coerce").fillna(0).astype(int)
    return d, i


def time_slot(h):
    bins = [-1, 5, 9, 15, 19, 23]
    labels = ["深夜(0-5)", "早尖峰(6-9)", "日間(10-15)", "晚尖峰(16-19)", "夜間(20-23)"]
    return pd.cut(h, bins=bins, labels=labels).astype(str)


# ---------- 六角格（以公尺為單位的平面座標） ----------
LAT0, LNG0 = 25.05, 121.55
MX = 111320 * np.cos(np.radians(LAT0))
MY = 110574


def to_xy(lat, lng):
    return (lng - LNG0) * MX, (lat - LAT0) * MY


def to_latlng(x, y):
    return y / MY + LAT0, x / MX + LNG0


def hex_axial(x, y, r):
    """pointy-top 六角格，回傳 (q, r) 整數座標"""
    q = (np.sqrt(3) / 3 * x - 1 / 3 * y) / r
    rr = (2 / 3 * y) / r
    s = -q - rr
    rq, rr_, rs = np.round(q), np.round(rr), np.round(s)
    dq, dr, ds = np.abs(rq - q), np.abs(rr_ - rr), np.abs(rs - s)
    fix_q = (dq > dr) & (dq > ds)
    fix_r = ~fix_q & (dr > ds)
    rq = np.where(fix_q, -rr_ - rs, rq)
    rr_ = np.where(fix_r, -rq - rs, rr_)
    return rq.astype(int), rr_.astype(int)


def hex_center(q, r, size):
    x = size * np.sqrt(3) * (q + r / 2)
    y = size * 1.5 * r
    return x, y


def hex_vertices(cx, cy, size):
    pts = []
    for k in range(6):
        a = np.radians(60 * k - 30)
        lat, lng = to_latlng(cx + size * np.cos(a), cy + size * np.sin(a))
        pts.append([round(float(lng), 6), round(float(lat), 6)])
    return pts


UNKNOWN = {"尚未發現肇事因素", "不明原因肇事", "其他"}


def mode(s, skip=()):
    s = s.dropna()
    s = s[~s.isin(skip)]
    return s.mode().iloc[0] if len(s) else ""


# ---------- 主流程 ----------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("--out", default="data")
    ap.add_argument("--city", default="臺北市")
    ap.add_argument("--hex-radius", type=float, default=150, help="六角格半徑（公尺）")
    ap.add_argument("--eps", type=float, default=50, help="DBSCAN 半徑（公尺）")
    ap.add_argument("--min-samples", type=int, default=15)
    a = ap.parse_args()

    # 1. 讀檔並篩選縣市（臺/台 都接受）
    city_re = a.city.replace("臺", "[臺台]")
    df = check_columns(load_raw(a.src, city_re))
    c = COL

    # 2. 數值欄位
    df["lat"] = pd.to_numeric(df[c["lat"]], errors="coerce")
    df["lng"] = pd.to_numeric(df[c["lng"]], errors="coerce")
    df["party"] = pd.to_numeric(df[c["party_order"]], errors="coerce")

    # 3. 合併當事者 → 事故：同日期、時間、地點、座標視為同一件
    key = [c["date"], c["time"], c["place"], c["lat"], c["lng"]]
    df["acc_key"] = df[key].astype(str).agg("|".join, axis=1)
    df = df.sort_values(["acc_key", "party"])

    g = df.groupby("acc_key", sort=False)
    first = g.first()
    veh = g[c["vehicle"]].agg(lambda s: set(s.dropna().astype(str)))
    vsub = g[c["vehicle_sub"]].agg(lambda s: set(s.dropna().astype(str)))
    plat = g[c["platform"]].agg(lambda s: set(s.dropna().astype(str)))
    df["age_n"] = pd.to_numeric(df[c["age"]], errors="coerce")
    max_age = df.groupby("acc_key", sort=False)["age_n"].max()
    acc = pd.DataFrame(index=first.index)
    acc["date"] = parse_date(first[c["date"]])
    acc["hour"] = parse_hour(first[c["time"]])
    acc["severity"] = first[c["acc_class"]].astype(str).str.extract(r"(A[12])")[0]
    acc["deaths"], acc["injuries"] = parse_casualty(first[c["casualty"]])
    acc["lat"], acc["lng"] = first["lat"], first["lng"]
    acc["location"] = first[c["place"]].astype(str)
    acc["district"] = acc["location"].str.extract(r"[臺台]?\S{2}[市縣](\S{1,3}?區)")[0]
    acc["weather"] = first[c["weather"]]
    acc["light"] = first[c["light"]]
    acc["roadType"] = first[c["road_type"]]
    acc["accType"] = first[c["acc_type"]]
    acc["accTypeSub"] = first[c["acc_type_sub"]]
    acc["cause"] = first[c["cause_main"]]
    acc["causeSub"] = first[c["cause_main_sub"]]
    acc["speedLimit"] = pd.to_numeric(first[c["speed_limit"]], errors="coerce")
    acc["signal"] = first[c["signal"]]
    acc["locType"] = first[c["loc_type"]]
    acc["vehicle1"] = first[c["vehicle"]]
    acc["nParties"] = g.size()
    acc["hasMoto"] = veh.apply(lambda v: int(any("機車" in x for x in v)))
    acc["hasPed"] = vsub.apply(lambda v: int("行人" in v))
    acc["hasDelivery"] = plat.apply(lambda v: int(any("外送" in x and not x.startswith("其他") for x in v)))
    acc["hasElder"] = (max_age >= 65).astype(int)

    n0 = len(acc)
    # 4. 清理：日期、時間、座標都要有效，座標落在大臺北範圍
    acc = acc.dropna(subset=["date", "hour", "lat", "lng", "severity"])
    acc = acc[acc.lat.between(24.9, 25.3) & acc.lng.between(121.4, 121.7)] if a.city == "臺北市" else acc
    print(f"事故 {n0:,} 件 → 清理後 {len(acc):,} 件（剔除 {n0 - len(acc):,}）")

    acc["month"] = acc.date.dt.month
    acc["weekday"] = acc.date.dt.dayofweek          # 0=週一
    acc["weekdayName"] = acc.weekday.map(lambda d: "週" + WEEKDAY[d])
    acc["hour"] = acc.hour.astype(int)
    acc["timeSlot"] = time_slot(acc.hour)
    acc["date"] = acc.date.dt.strftime("%Y-%m-%d")

    # 5. 六角格
    x, y = to_xy(acc.lat.values, acc.lng.values)
    q, r = hex_axial(x, y, a.hex_radius)
    acc["hexId"] = [f"h{qq}_{rr}" for qq, rr in zip(q, r)]

    # 6. DBSCAN 熱點
    coords = np.radians(acc[["lat", "lng"]].values)
    db = DBSCAN(eps=a.eps / 6371000, min_samples=a.min_samples, metric="haversine",
                algorithm="ball_tree").fit(coords)
    acc["clusterId"] = db.labels_            # -1 = 不屬於任何熱點

    acc = acc.reset_index(drop=True)
    acc.insert(0, "id", acc.index)

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    cols = ["id", "date", "month", "weekday", "weekdayName", "hour", "timeSlot", "severity",
            "deaths", "injuries", "lat", "lng", "district", "location", "weather", "light",
            "roadType", "accType", "accTypeSub", "cause", "causeSub", "speedLimit", "signal",
            "locType", "vehicle1", "nParties", "hasMoto", "hasPed", "hasDelivery", "hasElder", "hexId", "clusterId"]
    acc["lat"] = acc.lat.round(6)
    acc["lng"] = acc.lng.round(6)
    acc[cols].to_csv(out / "accidents.csv", index=False, encoding="utf-8")

    # hexes.json
    hexes = []
    for hid, sub in acc.groupby("hexId"):
        qq, rr = map(int, hid[1:].split("_"))
        cx, cy = hex_center(qq, rr, a.hex_radius)
        lat, lng = to_latlng(cx, cy)
        hexes.append({
            "hexId": hid, "lat": round(float(lat), 6), "lng": round(float(lng), 6),
            "count": int(len(sub)), "a1": int((sub.severity == "A1").sum()),
            "deaths": int(sub.deaths.sum()), "injuries": int(sub.injuries.sum()),
            "polygon": hex_vertices(cx, cy, a.hex_radius),
        })
    (out / "hexes.json").write_text(json.dumps(hexes, ensure_ascii=False), encoding="utf-8")

    # clusters.json
    clusters = []
    for cid, sub in acc[acc.clusterId >= 0].groupby("clusterId"):
        clusters.append({
            "clusterId": int(cid), "lat": round(float(sub.lat.mean()), 6),
            "lng": round(float(sub.lng.mean()), 6), "count": int(len(sub)),
            "a1": int((sub.severity == "A1").sum()), "deaths": int(sub.deaths.sum()),
            "injuries": int(sub.injuries.sum()), "district": mode(sub.district),
            "location": mode(sub.location), "topCause": mode(sub.causeSub, UNKNOWN),
            "unknownCauseShare": round(float(sub.causeSub.isin(UNKNOWN).mean()), 3),
            "topAccType": mode(sub.accTypeSub), "motoShare": round(float(sub.hasMoto.mean()), 3),
            "pedShare": round(float(sub.hasPed.mean()), 3),
            "deliveryShare": round(float(sub.hasDelivery.mean()), 3),
            "elderShare": round(float(sub.hasElder.mean()), 3),
            "nightShare": round(float(sub.hour.isin([20, 21, 22, 23, 0, 1, 2, 3, 4, 5]).mean()), 3),
        })
    clusters.sort(key=lambda d: -d["count"])
    (out / "clusters.json").write_text(json.dumps(clusters, ensure_ascii=False, indent=0), encoding="utf-8")

    # meta.json
    cat_cols = ["severity", "district", "weather", "light", "roadType", "locType", "accType", "cause",
                "vehicle1", "timeSlot", "weekdayName"]
    meta = {
        "city": a.city, "nAccidents": int(len(acc)),
        "dateRange": [acc.date.min(), acc.date.max()],
        "bbox": [float(acc.lng.min()), float(acc.lat.min()), float(acc.lng.max()), float(acc.lat.max())],
        "params": {"hexRadiusM": a.hex_radius, "dbscanEpsM": a.eps, "dbscanMinSamples": a.min_samples},
        "nClusters": len(clusters), "clusteredShare": round(float((acc.clusterId >= 0).mean()), 3),
        "categories": {k: acc[k].fillna("(空)").value_counts().to_dict() for k in cat_cols},
    }
    (out / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")

    print(f"六角格 {len(hexes):,} 個；熱點 {len(clusters)} 個，涵蓋 {meta['clusteredShare']:.0%} 的事故")
    for f in ["accidents.csv", "hexes.json", "clusters.json", "meta.json"]:
        print(f"  {out / f}  {(out / f).stat().st_size / 1024:,.0f} KB")


if __name__ == "__main__":
    main()
