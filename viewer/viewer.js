"use strict";
const $ = (id) => document.getElementById(id);
const raw = {
  A: ["@@A0@@", "@@A1@@"],
  B: ["@@B0@@", "@@B1@@"],
  H: ["@@H0@@", "@@H1@@"],
};
const pos = JSON.parse($("scanMap").textContent);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const imgs = {},
  zooms = [1, 1.5, 2, 3, 4, 6];
let current = "height",
  center = 46.5,
  cy = 360,
  zi = 0,
  spot = 46.5,
  loaded = false,
  scheduled = false;
let yaw = -0.35,
  pitch = 0.35,
  cloud = null;
const width = () => 15 / zooms[zi];
function valid() {
  const half = width() / 2,
    hh = 360 / zooms[zi];
  center = clamp(center, 31 + half, 132 - half);
  cy = clamp(cy, hh, 720 - hh);
}
function crossFrame(x) {
  const f = clamp((x - 31) * 10, 0, pos.length - 1);
  const j = Math.floor(f);
  return pos[j] + (pos[Math.min(j + 1, pos.length - 1)] - pos[j]) * (f - j);
}
const idOf = (t) => Math.floor(t) + 1;
const span = (a, b) =>
  a === b ? "第 " + a + " 帧" : "第 " + a + "–" + b + " 帧";
