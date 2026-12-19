// js/heatmap.js  (C)  Weekday x TimeSlot heatmap
registerView(function () {
  const root = d3.select("#heatmap");
  // 圖的大小依面板實際尺寸決定（取不到尺寸時才用預設值），讓圖填滿面板、文字維持原本大小
  const cw0 = root.node().clientWidth || 560, ch0 = root.node().clientHeight || 290;
  // 畫布大小 = 面板大小 ÷ 文字縮放比例 k：面板小時文字最多縮到 80%，其餘空間給圖，圖會填滿整個面板
  const k0 = Math.min(1, Math.max(0.8, Math.min(cw0 / 560, ch0 / 290)));
  const W = cw0 / k0, H = ch0 / k0;
  root.style("overflow", "hidden").style("display", "flex").style("align-items", "center");
  const m = { top: 34, right: 96, bottom: 14, left: 56 };
  const gw = W - m.left - m.right;
  const gh = H - m.top - m.bottom;
  const cw = gw / TIME_SLOTS.length;
  const ch = gh / WEEKDAYS.length;

  const svg = root.append("svg")
    .attr("viewBox", `0 0 ${W} ${H}`)
    .attr("width", "100%")
    .style("max-height", "100%").style("display", "block").style("overflow", "visible");

  const tip = d3.select("body").append("div")
    .style("position", "fixed").style("pointer-events", "none")
    .style("background", "rgba(30,30,30,0.92)").style("color", "#fff")
    .style("padding", "6px 8px").style("border-radius", "4px")
    .style("font-size", "12px").style("display", "none").style("z-index", 10);

  const g = svg.append("g").attr("transform", `translate(${m.left},${m.top})`);
  const cellLayer = g.append("g");

  const keyOf = (w, t) => w + "|" + t;
  const selected = new Set();

  function applySelection() {
    if (selected.size === 0) {
      clearFilter("heatmap", "heatmap");
      return;
    }
    const cells = new Set(selected);
    const names = Array.from(cells).map(k => k.replace("|", " "));
    const label = names.length <= 3 ? names.join("、") : names.length + " 個格子";
    setFilter("heatmap", "heatmap",
      d => cells.has(keyOf(d.weekdayName, d.timeSlot)), "星期×時段: " + label);
  }

  function toggle(keys) {
    const allOn = keys.every(k => selected.has(k));
    keys.forEach(k => allOn ? selected.delete(k) : selected.add(k));
    applySelection();
  }

  // Axis labels (clickable: select whole row / column)
  g.append("g").selectAll("text").data(WEEKDAYS).join("text")
    .attr("x", -8).attr("y", (d, i) => i * ch + ch / 2)
    .attr("text-anchor", "end").attr("dominant-baseline", "middle")
    .attr("font-size", 12).attr("fill", "#333").style("cursor", "pointer")
    .text(d => d)
    .on("click", (e, w) => toggle(TIME_SLOTS.map(t => keyOf(w, t))));

  g.append("g").selectAll("text").data(TIME_SLOTS).join("text")
    .attr("x", (d, i) => i * cw + cw / 2).attr("y", -8)
    .attr("text-anchor", "middle").attr("font-size", 11)
    .attr("fill", "#333").style("cursor", "pointer")
    .text(d => d)
    .on("click", (e, t) => toggle(WEEKDAYS.map(w => keyOf(w, t))));

  // Legend (gradient bar)
  const lx = gw + 16, lh = gh - 30;
  const defs = svg.append("defs");
  const grad = defs.append("linearGradient").attr("id", "hm-grad")
    .attr("x1", 0).attr("y1", 1).attr("x2", 0).attr("y2", 0);
  d3.range(0, 1.01, 0.1).forEach(s =>
    grad.append("stop").attr("offset", s * 100 + "%")
      .attr("stop-color", d3.interpolateYlOrRd(s)));
  const lg = g.append("g").attr("transform", `translate(${lx},10)`);
  lg.append("rect").attr("width", 14).attr("height", lh).attr("fill", "url(#hm-grad)");
  const maxLabel = lg.append("text").attr("x", 20).attr("y", 8).attr("font-size", 11).attr("fill", "#333");
  lg.append("text").attr("x", 20).attr("y", lh).attr("font-size", 11).attr("fill", "#333").text("0");
  lg.append("text").attr("x", 0).attr("y", lh + 14).attr("font-size", 10).attr("fill", "#333").text("事故件數");
  lg.append("text").attr("x", 0).attr("y", lh + 26).attr("font-size", 10).attr("fill", "#b00020").text("▲ = 含 A1 死亡");

  function render() {
    const data = getData("heatmap");   // excludes this view's own filter
    const roll = d3.rollup(data,
      v => ({ n: v.length, a1: v.filter(d => d.severity === "A1").length }),
      d => d.weekdayName, d => d.timeSlot);

    const cells = [];
    WEEKDAYS.forEach((w, r) => TIME_SLOTS.forEach((t, c) => {
      const o = (roll.get(w) && roll.get(w).get(t)) || { n: 0, a1: 0 };
      cells.push({ w, t, r, c, n: o.n, a1: o.a1, key: keyOf(w, t) });
    }));

    const max = d3.max(cells, d => d.n) || 1;
    const color = d3.scaleSequential(d3.interpolateYlOrRd).domain([0, max]);
    maxLabel.text(max.toLocaleString());

    const hasSel = selected.size > 0;

    const grp = cellLayer.selectAll("g.cell").data(cells, d => d.key)
      .join(enter => {
        const e = enter.append("g").attr("class", "cell");
        e.append("rect").attr("rx", 3);
        e.append("text").attr("class", "val");
        e.append("path").attr("class", "a1mark");
        return e;
      })
      .attr("transform", d => `translate(${d.c * cw},${d.r * ch})`)
      .style("cursor", "pointer")
      .on("click", (e, d) => toggle([d.key]))
      .on("mousemove", (e, d) => {
        tip.style("display", "block")
          .style("left", e.clientX + 12 + "px").style("top", e.clientY + 12 + "px")
          .html(`<b>${d.w} ${d.t}</b><br>事故: ${d.n.toLocaleString()} 件<br>A1 (死亡): ${d.a1} 件`);
      })
      .on("mouseleave", () => tip.style("display", "none"));

    grp.select("rect")
      .attr("width", cw - 2).attr("height", ch - 2)
      .attr("stroke", d => selected.has(d.key) ? "#1a237e" : "none")
      .attr("stroke-width", 2.5)
      .attr("opacity", d => (!hasSel || selected.has(d.key)) ? 1 : 0.35)
      .transition().duration(300)
      .attr("fill", d => d.n === 0 ? "#eee" : color(d.n));

    grp.select("text.val")
      .attr("x", (cw - 2) / 2).attr("y", (ch - 2) / 2)
      .attr("text-anchor", "middle").attr("dominant-baseline", "middle")
      .attr("font-size", 11).attr("pointer-events", "none")
      .attr("fill", d => d.n > max * 0.6 ? "#fff" : "#333")
      .text(d => d.n ? d.n.toLocaleString() : "");

    // A1 marker: small red triangle in the top-right corner
    grp.select("path.a1mark")
      .attr("d", `M${cw - 2},0 L${cw - 14},0 L${cw - 2},12 Z`)
      .attr("fill", "#b00020").attr("pointer-events", "none")
      .attr("display", d => d.a1 > 0 ? null : "none");
  }

  render();
  dispatch.on("filterChanged.heatmap", render);

  // If "clear all" is pressed, clear our own selection too
  dispatch.on("filterChanged.heatmapSel", () => {
    if (!state.filters["heatmap"] && selected.size) { selected.clear(); render(); }
  });
});