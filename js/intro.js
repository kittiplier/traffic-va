// js/intro.js（B 負責）：開場動畫
// 載入時畫面中央顯示 CRASH 標題；資料載入完成後，標題縮小並移到左上角的標題位置，才露出主畫面。
// 網址加上 ?nointro 可以跳過；系統設定「減少動態效果」時也會自動跳過。
(function () {
  const params = new URLSearchParams(location.search);
  if (params.has("nointro") || (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches)) return;

  const MIN_SHOW = 3300;      // 開場動畫（含撞擊與撞後停留約 1.3 秒）至少播放的毫秒數
  const MAX_WAIT = 8000;      // 資料超過這個時間還沒載好也先放行，避免卡住
  const MOVE_MS = 900;        // 標題移到左上角的動畫時間
  const K = 3;                // 開場標題相對於頁首標題的放大倍數

  const css = document.createElement("style");
  css.textContent = `
    header h1 { visibility: hidden; }
    body.intro-done header h1 { visibility: visible; }
    #intro { position: fixed; inset: 0; z-index: 9999; cursor: pointer; }
    #intro .bg { position: absolute; inset: 0; background: #f3f4f6; transition: opacity ${MOVE_MS}ms ease; }
    #intro h1 { position: absolute; left: 50%; top: 50%; margin: 0; white-space: nowrap; font-size: ${20 * K}px;
      transform: translate(-50%, -50%); transform-origin: 0 0; font-weight: 700; color: #111827; letter-spacing: .5px;
      }
    #intro h1 b { display: inline-block; }
    #intro h1 small { display: inline-block; font-size: ${12 * K}px; font-weight: normal; color: #666; margin-left: ${8 * K}px; }
    #intro .bar { position: absolute; left: 50%; top: calc(50% + ${20 * K}px); width: 160px; height: 3px; margin-left: -80px;
      background: #d1d5db; border-radius: 2px; overflow: hidden; transition: opacity 300ms; }
    #intro .bar i { display: block; height: 100%; width: 40%; background: #1d4ed8; border-radius: 2px; animation: intro-bar 1.1s ease-in-out infinite; }
    #intro .flash { position: absolute; inset: 0; background: #fff; opacity: 0; pointer-events: none; }
    @keyframes intro-bar { 0% { margin-left: -40%; } 100% { margin-left: 100%; } }`;
  document.head.appendChild(css);

  const box = document.createElement("div");
  box.id = "intro";
  box.innerHTML = `<div class="bg"></div><h1><b>CRASH</b> <small>Collision Risk Analysis of Streets and Hotspots</small></h1><div class="bar"><i></i></div><div class="flash"></div>`;
  document.body.appendChild(box);

  // ---- 開場演出：CRASH 先在中央出現 → 副標從右邊衝進來「撞」上它 → CRASH 被撞開、震動 ----
  const h1 = box.querySelector("h1"), crash = h1.querySelector("b"), sub = h1.querySelector("small"), flash = box.querySelector(".flash");
  const anims = [];
  const play = (el, kf, opt) => { const a = el.animate(kf, opt); anims.push(a); return a; };
  const subW = sub.getBoundingClientRect().width, gap = 8 * K;
  const d = (subW + gap) / 2;                                       // 讓 CRASH 單獨出現時剛好在畫面正中央
  const fromRight = innerWidth - sub.getBoundingClientRect().left + 60;
  crash.style.transform = `translateX(${d}px)`; sub.style.opacity = 0;
  play(crash, [{ opacity: 0, transform: `translateX(${d}px) scale(.55)` }, { opacity: 1, transform: `translateX(${d}px) scale(1.08)`, offset: .7 },
               { opacity: 1, transform: `translateX(${d}px) scale(1)` }], { duration: 650, easing: "ease-out", fill: "forwards" });
  const HIT = 1500, FLY = 380;                                      // 副標在 HIT 毫秒時撞上 CRASH，飛行 FLY 毫秒
  play(sub, [{ opacity: 1, transform: `translateX(${fromRight}px)` }, { opacity: 1, transform: `translateX(${d}px)` }],       // 衝向 CRASH，撞上為止
       { delay: HIT - FLY, duration: FLY, easing: "cubic-bezier(.55,0,1,.7)", fill: "both" });
  play(sub, [{ transform: `translateX(${d}px) scaleX(1)` }, { transform: `translateX(${d * .35}px) scaleX(.9)`, offset: .25 },
             { transform: "translateX(-6px) scaleX(1.03)", offset: .6 }, { transform: "translateX(0) scaleX(1)" }],
       { delay: HIT, duration: 520, easing: "ease-out", fill: "forwards" });                      // 撞到後被壓扁、推著 CRASH 往左、回彈
  play(crash, [{ transform: `translateX(${d}px)` }, { transform: "translateX(-26px)", offset: .35 }, { transform: "translateX(8px)", offset: .65 }, { transform: "translateX(0)" }],
       { delay: HIT, duration: 520, easing: "ease-out", fill: "forwards" });                    // CRASH 被撞往左，回彈
  play(h1, [{ translate: "0 0" }, { translate: "-12px 6px", offset: .12 }, { translate: "10px -8px", offset: .26 }, { translate: "-7px 5px", offset: .42 },
            { translate: "4px -3px", offset: .62 }, { translate: "-2px 1px", offset: .82 }, { translate: "0 0" }], { delay: HIT, duration: 460 });   // 整體震動
  play(flash, [{ opacity: 0 }, { opacity: .85, offset: .2 }, { opacity: 0 }], { delay: HIT, duration: 220 });   // 撞擊瞬間閃一下

  // 撞擊回饋：從接觸點擴散的震波圈、放射狀火花，CRASH 撞到瞬間也微微脹大
  const cr = crash.getBoundingClientRect(), hr = h1.getBoundingClientRect();
  const cx = cr.right, cy = cr.top + cr.height / 2;                      // 接觸點：CRASH 右緣的中線
  const fx = (css) => { const e = document.createElement("div"); e.style.cssText = `position:absolute;pointer-events:none;opacity:0;${css}`; box.appendChild(e); return e; };
  [0, 110].forEach((dl, i) => {
    const ring = fx(`left:${cx - 40}px;top:${cy - 40}px;width:80px;height:80px;border-radius:50%;border:${i ? 2 : 4}px solid ${i ? "#9ca3af" : "#1d4ed8"};`);
    play(ring, [{ opacity: .9, transform: "scale(.2)" }, { opacity: 0, transform: `scale(${i ? 5.5 : 4})` }], { delay: HIT + dl, duration: 650, easing: "cubic-bezier(.1,.7,.3,1)", fill: "forwards" });
  });
  for (let i = 0; i < 12; i++) {                                         // 火花：12 條短線往四周噴出
    const ang = (i / 12) * Math.PI * 2 + .2, r0 = 26, r1 = 70 + (i % 3) * 22;
    const sp = fx(`left:${cx - 1.5}px;top:${cy - 9}px;width:3px;height:18px;border-radius:2px;background:${i % 2 ? "#1d4ed8" : "#374151"};`);
    const rot = ang * 180 / Math.PI + 90;
    play(sp, [{ opacity: 1, transform: `translate(${Math.cos(ang) * r0}px,${Math.sin(ang) * r0}px) rotate(${rot}deg) scaleY(1)` },
              { opacity: 0, transform: `translate(${Math.cos(ang) * r1}px,${Math.sin(ang) * r1}px) rotate(${rot}deg) scaleY(.2)` }],
         { delay: HIT, duration: 480, easing: "ease-out", fill: "forwards" });
  }
  play(crash, [{ scale: 1 }, { scale: 1.12, offset: .2 }, { scale: 1 }], { delay: HIT, duration: 360, easing: "ease-out" });

  const t0 = performance.now();
  let leaving = false;

  function ready() {
    return typeof state !== "undefined" && state.all && state.all.length > 0 && !document.querySelector(".placeholder");
  }
  function finish() {
    document.body.classList.add("intro-done");
    box.remove(); css.textContent = css.textContent.replace("header h1 { visibility: hidden; }", "");
  }
  function leave() {
    if (leaving) return; leaving = true;
    // 先把撞擊後的最終狀態固定成一般樣式（副標要保持可見），再取消演出動畫，吸頂時主標和副標才會一起移動
    sub.style.opacity = 1; sub.style.transform = "none"; crash.style.transform = "none";
    anims.forEach(a => a.cancel());
    const title = box.querySelector("h1"), target = document.querySelector("header h1");
    box.querySelector(".bar").style.opacity = 0;
    if (!target) return finish();
    // 先把標題改成用左上角定位，才能用 translate／scale 平滑移動到頁首標題的位置
    const s = title.getBoundingClientRect();
    title.style.animation = "none"; title.style.left = s.left + "px"; title.style.top = s.top + "px"; title.style.transform = "none";
    const tg = (document.body.classList.add("intro-measure"), target.getBoundingClientRect());
    const scale = tg.width / s.width;
    title.getBoundingClientRect();                                           // 強制套用目前位置，動畫才有起點
    title.style.transition = `transform ${MOVE_MS}ms cubic-bezier(.65,0,.25,1)`;
    title.style.transform = `translate(${tg.left - s.left}px, ${tg.top - s.top}px) scale(${scale})`;
    box.querySelector(".bg").style.opacity = 0;
    box.style.pointerEvents = "none";
    setTimeout(finish, MOVE_MS + 60);
  }
  function tick() {
    const elapsed = performance.now() - t0;
    if ((ready() && elapsed >= MIN_SHOW) || elapsed >= MAX_WAIT) leave(); else setTimeout(tick, 60);
  }
  box.addEventListener("click", () => { if (ready()) leave(); });          // 點一下可以提早進入
  tick();
})();
