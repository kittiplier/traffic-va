// js/state.js  (B 負責；其他人只讀不改，要改介面請先跟 B 討論)
// 共用狀態與連動機制。所有視圖都透過這裡互相溝通。

// 固定順序，heatmap / parallel sets / 排名表都要用同一份，圖才不會對不上
const WEEKDAYS = ["週一", "週二", "週三", "週四", "週五", "週六", "週日"];
const TIME_SLOTS = ["深夜(0-5)", "早尖峰(6-9)", "日間(10-15)", "晚尖峰(16-19)", "夜間(20-23)"];

const state = {
  all: [],        // accidents.csv，22,860 筆，載入後不再改動
  hexes: [],      // hexes.json
  clusters: [],   // clusters.json
  meta: null, 
  ranking: null,    // meta.json
  // 目前生效的篩選：{ [key]: { predicate: d => boolean, label: "給人看的說明" } }
  // key 固定用：map / heatmap / parallel / ranking（一個視圖一個 key）
  filters: {},
};

const dispatch = d3.dispatch("filterChanged", "rankingChanged");  // rankingChanged：排名表的名次改變時通知其他視圖

let _cache = new Map();

// 視圖註冊：每個視圖檔最後呼叫 registerView(initFn)，資料載入完後 main.js 會依序執行
const _viewInits = [];
function registerView(initFn) { _viewInits.push(initFn); }
function initAllViews() { _viewInits.forEach(fn => fn()); }

// 設定或更新某視圖的篩選。predicate 傳 null 代表清除。
// source = 誰發出的（視圖名稱），key = 哪一條篩選
// meta（可選）：給其他視圖用的額外資訊，例如排名表選了哪些熱點：{ clusterIds: [6, 12] }
function setFilter(source, key, predicate, label = "", meta = null) {
    if (predicate) state.filters[key] = { predicate, label, meta };
    else delete state.filters[key];
  _cache.clear();
  dispatch.call("filterChanged", null, { source, key });
}

function clearFilter(source, key) { setFilter(source, key, null); }

function clearAllFilters(source = "all") {
  state.filters = {};
  _cache.clear();
  dispatch.call("filterChanged", null, { source, key: null });
}

// 取得篩選後的事故資料。
// exceptKey：排除自己那一條篩選（cross-filtering 的關鍵）。
// 例：heatmap 畫圖時用 getData("heatmap")，這樣它自己刷選後，
//     格子仍然完整顯示，使用者才能改選；但會受到其他視圖的篩選影響。
// 不帶參數 = 套用全部篩選（例如要顯示「目前選了幾件」）。
function getData(exceptKey = null) {
  const ck = exceptKey ?? "__all__";
  if (_cache.has(ck)) return _cache.get(ck);
  const preds = Object.entries(state.filters)
    .filter(([k]) => k !== exceptKey)
    .map(([, f]) => f.predicate);
  const out = preds.length ? state.all.filter(d => preds.every(p => p(d))) : state.all;
  _cache.set(ck, out);
  return out;
}

function activeFilters() {
  return Object.entries(state.filters).map(([key, f]) => ({ key, label: f.label }));
}

// 依目前資料重算每個六角格的件數（hexes.json 的 count 是全年總數，篩選後不能用）
// 回傳 Map: hexId -> { count, a1, deaths, injuries }
function hexCounts(data) {
  return d3.rollup(
    data,
    v => ({
      count: v.length,
      a1: d3.sum(v, d => d.severity === "A1" ? 1 : 0),
      deaths: d3.sum(v, d => d.deaths),
      injuries: d3.sum(v, d => d.injuries),
    }),
    d => d.hexId
  );
}

// 依目前資料重算每個熱點的件數（clusterId = -1 不屬於任何熱點，略過）
// 回傳 Map: clusterId -> { count, a1, deaths, injuries }
function clusterCounts(data) {
  return d3.rollup(
    data.filter(d => d.clusterId >= 0),
    v => ({
      count: v.length,
      a1: d3.sum(v, d => d.severity === "A1" ? 1 : 0),
      deaths: d3.sum(v, d => d.deaths),
      injuries: d3.sum(v, d => d.injuries),
    }),
    d => d.clusterId
  );
}