const range = (a, b) => span(idOf(a + 0.00001), Math.ceil(b - 0.00001));
function sizeCanvas(c, m = 2) {
  const w = Math.max(
    1,
    Math.round(c.clientWidth * Math.min(m, Math.max(1.45, devicePixelRatio))),
  );
  const h = Math.max(
    1,
    Math.round(c.clientHeight * Math.min(m, Math.max(1.45, devicePixelRatio))),
  );
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
}
function paintLayer(c, key, x, y, w, h) {
  sizeCanvas(c);
  const ctx = c.getContext("2d", { alpha: false });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  for (let j = 0; j < 2; j++) {
    const im = imgs[key][j],
      off = j * 9500,
      src = Math.max(x, off),
      end = Math.min(x + w, off + im.width);
    if (src >= end) continue;
    const left = Math.round(((src - x) * c.width) / w),
      right = Math.round(((end - x) * c.width) / w);
    ctx.drawImage(
      im,
      src - off,
      y,
      end - src,
      h,
      left,
      0,
      right - left,
      c.height,
    );
  }
}
function draw() {
  scheduled = false;
  valid();
  const w = width(),
    l = center - w / 2,
    r = l + w,
    mag = zooms[zi],
    is3d = current === "cloud",
    pair = current === "pair";
  $("window").style.left = ((l - 31) * 100) / 101 + "%";
  $("window").style.width = (w * 100) / 101 + "%";
  $("nav").setAttribute("aria-valuenow", idOf(center));
  $("nav").setAttribute("aria-valuetext", range(l, r));
  $("zoom").textContent = mag + "×";
  $("minus").disabled = zi === 0;
  $("plus").disabled = zi === zooms.length - 1;
  for (const el of document.querySelectorAll("[data-mode]"))
    el.setAttribute("aria-pressed", String(el.dataset.mode === current));
  for (const el of document.querySelectorAll("[data-spot]"))
    el.setAttribute("aria-pressed", String(+el.dataset.spot === spot));
  $("plots").hidden = is3d || !loaded;
  $("cloudbox").hidden = !is3d || !loaded;
  $("angles").hidden = !is3d;
  $("cursor").hidden = is3d;
  if (!loaded) return;
  if (is3d) {
    $("note").textContent = "走行方向未标定，仅供观察。";
    renderCloud(l, r);
    return;
  }
  $("addr0").textContent = range(l, r);
  $("label1").textContent = pair ? "灰度对照" : "R 相对轮廓";
  $("code1").textContent = pair ? "IN" : "OUT";
  $("addr1").textContent = pair
    ? "约 " + idOf(crossFrame(l)) + " → " + idOf(crossFrame(r)) + " 帧"
    : range(l + 795 / 950, r + 795 / 950);
  $("scale1").hidden = pair;
  $("inLegend").hidden = !pair;
  $("note").textContent = pair
    ? "IN 已反向对齐，局部存在配准误差。"
    : "R 偏移约 795 行，颜色表示相对轮廓。";
  const args = [(l - 31) * 190, cy - 360 / mag, w * 190, 720 / mag];
  paintLayer($("a"), "A", ...args);
  paintLayer($("b"), pair ? "B" : "H", ...args);
}
function refresh() {
  valid();
  if (!scheduled) {
    scheduled = true;
    requestAnimationFrame(draw);
  }
}
function clearHair() {
  $("cursor").textContent = "";
  document.querySelectorAll(".hair").forEach((h) => (h.hidden = true));
}
function zoom(delta) {
  zi = clamp(zi + delta, 0, zooms.length - 1);
  clearHair();
  refresh();
}
function rotate(y, p) {
  yaw = y;
  pitch = clamp(p, -1.52, 1.52);
  refresh();
}
function changePosition(x) {
  center = x;
  spot = null;
  clearHair();
  refresh();
}
for (const el of document.querySelectorAll("[data-mode]")) {
  el.onclick = () => {
    current = el.dataset.mode;
    clearHair();
    refresh();
  };
}
for (const el of document.querySelectorAll("[data-spot]")) {
  el.onclick = () => {
    center = spot = +el.dataset.spot;
    cy = spot === 99.75 ? 385 : 360;
    zi = spot === 99.75 ? 1 : 0;
    clearHair();
    refresh();
  };
}
$("minus").onclick = () => zoom(-1);
$("plus").onclick = () => zoom(1);
$("reset").onclick = () => {
  center = spot = 46.5;
  cy = 360;
  zi = 0;
  clearHair();
  rotate(-0.35, 0.35);
};
$("front").onclick = () => rotate(0, 0);
$("angle").onclick = () => rotate(-0.48, 0.43);
$("top").onclick = () => rotate(0, 1.51);
function drag(el, start, move) {
  let active = null;
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    el.setPointerCapture(e.pointerId);
    active = { x: e.clientX, y: e.clientY, ...start(e) };
  });
  el.addEventListener("pointermove", (e) => {
    if (active && el.hasPointerCapture(e.pointerId)) move(e, active);
  });
  el.addEventListener("lostpointercapture", () => {
    active = null;
  });
}
function navAt(e) {
  const box = $("nav").getBoundingClientRect();
  return 31 + (101 * (e.clientX - box.left)) / box.width;
}
drag(
  $("nav"),
  (e) => {
    const x = navAt(e),
      d = Math.abs(x - center) < width() / 2 ? center - x : 0;
    if (!d) changePosition(x);
    return { d };
  },
  (e, d) => changePosition(navAt(e) + d.d),
);
for (const c of [$("a"), $("b")]) {
  drag(
    c,
    () => ({ u: center, v: cy }),
    (e, s) => {
      cy = s.v - ((e.clientY - s.y) * 720) / zooms[zi] / c.clientHeight;
      changePosition(s.u - ((e.clientX - s.x) * width()) / c.clientWidth);
    },
  );
  c.addEventListener("pointermove", (e) => {
    if (e.buttons || e.pointerType === "touch") return;
    const box = c.getBoundingClientRect(),
      u = clamp((e.clientX - box.left) / box.width, 0, 1);
    for (const h of document.querySelectorAll(".hair")) {
      h.hidden = false;
      h.style.left = 100 * u + "%";
    }
    const x = center + (Math.min(u, 0.999999) - 0.5) * width();
    $("cursor").textContent =
      "OUT " +
      idOf(x) +
      (current === "pair"
        ? "  /  IN ≈ " + idOf(crossFrame(x))
        : "  /  R ≈ " + idOf(x + 795 / 950));
  });
  c.addEventListener("pointerleave", clearHair);
}
drag(
  $("cloud"),
  () => ({ y0: yaw, p0: pitch }),
  (e, s) =>
    rotate(s.y0 + (e.clientX - s.x) * 0.006, s.p0 + (s.y - e.clientY) * 0.006),
);
for (const el of [$("nav"), $("a"), $("b"), $("cloud")]) {
  el.addEventListener("keydown", (e) => {
    const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
    const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
    if (dx || dy) {
      if (el === $("cloud")) rotate(yaw + dx * 0.1, pitch - dy * 0.1);
      else {
        cy += (dy * 60) / zooms[zi];
        changePosition(center + (dx * width()) / 12);
      }
    } else if (e.key === "+" || e.key === "=") zoom(1);
    else if (e.key === "-") zoom(-1);
    else return;
    e.preventDefault();
  });
}
window.addEventListener("resize", refresh);

