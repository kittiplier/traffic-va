# traffic-va

CSC9005 資料視覺化期末專題：臺北市道路交通事故熱點的視覺分析系統（D3.js）。

## 資料夾結構

```
traffic-va/
├── scripts/preprocess.py   前處理腳本（Python）
├── data/                   前處理輸出，網頁直接讀這裡的檔案
│   ├── accidents.csv
│   ├── hexes.json
│   ├── clusters.json
│   └── meta.json
└── raw/                    原始資料（不進 Git，需自行下載）
```

## 資料來源

- 資料集：[114年傷亡道路交通事故資料](https://data.gov.tw/dataset/177136)（政府資料開放平臺，警政署提供）
- 範圍：2025-01-01 至 2025-12-31，A1 類（24 小時內死亡）與 A2 類（受傷或超過 24 小時死亡）
- 篩選：只保留臺北市的事故
- 原始資料是「一列一位當事者」，前處理後改成「一列一件事故」
- 結果：**22,860 件事故**（A1 58 件、A2 22,802 件）

## 輸出檔案

### `data/accidents.csv`：一列一件事故，所有視圖共用

| 欄位 | 型別 | 說明 / 範例 |
|---|---|---|
| `id` | int | 事故編號，從 0 開始 |
| `date` | string | `2025-03-14` |
| `month` | int | 1–12 |
| `weekday` | int | 0＝週一 … 6＝週日 |
| `weekdayName` | string | `週一` … `週日` |
| `hour` | int | 0–23 |
| `timeSlot` | string | `深夜(0-5)`、`早尖峰(6-9)`、`日間(10-15)`、`晚尖峰(16-19)`、`夜間(20-23)` |
| `severity` | string | `A1` 或 `A2` |
| `deaths` | int | 死亡人數 |
| `injuries` | int | 受傷人數 |
| `lat`, `lng` | float | 緯度、經度 |
| `district` | string | 行政區，例如 `大安區` |
| `location` | string | 發生地點原文；路口會寫成「A路 / B路」 |
| `weather` | string | `晴`、`陰`、`雨` |
| `light` | string | 光線（⚠ 白天多標成「有照明未開啟或故障」，不能用來判斷日夜，請改用 `hour`） |
| `roadType` | string | 道路型態，例如 `交岔路`、`單路部分` |
| `locType` | string | 事故位置：`交叉路口`、`路段`、`交流道`、`其他` |
| `accType` | string | 事故類型：`車與車`、`人與車`、`車輛本身` |
| `accTypeSub` | string | 細類，例如 `側撞`、`追撞` |
| `cause` | string | 主要肇因大類，例如 `駕駛者` |
| `causeSub` | string | 主要肇因細類，例如 `未注意車前狀態` |
| `speedLimit` | int | 第 1 當事者道路的速限 |
| `signal` | string | 號誌種類 |
| `vehicle1` | string | 第 1 當事者（通常是肇事責任較重者）的車種大類 |
| `nParties` | int | 當事者人數 |
| `hasMoto` | 0/1 | 是否有機車當事者 |
| `hasPed` | 0/1 | 是否有行人（不含乘客） |
| `hasDelivery` | 0/1 | 是否有外送平台當事者 |
| `hasElder` | 0/1 | 是否有 65 歲以上當事者 |
| `hexId` | string | 所屬六角格，對應 `hexes.json` |
| `clusterId` | int | 所屬熱點，對應 `clusters.json`；`-1` 表示不屬於任何熱點 |

### `data/hexes.json`：六角格彙總，給地圖用

六角格半徑 150 公尺，共 2,052 個（只列出有事故的格子）。

```json
{ "hexId": "h3_-1", "lat": 25.04, "lng": 121.55, "count": 12, "a1": 0,
  "deaths": 0, "injuries": 15, "polygon": [[lng, lat], ... 6 個頂點] }
```

`polygon` 是 `[經度, 緯度]` 的順序，可以直接包成 GeoJSON 給 `d3.geoPath` 畫。

### `data/clusters.json`：DBSCAN 熱點，給排名表用

半徑 50 公尺內至少 15 件事故算一個熱點，共 190 個，涵蓋 24% 的事故。已依件數由多到少排序。

```json
{ "clusterId": 12, "lat": 25.04, "lng": 121.56, "count": 113, "a1": 0, "deaths": 0, "injuries": 140,
  "district": "信義區", "location": "臺北市信義區忠孝東路5段 / 臺北市信義區基隆路1段",
  "topCause": "變換車道不當", "unknownCauseShare": 0.15, "topAccType": "側撞",
  "motoShare": 0.9, "pedShare": 0.05, "deliveryShare": 0.04, "elderShare": 0.2, "nightShare": 0.15 }
```

- `topCause`：最常見的肇因，已排除「尚未發現肇事因素」等未知值
- `unknownCauseShare`：肇因未知的比例
- `xxxShare`：熱點內符合該條件的事故比例；`nightShare` 指 20:00–05:59

### `data/meta.json`：類別清單與總數

各類別欄位的所有可能值與件數，可以拿來做圖例、篩選器的選項，以及固定類別的顏色順序。

## 在 D3 載入

```js
Promise.all([
  d3.csv("data/accidents.csv", d3.autoType),
  d3.json("data/hexes.json"),
  d3.json("data/clusters.json"),
  d3.json("data/meta.json"),
]).then(([accidents, hexes, clusters, meta]) => {
  console.log(accidents.length, "accidents");
  // 用 hexId / clusterId 把事故和地圖、排名表連起來
  const byHex = d3.group(accidents, d => d.hexId);
});
```

⚠ 瀏覽器不允許直接用 `file://` 讀檔，要在專案根目錄開本機伺服器，例如：
`python -m http.server 8000`，然後打開 http://localhost:8000 。這不需要網路，demo 時也能用。

## 重跑前處理

只有要改參數或修改處理規則時才需要重跑，平常直接使用 `data/` 即可。

1. 從資料集頁面下載 ZIP，放到 `raw/`
2. 安裝套件並執行：

```bash
pip install pandas scikit-learn
python scripts/preprocess.py raw/<ZIP檔名>.zip --out data
```

可調整的參數：

| 參數 | 預設 | 說明 |
|---|---|---|
| `--city` | `臺北市` | 篩選的縣市 |
| `--hex-radius` | `150` | 六角格半徑（公尺） |
| `--eps` | `50` | DBSCAN 半徑（公尺） |
| `--min-samples` | `15` | DBSCAN 最少事故數 |

## 處理規則

1. **合併當事者**：發生日期、時間、地點、經緯度都相同的列，視為同一件事故。事故層級的欄位取第 1 當事者那一列；`hasMoto` 等旗標看所有當事者。
2. **清理**：剔除日期、時間或座標無效的資料，以及座標落在臺北範圍外的資料（114 年資料實際剔除 0 件）。
3. **衍生欄位**：月份、星期、小時、時段、死傷人數（從「死亡1;受傷0」拆出）、行政區（從發生地點擷取）。
4. **六角格**：以臺北為中心投影成公尺座標，切成 pointy-top 六角格。
5. **熱點**：DBSCAN，使用 haversine 距離。
