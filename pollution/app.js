/* 汙染隨手報：民眾端 */
(() => {
  const { DB, Api, Net, TYPES, STATUS, newCaseId, fmtTime, sha256 } = window.PR;
  const $ = s => document.querySelector(s);
  const MAX_PHOTO = 5, MAX_VIDEO = 1, MAX_SEC = 15;

  /* ---------------- 狀態 ---------------- */
  const S = {
    media: [],        // {id, kind, blob, url, mime, at, lat, lng, acc, hash, w, h, dur, raw?}
    fix: null,        // 最新 GPS {lat, lng, acc, at}
    gpsErr: null,
    mode: "photo",
    rec: null,        // 錄影中狀態
    loc: null,        // 第 2 步確認的位置 {lat, lng}
    type: null,
    tipManual: null,
    lastDoneId: null,
  };

  /* ---------------- 換頁（支援手機返回鍵） ---------------- */
  let cur = "cam";
  function show(name) {
    document.querySelectorAll(".screen").forEach(el => el.classList.toggle("on", el.id === "s-" + name));
    const prev = cur; cur = name;
    if (name === "cam") startCam(); else if (prev === "cam") stopCam();
    if (name === "loc") enterLoc();
    if (name === "type") enterType();
    if (name === "mine") renderMine();
  }
  function go(name) { history.pushState({ s: name }, ""); show(name); }
  history.replaceState({ s: "cam" }, "");
  window.addEventListener("popstate", e => {
    let s = (e.state && e.state.s) || "cam";
    // 送出後按返回，不要回到已送出的表單
    if ((s === "loc" || s === "type") && !draftActive()) { history.replaceState({ s: "cam" }, ""); s = "cam"; }
    if (s === "done") s = "cam";
    if (S.rec) stopRecording();
    show(s);
  });
  document.querySelectorAll("[data-back]").forEach(b => b.onclick = () => history.back());
  let skipped = false;
  const draftActive = () => S.media.length > 0 || skipped;

  /* ---------------- 提示 ---------------- */
  let toastT;
  function toast(msg, ms = 2600) {
    let el = $(".toast");
    if (!el) { el = document.createElement("div"); el.className = "toast"; el.setAttribute("role", "status"); document.body.appendChild(el); }
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => el.remove(), ms);
  }
  function vibrate(p) { try { navigator.vibrate && navigator.vibrate(p); } catch (_) {} }

  /* ---------------- 安全提醒 ---------------- */
  function safetySheet(first) {
    const bg = document.createElement("div");
    bg.className = "sheet-bg";
    bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sf-h">
      <h2 id="sf-h">⚠ 先顧好自己的安全</h2>
      <ul>
        <li><span>🚫</span><span><b>不要進入廠區</b>、不要翻牆或闖入私人土地，在路邊拍就可以。</span></li>
        <li><span>↔</span><span><b>保持安全距離</b>。有濃煙、怪味時站在上風處，不舒服馬上離開。</span></li>
        <li><span>🤐</span><span>不要和廠方人員爭執，被阻擋就先離開。</span></li>
        <li><span>📞</span><span>火災或有人受傷，請直接撥 <b>119</b>。</span></li>
      </ul>
      <p style="margin:0;color:var(--muted);font-size:16px">接下來只要 3 步：<b>拍照 → 確認位置 → 選類型送出</b>。不用註冊，可匿名。</p>
      <button class="btn-primary" id="sf-ok">${first ? "我知道了，開始拍照" : "我知道了"}</button>
    </div>`;
    document.body.appendChild(bg);
    return new Promise(res => {
      bg.querySelector("#sf-ok").onclick = () => { bg.remove(); localStorage.setItem("pr-safety-ok", "1"); res(); };
      bg.querySelector("#sf-ok").focus();
    });
  }
  $("#btn-help").onclick = () => safetySheet(false);
  $("#safety-chip").onclick = () => safetySheet(false);

  /* ---------------- GPS ---------------- */
  function startGps() {
    if (!navigator.geolocation) { S.gpsErr = "unsupported"; renderGps(); return; }
    navigator.geolocation.watchPosition(p => {
      const first = !S.fix;
      S.fix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), at: Date.now() };
      S.gpsErr = null;
      renderGps();
      if (first) rewatermarkPending();
    }, err => {
      S.gpsErr = err.code === 1 ? "denied" : "fail";
      renderGps();
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  }
  function renderGps() {
    const c = $("#gps-chip");
    if (S.fix) { c.className = "gps-chip ok"; c.textContent = `已定位（誤差約 ${S.fix.acc} 公尺）`; }
    else if (S.gpsErr === "denied") { c.className = "gps-chip bad"; c.textContent = "沒有定位權限，第 2 步可在地圖上選位置"; }
    else if (S.gpsErr) { c.className = "gps-chip bad"; c.textContent = "暫時抓不到定位，第 2 步可手動選位置"; }
    else { c.className = "gps-chip wait"; c.textContent = "定位中…"; }
  }

  /* ---------------- 浮水印 ---------------- */
  function coordText(f) {
    if (!f) return "座標：定位中（第 2 步確認位置）";
    return `N ${f.lat.toFixed(5)}°  E ${f.lng.toFixed(5)}°  ±${f.acc}m`;
  }
  function drawWatermark(ctx, w, h, at, f, extra) {
    const fs = Math.max(14, Math.round(Math.min(w, h) / 24));
    const lines = [fmtTime(new Date(at).toISOString(), true), coordText(f), extra || "汙染隨手報．現場拍攝"];
    const pad = Math.round(fs * .6), lh = Math.round(fs * 1.35);
    const bandH = lines.length * lh + pad * 2;
    ctx.save();
    ctx.fillStyle = "rgba(0,0,0,.55)";
    ctx.fillRect(0, h - bandH, w, bandH);
    ctx.textBaseline = "top";
    ctx.shadowColor = "rgba(0,0,0,.8)"; ctx.shadowBlur = 3;
    lines.forEach((t, i) => {
      ctx.font = `${i === 0 ? 700 : 500} ${i === 2 ? Math.round(fs * .8) : fs}px "Noto Sans TC","PingFang TC",sans-serif`;
      ctx.fillStyle = i === 2 ? "#9ff0c9" : "#fff";
      ctx.fillText(t, pad, h - bandH + pad + i * lh);
    });
    ctx.restore();
  }
  const toBlob = (cv, type = "image/jpeg", q = .88) => new Promise(r => cv.toBlob(r, type, q));

  async function makePhoto(raw, at, fix) {
    const cv = document.createElement("canvas");
    cv.width = raw.width; cv.height = raw.height;
    const ctx = cv.getContext("2d");
    ctx.drawImage(raw, 0, 0);
    drawWatermark(ctx, cv.width, cv.height, at, fix);
    const blob = await toBlob(cv);
    return { blob, hash: await sha256(blob), w: cv.width, h: cv.height };
  }
  async function addPhotoFromCanvas(raw, at) {
    const fix = S.fix;
    const p = await makePhoto(raw, at, fix);
    const m = { id: crypto.randomUUID ? crypto.randomUUID() : String(Math.random()), kind: "photo", mime: "image/jpeg", at, ...p,
      lat: fix?.lat, lng: fix?.lng, acc: fix?.acc, raw: fix ? null : raw };
    m.url = URL.createObjectURL(m.blob);
    S.media.push(m);
    renderMedia();
  }
  // 拍照時還沒定位 → 定位後補上座標浮水印（只補 3 分鐘內拍的）
  async function rewatermarkPending() {
    for (const m of S.media) {
      if (m.kind !== "photo" || !m.raw || Date.now() - m.at > 180e3) continue;
      const p = await makePhoto(m.raw, m.at, S.fix);
      URL.revokeObjectURL(m.url);
      Object.assign(m, p, { lat: S.fix.lat, lng: S.fix.lng, acc: S.fix.acc, raw: null });
      m.url = URL.createObjectURL(m.blob);
    }
    renderMedia();
  }

  /* ---------------- 相機 ---------------- */
  const vf = $("#viewfinder");
  let stream = null, camStarting = false, camFailed = false;
  async function startCam() {
    if (stream || camStarting || camFailed) return;
    if (!localStorage.getItem("pr-safety-ok")) return; // 先看完安全提醒
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return camFallback("這個瀏覽器無法直接開相機。");
    camStarting = true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
      });
      if (cur !== "cam") { stopCam(); return; }
      vf.srcObject = stream;
      await vf.play().catch(() => {});
      $("#cam-fallback").classList.add("hide");
    } catch (e) {
      camFallback(e && e.name === "NotAllowedError" ? "沒有相機權限。可以到瀏覽器設定開啟，或用下面按鈕拍照。" : "無法直接開啟相機。");
    } finally { camStarting = false; }
  }
  function stopCam() {
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null; vf.srcObject = null;
  }
  function camFallback(msg) {
    camFailed = true;
    $("#fallback-msg").innerHTML = msg + "<br>請按下面按鈕拍照或選照片。";
    $("#cam-fallback").classList.remove("hide");
  }
  const counts = () => ({ photo: S.media.filter(m => m.kind === "photo").length, video: S.media.filter(m => m.kind === "video").length });

  function flash() { const f = $("#flash"); f.classList.add("go"); requestAnimationFrame(() => requestAnimationFrame(() => f.classList.remove("go"))); }

  async function takePhoto() {
    if (counts().photo >= MAX_PHOTO) return toast(`照片最多 ${MAX_PHOTO} 張，可點左下縮圖刪掉重拍`);
    if (!stream || !vf.videoWidth) { $("#file-in").accept = "image/*"; $("#file-in").click(); return; }
    const at = Date.now();
    flash(); vibrate(30);
    let w = vf.videoWidth, h = vf.videoHeight;
    const k = Math.min(1, 2560 / Math.max(w, h)); w = Math.round(w * k); h = Math.round(h * k);
    const raw = document.createElement("canvas"); raw.width = w; raw.height = h;
    raw.getContext("2d").drawImage(vf, 0, 0, w, h);
    await addPhotoFromCanvas(raw, at);
  }

  function pickMime() {
    if (!window.MediaRecorder) return null;
    const list = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
    return list.find(t => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || "";
  }
  function startRecording() {
    if (counts().video >= MAX_VIDEO) return toast("影片最多 1 段，可點左下縮圖刪掉重錄");
    const mime = pickMime();
    const cv = document.createElement("canvas");
    if (!stream || !vf.videoWidth || mime === null || !cv.captureStream) {
      $("#file-in").accept = "video/*"; $("#file-in").click(); return;
    }
    let w = vf.videoWidth, h = vf.videoHeight;
    const k = Math.min(1, 1280 / Math.max(w, h)); w = Math.round(w * k); h = Math.round(h * k);
    cv.width = w; cv.height = h;
    const ctx = cv.getContext("2d");
    const started = Date.now();
    const chunks = [];
    const rs = cv.captureStream(30);
    const mr = new MediaRecorder(rs, mime ? { mimeType: mime, videoBitsPerSecond: 2_500_000 } : undefined);
    mr.ondataavailable = e => e.data && e.data.size && chunks.push(e.data);
    const fixAtStart = S.fix;
    let raf;
    const draw = () => {
      ctx.drawImage(vf, 0, 0, w, h);
      drawWatermark(ctx, w, h, Date.now(), S.fix || fixAtStart, "汙染隨手報．現場錄影");
      const sec = (Date.now() - started) / 1000;
      $("#ring-c").style.strokeDashoffset = String(257.6 * (1 - Math.min(1, sec / MAX_SEC)));
      const s = Math.floor(sec);
      $("#rec-timer").textContent = `● 0:${String(s).padStart(2, "0")} / 0:${MAX_SEC}`;
      if (sec >= MAX_SEC) { stopRecording(); return; }
      raf = requestAnimationFrame(draw);
    };
    mr.onstop = async () => {
      cancelAnimationFrame(raf);
      rs.getTracks().forEach(t => t.stop());
      const type = mr.mimeType || mime || "video/webm";
      const blob = new Blob(chunks, { type });
      const dur = Math.min(MAX_SEC, Math.round((Date.now() - started) / 100) / 10);
      if (dur < 1) { toast("影片太短，請長按久一點或再錄一次"); return; }
      const f = S.fix || fixAtStart;
      const m = { id: String(Date.now()), kind: "video", mime: type, at: started, blob, hash: await sha256(blob), w, h, dur, lat: f?.lat, lng: f?.lng, acc: f?.acc };
      m.url = URL.createObjectURL(blob);
      S.media.push(m);
      renderMedia();
    };
    draw();
    mr.start(500);
    S.rec = { mr };
    vibrate(40);
    renderShutter();
  }
  function stopRecording() {
    if (!S.rec) return;
    const { mr } = S.rec; S.rec = null;
    if (mr.state !== "inactive") mr.stop();
    vibrate([30, 60, 30]);
    renderShutter();
  }

  $("#shutter").onclick = () => {
    if (S.mode === "photo") takePhoto();
    else if (S.rec) stopRecording(); else startRecording();
  };
  function setMode(m) {
    if (S.rec) return;
    S.mode = m;
    $("#mode-photo").setAttribute("aria-pressed", m === "photo");
    $("#mode-video").setAttribute("aria-pressed", m === "video");
    renderShutter();
  }
  $("#mode-photo").onclick = () => setMode("photo");
  $("#mode-video").onclick = () => setMode("video");

  /* --- 系統相機 / 選檔（相機無法直接開時） --- */
  $("#btn-file").onclick = () => { $("#file-in").accept = "image/*,video/*"; $("#file-in").click(); };
  $("#file-in").onchange = async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    for (const f of files) {
      if (f.type.startsWith("image/")) {
        if (counts().photo >= MAX_PHOTO) { toast(`照片最多 ${MAX_PHOTO} 張`); break; }
        const img = await loadImg(URL.createObjectURL(f));
        const k = Math.min(1, 2560 / Math.max(img.naturalWidth, img.naturalHeight));
        const raw = document.createElement("canvas");
        raw.width = Math.round(img.naturalWidth * k); raw.height = Math.round(img.naturalHeight * k);
        raw.getContext("2d").drawImage(img, 0, 0, raw.width, raw.height);
        URL.revokeObjectURL(img.src);
        await addPhotoFromCanvas(raw, Date.now());
      } else if (f.type.startsWith("video/")) {
        if (counts().video >= MAX_VIDEO) { toast("影片最多 1 段"); continue; }
        const dur = await videoDuration(f);
        if (dur > MAX_SEC + .5) { toast(`影片長 ${Math.round(dur)} 秒，請錄 ${MAX_SEC} 秒以內`); continue; }
        const fix = S.fix;
        const m = { id: String(Date.now()), kind: "video", mime: f.type, at: Date.now(), blob: f, hash: await sha256(f), dur, lat: fix?.lat, lng: fix?.lng, acc: fix?.acc };
        m.url = URL.createObjectURL(f);
        S.media.push(m);
      }
    }
    renderMedia();
  };
  const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const videoDuration = f => new Promise(res => {
    const v = document.createElement("video"); v.preload = "metadata";
    v.onloadedmetadata = () => { res(v.duration || 0); URL.revokeObjectURL(v.src); };
    v.onerror = () => res(0);
    v.src = URL.createObjectURL(f);
  });

  /* --- 示範照片（沒有相機的電腦上測試流程用） --- */
  $("#btn-demo").onclick = async () => {
    if (counts().photo >= MAX_PHOTO) return toast(`照片最多 ${MAX_PHOTO} 張`);
    const n = counts().photo;
    const cv = document.createElement("canvas"); cv.width = 1600; cv.height = 1200;
    const c = cv.getContext("2d");
    const sky = c.createLinearGradient(0, 0, 0, 700); sky.addColorStop(0, "#8a9aa6"); sky.addColorStop(1, "#c9c3b2");
    c.fillStyle = sky; c.fillRect(0, 0, 1600, 1200);
    c.fillStyle = "#5d6b45"; c.fillRect(0, 760, 1600, 440);
    c.fillStyle = "#7d8790"; c.fillRect(260 + n * 40, 470, 820, 300);
    c.fillStyle = "#a9b1b8"; for (let i = 0; i < 6; i++) c.fillRect(300 + n * 40 + i * 130, 520, 80, 60);
    c.fillStyle = "#6b5f57"; c.fillRect(980 + n * 40, 200, 70, 290);
    for (let i = 0; i < 14; i++) {
      c.fillStyle = `rgba(${60 + i * 6},${55 + i * 6},${50 + i * 5},${.85 - i * .05})`;
      c.beginPath(); c.arc(1015 + n * 40 + i * 38, 180 - i * 22, 50 + i * 9, 0, 7); c.fill();
    }
    c.fillStyle = "#3e3a33"; c.fillRect(1080 + n * 40, 720, 60, 30);
    c.fillStyle = "#8b3d1f"; c.beginPath(); c.moveTo(1140 + n * 40, 735); c.quadraticCurveTo(1300, 800, 1600, 820); c.lineTo(1600, 870); c.quadraticCurveTo(1300, 850, 1140 + n * 40, 750); c.fill();
    c.fillStyle = "#fff"; c.font = "bold 40px sans-serif"; c.fillText(`示範照片 ${n + 1}`, 40, 70);
    await addPhotoFromCanvas(cv, Date.now());
    vibrate(30);
  };

  /* --- 縮圖、計數、提示 --- */
  const TIPS = [
    ["先退後幾步，拍<b>整體廠房</b>和招牌／門牌", "讓人知道是哪一間"],
    ["拍<b>排放口</b>、管線出口或傾倒的地方", "汙染從哪裡出來"],
    ["拍<b>煙、粉塵</b>或<b>水的顏色</b>", "汙染的樣子"],
    ["有卡車傾倒？拍<b>車牌</b>", "可以追到人"],
    ["錄一段影片，拍到<b>正在排放</b>最有力", "最長 15 秒"],
  ];
  function renderTip() {
    const i = S.tipManual ?? Math.min(S.media.length, TIPS.length - 1);
    const [t, why] = TIPS[i % TIPS.length];
    $("#tip").innerHTML = `<span>💡 ${t}</span><span class="next-tip">${i % TIPS.length + 1}/${TIPS.length} ›</span>`;
    $("#tip").setAttribute("aria-label", `拍攝提示：${t.replace(/<[^>]+>/g, "")}，${why}。點一下看下一個提示`);
  }
  $("#tip").onclick = () => { const i = S.tipManual ?? Math.min(S.media.length, TIPS.length - 1); S.tipManual = (i + 1) % TIPS.length; renderTip(); };

  function renderShutter() {
    const sh = $("#shutter"), c = counts();
    sh.classList.toggle("video", S.mode === "video");
    sh.classList.toggle("rec", !!S.rec);
    $("#ring").classList.toggle("hide", !S.rec);
    $("#rec-timer").classList.toggle("hide", !S.rec);
    if (!S.rec) $("#ring-c").style.strokeDashoffset = "257.6";
    sh.setAttribute("aria-label", S.mode === "photo" ? "拍照" : (S.rec ? "停止錄影" : "開始錄影"));
    sh.disabled = !S.rec && (S.mode === "photo" ? c.photo >= MAX_PHOTO : c.video >= MAX_VIDEO);
    $(".mode").style.visibility = S.rec ? "hidden" : "visible";
    $("#btn-next1").disabled = !!S.rec || S.media.length === 0;
  }
  function renderMedia() {
    const c = counts(), th = $("#thumbs");
    th.innerHTML = "";
    if (S.media.length) {
      const last = S.media[S.media.length - 1];
      const b = document.createElement("button");
      b.setAttribute("aria-label", `查看已拍的 ${S.media.length} 個檔案`);
      b.innerHTML = last.kind === "photo" ? `<img src="${last.url}" alt="">` : `<video src="${last.url}" muted playsinline preload="metadata"></video>`;
      b.innerHTML += `<span class="count">${S.media.length}</span>`;
      b.onclick = () => openViewer(S.media.length - 1);
      th.appendChild(b);
    }
    $("#limits").textContent = `照片 ${c.photo}/${MAX_PHOTO}　影片 ${c.video}/${MAX_VIDEO}（最長 ${MAX_SEC} 秒）`;
    $("#btn-next1").textContent = S.media.length ? `下一步 ›` : "下一步 ›";
    $("#btn-skip").classList.toggle("hide", S.media.length > 0);
    renderShutter();
    renderTip();
  }

  /* --- 檢視 / 刪除 --- */
  function openViewer(idx) {
    const v = document.createElement("div");
    v.className = "viewer"; v.setAttribute("role", "dialog"); v.setAttribute("aria-label", "檢視照片與影片");
    const draw = () => {
      if (!S.media.length) { v.remove(); renderMedia(); return; }
      idx = Math.min(idx, S.media.length - 1);
      const m = S.media[idx];
      v.innerHTML = `<div class="media">${m.kind === "photo" ? `<img src="${m.url}" alt="第 ${idx + 1} 張照片">` : `<video src="${m.url}" controls playsinline autoplay></video>`}</div>
        <div class="strip">${S.media.map((x, i) => `<button data-i="${i}" class="${i === idx ? "on" : ""}" aria-label="第 ${i + 1} 個">${x.kind === "photo" ? `<img src="${x.url}" alt="">` : `<video src="${x.url}" muted preload="metadata"></video>`}</button>`).join("")}</div>
        <div class="bar"><button class="btn-ghost del" id="v-del">刪除這${m.kind === "photo" ? "張" : "段"}</button><span style="font-size:14px;opacity:.8">${fmtTime(new Date(m.at).toISOString(), true)}</span><button class="btn-ghost" id="v-close">關閉</button></div>`;
      v.querySelectorAll(".strip button").forEach(b => b.onclick = () => { idx = +b.dataset.i; draw(); });
      v.querySelector("#v-close").onclick = () => { v.remove(); renderMedia(); };
      v.querySelector("#v-del").onclick = () => { URL.revokeObjectURL(m.url); S.media.splice(idx, 1); draw(); };
    };
    document.body.appendChild(v);
    draw();
  }

  $("#btn-next1").onclick = () => { skipped = false; go("loc"); };
  $("#btn-skip").onclick = () => { skipped = true; go("loc"); };

  /* ---------------- 第 2 步：地圖 ---------------- */
  let map, accCircle, gpsRef = null;
  const TW_CENTER = [23.7, 120.95];
  function enterLoc() {
    const withFix = S.media.find(m => m.lat != null);
    gpsRef = withFix ? { lat: withFix.lat, lng: withFix.lng, acc: withFix.acc } : (S.fix ? { ...S.fix } : null);
    const t = S.media.length ? S.media[0].at : Date.now();
    $("#loc-time").textContent = fmtTime(new Date(t).toISOString());
    $("#loc-acc").textContent = gpsRef ? `約 ${gpsRef.acc} 公尺` : "抓不到定位";
    $("#map-hint").innerHTML = gpsRef
      ? "拖動地圖，讓 <b>紅色針</b> 對準汙染的地方（不是你站的位置也可以）"
      : "抓不到 GPS，請<b>拖動、放大地圖</b>，把紅色針移到汙染的地方";
    if (typeof L === "undefined") {
      $("#map").innerHTML = `<div class="map-hint">地圖載入失敗（可能沒有網路），會先使用 GPS 位置。</div>`;
      S.loc = gpsRef ? { lat: gpsRef.lat, lng: gpsRef.lng } : null;
      updateLocText(); return;
    }
    const start = S.loc || gpsRef;
    if (!map) {
      map = L.map("map", { zoomControl: false, attributionControl: true }).setView(start ? [start.lat, start.lng] : TW_CENTER, start ? 17 : 8);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
      map.on("move", () => { const c = map.getCenter(); S.loc = { lat: c.lat, lng: c.lng }; updateLocText(); });
    } else {
      map.invalidateSize();
      if (!S.loc && start) map.setView([start.lat, start.lng], 17);
    }
    if (accCircle) accCircle.remove();
    if (gpsRef) accCircle = L.circle([gpsRef.lat, gpsRef.lng], { radius: gpsRef.acc, color: "#1d6fe0", weight: 1, fillOpacity: .12 }).addTo(map);
    const c = map.getCenter(); S.loc = { lat: c.lat, lng: c.lng };
    $("#btn-recenter").classList.toggle("hide", !gpsRef && !S.fix);
    updateLocText();
  }
  function distM(a, b) {
    const R = 6371e3, r = x => x * Math.PI / 180;
    const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }
  function updateLocText() {
    const l = S.loc;
    $("#loc-coord").textContent = l ? `${l.lat.toFixed(5)}, ${l.lng.toFixed(5)}` : "—";
    const mv = $("#loc-moved");
    if (l && gpsRef) {
      const d = distM(l, gpsRef);
      mv.classList.toggle("hide", d < 30);
      mv.textContent = `已從 GPS 位置移動約 ${d < 1000 ? Math.round(d) + " 公尺" : (d / 1000).toFixed(1) + " 公里"}（照片浮水印仍保留原始 GPS）`;
    } else mv.classList.add("hide");
    $("#btn-next2").disabled = !l;
  }
  $("#btn-recenter").onclick = () => {
    const p = gpsRef || S.fix;
    if (p && map) map.setView([p.lat, p.lng], 17);
  };
  $("#btn-next2").onclick = () => go("type");

  /* ---------------- 第 3 步：類型 ---------------- */
  const ICONS = {
    building: `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"><path d="M8 54V30l18-12 18 12v24"/><path d="M8 54h48"/><rect x="20" y="36" width="12" height="18"/><path d="M44 54V22h12v32"/><path d="M50 10v12M50 10l-8 4"/></svg>`,
    slag: `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"><path d="M4 52c8-14 16-20 26-20s20 8 30 20z"/><circle cx="22" cy="44" r="2.5" fill="currentColor"/><circle cx="34" cy="40" r="2.5" fill="currentColor"/><circle cx="42" cy="46" r="2.5" fill="currentColor"/><path d="M44 8l10 22M50 26l8-3"/><path d="M4 58h56"/></svg>`,
    burning: `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"><path d="M32 6c2 10 14 14 14 28a14 14 0 0 1-28 0c0-7 4-10 6-14 2 5 4 6 6 6-2-8 0-14 2-20z"/><path d="M28 42a4 4 0 0 0 8 0c0-4-4-6-4-8-2 3-4 4-4 8z"/><path d="M10 58h44"/></svg>`,
    water: `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"><path d="M4 16h24v12H4"/><path d="M28 18h6v8h-6"/><path d="M38 32c-3 5-5 8-5 11a5 5 0 0 0 10 0c0-3-2-6-5-11z"/><path d="M4 54c6-4 10-4 14 0s10 4 14 0 10-4 14 0 10 4 14 0"/></svg>`,
    air: `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"><path d="M6 56V36l12 6v-6l12 6v-6l12 6V14h10v42z"/><path d="M4 56h56"/><path d="M46 8c4-4 10-4 12 0 4 0 4 6 0 6"/><path d="M38 6c2-3 6-3 8 0"/></svg>`,
    other: `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"><circle cx="32" cy="32" r="24"/><circle cx="20" cy="32" r="2.5" fill="currentColor"/><circle cx="32" cy="32" r="2.5" fill="currentColor"/><circle cx="44" cy="32" r="2.5" fill="currentColor"/></svg>`,
  };
  const DESC_CHIPS = ["有刺鼻臭味", "晚上或半夜才排", "已經好幾天", "附近有農田或水源", "有卡車進出傾倒", "附近有學校或住家"];
  function buildTypes() {
    const box = $("#types");
    box.innerHTML = Object.entries(TYPES).map(([k, t]) =>
      `<button class="type" role="radio" aria-checked="false" data-k="${k}">${ICONS[k]}<span>${t.label}</span></button>`).join("");
    box.querySelectorAll(".type").forEach(b => b.onclick = () => { S.type = b.dataset.k; renderType(); vibrate(15); });
    $("#desc-chips").innerHTML = DESC_CHIPS.map(c => `<button type="button">${c}</button>`).join("");
    $("#desc-chips").querySelectorAll("button").forEach(b => b.onclick = () => {
      const ta = $("#desc"); ta.value = (ta.value ? ta.value.replace(/[，、\s]*$/, "") + "，" : "") + b.textContent;
    });
  }
  function renderType() {
    document.querySelectorAll(".type").forEach(b => b.setAttribute("aria-checked", b.dataset.k === S.type));
    const btn = $("#btn-submit");
    btn.disabled = !S.type;
    btn.textContent = S.type ? "送出檢舉" : "請先選類型";
  }
  function enterType() {
    const c = counts();
    const parts = [];
    if (c.photo) parts.push(`照片 ${c.photo} 張`);
    if (c.video) parts.push(`影片 1 段`);
    if (!parts.length) parts.push("沒有照片");
    $("#sum-line").textContent = `${parts.join("、")}．位置已確認．匿名`;
    renderType();
  }

  let submitting = false;
  $("#btn-submit").onclick = async () => {
    if (!S.type || submitting) return;
    submitting = true;
    const btn = $("#btn-submit");
    btn.disabled = true; btn.textContent = "送出中…";
    const now = new Date();
    const report = {
      id: newCaseId(now),
      type: S.type,
      desc: $("#desc").value.trim(),
      lat: S.loc.lat, lng: S.loc.lng,
      gpsLat: gpsRef?.lat ?? null, gpsLng: gpsRef?.lng ?? null, acc: gpsRef?.acc ?? null,
      moved: !!(gpsRef && distM(S.loc, gpsRef) >= 30),
      createdAt: (S.media.length ? new Date(S.media[0].at) : now).toISOString(),
      media: S.media.map(m => ({ kind: m.kind, blob: m.blob, mime: m.mime, at: new Date(m.at).toISOString(), hash: m.hash, w: m.w, h: m.h, dur: m.dur, lat: m.lat, lng: m.lng })),
    };
    try {
      // 先存本機，確保不會遺失
      await DB.put("outbox", report);
      await DB.put("mine", { id: report.id, type: report.type, createdAt: report.createdAt, savedAt: now.toISOString(), uploaded: false, mediaCount: report.media.length });
    } catch (e) {
      toast("手機空間不足，無法儲存。請刪掉一些照片再試。", 4000);
      submitting = false; renderType(); return;
    }
    S.lastDoneId = report.id;
    const ok = await tryUpload(report);
    resetDraft();
    showDone(report.id, ok);
    submitting = false;
  };

  async function tryUpload(report) {
    if (!Net.online) return false;
    try {
      await Api.submit(report);
      await DB.del("outbox", report.id);
      const mine = await DB.get("mine", report.id);
      if (mine) { mine.uploaded = true; await DB.put("mine", mine); }
      return true;
    } catch (_) { return false; }
  }

  let flushing = false;
  async function flush() {
    if (flushing || !Net.online) return;
    flushing = true;
    try {
      const items = await DB.all("outbox");
      let n = 0;
      for (const r of items) { if (await tryUpload(r)) n++; else break; }
      if (n) {
        toast(`有網路了，已自動送出 ${n} 件檢舉 ✓`, 3500);
        if (cur === "done" && S.lastDoneId && !(await DB.get("outbox", S.lastDoneId))) showDone(S.lastDoneId, true, true);
        if (cur === "mine") renderMine();
      }
    } finally { flushing = false; }
  }

  function resetDraft() {
    S.media.forEach(m => URL.revokeObjectURL(m.url));
    S.media = []; S.type = null; S.loc = null; S.tipManual = null; skipped = false;
    $("#desc").value = ""; $("#more").open = false;
    renderMedia();
  }

  /* ---------------- 完成 ---------------- */
  const IC_OK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
  const IC_WAIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;
  function showDone(id, uploaded, silent) {
    $("#done-id").textContent = id;
    $("#done-icon").innerHTML = uploaded ? IC_OK : IC_WAIT;
    $("#done-icon").classList.toggle("wait", !uploaded);
    $("#done-title").textContent = uploaded ? "已送出，謝謝你！" : "已先存在手機";
    $("#done-msg").innerHTML = uploaded
      ? "環保單位會依序處理。<br>你可以隨時用編號查進度。"
      : "現在沒有網路。<b>有網路時會自動送出</b>，不用再操作。<br>請不要清除瀏覽器資料。";
    if (!silent) { history.replaceState({ s: "done" }, ""); show("done"); vibrate(uploaded ? 60 : [40, 80, 40]); }
  }
  $("#btn-copy").onclick = async () => {
    const id = $("#done-id").textContent;
    try { await navigator.clipboard.writeText(id); toast("已複製編號"); }
    catch (_) { toast("請長按編號複製"); }
  };
  $("#btn-again").onclick = () => { history.replaceState({ s: "cam" }, ""); show("cam"); };
  $("#btn-track").onclick = () => go("mine");
  $("#btn-mine").onclick = () => go("mine");

  /* ---------------- 我的檢舉 / 查進度 ---------------- */
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function timelineHtml(st) {
    const order = ["pending", "forwarded", "closed"];
    const reached = order.indexOf(st.status);
    return `<ol class="timeline">${order.map((k, i) => {
      const h = (st.history || []).filter(x => x.status === k).pop();
      return `<li class="${i <= reached ? "reached" : "todo"}"><b>${STATUS[k].label}</b>${h ? ` <span class="t">${fmtTime(h.at)}</span>` : ""}<br><span>${h && h.note && h.note !== "系統收件" ? esc(h.note) : STATUS[k].desc}</span></li>`;
    }).join("")}</ol>`;
  }
  function caseHtml(id, typeKey, when, statusObj, queued) {
    const badge = queued ? `<span class="badge queued">等網路送出</span>`
      : statusObj ? `<span class="badge ${statusObj.status}">${STATUS[statusObj.status].label}</span>`
      : `<span class="badge queued">離線，無法更新</span>`;
    return `<div class="case"><div class="case-head"><b>${esc(id)}</b>${badge}</div>
      <div class="meta">${TYPES[typeKey]?.label || ""}．${fmtTime(when)}${statusObj?.district ? "．" + statusObj.district : ""}</div>
      ${queued ? `<div class="meta" style="margin-top:6px">已存在手機，有網路時會自動送出。</div>` : statusObj ? timelineHtml(statusObj) : ""}</div>`;
  }
  async function renderMine() {
    $("#sim-offline").checked = Net.simOffline;
    const list = (await DB.all("mine")).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    const queued = new Set((await DB.all("outbox")).map(r => r.id));
    const box = $("#mine-list");
    if (!list.length) { box.innerHTML = `<div class="empty">這支手機還沒有送出過檢舉。<br>送出後，編號會自動出現在這裡。</div>`; return; }
    box.innerHTML = `<div class="section-title">這支手機送出的檢舉（${list.length}）</div>` + list.map(r => caseHtml(r.id, r.type, r.createdAt, null, queued.has(r.id))).join("");
    if (!Net.online) return;
    const html = [];
    for (const r of list) {
      let st = null;
      if (!queued.has(r.id)) { try { st = await Api.status(r.id); } catch (_) {} }
      html.push(caseHtml(r.id, r.type, r.createdAt, st, queued.has(r.id)));
    }
    if (cur === "mine") box.innerHTML = `<div class="section-title">這支手機送出的檢舉（${list.length}）</div>` + html.join("");
  }
  $("#lookup").onsubmit = async e => {
    e.preventDefault();
    const id = $("#lookup-in").value.trim().toUpperCase();
    const out = $("#lookup-out");
    if (!id) return;
    if (!Net.online) { out.innerHTML = `<div class="empty">沒有網路，暫時無法查詢。</div>`; return; }
    out.innerHTML = `<div class="empty">查詢中…</div>`;
    try {
      const st = await Api.status(id);
      out.innerHTML = st ? caseHtml(st.id, st.type, st.createdAt, st, false) : `<div class="empty">查不到「${esc(id)}」。<br>請確認編號，例如 261127-K7QM。</div>`;
    } catch (_) { out.innerHTML = `<div class="empty">查詢失敗，請稍後再試。</div>`; }
  };
  $("#sim-offline").onchange = e => { Net.simOffline = e.target.checked; renderNet(); if (!e.target.checked) flush(); renderMine(); };

  /* ---------------- 網路狀態 ---------------- */
  function renderNet() { $("#net-bar").classList.toggle("hide", Net.online); }
  window.addEventListener("online", () => { renderNet(); flush(); });
  window.addEventListener("offline", renderNet);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) flush(); });
  setInterval(flush, 20000);

  /* ---------------- 啟動 ---------------- */
  buildTypes();
  renderMedia();
  renderGps();
  renderNet();
  startGps();
  (async () => {
    if (!localStorage.getItem("pr-safety-ok")) await safetySheet(true);
    startCam();
    flush();
  })();
  if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
})();
