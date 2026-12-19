// js/parallelsets.js  (C)  Parallel sets: timeSlot -> vehicle1 -> accType -> cause
registerView(function () {
  const root = d3.select("#parallel");
  // 圖的大小依面板實際尺寸決定（取不到尺寸時才用預設值），讓圖填滿面板、文字維持原本大小
  const cw0 = root.node().clientWidth || 560, ch0 = root.node().clientHeight || 270;
  // 畫布大小 = 面板大小 ÷ 文字縮放比例 k：面板小時文字最多縮到 80%，其餘空間給圖，圖會填滿整個面板
  const k0 = Math.min(1, Math.max(0.8, Math.min(cw0 / 560, ch0 / 270)));
  const W = cw0 / k0, H = ch0 / k0;
  root.style("overflow", "hidden");
  const m = { top: 34, right: 44, bottom: 30, left: 28 };
  const nodeW = 12, gap = 4;

  const dims = [
    { key: "timeSlot", label: "時段",     top: null },
    { key: "vehicle1", label: "車種",     top: 5 },
    { key: "accType",  label: "事故類型", top: null },
    { key: "cause",    label: "肇因",     top: 5 }
  ];

  const svg = root.append("svg")
    .attr("viewBox", `0 0 ${W} ${H}`).attr("width", "100%")
    .style("max-height", "100%").style("display", "block").style("overflow", "visible");

  const tip = d3.select("body").append("div")
    .style("position", "fixed").style("pointer-events", "none")
    .style("background", "rgba(30,30,30,0.92)").style("color", "#fff")
    .style("padding", "6px 8px").style("border-radius", "4px")
    .style("font-size", "12px").style("display", "none").style("z-index", 10);

  const linkLayer = svg.append("g");
  const nodeLayer = svg.append("g");
  svg.append("g").selectAll("text").data(dims).join("text")
    .attr("x", (d, i) => m.left + i * ((W - m.left - m.right - nodeW) / (dims.length - 1)) + (i === dims.length - 1 ? nodeW : 0))
    .attr("text-anchor", (d, i) => i === dims.length - 1 ? "end" : "start")      // 最右邊的標題靠右對齊，不會被面板邊緣切掉
    .attr("y", m.top - 8).attr("font-size", 12).attr("font-weight", 600)
    .attr("fill", "#333").text(d => d.label);

  // top-N grouping (computed once from all data so names stay stable)
  const topSets = {};
  dims.forEach(d => {
    if (!d.top) return;
    const cnt = d3.rollup(state.all, v => v.length, r => r[d.key]);
    topSets[d.key] = new Set(
      Array.from(cnt).sort((a, b) => b[1] - a[1]).slice(0, d.top).map(x => x[0]));
  });
  const val = (r, d) => {
    const v = r[d.key];
    if (d.key === "timeSlot") return v;
    if (topSets[d.key]) return topSets[d.key].has(v) ? v : "其他";
    return v;
  };

  // categorical colour by first axis (timeSlot) so ribbons can be traced
  const color = d3.scaleOrdinal().domain(TIME_SLOTS)
    .range(["#4e79a7", "#f28e2b", "#59a14f", "#e15759", "#b07aa1"]);

  const selected = new Set();   // selected ribbon keys: "a|b|c|d"? -> we select a node

  function applySelection() {
    if (selected.size === 0) { clearFilter("parallel", "parallel"); return; }
    const sel = Array.from(selected).map(s => {
      const [di, name] = s.split("::"); return { d: dims[+di], name };
    });
    const label = sel.map(s => s.d.label + "=" + s.name).join("、");
    // same axis -> OR, different axes -> AND
    const byAxis = d3.group(sel, s => s.d.key);
    setFilter("parallel", "parallel", r => {
      for (const [, arr] of byAxis) {
        if (!arr.some(s => val(r, s.d) === s.name)) return false;
      }
      return true;
    }, "成因: " + label);
  }

  function render() {
    const data = getData("parallel");   // excludes own filter
    const total = data.length || 1;
    const innerH = H - m.top - m.bottom;
    const xs = dims.map((_, i) => m.left + i * ((W - m.left - m.right - nodeW) / (dims.length - 1)));

    // node sizes per axis
    const axes = dims.map((d, i) => {
      const cnt = d3.rollup(data, v => v.length, r => val(r, d));
      let names = Array.from(cnt.keys());
      if (d.key === "timeSlot") names = TIME_SLOTS.filter(n => cnt.has(n));
      else names.sort((a, b) => (a === "其他") - (b === "其他") || cnt.get(b) - cnt.get(a));
      const usable = innerH - gap * (names.length - 1);
      let y = m.top;
      const nodes = names.map(n => {
        const h = Math.max(1, usable * cnt.get(n) / total);
        const o = { axis: i, name: n, count: cnt.get(n), x: xs[i], y, h, off: 0, offIn: 0 };
        y += h + gap; return o;
      });
      return { d, nodes, map: new Map(nodes.map(n => [n.name, n])) };
    });

    // links between neighbouring axes
    const links = [];
    for (let i = 0; i < dims.length - 1; i++) {
      const cnt = d3.rollup(data, v => v.length, r => val(r, dims[i]), r => val(r, dims[i + 1]));
      const L = [];
      cnt.forEach((inner, a) => inner.forEach((c, b) => L.push({ a, b, c, i })));
      L.sort((p, q) => d3.ascending(axes[i].map.get(p.a).y, axes[i].map.get(q.a).y) ||
                       d3.ascending(axes[i + 1].map.get(p.b).y, axes[i + 1].map.get(q.b).y));
      L.forEach(l => {
        const s = axes[i].map.get(l.a), t = axes[i + 1].map.get(l.b);
        const h = Math.max(0.5, (innerH - gap * (axes[i].nodes.length - 1)) * l.c / total);
        l.h = h; l.sy = s.y + s.off; l.ty = t.y + t.offIn;
        s.off += h; t.offIn += h;
        l.s = s; l.t = t;
        l.first = dims[0].key === "timeSlot" ? null : null;
        links.push(l);
      });
    }

    // trace colour of each link back to timeSlot: use the source/target name when on axis 0, else grey
    const linkColor = l => l.i === 0 ? color(l.a) : "#9aa5b1";

    const hasSel = selected.size > 0;
    const isSel = n => selected.has(n.axis + "::" + n.name);
    const linkActive = l => !hasSel || isSel(l.s) || isSel(l.t);

    linkLayer.selectAll("path").data(links, l => l.i + "|" + l.a + "|" + l.b)
      .join("path")
      .attr("fill", linkColor)
      .on("mousemove", (e, l) => {
        tip.style("display", "block").style("left", e.clientX + 12 + "px").style("top", e.clientY + 12 + "px")
          .html(`<b>${l.a} → ${l.b}</b><br>${l.c.toLocaleString()} 件 (${(100 * l.c / total).toFixed(1)}%)`);
      })
      .on("mouseleave", () => tip.style("display", "none"))
      .transition().duration(300)
      .attr("d", l => {
        const x0 = xs[l.i] + nodeW, x1 = xs[l.i + 1], mx = (x0 + x1) / 2;
        return `M${x0},${l.sy} C${mx},${l.sy} ${mx},${l.ty} ${x1},${l.ty}` +
               ` L${x1},${l.ty + l.h} C${mx},${l.ty + l.h} ${mx},${l.sy + l.h} ${x0},${l.sy + l.h} Z`;
      })
      .attr("fill-opacity", l => linkActive(l) ? 0.55 : 0.08);

    const allNodes = axes.flatMap(a => a.nodes);
    const ng = nodeLayer.selectAll("g.node").data(allNodes, n => n.axis + "::" + n.name)
      .join(enter => {
        const g = enter.append("g").attr("class", "node").style("cursor", "pointer");
        g.append("rect"); g.append("text");
        return g;
      })
      .on("click", (e, n) => {
        const k = n.axis + "::" + n.name;
        selected.has(k) ? selected.delete(k) : selected.add(k);
        applySelection();
      })
      .on("mousemove", (e, n) => {
        tip.style("display", "block").style("left", e.clientX + 12 + "px").style("top", e.clientY + 12 + "px")
          .html(`<b>${dims[n.axis].label}: ${n.name}</b><br>${n.count.toLocaleString()} 件 (${(100 * n.count / total).toFixed(1)}%)`);
      })
      .on("mouseleave", () => tip.style("display", "none"));

    ng.select("rect").attr("width", nodeW).attr("rx", 2)
      .attr("fill", n => isSel(n) ? "#1a237e" : "#455a64")
      .transition().duration(300)
      .attr("x", n => n.x).attr("y", n => n.y).attr("height", n => n.h);

    ng.select("text").attr("font-size", 10).attr("fill", "#222")
      .attr("pointer-events", "none")
      .attr("text-anchor", n => n.axis >= 2 ? "end" : "start")
      .attr("x", n => n.axis >= 2 ? n.x - 3 : n.x + nodeW + 3)
      .attr("y", n => n.y + n.h / 2).attr("dominant-baseline", "middle")
      .text(n => n.h > 9 ? n.name.replace(/\(.*\)/, "") : "");
  }

  render();
  dispatch.on("filterChanged.parallel", render);
  dispatch.on("filterChanged.parallelSel", () => {
    if (!state.filters["parallel"] && selected.size) { selected.clear(); render(); }
  });
});