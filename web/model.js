export const uid = () => crypto.randomUUID();
export const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const num = (n) => Number(Number(n).toFixed(2));
export const time = (n) =>
  Math.floor(n / 60)
    .toString()
    .padStart(2, "0") +
  ":" +
  Math.floor(n % 60)
    .toString()
    .padStart(2, "0");
export const isVideo = (url) => /[.](mp4|webm|mov)$/i.test(url);
export function media(url, cls = "") {
  return url
    ? isVideo(url)
      ? '<video muted preload="metadata" class="' +
        cls +
        '" src="' +
        esc(url) +
        '"></video>'
      : '<img draggable="false" alt="" class="' +
        cls +
        '" src="' +
        esc(url) +
        '">'
    : '<div class="thumb emptyFrame">等待素材</div>';
}
export function clipFor(shot, v) {
  return {
    id: uid(),
    shot: shot.id,
    version: v.id,
    start: 0,
    length: Math.min(shot.duration, v.duration),
    caption: "",
    volume: 1,
  };
}
export function seed() {
  const assets = [
    {
      id: "person",
      name: "旅人 · 三视图",
      role: "角色参考",
      url: "/assets/character.jpg",
      x: 0,
      y: 0,
    },
    {
      id: "station",
      name: "雨夜站台",
      role: "场景参考",
      url: "/assets/station.jpg",
      x: 0,
      y: 222,
    },
  ];
  const shots = ["站台远景", "侧面候车", "背面上车"].map((name, i) => ({
    id: "s" + i,
    name,
    refs: ["person", "station"],
    prompt: [
      "雨夜的站台，远景，镜头缓慢推近。",
      "旅人侧身站在站台边，望向驶入的列车。中景，缓慢推近。",
      "从身后拍摄旅人走向敞开的车门，保持平稳跟拍。",
    ][i],
    duration: 5,
    x: 360,
    y: (i - 1) * 305 + 100,
    versions: [
      {
        id: "v" + i,
        url: "/assets/" + ["station", "waiting", "boarding"][i] + ".jpg",
        name: "示例分镜",
        duration: 15,
      },
    ],
    active: "v" + i,
  }));
  shots[1].versions.push({
    id: "vAlt",
    url: "/assets/boarding.jpg",
    name: "备选构图",
    duration: 15,
  });
  return {
    name: "雨夜站台",
    assets,
    shots,
    clips: shots.map((s) => clipFor(s, s.versions[0])),
    audio: [],
    applied: [],
  };
}
export async function api(path, method = "GET", body) {
  const res = await fetch("/api/" + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.detail || "请求失败");
  return data;
}
export async function uploadFile(file) {
  const ext = file.name.split(".").pop().toLowerCase();
  const res = await fetch("/api/upload?ext=" + encodeURIComponent(ext), {
    method: "POST",
    body: file,
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.detail || "导入失败");
  return data.url;
}
export function durationOf(url, audio = false) {
  return new Promise((resolve, reject) => {
    const el = document.createElement(audio ? "audio" : "video");
    el.preload = "metadata";
    el.onloadedmetadata = () =>
      Number.isFinite(el.duration)
        ? resolve(el.duration)
        : reject(Error("无法读取素材时长"));
    el.onerror = () => reject(Error("浏览器无法解码该素材"));
    el.src = url;
  });
}