const ramp = [
  [950, 242, 122, 55],
  [1020, 247, 154, 71],
  [1090, 251, 198, 100],
  [1170, 199, 228, 139],
  [1260, 74, 215, 188],
  [1350, 37, 174, 195],
  [1440, 50, 122, 188],
  [1540, 65, 80, 154],
  [1650, 53, 40, 102],
];
const Rcol = Array.from({ length: 1660 }, (_, k) => {
  let i = 1;
  while (i < ramp.length - 1 && k > ramp[i][0]) i++;
  const a = ramp[i - 1],
    b = ramp[i],
    t = clamp((k - a[0]) / (b[0] - a[0]), 0, 1);
  return [1, 2, 3].map((j) => Math.round(a[j] + t * (b[j] - a[j])));
});
let shades, fb, buffer, pixels;
function unpack() {
  const packed = atob($("cloudData").textContent.trim());
  const b = new Uint8Array(packed.length);
  for (let i = 0; i < b.length; i++) {
    b[i] = packed.charCodeAt(i);
  }
  cloud = new Uint16Array(b.buffer);
  shades = new Uint32Array(cloud.length / 2);
  // Shading depends only on adjacent samples with usable returns.
  for (let i = 0; i < cloud.length; i += 2) {
    const r = cloud[i + 1];
    if (!r) continue;
    const rx = i + 481 < cloud.length ? cloud[i + 481] : 0;
    const ry = i % 480 < 478 ? cloud[i + 3] : 0;
    const a = rx ? clamp((rx - r) / 47, -1, 1) : 0;
    const b = ry ? clamp((ry - r) / 44, -1, 1) : 0;
    const l = 0.96 + 0.16 * a + 0.24 * b;
    const c = Rcol[Math.round(r / 10)];
    shades[i / 2] =
      (255 << 24) |
      (Math.min(255, c[2] * l) << 16) |
      (Math.min(255, c[1] * l) << 8) |
      Math.min(255, c[0] * l);
  }
}
function renderCloud(l, r) {
  if (!cloud) unpack();
  const c = $("cloud"),
    ctx = c.getContext("2d", { alpha: false });
  sizeCanvas(c, 1.65);
  const W = c.width,
    H = c.height;
  if (!fb || fb.width !== W || fb.height !== H) {
    fb = ctx.createImageData(W, H);
    buffer = new Float32Array(W * H);
    pixels = new Uint32Array(fb.data.buffer);
  }
  buffer.fill(-1e8);
  pixels.fill(0xff1c140c);
  const ca = Math.cos(yaw),
    sa = Math.sin(yaw),
    cb = Math.cos(pitch),
    sb = Math.sin(pitch);
  const first = Math.max(0, Math.round(((l - 31) * 950) / 15)),
    last = Math.min(cloud.length / 480, Math.round(((r - 31) * 950) / 15));
  const len = (last - first) * 3.75;
  const xSpan = Math.abs(ca) * len + Math.abs(sa) * 660;
  const ySpan =
    (Math.abs(sa) * len + Math.abs(ca) * 660) * Math.abs(sb) +
    1030 * Math.abs(cb);
  const f = Math.min((0.94 * W) / xSpan, (0.92 * H) / ySpan);
  const size = Math.max(1, Math.min(8, Math.round(2.78 * f)));
  const kernel = [];
  for (let i = -size; i <= size; i++)
    for (let j = -size; j <= size; j++) {
      if (i * i + j * j <= (size + 0.22) * (size + 0.22))
        kernel.push(j * W + i);
    }
  let count = 0;
  const offset = (first + last - 1) * 0.5;
  for (let ix = first; ix < last; ix++) {
    const x = (ix - offset) * 3.75;
    for (let j = ix * 480, end = j + 480; j < end; j += 2) {
      const rawR = cloud[j + 1];
      if (!rawR) continue;
      count++;
      const y = cloud[j] * 0.1 - 730,
        z = 1300 - rawR * 0.1;
      const zz = -sa * x + ca * z,
        dd = sb * y + cb * zz;
      const tx = Math.round(W * 0.5 + f * (ca * x + sa * z)),
        ty = Math.round(H * 0.5 - f * (cb * y - sb * zz));
      if (tx < size || tx >= W - size || ty < size || ty >= H - size) continue;
      const id = ty * W + tx,
        color = shades[j >> 1];
      for (let u = 0; u < kernel.length; u++) {
        const p = id + kernel[u];
        if (dd > buffer[p]) {
          pixels[p] = color;
          buffer[p] = dd;
        }
      }
    }
  }
  ctx.putImageData(fb, 0, 0);
  $("cloudcount").textContent =
    range(l + 795 / 950, r + 795 / 950) +
    "  ·  " +
    count.toLocaleString("zh-CN") +
    " 点";
}
async function startup() {
  try {
    await Promise.all(
      Object.keys(raw).map(async (key) => {
        imgs[key] = await Promise.all(
          raw[key].map(async (data) => {
            const im = new Image();
            im.src = "data:image/webp;base64," + data;
            await im.decode();
            return im;
          }),
        );
      }),
    );
    loaded = true;
    $("wait").hidden = true;
    draw();
  } catch (e) {
    $("wait").textContent =
      "预览数据未能完整读取。请用新版 Edge 或 Chrome 打开此文件。";
    console.error(e);
  }
}
startup();
