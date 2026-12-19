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
  const POINT_K = 6;               // 放大到這個倍率以上，顯示個別事故的點
  const POINT_CAP = 4000;          // 畫面內最多畫幾個點（超過就均勻抽樣，避免卡頓）
  const HINTS = {
    pan: "滾輪縮放・拖曳平移・點區名（如「中山區」）選整區・點六角格或熱點圈選取（Shift 加選）・放大 3 倍看路口名、6 倍看個別事故",
    select: "在地圖上拖曳畫框，選取框內的六角格",
    district: "點行政區選取整區（Shift 加選），下方排名表會列出該區的熱點路口",
  };
  const colorInterp = t => d3.interpolateYlOrRd(0.08 + 0.92 * t); // 避開最淺的黃，白底才看得到

  let mode = "pan";                // "pan" 平移縮放 | "select" 框選
  let metric = "count";
  let selected = new Set();        // 被選取的 hexId
  let selectedClusters = new Set(); // 被選取的熱點 clusterId（點熱點圈）
  let hoverDistrict = null;          // 滑鼠移到的行政區（選區模式的預覽）
  let selectedDistricts = new Set(); // 被選取的行政區名稱（「選區」模式）
  let dstats = new Map();          // 行政區 -> {count,deaths,injuries,a1}（目前篩選後）
  let hexDistrict = new Map();     // hexId -> 該格事故最多的行政區（選區時淡化區外六角格用）
  let pointsOn = false, pointsCapped = false;
  let osmData = null, osmState = 0, curGeoPath = null;
  const PARK_MAX = 10;                                    // 地圖上最多標幾個大公園／綠地的名稱
  let clusterBoxes = [];                                  // 熱點名稱已佔用的位置（地標名稱排版時要避開）
  let hexMode = "on";                                     // 六角格熱度圖：on 顯示／fade 淡化（看地形與地標）／off 關閉（只剩熱點圈）
  let poiMode = "station";                                // 地標顯示：off 關閉／station 只看捷運站（與大公園名稱）／all 全部（再加大學、博物館、醫院）
  let poiData = null, poiItems = [];                      // 地標資料與（含大公園名稱的）標籤項目   // 簡化底圖：0 未載入、1 載入中、2 成功、3 沒有檔案
  let uiS = 1;                    // 介面縮放比例：面板較小時（小螢幕、瀏覽器放大）工具列、圖例、熱點圈一起縮小
  let lastFlown = null, prevView = null;
  const MINOR_MAX = 80;            // 畫面內的其他熱點不超過這個數量就顯示
  const MINOR_K = 3.5;             // 放大到這個倍率以上，不管畫面內有幾個都顯示
  let hiOf = () => false;          // 是否為被選取的熱點（drawClusters 更新）
  let minorMax = 1;
  const minorScale = d => (1.8 + 2.4 * Math.sqrt((cstats.get(d.id)?.count || 0) / minorMax)) / CR;   // 小黑點半徑 1.8～4.2px，事故越多越大
  let minorOf = () => false;       // 是否為次要熱點（不在前 10 名；drawClusters 更新）
  let topN = 999;                  // 熱點圈：0 = 關閉、10 = 只看前 10、999 = 全部（前 10 名粗圈加名次，其他熱點用細淡圈）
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
  const osmG = zoomG.append("g").style("pointer-events", "none");    // 離線簡化底圖：河流、捷運、主要幹道（data/osm_base.geojson，沒有這個檔案就不畫）
  const pointG = zoomG.append("g").style("display", "none");          // 放大後才出現的個別事故
    const borderG = zoomG.append("g").style("pointer-events", "none");  // 行政區界線（畫在六角格上面才看得到）
  const poiG = zoomG.append("g");                                    // 地標：捷運站、大學、博物館、醫院（data/osm_poi.geojson，沒有檔案就不畫）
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
  topSel.selectAll("option").data([[0, "關閉"], [10, "只看前 10"], [999, "全部"]]).join("option")
    .attr("value", d => d[0]).property("selected", d => d[0] === topN).text(d => d[1]);
  const chk2 = bar.append("label").attr("class", "chk");
  chk2.append("span").text("地標");
  const poiSel = chk2.append("select").on("change", e => { poiMode = e.target.value; positionPoi(); });
  poiSel.selectAll("option").data([["off", "關閉"], ["station", "捷運站"], ["all", "全部"]]).join("option")
    .attr("value", d => d[0]).property("selected", d => d[0] === poiMode).text(d => d[1]);

  // 右上角：輔助功能（和資料無關），與左邊的資料控制項分開
  const rbar = root.append("div").attr("class", "map-toolbar map-toolbar-r").style("left", "auto").style("right", "6px");
  rbar.append("button").text("重設視角").on("click", resetView);
  rbar.append("button").attr("class", "help").text("？ 操作說明")
    .on("click", () => helpCard.style("display", helpCard.style("display") === "none" ? "block" : "none"));

  // 右下角：熱度格（紅橘黃六角格）顯示／淡化／關閉——關掉後只剩地形、地標與熱點圈
  const hexCtl = root.append("div").attr("class", "map-hexctl")
    .style("position", "absolute").style("right", "12px").style("bottom", "10px").style("display", "flex").style("align-items", "center").style("gap", "0")
    .style("background", "rgba(255,255,255,.92)").style("border", "1px solid #cbd0d8").style("border-radius", "4px").style("padding", "2px").style("font-size", "12px");
  hexCtl.append("span").text("熱度格").style("padding", "0 6px").style("color", "#4b5563");
  const hexBtns = hexCtl.selectAll("button").data([["on", "顯示"], ["fade", "淡化"], ["off", "關閉"]]).join("button")
    .style("border", "0").style("border-radius", "3px").style("padding", "3px 8px").style("font-size", "12px").style("cursor", "pointer")
    .text(d => d[1]).on("click", (e, d) => { hexMode = d[0]; applyHexMode(); });
  applyHexMode();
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
    `<p><b>細節</b>　放大約 3 倍，熱點圈旁顯示路口名稱；放大約 6 倍，顯示個別事故（灰點＝受傷，紅色三角形＝有人死亡）。</p>` +
    `<p><b>圖例</b>　六角格顏色＝事故量（可切換件數／死傷人數）；圈內數字＝排名表名次；「熱點圈」可選顯示前幾名。</p>`);
  helpCard.select(".mh-x").on("click", () => helpCard.style("display", "none"));

  const legend = root.append("div").attr("class", "map-legend");
  let legendOpen = true;        // 圖例可收合；想預設收起來就改成 false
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
        .on("mouseenter", (e, d) => { if (mode === "district") { hoverDistrict = d.properties.name; drawBase(); } })
        .on("mouseleave", () => { tip.style("display", "none"); hoverDistrict = null; drawBase(); })
    ).attr("d", geoPath).attr("stroke", "none");                                   // 底色（在六角格下面）
    drawBase();
    curGeoPath = geoPath;
    if (districtData.length) {                                                     // 簡化底圖只畫在臺北市範圍內（新北那一側留白，畫面比較聚焦、不亂）
      let defs = svg.select("defs"); if (defs.empty()) defs = svg.insert("defs", "g");
      defs.selectAll("clipPath").remove();
      defs.append("clipPath").attr("id", "osm-clip").selectAll("path").data(districtData).join("path").attr("d", geoPath);
      osmG.attr("clip-path", "url(#osm-clip)");
    }
    if (osmState === 0) {                                                          // 第一次：嘗試載入簡化底圖（找不到檔案也沒關係）
      osmState = 1;
      d3.json("data/osm_base.geojson").then(async g => { osmData = g; osmState = 2;
        try { const r = await d3.json("data/osm_roads.geojson"); osmData.features.push(...r.features); } catch (e) { /* 沒有道路檔也沒關係 */ } drawOsm(); buildPoi(); positionPoi(); updateLegend(lastMax); }).catch(() => { osmState = 3; });
      d3.json("data/osm_poi.geojson").then(g => { poiData = g; buildPoi(); positionPoi(); updateLegend(lastMax); }).catch(() => {});
    } else { drawOsm(); buildPoi(); positionPoi(); }
    borderG.selectAll("path").data(districtData, d => d.properties.name).join("path")
      .attr("d", geoPath).attr("fill", "none")                                     // 界線（在六角格上面）
      .attr("stroke", "#6b7280").attr("stroke-width", 0.8).attr("stroke-opacity", 0.65)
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

    // 熱點圈的「有無事故」不受「選了某個熱點」影響，否則選一個熱點後其他熱點的件數變 0，圈就整個消失
    const cdata = state.filters.ranking
      ? state.all.filter(r => Object.entries(state.filters).every(([k, f]) => k === "map" || k === "ranking" || f.predicate(r)))
      : data;
    cstats = clusterCounts(cdata);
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
      d.on = n > 0 && ((topN > 0 && d.rank <= topN && inScope) || selectedClusters.has(d.id) || fromRank.has(d.id));
    }
    const hi = d => selectedClusters.has(d.id) || fromRank.has(d.id);
    // 前 10 名（排名表列出的）＝主要熱點：粗圈＋名次；其他 DBSCAN 熱點＝次要：細淡圈、不標名次（仍是熱點，只是不在優先名單內）
    const major = d => d.rank >= 1 && d.rank <= 10 && (listed.length === 0 || inList.has(d.id));
    hiOf = hi;
    minorOf = d => !hi(d) && !major(d);
    minorMax = Math.max(1, d3.max(clusterItems.filter(d => d.on && minorOf(d)), d => cstats.get(d.id)?.count || 0) || 1);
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
      .attr("stroke", d => hi(d) ? "#1d4ed8" : minorOf(d) ? "none" : "#1f2937")
      .attr("stroke-width", d => hi(d) ? 3 : minorOf(d) ? 3 : 1.8)
      .attr("fill", d => hi(d) ? "rgba(29,78,216,.18)" : minorOf(d) ? "#4b5563" : d.on && d.rank >= 1 && d.rank <= 3 && (listed.length === 0 || inList.has(d.id)) ? "#111827" : "none");   // 前 3 名：實心深色圈
    const top3 = d => d.on && !hi(d) && d.rank >= 1 && d.rank <= 3 && (listed.length === 0 || inList.has(d.id));
    g.select("circle.halo").attr("stroke-width", 4.5).attr("stroke-opacity", d => minorOf(d) ? 0 : 0.95);
    g.select("text.rank").attr("fill", d => top3(d) ? "#fff" : "#111").attr("stroke-width", d => top3(d) ? 0 : 2.5);
    g.sort((a, b) => (b.rank || 1e9) - (a.rank || 1e9));   // 名次高的畫在最上層（第 1 名最後畫）
    g.filter(hi).raise();                                   // 被選取的最上面
    const anyHi = clusterItems.some(hi);                    // 有選取熱點時，其他熱點圈變淡（不消失，仍可點）
    g.style("opacity", d => anyHi && !hi(d) ? (minorOf(d) ? 0.35 : 0.6) : minorOf(d) ? 0.5 : 1);   // 其他熱點的小黑點半透明，不搶前 10 名
    g.select("text.rank").text(d => d.on && d.rank > 0 && d.rank <= 10 && (listed.length === 0 || inList.has(d.id)) ? d.rank : "");
    g.select("text.name").text(d => d.name);
    positionClusters();
  }
  // 圈放在地圖座標，再用 scale(1/k) 抵銷縮放，所以放大縮小時圈和數字的螢幕大小都不變
  function positionClusters() {
    clusterG.selectAll("g.cl").attr("transform", d => `translate(${d.x},${d.y}) scale(${uiS * (minorOf(d) ? minorScale(d) : 1) / transform.k})`);
    // 全市縮小時只看前 10 名（190 個圈會蓋滿地圖）；選了區／框選範圍，或放大到一定程度後，才顯示其他熱點的細圈
    // 改成看「畫面裡有幾個」：細圈在畫面內不超過 MINOR_MAX 個才顯示，不管是選區還是放大，只要畫面擠就先收起來
    const inView = clusterG.selectAll("g.cl").data().filter(d => {
      if (!d.on || !minorOf(d)) return false;
      const [x, y] = transform.apply([d.x, d.y]);
      return x >= 0 && x <= width && y >= 0 && y <= height;
    }).length;
    const showMinor = inView <= MINOR_MAX || transform.k >= MINOR_K;   // 放大到一定倍率就一律顯示（要看細節）
    clusterG.selectAll("g.cl").style("display", d => d.on && !(minorOf(d) && !showMinor) ? null : "none");
    // 路口名稱的排版原則（依名次由高到低，名次高的先挑位置）：
    //  1. 被選取的熱點任何縮放都標名稱；前 3 名放大到 2 倍起標；其他 NAME_K 倍起（全市總覽只留名次數字，避免擠成一團）；其他熱點放大到 NAME_K 倍以上才標。
    //  2. 每個名稱依序試「右、左、上、下」四個位置，選第一個不蓋到已標名稱、也不蓋到其他圈的。
    //  3. 前 3 名若四個位置都被圈擋住，仍會標在不蓋到其他名稱的位置（允許壓到圈）；其餘找不到位置就先不標，放大後自然會出現。
    const names = clusterG.selectAll("g.cl").select("text.name");
    const wantName = d => d.on && !minorOf(d) && (hiOf(d) || (d.rank >= 1 && d.rank <= 3 && transform.k >= 2) || transform.k >= NAME_K);
    const vis = clusterG.selectAll("g.cl").data()
      .filter(d => d.on && !(minorOf(d) && !showMinor)).sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9));
    const pos = new Map(vis.map(d => [d.id, transform.apply([d.x, d.y])]));
    const R = (CR + 3) * uiS, H = 8 * uiS, place = new Map();
    // 圖例、工具列、提示列蓋在地圖上，名稱不要排到它們底下（先把它們當成已佔用的區塊）
    const rr = root.node().getBoundingClientRect();
    const placed = [".map-legend", ".map-toolbar", ".map-toolbar-r", ".map-hint", ".map-hexctl"].map(sel => root.select(sel).node())
      .filter(n => n && n.offsetParent !== null).map(n => { const r = n.getBoundingClientRect(); return [r.left - rr.left, r.top - rr.top, r.right - rr.left, r.bottom - rr.top]; });
    const nBase = placed.length;
    const hit = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
    const rings = vis.filter(d => !minorOf(d)).map(d => { const [x, y] = pos.get(d.id); return { id: d.id, box: [x - R, y - R, x + R, y + R] }; });
    for (const d of vis) {
      if (!wantName(d)) continue;
      const [x, y] = pos.get(d.id), w = (d.name || "").length * 11 * uiS + 6, g = 4 * uiS;
      const cands = [
        ["r", [x + R + g, y - H, x + R + g + w, y + H]],
        ["l", [x - R - g - w, y - H, x - R - g, y + H]],
        ["t", [x - w / 2, y - R - g - 2 * H, x + w / 2, y - R - g]],
        ["b", [x - w / 2, y + R + g, x + w / 2, y + R + g + 2 * H]]
      ];
      const free = c => !placed.some(p => hit(p, c[1]));
      const clear = c => free(c) && !rings.some(r => r.id !== d.id && hit(r.box, c[1]));
      const must = hiOf(d) || (d.rank >= 1 && d.rank <= 3);
      const ringHits = c => rings.filter(r => r.id !== d.id && hit(r.box, c[1])).length;
      const fallback = () => cands.filter(free).sort((p, q) => ringHits(p) - ringHits(q) || "btlr".indexOf(p[0]) - "btlr".indexOf(q[0]))[0] || null;   // 都擋到圈時：挑壓到最少圈的位置，同分時優先放下方
      const pick = cands.find(clear) || (must ? fallback() : null);
      if (!pick) continue;
      placed.push(pick[1]); place.set(d.id, pick[0]);
    }
    const off = CR + 4, offV = CR + 9;
    clusterBoxes = placed.slice(nBase);
    positionPoi();
    names.style("display", d => place.has(d.id) ? null : "none")        // 次要熱點不標路口名（游標移上去看提示）
      .attr("x", d => ({ r: off, l: -off, t: 0, b: 0 })[place.get(d.id)] ?? off)
      .attr("y", d => ({ r: 0, l: 0, t: -offV, b: offV })[place.get(d.id)] ?? 0)
      .attr("text-anchor", d => ({ r: "start", l: "end", t: "middle", b: "middle" })[place.get(d.id)] ?? "start");
  }

  // 路口名稱：去掉「臺北市○○區」和「前 0.0 公尺」，兩條路用 × 連接（例：南京東路3段 × 復興北路）
  function shortName(loc) {
    const parts = loc.split(/\s*\/\s*/).map(p => p.replace(/臺北市[^區]{1,3}區/, "").replace(/前?\d+(\.\d+)?公尺$/, "").trim()).filter(Boolean);
    return [...new Set(parts)].join(" × ");
  }

  // ---------- 離線簡化底圖（河流／捷運／主要幹道）----------
  const OSM_STYLE = {            // 依 kind 決定樣式；order 小的先畫（在下面）。water/green 是面，其餘是線
    water:   { order: 0, fill: "#c6dcee", opacity: 0.55 },
    green:   { order: 1, fill: "#d6e9cd", opacity: 0.5 },
    highway: { order: 2, stroke: "#d3d7de", width: 1.4, opacity: 0.7 },
    road:    { order: 2, stroke: "#b4bcc8", width: 1.5, opacity: 0.8 },       // 大條的路（主要幹道）：淺灰細線，只當定位參考
    metro:   { order: 3, stroke: "#9aa3af", width: 1.3, opacity: 0.6 }
  };
  const metroColor = c => { const col = c && d3.color(c); return col ? d3.interpolateRgb(col, "#aab2bd")(0.35).toString() : OSM_STYLE.metro.stroke; };   // 路線色往灰混 35%：認得出紅線藍線但不鮮豔
  const isArea = k => k === "water" || k === "green";
  const METRO_COLOUR = true;      // true＝捷運線用各路線自己的顏色（紅橘黃綠藍會跟六角格色階撞色，所以預設用統一的灰色）
  const SHOW_HIGHWAY = false;     // true＝畫快速道路（灰線，預設不畫，讓畫面乾淨）
  function drawOsm() {
    if (!osmData || !curGeoPath) return;
    // 保險：面如果繞行方向錯了，D3 會把「整個地球減掉它」填滿，整張地圖變一片藍／綠。這種面的外框範圍會大得不合理，直接略過
    const sane = f => {
      if (!isArea(f.properties?.kind)) return true;
      if (f._sane === undefined) { const [[bx0, by0], [bx1, by1]] = curGeoPath.bounds(f); f._sane = isFinite(bx0) && (bx1 - bx0) < width * 3 && (by1 - by0) < height * 3; }
      return f._sane;
    };
    const feats = osmData.features.filter(f => OSM_STYLE[f.properties?.kind] && sane(f) && (SHOW_HIGHWAY || f.properties.kind !== "highway"))
      .sort((a, b) => OSM_STYLE[a.properties.kind].order - OSM_STYLE[b.properties.kind].order);
    osmG.selectAll("path").data(feats).join("path")
      .attr("d", curGeoPath)
      .attr("fill", d => isArea(d.properties.kind) ? OSM_STYLE[d.properties.kind].fill : "none")
      .attr("fill-opacity", d => isArea(d.properties.kind) ? OSM_STYLE[d.properties.kind].opacity : null)
      .attr("stroke", d => isArea(d.properties.kind) ? "none" : (METRO_COLOUR && d.properties.kind === "metro" ? metroColor(d.properties.colour) : OSM_STYLE[d.properties.kind].stroke))
      .attr("stroke-width", d => OSM_STYLE[d.properties.kind].width ?? null)
      .attr("stroke-opacity", d => isArea(d.properties.kind) ? null : OSM_STYLE[d.properties.kind].opacity)
      .attr("stroke-linecap", "round").attr("stroke-linejoin", "round")
      .style("vector-effect", "non-scaling-stroke");
  }

  // ---------- 地標（捷運站／大學／博物館／醫院）與大公園名稱 ----------
  const POI_STYLE = {
    station:    { fill: "#fff", stroke: "#6b7280", prio: 3, k: 2.5, kLabel: 4 },
    university: { fill: "#b45309", prio: 1, k: 5, kLabel: 7 },
    school:     { fill: "#d97706", prio: 5, k: 8,   kLabel: 11 },
    market:     { fill: "#db2777", prio: 5, k: 8,   kLabel: 11 },
    museum:     { fill: "#7e22ce", prio: 0, k: 7, kLabel: 9 },
    hospital:   { fill: "#0f766e", prio: 2, k: 5, kLabel: 7 },
    park:       { prio: 4, k: 2, kLabel: 2 }
  };
  function buildPoi() {
    if (!projection) return;
    const items = [];
    for (const f of (poiData?.features ?? [])) {
      const kd = f.properties.kind;
      if (!POI_STYLE[kd] || f.geometry.type !== "Point") continue;
      if (state.districts && !state.districts.features.some(df => d3.geoContains(df, f.geometry.coordinates))) continue;   // 只留臺北市內的地標
      const [x, y] = projection(f.geometry.coordinates);
      items.push({ kind: kd, name: f.properties.name, x, y });
    }
    const parks = [];                                               // 有名稱的綠地：只留面積最大的前 PARK_MAX 個，在面的中心放名稱
    for (const f of (osmData?.features ?? [])) {
      if (f.properties.kind !== "green" || !f.properties.name || !curGeoPath) continue;
      const [x, y] = curGeoPath.centroid(f), a = curGeoPath.area(f);
      if (isFinite(x) && isFinite(y) && a > 0) parks.push({ kind: "park", name: f.properties.name, x, y, a });
    }
    parks.sort((p, q) => q.a - p.a);
    const seenPark = new Set();
    for (const pk of parks) { if (seenPark.has(pk.name)) continue; seenPark.add(pk.name); items.push(pk); if (seenPark.size >= PARK_MAX) break; }
    poiItems = items;
    const g = poiG.selectAll("g.poi").data(items.filter(d => d.kind !== "park"), d => d.kind + d.name).join(enter => {
      const g = enter.append("g").attr("class", "poi")
        .on("mousemove", (e, d) => { tip.html(`<b>${d.name}</b><br><span style="opacity:.7">${{ station: "捷運站", university: "大學", museum: "博物館／美術館", hospital: "醫院", school: "學校", market: "市場" }[d.kind]}</span>`).style("display", "block");
          const [mx, my] = d3.pointer(e, root.node()); tip.style("left", (mx > width - 200 ? mx - 190 : mx + 14) + "px").style("top", Math.min(my + 14, height - 70) + "px"); })
        .on("mouseleave", () => tip.style("display", "none"));
      g.each(function (d) {
        const el = d3.select(this), st = POI_STYLE[d.kind];
        if (d.kind === "station") el.append("circle").attr("r", 3).attr("fill", st.fill).attr("stroke", st.stroke).attr("stroke-width", 1.3);
        else if (d.kind === "hospital") el.append("path").attr("d", "M-1.8,-5.5h3.6v3.7h3.7v3.6h-3.7v3.7h-3.6v-3.7h-3.7v-3.6h3.7z").attr("fill", st.fill).attr("stroke", "#fff").attr("stroke-width", 0.8);
        else if (d.kind === "school") el.append("circle").attr("r", 3.6).attr("fill", st.fill).attr("stroke", "#fff").attr("stroke-width", 0.8);
        else if (d.kind === "market") el.append("path").attr("d", "M-4.5,3.5V-0.5L0,-4.5L4.5,-0.5V3.5Z").attr("fill", st.fill).attr("stroke", "#fff").attr("stroke-width", 0.8);
        else if (d.kind === "museum") el.append("path").attr("d", "M0,-5.5L5.5,0L0,5.5L-5.5,0Z").attr("fill", st.fill).attr("stroke", "#fff").attr("stroke-width", 0.8);
        else el.append("rect").attr("x", -4.5).attr("y", -4.5).attr("width", 9).attr("height", 9).attr("rx", 1.5).attr("fill", st.fill).attr("stroke", "#fff").attr("stroke-width", 0.8);
      });
      return g;
    });
    poiG.selectAll("text.poiname").remove();
    poiG.selectAll("text.poiname").data(items, d => d.kind + d.name).join("text").attr("class", "poiname")
      .attr("font-size", d => d.kind === "park" ? 10.5 : 10).attr("font-style", d => d.kind === "park" ? "italic" : null)
      .attr("fill", d => d.kind === "park" ? "#6b8f65" : "#4b5563").attr("fill-opacity", d => d.kind === "park" ? 0.85 : 1)
      .attr("stroke", "#fff").attr("stroke-width", 2.6).attr("paint-order", "stroke").attr("dy", "0.35em")
      .style("pointer-events", "none").style("display", "none").text(d => d.name);
    poiG.style("pointer-events", "all");
  }
  function positionPoi() {
    if (!poiItems.length) return;
    const k = transform.k;
    const kindOn = kd => poiMode === "all" || (poiMode === "station" && (kd === "station" || kd === "park"));
    poiG.selectAll("g.poi").attr("transform", d => `translate(${d.x},${d.y}) scale(${uiS * 0.8 / k})`)
      .style("opacity", d => d.kind === "station" ? 1 : 0.7)
      .style("display", d => kindOn(d.kind) && k >= POI_STYLE[d.kind].k ? null : "none");
    // 名稱排版：優先順序 博物館 > 大學 > 醫院 > 捷運站 > 公園 > 學校／市場；放在圖示右邊，不蓋到已排好的名稱、前 10 名熱點圈與圖例／工具列
    const rr = root.node().getBoundingClientRect();
    const placed = [".map-legend", ".map-toolbar", ".map-toolbar-r", ".map-hint", ".map-hexctl"].map(sel => root.select(sel).node())
      .filter(n => n && n.offsetParent !== null).map(n => { const r = n.getBoundingClientRect(); return [r.left - rr.left, r.top - rr.top, r.right - rr.left, r.bottom - rr.top]; })
      .concat(clusterBoxes);
    const R = (CR + 3) * uiS;
    for (const d of clusterG.selectAll("g.cl").data()) if (d.on && !minorOf(d)) { const [x, y] = transform.apply([d.x, d.y]); placed.push([x - R, y - R, x + R, y + R]); }
    const hit = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
    const show = new Map();
    const cand = poiItems.filter(d => kindOn(d.kind) && k >= POI_STYLE[d.kind].kLabel).sort((a, b) => POI_STYLE[a.kind].prio - POI_STYLE[b.kind].prio);
    for (const d of cand) {
      const [x, y] = transform.apply([d.x, d.y]);
      if (x < 0 || x > width || y < 0 || y > height) continue;
      const w = d.name.length * 10.5 * uiS + 4, h = 7 * uiS, off = d.kind === "park" ? -w / 2 : 7 * uiS;
      const box = [x + off, y - h, x + off + w, y + h];
      if (placed.some(p => hit(p, box))) continue;
      placed.push(box); show.set(d.kind + d.name, true);
    }
    poiG.selectAll("text.poiname")
      .attr("transform", d => `translate(${d.x},${d.y}) scale(${uiS / k})`)
      .attr("x", d => d.kind === "park" ? 0 : 7).attr("text-anchor", d => d.kind === "park" ? "middle" : "start")
      .style("display", d => show.has(d.kind + d.name) ? null : "none");
  }

  // ---------- 行政區底色 / 界線 ----------
  function drawBase() {
    baseG.selectAll("path").attr("fill", d => selectedDistricts.has(d.properties.name) ? "#dbe7ff" : "#f7f8fa");
    borderG.selectAll("path")
      .attr("stroke", d => selectedDistricts.has(d.properties.name) ? "#1d4ed8" : d.properties.name === hoverDistrict ? "#2563eb" : "#6b7280")
      .attr("stroke-width", d => selectedDistricts.has(d.properties.name) ? 2.4 : d.properties.name === hoverDistrict ? 2 : 0.8)
      .attr("stroke-opacity", d => selectedDistricts.has(d.properties.name) ? 1 : d.properties.name === hoverDistrict ? 0.9 : 0.65)
      .attr("fill", d => selectedDistricts.has(d.properties.name) ? "rgba(29,78,216,.10)" : d.properties.name === hoverDistrict ? "rgba(37,99,235,.08)" : "none");   // 區塊疊在六角格上面：選取／滑過時整區有淡藍色罩
    borderG.selectAll("path").filter(d => selectedDistricts.has(d.properties.name) || d.properties.name === hoverDistrict).raise();
    labelG.selectAll("text")
      .attr("fill", d => selectedDistricts.has(d[0]) ? "#1d4ed8" : "#4b5563")
      .attr("font-weight", d => selectedDistricts.has(d[0]) ? 700 : 400)
      .attr("fill-opacity", d => selectedDistricts.has(d[0]) ? 1 : 0.85);
  }

  // ---------- 放大後的個別事故 ----------
  function sizePoints() {
    pointG.selectAll("circle").attr("r", 2.4 / transform.k);
    pointG.selectAll("path.a1").attr("transform", d => `translate(${d._x},${d._y}) scale(${1 / transform.k})`);   // 死亡事故：紅色三角形，螢幕大小固定
  }
  function applyHexMode() {
    hexBtns.style("background", d => d[0] === hexMode ? "#1f2937" : "transparent").style("color", d => d[0] === hexMode ? "#fff" : "#374151");
    const base = hexMode === "fade" ? 0.3 : 0.85;
    hexG.style("display", hexMode === "off" ? "none" : null).style("opacity", base * (pointsOn ? 0.5 : 1));
  }
  function drawPoints() {
    const k = transform.k, on = k >= POINT_K, changed = on !== pointsOn;
    pointsOn = on;
    pointG.style("display", on ? null : "none");
    applyHexMode();                                          // 放大後淡化六角格，讓上面的點看得清楚
    if (!on) { pointG.selectAll("circle, path.a1").remove(); pointsCapped = false; if (changed) updateLegend(lastMax); return; }
    const pad = 10 / k;
    const x0 = -transform.x / k - pad, y0 = -transform.y / k - pad;
    const x1 = (width - transform.x) / k + pad, y1 = (height - transform.y) / k + pad;
    const vis = getData("map").filter(r => r._x >= x0 && r._x <= x1 && r._y >= y0 && r._y <= y1);
    const step = Math.max(1, Math.ceil(vis.length / POINT_CAP));
    const shown = step > 1 ? vis.filter((_, i) => i % step === 0) : vis;
    const capped = step > 1;
    pointG.selectAll("circle").data(shown.filter(d => d.severity !== "A1"), d => d.id).join(
      enter => enter.append("circle").on("mousemove", showPointTip).on("mouseleave", () => tip.style("display", "none"))
    ).attr("cx", d => d._x).attr("cy", d => d._y)
      .attr("fill", "#9ca3af").attr("fill-opacity", 0.6)
      .attr("stroke", "#fff").attr("stroke-width", 0.5).style("vector-effect", "non-scaling-stroke");
    pointG.selectAll("path.a1").data(shown.filter(d => d.severity === "A1"), d => d.id).join(
      enter => enter.append("path").attr("class", "a1").attr("d", "M0,-7L6.5,4.5H-6.5Z")
        .on("mousemove", showPointTip).on("mouseleave", () => tip.style("display", "none"))
    ).attr("fill", "#991b1b").attr("fill-opacity", 0.95)
      .attr("stroke", "#fff").attr("stroke-width", 1).attr("stroke-linejoin", "round").style("vector-effect", "non-scaling-stroke")
      .raise();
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
    scaleG.attr("transform", `translate(${width - 16 - len},${height - 16 - (hexCtl.node().offsetHeight || 30) - 6})`).html("");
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
      `<div class="lg-head" style="pointer-events:auto;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:8px;font-weight:600;color:#374151;user-select:none">` +
      `<span>圖例</span><span>${legendOpen ? "收合 ▾" : "展開 ▸"}</span></div>` +
      `<div class="lg-body" style="display:${legendOpen ? "block" : "none"}">` +
      `<div class="lg-title">每格${METRICS[metric].label}（平方根色階）</div>` +
      `<div class="lg-bar" style="background:linear-gradient(to right,${stops})"></div>` +
      `<div class="lg-ticks">${ticks.map(v => `<span>${v}</span>`).join("")}</div>` +
      `<div class="lg-empty"><i style="background:${EMPTY_FILL}"></i>無符合條件的事故</div>` +
      (pointsOn ? `<div class="lg-empty"><i style="border-radius:50%;background:#9ca3af;width:8px;height:8px;margin:0 1px"></i>個別事故（受傷）${pointsCapped ? "・畫面內太多，已抽樣" : ""}</div>` +
        `<div class="lg-empty"><span style="color:#991b1b;width:12px;text-align:center;font-size:11px;line-height:1">▲</span>死亡事故（A1）</div>` : "") +
      (topN > 0 ? `<div class="lg-empty"><i class="ring" style="flex:0 0 12px;width:12px;height:12px;box-sizing:border-box;border-radius:50%;margin:0"></i><span>粗圈＝DBSCAN 熱點前 10 名（數字＝排名表名次；實心＝前 3 名）</span></div>` : "") +
      (topN >= 999 ? `<div class="lg-empty"><i style="flex:0 0 9px;width:9px;height:9px;box-sizing:border-box;border-radius:50%;background:rgba(75,85,99,.5);margin:0 1.5px"></i><span>小黑點＝其他 DBSCAN 熱點（越大事故越多；縮太小、太擠時先收起；不在前 10 名，不代表較安全）</span></div>` : "") +
      (osmState === 2 ? `<div class="lg-empty" style="font-size:10px;color:#6b7280;line-height:1.3"><span>底圖：水域・綠地・捷運・主要道路${poiItems.length ? "・地標（放大後顯示）" : ""}（© OpenStreetMap contributors）</span></div>` : "") +
      `</div>`
    );
    legend.select(".lg-head").on("click", () => { legendOpen = !legendOpen; updateLegend(max); });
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
