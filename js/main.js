// js/main.js  (B 負責)：載入資料、初始化各視圖、更新狀態列
Promise.all([
  d3.csv("data/accidents.csv", d3.autoType),
  d3.json("data/hexes.json"),
  d3.json("data/clusters.json"),
  d3.json("data/meta.json"),
  d3.json("data/districts.geojson").catch(() => null),   // 底圖（找不到檔案也不影響其他功能）
]).then(([accidents, hexes, clusters, meta, districts]) => {
  state.all = accidents;
  state.hexes = hexes;
  state.clusters = clusters;
  state.meta = meta;
  state.districts = districts;

  // 清掉各面板的「施工中」佔位文字
  d3.selectAll(".placeholder").remove();

  initAllViews();                       // 各視圖在這裡建立 SVG、訂閱 filterChanged
  d3.select("#clear-all").on("click", () => clearAllFilters("statusbar"));

  dispatch.on("filterChanged.statusbar", updateStatusBar);
  updateStatusBar();
  dispatch.call("filterChanged", null, { source: "init", key: null }); // 觸發第一次繪製
}).catch(err => {
  console.error(err);
  d3.select("#status").text("資料載入失敗：請確認是用 python3 -m http.server 開啟，並看 Console 的錯誤訊息");
});

function updateStatusBar() {
  const n = getData().length, total = state.all.length;
  const filters = activeFilters();
  d3.select("#status").text(
    `目前 ${n.toLocaleString()} / ${total.toLocaleString()} 件事故` +
    (filters.length ? `｜篩選：${filters.map(f => f.label || f.key).join("、")}` : "｜無篩選")
  );
  d3.select("#clear-all").property("disabled", filters.length === 0);
}
