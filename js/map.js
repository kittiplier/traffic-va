// js/map.js  (B 負責)
// 熱點地圖：每個六角格的顏色 = 目前篩選條件下的事故量。
// 互動：滾輪縮放、拖曳平移、點選六角格、框選六角格、hover 看詳細資料。
// 連動：選取後會呼叫 setFilter("map", "map", ...)，其他視圖用 getData(自己的key) 就會跟著變。
registerView(function initMap() {
  const root = d3.select("#map").style("overflow", "hidden");

  const METRICS = {
    count:      { label: "事故件數", value: s => s.count },
    casualties: { label: "死傷人數", value: s => s.deaths + s.injuries },
  };
  const EMPTY_FILL = "#e5e7eb";                              // 篩選後該格沒有事故
  const CR = 8.5;                                            // 熱點圈半徑（螢幕像素，固定大小）
  const NAME_K = 3;                // 放大到這個倍率以上，熱點圈旁顯示路口名稱
  const POINT_K = 5;               // 放大到這個倍率以上，顯示個別事故的點
  const POINT_CAP = 4000;          // 畫面內最多畫幾個點（超過就均勻抽樣，避免卡頓）
  const HINTS = {
    pan: "滾輪縮放・拖曳平移・點區名（如「中山區」）選整區・點六角格或熱點圈選取（Shift 加選）・放大 3 倍看路口名、5 倍看個別事故",
    select: "在地圖上拖曳畫框，選取框內的六角格",
    district: "點行政區選取整區（Shift 加選），下方排名表會列出該區的熱點路口",
  };
  const colorInterp = t => d3.interpolateYlOrRd(0.08 + 0.92 * t); // 避開最淺的黃，白底才看得到

  let mode = "pan";                // "pan" 平移縮放 | "select" 框選
  let metric = "count";
  let selected = new Set();        // 被選取的 hexId
  let selectedClusters = new Set(); // 被選取的熱點 clusterId（點熱點圈）
  let selectedDistricts = new Set(); // 被選取的行政區名稱（「選區」模式）
  let dstats = new Map();          // 行政區 -> {count,deaths,injuries,a1}（目前篩選後）
  let hexDistrict = new Map();     // hexId -> 該格事故最多的行政區（選區時淡化區外六角格用）
  let pointsOn = false, pointsCapped = false;
  let uiS = 1;                    // 介面縮放比例：面板較小時（小螢幕、瀏覽器放大）工具列、圖例、熱點圈一起縮小
  let lastFlown = null, prevView = null;
  let topN = 10;                   // 只畫目前件數最多的前 N 個熱點圈（0 = 不畫）
  let clusterItems = [];
  let cstats = new Map();          // clusterId -> {count,a1,deaths,injuries}（目前篩選後）
  let width = 0, height = 0, projection = null, hexItems = [];
  let transform = d3.zoomIdentity;
  let programmatic = false;        // 程式自己移動/清除 brush 時，不要觸發篩選
  let lastMax = 2;                 // 最近一次六角格色階的最大值（圖例用）
  let stats = new Map();           // hexId -> {count,a1,deaths,injuries}（目前篩選後）
  let groups = new Map();          // hexId -> 事故資料列（給 tooltip 用）

  // ---------- DOM ----------
  const svg = root.append("svg").style("display", "block").style("width", "100%").style("height", "100%");
  const zoomG = svg.append("g");
  const baseG = zoomG.append("g").style("pointer-events", "none");   // 底圖：臺北市行政區界線
  const hexG = zoomG.append("g");
  const pointG = zoomG.append("g").style("display", "none");          // 放大後才出現的個別事故
    const borderG = zoomG.append("g").style("pointer-events", "none");  // 行政區界線（畫在六角格上面才看得到）
  const clusterG = zoomG.append("g");
  const labelG = zoomG.append("g").style("pointer-events", "none");
  const brushG = svg.append("g").style("display", "none");
  const scaleG = svg.append("g").style("pointer-events", "none");

  const bar = root.append("div").attr("class", "map-toolbar");
  const modeBtns = bar.selectAll("button.mode")
    .data([{ k: "pan", t: "平移縮放" }, { k: "select", t: "框選" }, { k: "district", t: "選區" }])
    .join("button").attr("class", "mode").text(d => d.t)
    .on("click", (e, d) => setMode(d.k));
  const metricSel = bar.append("select").on("change", e => { metric = e.target.value; render(); });
  metricSel.selectAll("option").data(Object.entries(METRICS)).join("option")
    .attr("value", ([k]) => k).text(([, m]) => m.label);
  const chk = bar.append("label").attr("class", "chk");
  chk.append("span").text("熱點圈");
  const topSel = chk.append("select").on("change", e => { topN = +e.target.value; drawClusters(); updateLegend(lastMax); });
  topSel.selectAll("option").data([[0, "關閉"], [10, "前 10"], [20, "前 20"], [50, "前 50"], [999, "全部"]]).join("option")
    .attr("value", d => d[0]).property("selected", d => d[0] === topN).text(d => d[1]);

  // 右上角：輔助功能（和資料無關），與左邊的資料控制項分開
  const rbar = root.append("div").attr("class", "map-toolbar map-toolbar-r").style("left", "auto").style("right", "6px");
  rbar.append("button").text("重設視角").on("click", resetView);
  rbar.append("button").attr("class", "help").text("？ 操作說明")
    .on("click", () => helpCard.style("display", helpCard.style("display") === "none" ? "block" : "none"));

  const hint = root.append("div").attr("class", "map-hint");
  const helpCard = root.append("div").attr("class", "map-help").style("display", "none").style("left", "auto").style("right", "8px").html(
    `<div class="mh-title"><b>操作說明</b><span class="mh-x">✕</span></div>` +
    `<p><b>瀏覽</b>　滾輪縮放；「平移縮放」模式下按住拖曳平移；「重設視角」回到全市。</p>` +
    `<p><b>選取</b>（選取後，其他視圖和下方排名表只顯示選取的範圍）</p>` +
    `<ul><li>點六角格選 1 格，<kbd>Shift</kbd>＋點加選</li>` +
    `<li>「框選」模式：拖曳畫框，選多格</li>` +
    `<li><b>點地圖上的區名</b>（例如「中山區」）選整區，下方排名表就列出該區最危險的熱點；<kbd>Shift</kbd>＋點加選</li>` +
    `<li>「選區」模式：點行政區選整區，<kbd>Shift</kbd>＋點加選，例如同時選中山區和大安區</li>` +
    `<li>點熱點圈選該熱點；點空白處或右上角「清除所有篩選」取消</li></ul>` +
    `<p><b>細節</b>　放大約 3 倍，熱點圈旁顯示路口名稱；放大約 5 倍，顯示個別事故（深紅＝有人死亡）。</p>` +
    `<p><b>圖例</b>　六角格顏色＝事故量（可切換件數／死傷人數）；圈內數字＝排名表名次；「熱點圈」可選顯示前幾名。</p>`);
  helpCard.select(".mh-x").on("click", () => helpCard.style("display", "none"));

  const legend = root.append("div").attr("class", "map-legend");
  const tip = root.append("div").attr("class", "map-tooltip").style("display", "none");

  // ---------- 縮放與框選 ----------
  const zoom = d3.zoom()
    .scaleExtent([1, 16])
    .filter(e => (mode !== "select" || e.type === "wheel") && (!e.ctrlKey || e.type === "wheel") && !e.button)
    .on("zoom", zoomed)
    .on("end.points", drawPoints);
  svg.call(zoom);

  const brush = d3.brush().on("end", brushed);
  brushG.call(brush);

  svg.on("click", e => {
    if (e.target === svg.node() && (selected.size || selectedClusters.size || selectedDistricts.size)) applySelection(new Set());
  });

  // 選區用「座標落在哪個行政區界線內」判斷，這樣選到的事故和畫面上的界線一致。
  // （原始資料的「行政區」欄位是警方登錄的，約 1.7–2.1% 的座標會落在登錄區的界線外，多半在區界道路上）
  // 座標不在任何界線內的少數事故（約 0.2%），退回用登錄的行政區。
  let geoDone = false;
  function assignGeoDistrict() {
    if (geoDone) return; geoDone = true;
    if (!state.districts) { for (const r of state.all) r.gd = r.district; return; }
    const feats = state.districts.features.map(f => ({ f, name: f.properties.name, b: d3.geoBounds(f) }));
    for (const r of state.all) {
      let hit = null;
      for (const q of feats) {
        const [[x0, y0], [x1, y1]] = q.b;
        if (r.lng < x0 || r.lng > x1 || r.lat < y0 || r.lat > y1) continue;
        if (d3.geoContains(q.f, [r.lng, r.lat])) { hit = q.name; break; }
      }
      r.gd = hit ?? r.district;
    }
  }

  // ---------- 版面（尺寸改變時重算）----------
  function layout() {
    const node = root.node();
    const w = node.clientWidth, h = node.clientHeight;
    if (!w || !h) return false;
    width = w; height = h;
    uiS = Math.max(0.5, Math.min(1, Math.min(h / 420, w / 700)));      // 以 700×420 的面板為 100%
    root.selectAll(".map-toolbar:not(.map-toolbar-r), .map-hint").style("transform", `scale(${uiS})`).style("transform-origin", "top left");
    root.selectAll(".map-toolbar-r, .map-help").style("transform", `scale(${uiS})`).style("transform-origin", "top right");
    root.select(".map-legend").style("transform", `scale(${uiS})`).style("transform-origin", "bottom left");

    // 有行政區界線就以整個臺北市為範圍；沒有的話退回事故資料的範圍。
    // （退回時用兩個對角點，不要用 Polygon：D3 會把繞行方向當成球面的內外）
    const [x0, y0, x1, y1] = state.meta.bbox;
    const box = state.districts || { type: "MultiPoint", coordinates: [[x0, y0], [x1, y1]] };
    projection = d3.geoMercator().fitExtent([[8, 8 + 56 * uiS], [width - 8, height - 8]], box);   // 上方留空間給工具列與操作提示
    const geoPath = d3.geoPath(projection);

        const districtData = state.districts ? state.districts.features : [];
    baseG.selectAll("path").data(districtData, d => d.properties.name).join(
      enter => enter.append("path")
        .on("click", (e, d) => { if (mode === "district") toggleDistrict(e, d.properties.name); })
        .on("mousemove", (e, d) => { if (mode === "district") showDistrictTip(e, d.properties.name); })
        .on("mouseenter", function () { if (mode === "district") d3.select(this).attr("fill", "#dbeafe"); })
        .on("mouseleave", () => { tip.style("display", "none"); drawBase(); })
    ).attr("d", geoPath).attr("stroke", "none");                                   // 底色（在六角格下面）
    drawBase();
    borderG.selectAll("path").data(districtData, d => d.properties.name).join("path")
      .attr("d", geoPath).attr("fill", "none")                                     // 界線（在六角格上面）
      .attr("stroke", "#4b5563").attr("stroke-width", 1.1).attr("stroke-opacity", 0.2)
      .attr("stroke-linejoin", "round").style("vector-effect", "non-scaling-stroke");

    const line = d3.line();
    hexItems = state.hexes.map(h => {
      const [cx, cy] = projection([h.lng, h.lat]);
      return { id: h.hexId, hex: h, cx, cy, path: line(h.polygon.map(p => projection(p))) + "Z" };
    });

    hexG.selectAll("path").data(hexItems, d => d.id).join(
      enter => enter.append("path")
        .style("vector-effect", "non-scaling-stroke")   // 縮放時框線粗細不變
        .on("mousemove", showTip).on("mouseleave", () => tip.style("display", "none"))
        .on("click", hexClicked)
    ).attr("d", d => d.path);

    clusterItems = state.clusters.map(c => {
      const [x, y] = projection([c.lng, c.lat]);
      return { id: c.clusterId, c, x, y, name: shortName(c.location) };
    });
    for (const r of state.all) { const p = projection([r.lng, r.lat]); r._x = p[0]; r._y = p[1]; }  // 個別事故的畫面座標
    assignGeoDistrict();
    if (!hexDistrict.size) {
      hexDistrict = new Map(d3.rollups(state.all,
        v => d3.greatest(d3.rollups(v, x => x.length, r => r.gd), d => d[1])[0], r => r.hexId));
    }
    clusterG.selectAll("g.cl").data(clusterItems, d => d.id).join(enter => {
      const g = enter.append("g").attr("class", "cl").style("cursor", "pointer")
        .on("mousemove", showClusterTip).on("mouseleave", () => tip.style("display", "none"))
        .on("click", clusterClicked);
      g.append("circle").attr("class", "halo").attr("r", CR).attr("fill", "none")   // 白色外框：在任何底色上都看得到
        .attr("stroke", "#fff").attr("stroke-width", 4.5).attr("stroke-opacity", 0.95).style("pointer-events", "none");
      g.append("circle").attr("class", "ring").attr("r", CR).attr("fill", "none")
        .style("pointer-events", "all");                                              // 空心圈，但圈內也點得到
      g.append("text").attr("class", "name").attr("x", CR + 4).attr("dy", "0.35em")          // 路口名稱（放大後才顯示）
        .attr("font-size", 11).attr("fill", "#111")
        .attr("stroke", "#fff").attr("stroke-width", 3).attr("paint-order", "stroke")
        .style("pointer-events", "none");
      g.append("text").attr("class", "rank").attr("text-anchor", "middle").attr("dy", "0.35em")
        .attr("font-size", 10).attr("font-weight", 700).attr("fill", "#111")
        .attr("stroke", "#fff").attr("stroke-width", 2.5).attr("paint-order", "stroke")
        .style("pointer-events", "none");
      return g;
    });
    positionClusters();

    // 區名標籤：有界線時放在各區的幾何中心；沒有界線時，退回用各區事故位置的平均
    const cents = state.districts
      ? state.districts.features.map(f => [f.properties.name, geoPath.centroid(f)])
      : d3.rollups(state.all, v => projection([d3.mean(v, d => d.lng), d3.mean(v, d => d.lat)]), d => d.district);
    labelG.selectAll("text").data(cents, d => d[0]).join("text")
      .attr("text-anchor", "middle")
      .attr("fill", "#4b5563").attr("fill-opacity", 0.85)
      .attr("stroke", "#fff").attr("stroke-width", 3).attr("paint-order", "stroke")
      .text(d => d[0])
      .attr("x", d => d[1][0]).attr("y", d => d[1][1])
      .style("pointer-events", "all").style("cursor", "pointer")                      // 點區名＝選取整個行政區
      .on("click", (e, d) => toggleDistrict(e, d[0]))
      .on("mousemove", (e, d) => showDistrictTip(e, d[0]))
      .on("mouseleave", () => tip.style("display", "none"));

    zoom.extent([[0, 0], [width, height]]).translateExtent([[0, 0], [width, height]]);
    brush.extent([[0, 0], [width, height]]);
    brushG.call(brush);
    transform = d3.zoomIdentity;
    svg.call(zoom.transform, d3.zoomIdentity);
    return true;
  }

  // ---------- 繪製（每次篩選改變都會呼叫）----------
  function render() {
    if (!hexItems.length) return;
    // 其他地方（例如「清除所有篩選」）把地圖篩選清掉了，選取框也要一起清
    if (!state.filters.map && (selected.size || selectedClusters.size || selectedDistricts.size)) {
      selected = new Set(); selectedClusters = new Set(); selectedDistricts = new Set(); clearBrush();
    }

    const data = getData("map");               // 排除自己的篩選：選取後格子不會消失
    stats = hexCounts(data);
    groups = d3.group(data, d => d.hexId);
    dstats = d3.rollup(data, v => ({
      count: v.length, deaths: d3.sum(v, d => d.deaths), injuries: d3.sum(v, d => d.injuries),
      a1: d3.sum(v, d => d.severity === "A1" ? 1 : 0),
    }), d => d.gd);

    const val = METRICS[metric].value;
    const max = Math.max(2, d3.max(stats.values(), val) || 0);
    const color = d3.scaleSequentialSqrt([1, max], colorInterp).clamp(true);

    hexG.selectAll("path")
      .attr("stroke", d => selected.has(d.id) ? "#1d4ed8" : "#fff")
      .attr("stroke-width", d => selected.has(d.id) ? (selected.size > 40 ? 0.9 : 1.8) : 0.4)
      .transition().duration(250)
      .attr("fill", d => { const s = stats.get(d.id); const v = s ? val(s) : 0; return v > 0 ? color(v) : EMPTY_FILL; });
    hexG.selectAll("path").filter(d => selected.has(d.id)).raise();
    // 選了行政區：區外的六角格淡化，讓選取範圍一目了然
    hexG.selectAll("path").attr("fill-opacity", d =>
      selectedDistricts.size && !selectedDistricts.has(hexDistrict.get(d.id)) ? 0.25 : 1);
    drawBase();
    drawPoints();

    cstats = clusterCounts(data);
    drawClusters();
    lastMax = max;
    updateLegend(max);
  }

  // 熱點標記：固定大小的空心圈（顏色已經用來表示六角格的事故量，熱點改用「輪廓＋名次」，兩層資訊不互相干擾）。
  // 只畫目前篩選條件下件數最多的前 N 個；前 10 名在圈內標名次。
  // 被點選、或被排名表（D）選中的熱點，不在前 N 名也一定會顯示（藍色）。
  function drawClusters() {
    const fromRank = new Set(state.filters.ranking?.meta?.clusterIds ?? []);
    // 名次：優先採用排名表（D）公布的排名（依風險分數與目前排序），這樣地圖上的數字 = 表格列號；
    // 排名表沒有列出的熱點，接在後面依目前件數排序。
    const listed = state.ranking?.ids ?? [];
    const inList = new Set(listed);
    const rest = [...cstats].filter(([id]) => !inList.has(id))
      .sort((a, b) => d3.descending(a[1].count, b[1].count) || d3.ascending(a[0], b[0])).map(d => d[0]);
    const rankOf = new Map([...listed, ...rest].map((id, i) => [id, i + 1]));
    const scoped = !!state.filters.map;      // 已選區／框選時：範圍內的熱點全部顯示（最多 30 個），不受「前 N 名」限制
    for (const d of clusterItems) {
      const n = cstats.get(d.id)?.count ?? 0;
      d.rank = rankOf.get(d.id) ?? 0;
      // 有選取範圍（框選／選區）時，只顯示範圍內的熱點：排名表公布的名單就是範圍內有事故的熱點
      const inScope = listed.length === 0 || inList.has(d.id);
      d.on = n > 0 && ((topN > 0 && d.rank <= (scoped ? 30 : topN) && inScope) || selectedClusters.has(d.id) || fromRank.has(d.id));
    }
    const hi = d => selectedClusters.has(d.id) || fromRank.has(d.id);
    const fromTable = fromRank.size === 1 ? [...fromRank][0] : null;          // 在排名表點某一列 → 地圖也飛過去
    if (fromTable !== null && fromTable !== lastFlown) {                       // 選了熱點：記住目前視角，再飛過去
      if (lastFlown === null) prevView = transform;
      flyToCluster(clusterItems.find(c => c.id === fromTable));
    } else if (fromTable === null && lastFlown !== null) {                      // 取消熱點：回到選之前的視角（例如整個內湖區）
      if (prevView) svg.transition().duration(650).call(zoom.transform, prevView);
      prevView = null;
    }
    lastFlown = fromTable;
    const g = clusterG.selectAll("g.cl").style("display", d => d.on ? null : "none");
    g.select("circle.ring")
      .attr("stroke", d => hi(d) ? "#1d4ed8" : "#1f2937")
      .attr("stroke-width", d => hi(d) ? 3 : 1.8)
      .attr("fill", d => hi(d) ? "rgba(29,78,216,.18)" : d.on && d.rank >= 1 && d.rank <= 3 && (listed.length === 0 || inList.has(d.id)) ? "#111827" : "none");   // 前 3 名：實心深色圈
    const top3 = d => d.on && !hi(d) && d.rank >= 1 && d.rank <= 3 && (listed.length === 0 || inList.has(d.id));
    g.select("text.rank").attr("fill", d => top3(d) ? "#fff" : "#111").attr("stroke-width", d => top3(d) ? 0 : 2.5);
    g.sort((a, b) => (b.rank || 1e9) - (a.rank || 1e9));   // 名次高的畫在最上層（第 1 名最後畫）
    g.filter(hi).raise();                                   // 被選取的最上面
    g.select("text.rank").text(d => d.on && d.rank > 0 && d.rank <= 10 && (listed.length === 0 || inList.has(d.id)) ? d.rank : "");
    g.select("text.name").text(d => d.name);
    positionClusters();
  }
  // 圈放在地圖座標，再用 scale(1/k) 抵銷縮放，所以放大縮小時圈和數字的螢幕大小都不變
  function positionClusters() {
    clusterG.selectAll("g.cl").attr("transform", d => `translate(${d.x},${d.y}) scale(${uiS / transform.k})`);
    // 放大後才標路口名稱；依名次由高到低排版，會蓋到已排好的名稱或圈的就先隱藏（放大更多後自然會出現）
    const names = clusterG.selectAll("g.cl").select("text.name");
    if (transform.k < NAME_K) { names.style("display", "none"); return; }
    const vis = clusterG.selectAll("g.cl").data().filter(d => d.on).sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9));
    const pos = new Map(vis.map(d => [d.id, transform.apply([d.x, d.y])]));
    const R = 13 * uiS, placed = [], show = new Set();
    const hit = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
    const rings = vis.map(d => { const [x, y] = pos.get(d.id); return [x - R, y - R, x + R, y + R]; });
    for (const d of vis) {
      const [x, y] = pos.get(d.id), w = (d.name || "").length * 11 * uiS + 6;
      const box = [x + R, y - 8, x + R + w, y + 8];
      if (placed.some(p => hit(p, box)) || rings.some(r => hit(r, box) && !(r[0] === x - R && r[1] === y - R))) continue;
      placed.push(box); show.add(d.id);
    }
    names.style("display", d => d.on && show.has(d.id) ? null : "none");
  }

  // 路口名稱：去掉「臺北市○○區」和「前 0.0 公尺」，兩條路用 × 連接（例：南京東路3段 × 復興北路）
  function shortName(loc) {
    const parts = loc.split(/\s*\/\s*/).map(p => p.replace(/臺北市[^區]{1,3}區/, "").replace(/前?\d+(\.\d+)?公尺$/, "").trim()).filter(Boolean);
    return [...new Set(parts)].join(" × ");
  }

  // ---------- 行政區底色 / 界線 ----------
  function drawBase() {
    baseG.selectAll("path").attr("fill", d => selectedDistricts.has(d.properties.name) ? "#dbe7ff" : "#f7f8fa");
    borderG.selectAll("path")
      .attr("stroke", d => selectedDistricts.has(d.properties.name) ? "#1d4ed8" : "#4b5563")
      .attr("stroke-width", d => selectedDistricts.has(d.properties.name) ? 2.6 : 1.1)
      .attr("stroke-opacity", d => selectedDistricts.has(d.properties.name) ? 1 : 0.75);
    borderG.selectAll("path").filter(d => selectedDistricts.has(d.properties.name)).raise();
    labelG.selectAll("text")
      .attr("fill", d => selectedDistricts.has(d[0]) ? "#1d4ed8" : "#4b5563")
      .attr("font-weight", d => selectedDistricts.has(d[0]) ? 700 : 400)
      .attr("fill-opacity", d => selectedDistricts.has(d[0]) ? 1 : 0.85);
  }

  // ---------- 放大後的個別事故 ----------
  function sizePoints() { pointG.selectAll("circle").attr("r", d => (d.severity === "A1" ? 5 : 3.2) / transform.k); }
  function drawPoints() {
    const k = transform.k, on = k >= POINT_K, changed = on !== pointsOn;
    pointsOn = on;
    pointG.style("display", on ? null : "none");
    hexG.style("opacity", on ? 0.5 : 1);                    // 淡化六角格，讓上面的點看得清楚
    if (!on) { pointG.selectAll("circle").remove(); pointsCapped = false; if (changed) updateLegend(lastMax); return; }
    const pad = 10 / k;
    const x0 = -transform.x / k - pad, y0 = -transform.y / k - pad;
    const x1 = (width - transform.x) / k + pad, y1 = (height - transform.y) / k + pad;
    const vis = getData("map").filter(r => r._x >= x0 && r._x <= x1 && r._y >= y0 && r._y <= y1);
    const step = Math.max(1, Math.ceil(vis.length / POINT_CAP));
    const shown = step > 1 ? vis.filter((_, i) => i % step === 0) : vis;
    const capped = step > 1;
    pointG.selectAll("circle").data(shown, d => d.id).join(
      enter => enter.append("circle").on("mousemove", showPointTip).on("mouseleave", () => tip.style("display", "none"))
    ).attr("cx", d => d._x).attr("cy", d => d._y)
      .attr("fill", d => d.severity === "A1" ? "#991b1b" : "#9ca3af").attr("fill-opacity", d => d.severity === "A1" ? 0.92 : 0.75)
      .attr("stroke", "#fff").attr("stroke-width", 0.8).style("vector-effect", "non-scaling-stroke");
    sizePoints();
    if (changed || capped !== pointsCapped) { pointsCapped = capped; updateLegend(lastMax); }
  }

  // ---------- 選取 ----------
  function dropClusterPick() { if (state.filters.ranking) clearFilter("ranking", "ranking"); }   // 換範圍時，舊的熱點選取就清掉
  function applyDistrictSelection(set) {
    dropClusterPick();
    selectedDistricts = set; selected = new Set(); selectedClusters = new Set();
    clearBrush();
    if (set.size === 0) { clearFilter("map", "map"); resetView(); }
    else {
      const names = [...set];
      const label = names.length <= 3 ? `區域：${names.join("、")}` : `區域：${names.length} 個行政區`;
      setFilter("map", "map", d => set.has(d.gd), label, { districts: names });
      zoomToDistricts(set);
    }
  }
  // 點行政區（底色或區名）：單點＝只選這區（再點一次取消）；Shift＋點＝加選／取消這區
  function toggleDistrict(event, name) {
    const next = new Set(event.shiftKey ? selectedDistricts : []);
    if (event.shiftKey && next.has(name)) next.delete(name);
    else if (event.shiftKey || !(selectedDistricts.size === 1 && selectedDistricts.has(name))) next.add(name);
    applyDistrictSelection(next);
  }

  function applyClusterSelection(set) {
    selectedClusters = set;
    selectedDistricts = new Set();
    selected = new Set();
    clearBrush();
    if (set.size === 0) clearFilter("map", "map");
    else {
      const one = set.size === 1 ? clusterItems.find(d => d.id === [...set][0]) : null;
      const label = one ? `熱點 #${one.id}（${one.c.district}）` : `熱點 ${set.size} 處`;
      setFilter("map", "map", d => set.has(d.clusterId), label, { clusterIds: [...set] });
    }
  }

  // 點熱點圈：和排名表點一列同一套機制（"ranking" 篩選），所以不會動到目前的選區／框選範圍，
  // 排名表仍列出範圍內的 10 名，名次也不變；再點一次取消，就回到範圍內的排名。
  function clusterClicked(event, d) {
    if (mode === "select") return;
    const cur = new Set(state.filters.ranking?.meta?.clusterIds ?? []);
    const next = new Set(event.shiftKey ? cur : []);
    const unselect = cur.has(d.id) && (event.shiftKey || cur.size === 1);     // 已選的再點 = 取消
    if (unselect) next.delete(d.id); else next.add(d.id);
    if (next.size === 0) { clearFilter("ranking", "ranking"); return; }
    const label = next.size === 1 ? "熱點：" + d.c.location : `熱點 ${next.size} 處`;
    setFilter("ranking", "ranking", r => next.has(r.clusterId), label, { clusterIds: [...next] });
  }
  // 視角移到熱點並放大（至少 6 倍，已更大就維持）
  function flyToCluster(d) {
    const k = Math.min(16, Math.max(transform.k, 6));
    const t = d3.zoomIdentity.translate(width / 2 - k * d.x, (height + 8 + 56 * uiS) / 2 - k * d.y).scale(k);
    svg.transition().duration(650).call(zoom.transform, t);
  }

  function applySelection(set) {
    dropClusterPick();
    selected = set;
    selectedClusters = new Set();
    selectedDistricts = new Set();
    if (set.size === 0) { clearBrush(); clearFilter("map", "map"); }
    else setFilter("map", "map", d => set.has(d.hexId), `地圖選取 ${set.size} 格`);
    // setFilter / clearFilter 會觸發 filterChanged，下面訂閱的 render 會重畫
  }

  function hexClicked(event, d) {
    if (mode !== "pan") return;
    const next = event.shiftKey ? new Set(selected) : new Set();
    if (event.shiftKey && next.has(d.id)) next.delete(d.id); else next.add(d.id);
    applySelection(next);
  }

  function brushed(event) {
    if (programmatic) return;
    if (!event.selection) { if (selected.size) applySelection(new Set()); return; }
    const [[x0, y0], [x1, y1]] = event.selection;
    const set = new Set();
    for (const it of hexItems) {                // 六角格中心點落在框內就算選到
      const x = transform.applyX(it.cx), y = transform.applyY(it.cy);
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) set.add(it.id);
    }
    applySelection(set);
  }

  function clearBrush() {
    programmatic = true;
    brushG.call(brush.move, null);
    programmatic = false;
  }

  // ---------- 模式 / 視角 ----------
  function setMode(m) {
    mode = m;
    brushG.style("display", m === "select" ? null : "none");
    baseG.style("pointer-events", m === "district" ? "all" : "none");   // 選區模式：點得到行政區，點不到六角格
    hexG.style("pointer-events", m === "district" ? "none" : null);
    pointG.style("pointer-events", m === "district" ? "none" : null);
    hint.text(HINTS[m]);
    modeBtns.classed("active", d => d.k === m);
    svg.style("cursor", m === "select" ? "crosshair" : "grab");
  }

  function zoomed(event) {
    transform = event.transform;
    zoomG.attr("transform", transform);
    positionClusters();
    if ((transform.k >= POINT_K) !== pointsOn) drawPoints(); else sizePoints();   // 剛跨過門檻就立刻切換
    labelG.selectAll("text").attr("font-size", 11 * uiS / transform.k)
      .attr("stroke-width", 3 / transform.k);
    if (event.sourceEvent) clearBrush();        // 縮放後舊的框會對不上位置，清掉框（選取結果保留）
    updateScaleBar();
  }

  // 飛到指定行政區（或多個區的聯集範圍）；沿用 zoom 的 scaleExtent 與 translateExtent 限制
  function zoomToDistricts(names) {
    if (!state.districts || !names.size) return;
    const feats = state.districts.features.filter(f => names.has(f.properties.name));
    if (!feats.length) return;
    const [[x0, y0], [x1, y1]] = d3.geoPath(projection).bounds({ type: "FeatureCollection", features: feats });
    const padL = 12, padT = 8 + 56 * uiS, padR = 12, padB = 12;                      // 上方留給工具列
    const k = Math.max(1, Math.min(8, 0.9 * Math.min((width - padL - padR) / (x1 - x0), (height - padT - padB) / (y1 - y0))));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const t = d3.zoomIdentity.translate(padL + (width - padL - padR) / 2 - k * cx, padT + (height - padT - padB) / 2 - k * cy).scale(k);
    svg.transition().duration(650).call(zoom.transform, t);
  }
  function resetView() { svg.transition().duration(500).call(zoom.transform, d3.zoomIdentity); }

  // ---------- 比例尺 ----------
  function updateScaleBar() {
    if (!projection) return;
    const lat = 25.05, kmLng = 1 / (111.32 * Math.cos(lat * Math.PI / 180));
    const px1km = (projection([121.55 + kmLng, lat])[0] - projection([121.55, lat])[0]) * transform.k;
    const km = [0.1, 0.2, 0.5, 1, 2, 5].filter(k => k * px1km <= 120).pop() ?? 0.1;
    const len = km * px1km;
    scaleG.attr("transform", `translate(${width - 16 - len},${height - 16})`).html("");
    scaleG.append("path").attr("d", `M0,-5V0H${len}V-5`).attr("fill", "none").attr("stroke", "#374151");
    scaleG.append("text").attr("x", len / 2).attr("y", -8).attr("text-anchor", "middle")
      .attr("font-size", 11).attr("fill", "#374151").text(km >= 1 ? `${km} km` : `${km * 1000} m`);
  }

  // ---------- 圖例 ----------
  function updateLegend(max) {
    const stops = d3.range(0, 1.0001, 0.125).map(colorInterp).join(",");
    const ticks = [0, 0.25, 0.5, 0.75, 1].map(t =>
      Math.round(Math.pow(1 + t * (Math.sqrt(max) - 1), 2)));
    legend.html(
      `<div class="lg-title">每格${METRICS[metric].label}（平方根色階）</div>` +
      `<div class="lg-bar" style="background:linear-gradient(to right,${stops})"></div>` +
      `<div class="lg-ticks">${ticks.map(v => `<span>${v}</span>`).join("")}</div>` +
      `<div class="lg-empty"><i style="background:${EMPTY_FILL}"></i>無符合條件的事故</div>` +
      (pointsOn ? `<div class="lg-empty"><i style="border-radius:50%;background:#9ca3af;width:8px;height:8px;margin:0 1px"></i>個別事故（深紅＝有死亡）${pointsCapped ? "・畫面內太多，已抽樣" : ""}</div>` : "") +
      (topN > 0 ? `<div class="lg-empty"><i class="ring"></i>DBSCAN 熱點（${topN >= 999 ? "全部" : "前 " + topN + " 名"}；數字＝排名表名次；實心＝前 3 名）</div>` : "")
    );
  }

  // ---------- Tooltip ----------
  function showTip(event, d) {
    const s = stats.get(d.id);
    const rows = groups.get(d.id) || [];
    const top = (key, n) => d3.rollups(rows, v => v.length, r => r[key])
      .sort((a, b) => d3.descending(a[1], b[1])).slice(0, n).map(([k, c]) => `${k}（${c}）`).join("、");
    tip.html(s
      ? `<b>${top("district", 1).replace(/（\d+）/, "")}</b>　${s.count} 件<br>` +
        `死亡 ${s.deaths}｜受傷 ${s.injuries}｜A1 ${s.a1} 件<br>` +
        `主要成因：${top("causeSub", 2) || "—"}<br>主要車種：${top("vehicle1", 2) || "—"}`
      : `<b>此格無符合條件的事故</b>`
    ).style("display", "block");
    const [mx, my] = d3.pointer(event, root.node());
    tip.style("left", (mx > width - 260 ? mx - 250 : mx + 14) + "px")
       .style("top", Math.min(my + 14, height - 90) + "px");
  }

  function showDistrictTip(event, name) {
    const s = dstats.get(name);
    const top = clusterItems.filter(c => c.c.district === name && (cstats.get(c.id)?.count ?? 0) > 0)
      .sort((a, b) => d3.descending(cstats.get(a.id).count, cstats.get(b.id).count)).slice(0, 3)
      .map(c => `${c.name}（${cstats.get(c.id).count}）`);
    tip.html(
      `<b>${name}</b>　${s ? s.count : 0} 件<br>死亡 ${s ? s.deaths : 0}｜受傷 ${s ? s.injuries : 0}｜A1 ${s ? s.a1 : 0} 件<br>` +
      (top.length ? `熱點前 ${top.length} 名：<br>　${top.join("<br>　")}<br>` : "") +
      `<span style="opacity:.7">點一下選取整區，Shift 加選</span>`
    ).style("display", "block");
    const [mx, my] = d3.pointer(event, root.node());
    tip.style("left", (mx > width - 280 ? mx - 270 : mx + 14) + "px")
       .style("top", Math.min(my + 14, height - 150) + "px");
  }

  function showPointTip(event, d) {
    const day = d.date instanceof Date ? d.date.toISOString().slice(0, 10) : d.date;
    tip.html(
      `<b>${d.severity === "A1" ? "A1 死亡事故" : "A2 受傷事故"}</b>　${day} ${d.weekdayName} ${d.hour} 時<br>` +
      `${d.district}・${d.location}<br>死亡 ${d.deaths}｜受傷 ${d.injuries}<br>` +
      `${d.accType}｜${d.causeSub}｜${d.vehicle1}`
    ).style("display", "block");
    const [mx, my] = d3.pointer(event, root.node());
    tip.style("left", (mx > width - 300 ? mx - 290 : mx + 14) + "px")
       .style("top", Math.min(my + 14, height - 100) + "px");
  }

  function showClusterTip(event, d) {
    const c = d.c, s = cstats.get(d.id);
    const loc = c.location.length > 34 ? c.location.slice(0, 34) + "…" : c.location;
    tip.html(
      `<b>${d.rank > 0 && d.rank <= 10 ? "第 " + d.rank + " 名｜" : ""}熱點 #${c.clusterId}</b>　${c.district}<br>${loc}<br>` +
      `目前 ${s ? s.count : 0} 件（全年 ${c.count}）｜死亡 ${c.deaths}｜受傷 ${c.injuries}<br>` +
      `主要成因：${c.topCause}｜機車占 ${Math.round(c.motoShare * 100)}%<br>` +
      `<span style="opacity:.7">點一下選取，Shift 加選</span>`
    ).style("display", "block");
    const [mx, my] = d3.pointer(event, root.node());
    tip.style("left", (mx > width - 280 ? mx - 270 : mx + 14) + "px")
       .style("top", Math.min(my + 14, height - 120) + "px");
  }

  // ---------- 啟動 ----------
  setMode("pan");
  layout();
  updateScaleBar();
  dispatch.on("filterChanged.map", render);
  dispatch.on("rankingChanged.map", drawClusters);   // 排名表調整權重或排序時，圈和名次跟著換
  new ResizeObserver(() => {
    const n = root.node();
    if (n.clientWidth !== width || n.clientHeight !== height) { if (layout()) { updateScaleBar(); render(); } }
  }).observe(root.node());
});
