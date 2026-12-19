
// js/ranking.js（D 負責）
// 路口排名與風險分數

registerView(function initRanking() {

  const rootEl = d3.select("#ranking");

  // 版面：左欄放排序與權重控制項，右欄放排名表（表格可獲得整個面板的高度）。
  // 面板太窄時 flex-wrap 會自動改成上下排列。
  const split = rootEl.append("div")
    .style("display", "flex").style("flex-wrap", "wrap").style("gap", "12px").style("height", "100%");
  const root = split.append("div")
    .style("flex", "0 0 270px").style("min-width", "0").style("overflow", "auto")
    .style("background", "#f3f4f6").style("border-radius", "6px").style("padding", "8px");   // 左欄整體用淺灰底，和右邊白底的表格區分
  root.append("div").text("風險分數設定")
    .style("font-size", "12px").style("font-weight", "600").style("color", "#6b7280").style("padding", "0 6px 2px");
  const tablePane = split.append("div")
    .style("flex", "1 1 480px").style("min-width", "0").style("overflow", "hidden")
    .style("display", "flex").style("flex-direction", "column");
  const hintEl = tablePane.append("div")                           // 操作提示放在表格正上方，不會被捲走
    .style("padding", "2px 8px 6px").style("font-size", "12px").style("color", "#2563eb");
  const HINT = "操作提示：點擊排名列可篩選其他圖表，再次點擊可取消。";
  hintEl.text(HINT);
  const tableScroll = tablePane.append("div")
    .style("flex", "1 1 auto").style("min-height", "0").style("overflow", "auto");

  // ============================
  // 1. 排序與風險權重設定
  // ============================

  let sortKey = "risk";
  let selectedCluster = null;

  const weights = {
    count: 1,
    injuries: 3,
    deaths: 10
  };

  const metrics = {
    count: "事故件數",
    deaths: "死亡人數",
    injuries: "受傷人數",
    risk: "風險分數"
  };

  function riskScore(d) {
    return (
      weights.count * d.count +
      weights.injuries * d.injuries +
      weights.deaths * d.deaths
    );
  }

  // ============================
  // 2. 建立排序工具列
  // ============================

  const toolbar = root.append("div")
    .style("display", "flex")
    .style("align-items", "center")
    .style("flex-wrap", "wrap")
    .style("gap", "6px")
    .style("padding", "2px 6px");

  toolbar.append("label")
    .attr("for", "ranking-sort")
    .text("排序依據：");

  const select = toolbar.append("select")
    .attr("id", "ranking-sort")
    .style("padding", "4px 8px");

  select.selectAll("option")
    .data(Object.entries(metrics))
    .join("option")
    .attr("value", d => d[0])
    .text(d => d[1]);

  select.property("value", sortKey);

  // 取消熱點選取按鈕
  const clearButton = toolbar.append("button")
    .attr("type", "button")
    .text("取消熱點選取")
    .property("disabled", true)
    .on("click", function() {

      selectedCluster = null;
      clearFilter("ranking", "ranking");

    });

  // 顯示目前選取的熱點
  const selectionInfo = toolbar.append("span")
    .style("color", "#2563eb")
    .style("font-size", "12px");

  // ============================
  // 3. 建立權重調整滑桿
  // ============================

  const weightPanel = root.append("div")
    .style("display", "flex")
    .style("flex-direction", "column")
    .style("align-items", "flex-start")
    .style("gap", "4px")
    .style("padding", "4px 8px");

  const weightConfigs = [
    {
      key: "count",
      label: "事故權重",
      max: 10
    },
    {
      key: "injuries",
      label: "受傷權重",
      max: 20
    },
    {
      key: "deaths",
      label: "死亡權重",
      max: 100
    }
  ];

  const controls = {};

  weightConfigs.forEach(config => {

    const group = weightPanel.append("div")
      .style("display", "flex")
      .style("align-items", "center")
      .style("gap", "5px");

    group.append("label")
      .attr("for", "weight-" + config.key)
      .text(config.label + "：");

    const slider = group.append("input")
      .attr("id", "weight-" + config.key)
      .attr("type", "range")
      .attr("min", 0)
      .attr("max", config.max)
      .attr("step", 1)
      .property("value", weights[config.key])
      .style("width", "90px");

    const value = group.append("span")
      .text(weights[config.key])
      .style("min-width", "25px")
      .style("font-weight", "bold");

    controls[config.key] = {
      slider,
      value
    };

    slider.on("input", function() {

      weights[config.key] = Number(this.value);

      value.text(weights[config.key]);

      updateFormula();
      render();

    });

  });

  // 重設權重
  weightPanel.append("button")
    .attr("type", "button")
    .text("重設權重")
    .style("cursor", "pointer")
    .on("click", function() {

      weights.count = 1;
      weights.injuries = 3;
      weights.deaths = 10;

      Object.keys(controls).forEach(key => {

        controls[key].slider
          .property("value", weights[key]);

        controls[key].value
          .text(weights[key]);

      });

      updateFormula();
      render();

    });

  // ============================
  // 4. 顯示風險分數公式
  // ============================

  const formula = root.append("div")
    .style("padding", "8px")
    .style("font-size", "12px")
    .style("color", "#555");

  function updateFormula() {

    formula.text(
      "風險分數 = " +
      weights.count + " × 事故件數 + " +
      weights.injuries + " × 受傷人數 + " +
      weights.deaths + " × 死亡人數"
    );

  }

  updateFormula();

  root.append("div")
    .style("padding", "0 8px 6px")
    .style("font-size", "11px")
    .style("color", "#666")
    .text(
      "此分數為自訂加權事故指標，" +
      "並非官方風險標準或事故發生機率。"
    );

  // ============================
  // 5. 熱點選取與反向篩選
  // ============================

  function toggleCluster(d) {

    // 再次點擊同一熱點：取消篩選
    if (selectedCluster === d.clusterId) {

      selectedCluster = null;

      clearFilter("ranking", "ranking");

    } else {

      // 選取新的熱點
      selectedCluster = d.clusterId;

      const id = d.clusterId;

      setFilter(
        "ranking",
        "ranking",
        accident => accident.clusterId === id,
        "熱點：" + d.location,
        { clusterIds: [id] }   // 讓地圖知道選了哪個熱點
      );

    }

  }

  // ============================
  // 6. 建立排名表
  // ============================

  const tableArea = tableScroll.append("div");

  function render() {

    // 同步全域篩選狀態
    if (!state.filters.ranking) {
      selectedCluster = null;
    } else {
      const ids = state.filters.ranking.meta?.clusterIds;     // 地圖上點熱點圈也會設定這個篩選：同步高亮
      selectedCluster = ids && ids.length === 1 ? ids[0] : null;
    }

    clearButton.property(
      "disabled",
      selectedCluster === null
    );

    const selected = state.clusters.find(
      d => d.clusterId === selectedCluster
    );

    selectionInfo.text(
      selected
        ? "已選取：" + selected.location
        : state.filters.map
          ? "排名範圍：" + (state.filters.map.meta?.districts?.join("、") ?? state.filters.map.label)
          : ""
    );

    // 清除舊表格
    tableArea.selectAll("*").remove();

    // 取得其他視圖的篩選資料
    // 排除排名表自己的篩選
    const filtered = getData("ranking");

    // 重新統計各熱點
    const counts = clusterCounts(filtered);

    const ranked = state.clusters
      .map(d => {

        const stats = counts.get(d.clusterId) || {
          count: 0,
          deaths: 0,
          injuries: 0,
          a1: 0
        };

        const item = {
          ...d,
          ...stats
        };

        return {
          ...item,
          risk: riskScore(item)
        };

      })
      .filter(d => d.count > 0)
      .sort((a, b) =>
        b[sortKey] - a[sortKey] ||
        b.count - a.count ||
        a.clusterId - b.clusterId
      )
      ;

    // 把完整排名公布給其他視圖（地圖用它標示名次，讓地圖上的數字和表格列號一致）
    state.ranking = { sortKey, ids: ranked.map(d => d.clusterId) };
    dispatch.call("rankingChanged", null);

    const data = ranked;                                   // 範圍內全部熱點都排名（表格可捲動）；地圖上只在前 10 名的圈標數字
    hintEl.text(HINT + (ranked.length ? "　共 " + ranked.length + " 個熱點，可往下捲動。" : ""));

    // 沒有符合條件的熱點
    if (data.length === 0) {

      tableArea.append("div")
        .style("padding", "12px")
        .text("目前沒有符合篩選條件的事故熱點");

      return;

    }

    // 長條圖比例尺
    const xScale = d3.scaleLinear()
      .domain([
        0,
        d3.max(data, d => d[sortKey]) || 1
      ])
      .range([0, 100]);

    const table = tableArea.append("table")
      .style("width", "100%")
      .style("border-collapse", "collapse")
      .style("font-size", "12px");

    const headers = [
      "排名",
      "行政區",
      "事故地點",
      "事故件數",
      "死亡人數",
      "受傷人數",
      "風險分數"
    ];

    // 建立表頭
    table.append("thead")
      .append("tr")
      .selectAll("th")
      .data(headers)
      .join("th")
      .text(d =>
        d === metrics[sortKey] ? d + " ↓" : d
      )
      .style("padding", "8px")
      .style("background", "#f3f4f6")
      .style("position", "sticky").style("top", "0")          // 捲動表格時表頭固定
      .style("text-align", "left")
      .style("white-space", "nowrap");

    // 建立可點擊的資料列
    const rows = table.append("tbody")
      .selectAll("tr")
      .data(data)
      .join("tr")
      .style("border-bottom", "1px solid #ddd")
      .style("cursor", "pointer")
      .style("background", d =>
        d.clusterId === selectedCluster
          ? "#dbeafe"
          : "#ffffff"
      )
      .attr("tabindex", 0)
      .attr("aria-label", d =>
        "篩選熱點：" + d.location
      )
      .on("click", function(event, d) {

        toggleCluster(d);

      })
      .on("keydown", function(event, d) {

        if (event.key === "Enter" ||
            event.key === " ") {

          event.preventDefault();
          toggleCluster(d);

        }

      })
      .on("mouseenter", function(event, d) {

        if (d.clusterId !== selectedCluster) {
          d3.select(this)
            .style("background", "#f3f4f6");
        }

      })
      .on("mouseleave", function(event, d) {

        d3.select(this)
          .style("background",
            d.clusterId === selectedCluster
              ? "#dbeafe"
              : "#ffffff"
          );

      });

    // 排名
    rows.append("td")
      .text((d, i) => i + 1)
      .style("padding", "8px");

    // 行政區
    rows.append("td")
      .text(d => d.district)
      .style("padding", "8px");

    // 事故地點
    rows.append("td")
      .text(d => d.location)
      .style("padding", "8px")
      .style("color", d =>
        d.clusterId === selectedCluster
          ? "#1d4ed8"
          : "#222"
      );

    // 數值欄位與水平長條
    [
      "count",
      "deaths",
      "injuries",
      "risk"
    ].forEach(key => {

      const cell = rows.append("td")
        .style("padding", "8px");

      if (key === sortKey) {

        cell.style("min-width", "150px");

        const container = cell.append("div")
          .style("display", "flex")
          .style("align-items", "center")
          .style("gap", "8px");

        const track = container.append("div")
          .style("flex", "1")
          .style("height", "14px")
          .style("background", "#f0f0f0")
          .style("border-radius", "3px");

        track.append("div")
          .style("width",
            d => xScale(d[key]) + "%"
          )
          .style("height", "100%")
          .style("background",
            key === "risk"
              ? "#c0392b"
              : "#e67e22"
          )
          .style("border-radius", "3px");

        container.append("span")
          .text(d => d[key])
          .style("min-width", "35px")
          .style("text-align", "right");

      } else {

        cell.text(d => d[key]);

      }

      if (key === "risk") {

        cell.style("font-weight", "bold")
          .style("color", "#c0392b");

      }

    });

  }

  // ============================
  // 7. 排序互動事件
  // ============================

  select.on("change", function() {

    sortKey = this.value;
    render();

  });

  // ============================
  // 8. 多視圖篩選連動
  // ============================

  dispatch.on("filterChanged.ranking", render);

  // 第一次繪製
  render();

});
