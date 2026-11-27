/* 共用資料層：IndexedDB + 假後端（mock API）
 * 原型階段「伺服器」也存在同一支手機/瀏覽器的 IndexedDB（store: server），
 * 所以民眾端送出的案件，打開 admin.html 就看得到。之後換成真的 API 只要改 Api 物件。
 */
(function () {
  const DB_NAME = "pollution-report";
  const DB_VER = 1;
  let dbp;

  function db() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const d = req.result;
        // outbox：民眾手機上「還沒上傳」的案件（含照片影片 Blob）
        if (!d.objectStoreNames.contains("outbox")) d.createObjectStore("outbox", { keyPath: "id" });
        // mine：民眾自己送過的案件編號（只存編號與摘要，不存個資）
        if (!d.objectStoreNames.contains("mine")) d.createObjectStore("mine", { keyPath: "id" });
        // server：假後端的案件資料庫
        if (!d.objectStoreNames.contains("server")) d.createObjectStore("server", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }

  function tx(store, mode, fn) {
    return db().then(d => new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      Promise.resolve(fn(s)).then(v => { out = v; });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    }));
  }
  const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  const DB = {
    put: (store, v) => tx(store, "readwrite", s => { s.put(v); }),
    get: (store, k) => tx(store, "readonly", s => reqP(s.get(k))),
    all: (store) => tx(store, "readonly", s => reqP(s.getAll())),
    del: (store, k) => tx(store, "readwrite", s => { s.delete(k); }),
    count: (store) => tx(store, "readonly", s => reqP(s.count())),
  };

  /* ---------- 常數 ---------- */
  const TYPES = {
    building: { label: "違建", short: "違建" },
    slag:     { label: "爐渣掩埋", short: "爐渣" },
    burning:  { label: "露天燃燒廢棄物", short: "露天燃燒" },
    water:    { label: "排放廢水", short: "廢水" },
    air:      { label: "空氣污染", short: "空汙" },
    other:    { label: "其他", short: "其他" },
  };
  const STATUS = {
    pending:   { label: "待處理", desc: "環保單位已收到，等待指派人員。" },
    forwarded: { label: "已轉送", desc: "已轉給轄區環保局（或主管機關）稽查。" },
    closed:    { label: "結案", desc: "主管機關已處理完畢。" },
  };

  /* ---------- 案件編號：日期 + 4 碼（去掉 0/O/1/I 等易混字） ---------- */
  const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  function newCaseId(d = new Date()) {
    const p = n => String(n).padStart(2, "0");
    const rnd = new Uint8Array(4);
    crypto.getRandomValues(rnd);
    const code = Array.from(rnd, b => ALPHA[b % ALPHA.length]).join("");
    return `${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${code}`;
  }

  /* ---------- 模擬網路 ---------- */
  const SIM_KEY = "pr-sim-offline";
  const Net = {
    get simOffline() { return localStorage.getItem(SIM_KEY) === "1"; },
    set simOffline(v) { localStorage.setItem(SIM_KEY, v ? "1" : "0"); window.dispatchEvent(new Event(v ? "offline" : "online")); },
    get online() { return navigator.onLine && !this.simOffline; },
  };

  const wait = ms => new Promise(r => setTimeout(r, ms));

  /* ---------- 假後端 API ---------- */
  const Api = {
    // 上傳一件案件。真實版：POST /api/reports (multipart)，伺服器回傳正式編號或確認同一編號。
    async submit(report) {
      if (!Net.online) throw new Error("offline");
      await wait(600 + Math.random() * 600);
      if (!Net.online) throw new Error("offline");
      await seedIfEmpty();
      const now = new Date().toISOString();
      const rec = {
        id: report.id,
        type: report.type,
        desc: report.desc || "",
        lat: report.lat, lng: report.lng, acc: report.acc ?? null,
        gpsLat: report.gpsLat ?? null, gpsLng: report.gpsLng ?? null, moved: !!report.moved,
        createdAt: report.createdAt,
        receivedAt: now,
        status: "pending",
        history: [{ status: "pending", at: now, note: "系統收件" }],
        media: report.media.map(m => ({ kind: m.kind, blob: m.blob, mime: m.mime, at: m.at, hash: m.hash, w: m.w, h: m.h, dur: m.dur })),
        district: guessArea(report.lat, report.lng),
      };
      await DB.put("server", rec);
      return { id: rec.id, status: rec.status, receivedAt: now };
    },
    // 查進度。真實版：GET /api/reports/:id/status（只回狀態，不回照片）
    async status(id) {
      if (!Net.online) throw new Error("offline");
      await wait(300);
      await seedIfEmpty();
      const r = await DB.get("server", id.trim().toUpperCase());
      if (!r) return null;
      return { id: r.id, type: r.type, status: r.status, history: r.history, district: r.district, createdAt: r.createdAt };
    },
    // 後台
    async list() { await seedIfEmpty(); return DB.all("server"); },
    async setStatus(id, status, note) {
      const r = await DB.get("server", id);
      if (!r) return;
      const at = new Date().toISOString();
      r.status = status;
      r.history = (r.history || []).concat({ status, at, note: note || "" });
      await DB.put("server", r);
      return r;
    },
  };

  /* ---------- 粗略行政區（假資料用；真實版應用內政部 TGOS / 行政區界 API 反查） ---------- */
  const AREAS = [
    ["桃園市", 24.99, 121.30], ["新竹縣", 24.83, 121.01], ["臺中市", 24.15, 120.67],
    ["彰化縣", 24.07, 120.50], ["雲林縣", 23.71, 120.39], ["嘉義縣", 23.46, 120.30],
    ["臺南市", 23.00, 120.22], ["高雄市", 22.63, 120.33], ["屏東縣", 22.55, 120.55],
    ["新北市", 25.01, 121.46], ["臺北市", 25.04, 121.55], ["苗栗縣", 24.56, 120.82],
    ["宜蘭縣", 24.70, 121.74], ["花蓮縣", 23.98, 121.60], ["臺東縣", 22.76, 121.14],
  ];
  function guessArea(lat, lng) {
    let best = AREAS[0], bd = 1e9;
    for (const a of AREAS) { const d = (a[1] - lat) ** 2 + (a[2] - lng) ** 2; if (d < bd) { bd = d; best = a; } }
    return best[0];
  }

  /* ---------- 假資料 ---------- */
  let seeding;
  function seedIfEmpty() {
    if (seeding) return seeding;
    seeding = (async () => {
      if (localStorage.getItem("pr-seeded") === "1") return;
      const spots = [
        ["彰化縣", 24.083, 120.430, "slag", "田邊有人用卡車倒黑色碎石，旁邊是農地"],
        ["彰化縣", 23.958, 120.336, "water", "大排水溝出現紅色的水，有刺鼻味"],
        ["彰化縣", 24.012, 120.401, "burning", "晚上燒東西，整片都是黑煙"],
        ["雲林縣", 23.770, 120.239, "air", "工廠煙囪冒黃煙，味道很臭"],
        ["雲林縣", 23.690, 120.520, "building", "農地上新蓋鐵皮廠房"],
        ["臺中市", 24.185, 120.590, "air", ""],
        ["臺中市", 24.098, 120.556, "building", "農地上的鐵皮工廠一直在擴建"],
        ["臺中市", 24.240, 120.710, "water", "排水口流出白色泡沫"],
        ["高雄市", 22.585, 120.330, "air", "半夜有很重的油味"],
        ["高雄市", 22.805, 120.300, "slag", "魚塭旁邊在填爐渣"],
        ["高雄市", 22.700, 120.360, "burning", ""],
        ["桃園市", 25.060, 121.200, "water", "溪水變成藍色"],
        ["桃園市", 24.950, 121.150, "air", "燒塑膠的味道"],
        ["桃園市", 24.880, 121.240, "building", ""],
        ["臺南市", 23.050, 120.250, "slag", "砂石場在埋不明廢料"],
        ["臺南市", 22.950, 120.280, "burning", "空地燒廢輪胎"],
        ["臺南市", 23.110, 120.300, "other", "廠區外堆了很多桶子，有液體流出"],
        ["新竹縣", 24.820, 121.020, "water", ""],
        ["屏東縣", 22.600, 120.520, "burning", "燒稻草以外的垃圾"],
        ["嘉義縣", 23.480, 120.330, "air", "粉塵很多，車子都是灰"],
        ["苗栗縣", 24.600, 120.780, "slag", ""],
        ["新北市", 25.020, 121.420, "water", "工廠後面的水溝有油"],
      ];
      const statuses = ["pending", "pending", "pending", "forwarded", "forwarded", "closed"];
      const now = Date.now();
      for (let i = 0; i < spots.length; i++) {
        const [district, lat, lng, type, desc] = spots[i];
        const created = new Date(now - (i * 13 + 2) * 3600e3 - Math.random() * 3600e3);
        const st = statuses[i % statuses.length];
        const recv = new Date(created.getTime() + 60e3);
        const history = [{ status: "pending", at: recv.toISOString(), note: "系統收件" }];
        if (st !== "pending") history.push({ status: "forwarded", at: new Date(recv.getTime() + 20 * 3600e3).toISOString(), note: `轉送${district}環保局` });
        if (st === "closed") history.push({ status: "closed", at: new Date(recv.getTime() + 70 * 3600e3).toISOString(), note: "稽查完成，已依法告發" });
        await DB.put("server", {
          id: newCaseId(created), type, desc,
          lat: lat + (Math.random() - .5) * .01, lng: lng + (Math.random() - .5) * .01, acc: Math.round(5 + Math.random() * 25),
          moved: Math.random() < .3,
          createdAt: created.toISOString(), receivedAt: recv.toISOString(),
          status: st, history, media: [], fakeMedia: 1 + (i % 4), district,
        });
      }
      localStorage.setItem("pr-seeded", "1");
    })();
    return seeding;
  }

  async function resetDemo() {
    const d = await db();
    for (const s of ["outbox", "mine", "server"]) await tx(s, "readwrite", st => { st.clear(); });
    localStorage.removeItem("pr-seeded");
    seeding = null;
    void d;
  }

  /* ---------- 小工具 ---------- */
  function fmtTime(iso, withSec) {
    const d = new Date(iso);
    const p = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}${withSec ? ":" + p(d.getSeconds()) : ""}`;
  }
  async function sha256(blob) {
    if (!crypto.subtle) return "";
    const buf = await blob.arrayBuffer();
    const h = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(h), b => b.toString(16).padStart(2, "0")).join("");
  }

  window.PR = { DB, Api, Net, TYPES, STATUS, newCaseId, fmtTime, sha256, seedIfEmpty, resetDemo };
})();
