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
  const colorInterp = t => d3.interpolateYlOrRd(0.08 + 0.92 * t); // 避開最淺的黃，白底才看得到

  let mode = "pan";                // "pan" 平移縮放 | "select" 框選
  let metric = "count";
  let selected = new Set();        // 被選取的 hexId
  let selectedClusters = new Set(); // 被選取的熱點 clusterId（點熱點圈）
  let topN = 20;                   // 只畫目前件數最多的前 N 個熱點圈（0 = 不畫）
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
    const borderG = zoomG.append("g").style("pointer-events", "none");  // 行政區界線（畫在六角格上面才看得到）
  const clusterG = zoomG.append("g");
  const labelG = zoomG.append("g").style("pointer-events", "none");
  const brushG = svg.append("g").style("display", "none");
  const scaleG = svg.append("g").style("pointer-events", "none");

  const bar = root.append("div").attr("class", "map-toolbar");
  const modeBtns = bar.selectAll("button.mode")
    .data([{ k: "pan", t: "平移縮放" }, { k: "select", t: "框選" }])
    .join("button").attr("class", "mode").text(d => d.t)
    .on("click", (e, d) => setMode(d.k));
  const metricSel = bar.append("select").on("change", e => { metric = e.target.value; render(); });
  metricSel.selectAll("option").data(Object.entries(METRICS)).join("option")
    .attr("value", ([k]) => k).text(([, m]) => m.label);
  bar.append("button").text("重設視角").on("click", resetView);
  const chk = bar.append("label").attr("class", "chk");
  chk.append("span").text("熱點圈");
  const topSel = chk.append("select").on("change", e => { topN = +e.target.value; drawClusters(); updateLegend(lastMax); });
  topSel.selectAll("option").data([[0, "關閉"], [10, "前 10"], [20, "前 20"], [50, "前 50"], [999, "全部"]]).join("option")
    .attr("value", d => d[0]).property("selected", d => d[0] === topN).text(d => d[1]);

  const legend = root.append("div").attr("class", "map-legend");
  const tip = root.append("div").attr("class", "map-tooltip").style("display", "none");

  // ---------- 縮放與框選 ----------
  const zoom = d3.zoom()
    .scaleExtent([1, 16])
    .filter(e => (mode === "pan" || e.type === "wheel") && (!e.ctrlKey || e.type === "wheel") && !e.button)
    .on("zoom", zoomed);
  svg.call(zoom);

  const brush = d3.brush().on("end", brushed);
  brushG.call(brush);

  svg.on("click", e => { if (e.target === svg.node() && (selected.size || selectedClusters.size)) applySelection(new Set()); });

  // ---------- 版面（尺寸改變時重算）----------
  function layout() {
    const node = root.node();
    const w = node.clientWidth, h = node.clientHeight;
    if (!w || !h) return false;
    width = w; height = h;

    // 有行政區界線就以整個臺北市為範圍；沒有的話退回事故資料的範圍。
    // （退回時用兩個對角點，不要用 Polygon：D3 會把繞行方向當成球面的內外）
    const [x0, y0, x1, y1] = state.meta.bbox;
    const box = state.districts || { type: "MultiPoint", coordinates: [[x0, y0], [x1, y1]] };
    projection = d3.geoMercator().fitExtent([[8, 40], [width - 8, height - 8]], box);
    const geoPath = d3.geoPath(projection);

        const districtData = state.districts ? state.districts.features : [];
    baseG.selectAll("path").data(districtData, d => d.properties.name).join("path")
      .attr("d", geoPath).attr("fill", "#fafafa").attr("stroke", "none");          // 底色（在六角格下面）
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
      return { id: c.clusterId, c, x, y, r0: 0 };
    });
    clusterG.selectAll("g.cl").data(clusterItems, d => d.id).join(enter => {
      const g = enter.append("g").attr("class", "cl").style("cursor", "pointer")
        .on("mousemove", showClusterTip).on("mouseleave", () => tip.style("display", "none"))
        .on("click", clusterClicked);
      g.append("circle").attr("class", "halo").attr("r", CR).attr("fill", "none")   // 白色外框：在任何底色上都看得到
        .attr("stroke", "#fff").attr("stroke-width", 4.5).attr("stroke-opacity", 0.95).style("pointer-events", "none");
      g.append("circle").attr("class", "ring").attr("r", CR).attr("fill", "none")
        .style("pointer-events", "all");                                              // 空心圈，但圈內也點得到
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
      .attr("x", d => d[1][0]).attr("y", d => d[1][1]);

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
    if (!state.filters.map && (selected.size || selectedClusters.size)) {
      selected = new Set(); selectedClusters = new Set(); clearBrush();
    }

    const data = getData("map");               // 排除自己的篩選：選取後格子不會消失
    stats = hexCounts(data);
    groups = d3.group(data, d => d.hexId);

    const val = METRICS[metric].value;
    const max = Math.max(2, d3.max(stats.values(), val) || 0);
    const color = d3.scaleSequentialSqrt([1, max], colorInterp).clamp(true);

    hexG.selectAll("path")
      .attr("stroke", d => selected.has(d.id) ? "#1d4ed8" : "#fff")
      .attr("stroke-width", d => selected.has(d.id) ? (selected.size > 40 ? 0.9 : 1.8) : 0.4)
      .transition().duration(250)
      .attr("fill", d => { const s = stats.get(d.id); const v = s ? val(s) : 0; return v > 0 ? color(v) : EMPTY_FILL; });
    hexG.selectAll("path").filter(d => selected.has(d.id)).raise();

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
    const ranked = [...cstats].sort((a, b) => d3.descending(a[1].count, b[1].count) || d3.ascending(a[0], b[0]));
    const rankOf = new Map(ranked.map((d, i) => [d[0], i + 1]));
    for (const d of clusterItems) {
      const n = cstats.get(d.id)?.count ?? 0;
      d.rank = rankOf.get(d.id) ?? 0;
      d.on = n > 0 && ((topN > 0 && d.rank <= topN) || selectedClusters.has(d.id) || fromRank.has(d.id));
    }
    const hi = d => selectedClusters.has(d.id) || fromRank.has(d.id);
    const g = clusterG.selectAll("g.cl").style("display", d => d.on ? null : "none");
    g.select("circle.ring")
      .attr("stroke", d => hi(d) ? "#1d4ed8" : "#1f2937")
      .attr("stroke-width", d => hi(d) ? 3 : 1.8)
      .attr("fill", d => hi(d) ? "rgba(29,78,216,.18)" : "none");
    g.select("text.rank").text(d => d.on && d.rank > 0 && d.rank <= 10 ? d.rank : "");
    positionClusters();
  }
  // 圈放在地圖座標，再用 scale(1/k) 抵銷縮放，所以放大縮小時圈和數字的螢幕大小都不變
  function positionClusters() {
    clusterG.selectAll("g.cl").attr("transform", d => `translate(${d.x},${d.y}) scale(${1 / transform.k})`);
  }

  // ---------- 選取 ----------
  function applyClusterSelection(set) {
    selectedClusters = set;
    selected = new Set();
    clearBrush();
    if (set.size === 0) clearFilter("map", "map");
    else {
      const one = set.size === 1 ? clusterItems.find(d => d.id === [...set][0]) : null;
      const label = one ? `熱點 #${one.id}（${one.c.district}）` : `熱點 ${set.size} 處`;
      setFilter("map", "map", d => set.has(d.clusterId), label, { clusterIds: [...set] });
    }
  }

  function clusterClicked(event, d) {
    if (mode !== "pan") return;
    const next = event.shiftKey ? new Set(selectedClusters) : new Set();
    if (event.shiftKey && next.has(d.id)) next.delete(d.id); else next.add(d.id);
    applyClusterSelection(next);
  }

  function applySelection(set) {
    selected = set;
    selectedClusters = new Set();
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
    modeBtns.classed("active", d => d.k === m);
    svg.style("cursor", m === "select" ? "crosshair" : "grab");
  }

  function zoomed(event) {
    transform = event.transform;
    zoomG.attr("transform", transform);
    positionClusters();
    labelG.selectAll("text").attr("font-size", 11 / transform.k)
      .attr("stroke-width", 3 / transform.k);
    if (event.sourceEvent) clearBrush();        // 縮放後舊的框會對不上位置，清掉框（選取結果保留）
    updateScaleBar();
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
      (topN > 0 ? `<div class="lg-empty"><i class="ring"></i>DBSCAN 熱點（${topN >= 999 ? "全部" : "前 " + topN + " 名"}；數字＝件數名次）</div>` : "")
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
  new ResizeObserver(() => {
    const n = root.node();
    if (n.clientWidth !== width || n.clientHeight !== height) { if (layout()) { updateScaleBar(); render(); } }
  }).observe(root.node());
});
