import {
  uid,
  esc,
  num,
  time,
  isVideo,
  media,
  clipFor,
  seed,
  api,
  uploadFile,
  durationOf,
} from "./model.js";
import { player } from "./player.js";
const $ = (id) => document.getElementById(id),
  on = (id, fn) => {
    const e = $(id);
    if (e) e.onclick = fn;
  };
let p,
  revision,
  shotId,
  clipId,
  view = "canvas",
  configured = false,
  jobs = [],
  dirty = 0,
  saved = 0,
  writing = false,
  blocked = false,
  saveTimer,
  noticeTimer,
  editorPlayer,
  modalPlayer,
  polling = false;
const projectKey =
  new URLSearchParams(location.search).get("project") || "default";
const projectRoute = "project?key=" + encodeURIComponent(projectKey);
let zoom = 1,
  pan = { x: 0, y: 0 },
  fitted = false;
const shot = () => p.shots.find((s) => s.id === shotId),
  clip = () => p.clips.find((c) => c.id === clipId),
  active = (s) => s.versions.find((v) => v.id === s.active),
  total = () => num(p.clips.reduce((a, c) => a + c.length, 0));
function notice(msg) {
  $("notice").textContent = msg;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($("notice").textContent = ""), 4500);
}
window.addEventListener("unhandledrejection", (e) => {
  notice(e.reason?.message || "操作失败");
  e.preventDefault();
});
function changed() {
  dirty++;
  $("saveState").textContent = "正在保存";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 230);
}
async function saveNow() {
  if (writing || blocked) return;
  writing = true;
  try {
    while (saved < dirty) {
      const target = dirty;
      const result = await api(projectRoute, "PUT", { revision, project: p });
      revision = result.revision;
      saved = target;
    }
    $("saveState").textContent = "已保存";
  } catch (e) {
    if (e.message.includes("其他页面")) blocked = true;
    $("saveState").textContent = "保存失败";
    notice(e.message);
    if (!blocked) saveTimer = setTimeout(saveNow, 3000);
  } finally {
    writing = false;
  }
}
window.addEventListener("beforeunload", (e) => {
  if (dirty !== saved) {
    e.preventDefault();
    e.returnValue = "";
  }
});
function dialog(title, html) {
  editorPlayer?.stop();
  modalPlayer?.stop();
  modalPlayer = null;
  $("dialogTitle").textContent = title;
  $("dialogBody").innerHTML = html;
  if (!$("dialog").open) $("dialog").showModal();
}
$("dialog").onclose = () => {
  modalPlayer?.stop();
  modalPlayer = null;
  if (view === "edit") drawEditor();
};
on("close", () => $("dialog").close());
function form(title, html, action, label = "确定") {
  dialog(
    title,
    '<form id="form">' +
      html +
      '<button class="primary wide">' +
      label +
      "</button></form>",
  );
  $("form").onsubmit = async (e) => {
    e.preventDefault();
    const button = e.target.querySelector("button.primary");
    button.disabled = true;
    try {
      await action();
      $("dialog").close();
      changed();
      draw();
    } finally {
      button.disabled = false;
    }
  };
}
const field = (label, html) =>
  '<label class="field">' + label + html + "</label>";
function chooseShot(id, cid) {
  if (!overview && id !== shotId) fitted = false;
  shotId = id;
  clipId = cid || p.clips.find((c) => c.shot === id)?.id;
  draw();
}
function draw() {
  if (!p) return;
  $("projectName").textContent = p.name;
  $("navCanvas").classList.toggle("active", view === "canvas");
  $("navEdit").classList.toggle("active", view === "edit");
  $("viewName").textContent = view === "canvas" ? "创作画布" : "剪辑时间线";
  $("viewLabel").textContent =
    view === "canvas" ? "NODE CANVAS" : "TIMELINE EDITOR";
  $("surface").hidden = view !== "canvas";
  $("editor").hidden = view !== "edit";
  editorPlayer?.stop();
  if (view === "canvas") drawCanvas();
  else drawEditor();
  drawFilm();
  drawInspector();
}
function changeView(v) {
  view = v;
  draw();
}
on("navCanvas", () => changeView("canvas"));
on("navEdit", () => changeView("edit"));
function transform() {
  const w = $("world");
  w.style.transform =
    "translate(" + pan.x + "px," + pan.y + "px) scale(" + zoom + ")";
  $("scale").textContent = Math.round(zoom * 100) + "%";
}
let overview = false;
function bounds() {
  const s = shot();
  return [
    ...p.assets
      .filter((a) => overview || s.refs.includes(a.id))
      .map((a) => ({ x: a.x, y: a.y, w: 224, h: 180 })),
    ...(overview ? p.shots : [s]).map((i) => ({
      x: i.x,
      y: i.y,
      w: 348,
      h: 268,
    })),
  ];
}
function fit() {
  if (view !== "canvas") return;
  const b = bounds(),
    left = Math.min(...b.map((i) => i.x)),
    top = Math.min(...b.map((i) => i.y)),
    width = Math.max(...b.map((i) => i.x + i.w)) - left,
    height = Math.max(...b.map((i) => i.y + i.h)) - top;
  const box = $("surface");
  zoom = Math.max(
    0.18,
    Math.min(
      1.17,
      (box.clientWidth - 55) / width,
      (box.clientHeight - 56) / height,
    ),
  );
  pan = {
    x: (box.clientWidth - width * zoom) / 2 - left * zoom,
    y: (box.clientHeight - height * zoom) / 2 - top * zoom,
  };
  transform();
  fitted = true;
}
function scaleBy(
  n,
  cx = $("surface").clientWidth / 2,
  cy = $("surface").clientHeight / 2,
) {
  const val = Math.max(0.15, Math.min(2.5, zoom * n));
  pan.x = cx - ((cx - pan.x) * val) / zoom;
  pan.y = cy - ((cy - pan.y) * val) / zoom;
  zoom = val;
  transform();
}
on("minus", () => scaleBy(0.85));
on("plus", () => scaleBy(1.18));
on("scale", fit);
$("surface").onwheel = (e) => {
  e.preventDefault();
  const r = $("surface").getBoundingClientRect();
  scaleBy(e.deltaY < 0 ? 1.1 : 0.91, e.clientX - r.left, e.clientY - r.top);
};
function drag(el, move, end) {
  el.onpointerdown = (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;
    e.stopPropagation();
    const x = e.clientX,
      y = e.clientY;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (ev) => move(ev.clientX - x, ev.clientY - y);
    el.onpointerup = el.onpointercancel = () => {
      el.onpointermove = null;
      el.onpointerup = null;
      end?.();
    };
  };
}
function drawCanvas() {
  const s = shot(),
    shots = overview ? p.shots : [s],
    refs = p.assets.filter((a) => overview || s.refs.includes(a.id)),
    w = $("world");
  $("overview").textContent = overview ? "聚焦当前镜头" : "全局画布";
  on("overview", () => {
    overview = !overview;
    fitted = false;
    drawCanvas();
  });
  const node = (a, isShot) =>
    '<article class="node ' +
    (isShot
      ? a === s
        ? "hero selected"
        : "hero"
      : a.role === "场景参考"
        ? "scene"
        : "") +
    '" data-node="' +
    esc(a.id) +
    '" style="left:' +
    a.x +
    "px;top:" +
    a.y +
    'px"><div class="head"><span class="tagIcon">' +
    (isShot ? "◈" : a.role === "场景参考" ? "▧" : "♙") +
    "</span><strong>" +
    esc(isShot ? a.name : a.role) +
    "</strong><small>" +
    (isShot
      ? "SHOT " + String(p.shots.indexOf(a) + 1).padStart(2, "0")
      : a.role === "场景参考"
        ? "SCENE"
        : "REFERENCE") +
    "</small></div>" +
    media(isShot ? active(a)?.url : a.url, "thumb") +
    "<footer>" +
    esc(isShot ? active(a)?.name || "待生成" : a.name) +
    "<span>" +
    (isShot ? a.versions.length + " 版本" : "参考图") +
    '</span></footer><i class="port"></i></article>';
  w.innerHTML =
    '<svg width="1" height="1" aria-hidden="true"></svg>' +
    refs.map((a) => node(a, false)).join("") +
    shots.map((i) => node(i, true)).join("");
  const links = () => {
    w.querySelector("svg").innerHTML = shots
      .flatMap((target) =>
        refs
          .filter((a) => target.refs.includes(a.id))
          .map((a) => {
            const x = a.x + 224,
              y = a.y + 89,
              toX = target.x,
              toY = target.y + 136;
            return (
              '<path d="M ' +
              x +
              " " +
              y +
              " C " +
              (x + 60) +
              " " +
              y +
              " " +
              (toX - 65) +
              " " +
              toY +
              " " +
              toX +
              " " +
              toY +
              '" stroke="' +
              (a.role === "场景参考" ? "#75a9b3" : "#a889d0") +
              '" stroke-width="2" fill="none"/>'
            );
          }),
      )
      .join("");
  };
  links();
  for (const el of w.querySelectorAll("article")) {
    const item = [...shots, ...refs].find((i) => i.id === el.dataset.node);
    let x = item.x,
      y = item.y;
    drag(
      el.querySelector(".head"),
      (dx, dy) => {
        item.x = num(x + dx / zoom);
        item.y = num(y + dy / zoom);
        el.style.left = item.x + "px";
        el.style.top = item.y + "px";
        links();
      },
      () => {
        x = item.x;
        y = item.y;
        changed();
      },
    );
    el.querySelector(".thumb")?.addEventListener("click", () => {
      if (shots.includes(item)) {
        if (item === s) versions();
        else chooseShot(item.id);
      } else showAsset(item);
    });
  }
  let base;
  const surface = $("surface");
  surface.onpointerdown = (e) => {
    if (e.target !== surface && e.target !== w) return;
    base = { x: pan.x, y: pan.y, px: e.clientX, py: e.clientY };
    surface.setPointerCapture(e.pointerId);
  };
  surface.onpointermove = (e) => {
    if (base) {
      pan = {
        x: base.x + e.clientX - base.px,
        y: base.y + e.clientY - base.py,
      };
      transform();
    }
  };
  surface.onpointerup = surface.onpointercancel = () => (base = null);
  if (!fitted) fit();
  else transform();
}
function drawFilm() {
  const f = $("film");
  $("total").textContent = p.clips.length + " 镜头 · " + time(total());
  f.innerHTML =
    p.clips
      .map((c, i) => {
        const s = p.shots.find((s) => s.id === c.shot),
          v = s.versions.find((v) => v.id === c.version);
        return (
          '<button draggable="true" class="clip ' +
          (c.id === clipId ? "active" : "") +
          '" data-clip="' +
          c.id +
          '">' +
          media(v.url) +
          "<label>" +
          esc(s.name) +
          '</label><span class="num">' +
          String(i + 1).padStart(2, "0") +
          '</span><span class="dur">' +
          c.length +
          "s</span></button>"
        );
      })
      .join("") + '<button id="addFilm" title="选择镜头入剪">＋</button>';
  for (const el of f.querySelectorAll(".clip")) {
    const c = p.clips.find((c) => c.id === el.dataset.clip);
    el.onclick = () => chooseShot(c.shot, c.id);
    el.ondragstart = (e) => e.dataTransfer.setData("text/plain", c.id);
    el.ondragover = (e) => e.preventDefault();
    el.ondrop = (e) => {
      e.preventDefault();
      const from = p.clips.findIndex(
          (c) => c.id === e.dataTransfer.getData("text/plain"),
        ),
        to = p.clips.indexOf(c);
      if (from < 0) return;
      p.clips.splice(to, 0, p.clips.splice(from, 1)[0]);
      changed();
      draw();
    };
  }
  on("addFilm", shotList);
}
function shotList() {
  dialog(
    "镜头库",
    '<div class="library">' +
      p.shots
        .map(
          (s) =>
            '<button data-shot="' +
            s.id +
            '">' +
            media(active(s)?.url) +
            esc(s.name) +
            "</button>",
        )
        .join("") +
      "</div>",
  );
  $("dialogBody")
    .querySelectorAll("[data-shot]")
    .forEach(
      (el) =>
        (el.onclick = () => {
          view = "canvas";
          $("dialog").close();
          chooseShot(el.dataset.shot);
          fit();
        }),
    );
}
function drawInspector() {
  const s = shot(),
    v = active(s),
    idx = p.shots.indexOf(s) + 1;
  const ins = $("inspector");
  if (view === "edit") {
    editInspector();
    return;
  }
  ins.innerHTML =
    '<div class="sectionHead"><small class="smallcaps">SHOT INSPECTOR</small><button id="listShots">镜头库</button></div><h2>镜头设置</h2><section class="block"><div class="sectionHead"><h3>' +
    String(idx).padStart(2, "0") +
    "　" +
    esc(s.name) +
    '</h3><button id="renameShot">重命名</button></div>' +
    field(
      "镜头描述",
      '<textarea id="prompt" placeholder="描述人物动作、景别和运镜">' +
        esc(s.prompt) +
        "</textarea>",
    ) +
    '</section><section class="block"><div class="sectionHead"><h3>参考素材</h3><button id="refs">选择</button></div>' +
    p.assets
      .filter((a) => s.refs.includes(a.id))
      .map(
        (a) =>
          '<div class="refLine">' +
          media(a.url) +
          "<span>" +
          esc(a.name) +
          '</span><small class="sub">' +
          esc(a.role) +
          "</small></div>",
      )
      .join("") +
    '</section><section class="block"><div class="sectionHead"><h3>生成设置</h3><small>MiniMax H3</small></div>' +
    field(
      "生成方式",
      '<select id="genMode"><option value="ref">参考图生成视频</option><option value="image">生成分镜图</option><option value="frame">当前图片作为首帧</option></select>',
    ) +
    field(
      "镜头时长（秒）",
      '<input id="duration" type="number" min="4" max="15" value="' +
        s.duration +
        '">',
    ) +
    '<button class="primary wide" id="generate">✦　生成候选</button></section><section class="block"><div class="sectionHead"><h3>候选版本 · ' +
    s.versions.length +
    '</h3><button id="compare">比较</button></div>' +
    s.versions
      .map(
        (v, i) =>
          '<button data-version="' +
          v.id +
          '" class="version ' +
          (v.id === s.active ? "active" : "") +
          '">' +
          media(v.url) +
          "<span>" +
          esc(v.name) +
          "<small>V" +
          String(i + 1).padStart(2, "0") +
          "</small></span></button>",
      )
      .join("") +
    '<div class="actions"><button id="importV">导入候选</button><button id="append" ' +
    (v ? "" : "disabled") +
    ">加入序列</button>" +
    (clip() && v ? '<button id="replace">替换片段</button>' : "") +
    "</div></section>";
  $("prompt").oninput = (e) => {
    s.prompt = e.target.value;
    changed();
  };
  $("genMode").value = s.genMode || "ref";
  $("genMode").onchange = (e) => {
    s.genMode = e.target.value;
    changed();
  };
  $("duration").onchange = (e) => {
    s.duration = Math.max(
      4,
      Math.min(15, Math.round(Number(e.target.value) || 5)),
    );
    e.target.value = s.duration;
    changed();
  };
  ins.querySelectorAll("[data-version]").forEach(
    (el) =>
      (el.onclick = () => {
        s.active = el.dataset.version;
        changed();
        draw();
      }),
  );
  on("listShots", shotList);
  on("renameShot", () => rename(s));
  on("refs", references);
  on("compare", versions);
  on("append", () => {
    const c = clipFor(s, v);
    p.clips.push(c);
    clipId = c.id;
    changed();
    draw();
  });
  on("replace", replacement);
  on("importV", () => importDialog("version"));
  on("generate", generate);
}
function rename(obj) {
  form(
    "重命名",
    field(
      "名称",
      '<input id="titleInput" required maxlength="60" value="' +
        esc(obj.name) +
        '">',
    ),
    () => {
      const n = $("titleInput").value.trim();
      if (!n) throw Error("请输入名称");
      obj.name = n;
    },
  );
}
on("projectName", async () => {
  const projects = await api("projects");
  dialog(
    "本地项目",
    '<div class="actions"><button id="createProject">＋ 新建空白项目</button><button id="renameProject">重命名当前项目</button></div>' +
      projects
        .map(
          (i) =>
            '<p><a href="/?project=' +
            encodeURIComponent(i.key) +
            '">' +
            esc(i.name) +
            "</a></p>",
        )
        .join(""),
  );
  on("renameProject", () => rename(p));
  on("createProject", () => {
    dialog(
      "新建项目",
      '<form id="createForm">' +
        field(
          "项目名称",
          '<input id="newTitle" maxlength="60" required autofocus>',
        ) +
        '<button class="primary wide">创建</button></form>',
    );
    $("createForm").onsubmit = async (e) => {
      e.preventDefault();
      const name = $("newTitle").value.trim();
      if (!name) return;
      const key = uid();
      const first = {
        id: uid(),
        name: "镜头 01",
        refs: [],
        prompt: "",
        duration: 5,
        x: 360,
        y: 100,
        versions: [],
        active: null,
      };
      await api("project?key=" + key, "PUT", {
        revision: 0,
        project: {
          name,
          shots: [first],
          clips: [],
          assets: [],
          audio: [],
          applied: [],
        },
      });
      location.assign("/?project=" + key);
    };
  });
});
on("newShot", () =>
  form(
    "创建镜头",
    field(
      "镜头名称",
      '<input required id="shotName" maxlength="60" placeholder="如：雨中回头">',
    ) + field("镜头描述", '<textarea id="shotPrompt"></textarea>'),
    () => {
      const s = {
        id: uid(),
        name: $("shotName").value.trim(),
        prompt: $("shotPrompt").value,
        refs: [...shot().refs],
        duration: 5,
        x: 360,
        y: Math.max(0, ...p.shots.map((s) => s.y)) + 305,
        versions: [],
        active: null,
      };
      p.shots.push(s);
      shotId = s.id;
      clipId = null;
      view = "canvas";
      fitted = false;
    },
    "创建镜头",
  ),
);
function references() {
  const s = shot();
  form(
    "选择参考素材",
    p.assets
      .filter((a) => !isVideo(a.url))
      .map(
        (a) =>
          '<label class="refLine">' +
          media(a.url) +
          esc(a.name) +
          '<input type="checkbox" value="' +
          a.id +
          '" ' +
          (s.refs.includes(a.id) ? "checked" : "") +
          "></label>",
      )
      .join(""),
    () => {
      const ids = [...$("form").querySelectorAll(":checked")].map(
        (i) => i.value,
      );
      if (ids.length > 9) throw Error("最多 9 张参考图");
      s.refs = ids;
      fitted = false;
    },
  );
}
function versions() {
  const s = shot();
  dialog(
    "候选版本 · " + s.name,
    '<div class="library">' +
      s.versions
        .map(
          (v) =>
            '<button data-v="' +
            v.id +
            '">' +
            media(v.url) +
            esc(v.name) +
            "</button>",
        )
        .join("") +
      "</div>",
  );
  $("dialogBody")
    .querySelectorAll("video")
    .forEach((v) => (v.controls = true));
  $("dialogBody")
    .querySelectorAll("[data-v]")
    .forEach(
      (el) =>
        (el.onclick = (e) => {
          if (e.target.tagName === "VIDEO") return;
          s.active = el.dataset.v;
          changed();
          $("dialog").close();
          draw();
        }),
    );
}
function replacement() {
  const c = clip(),
    s = shot(),
    v = active(s);
  if (!c || !v) return;
  const len = Math.min(c.length, v.duration),
    start = Math.min(c.start, v.duration - len);
  dialog(
    "试听并替换 · " + s.name,
    '<div id="replacePlayer"></div>' +
      field(
        "新版源入点（秒）",
        '<input id="newStart" type="number" min="0" step="0.04" max="' +
          num(v.duration - len) +
          '" value="' +
          num(start) +
          '">',
      ) +
      '<p class="footnote">' +
      (len < c.length
        ? "新版较短，确认后片段将缩短至 " + len + " 秒。"
        : "保留当前片段的 " + len + " 秒时长及时间线位置。") +
      '</p><button id="applyReplace" class="primary wide">确认替换</button>',
  );
  const position = p.clips
    .slice(0, p.clips.indexOf(c))
    .reduce((a, c) => a + c.length, 0);
  function audition() {
    modalPlayer?.stop();
    const offset = Number($("newStart").value);
    if (!$("newStart").checkValidity()) return;
    modalPlayer = player(
      $("replacePlayer"),
      p,
      p.clips.map((i) =>
        i === c ? { ...c, start: offset, length: len, version: v.id } : i,
      ),
      position,
    );
  }
  audition();
  $("newStart").oninput = audition;
  on("applyReplace", () => {
    if (!$("newStart").reportValidity()) return;
    c.start = Number($("newStart").value);
    c.length = len;
    c.version = v.id;
    $("dialog").close();
    changed();
    draw();
  });
}
function drawEditor() {
  const e = $("editor");
  e.innerHTML =
    '<div id="editPlayer"></div><div class="actions"><button id="backShot">打开镜头画布</button><button id="split">在播放头处分割</button><button id="audioAdd">＋ 音频</button></div>';
  editorPlayer = player(
    $("editPlayer"),
    p,
    p.clips,
    clip()
      ? p.clips
          .slice(0, p.clips.indexOf(clip()))
          .reduce((a, c) => a + c.length, 0)
      : 0,
  );
  const strip = document.createElement("div");
  strip.className = "tracks";
  const duration = total();
  if (duration) {
    let cursor = 0;
    const cuts = p.clips
      .map((c) => {
        const s = p.shots.find((s) => s.id === c.shot);
        const left = (cursor / duration) * 100;
        cursor += c.length;
        return (
          '<button data-cut="' +
          c.id +
          '" style="left:' +
          left +
          "%;width:" +
          (c.length / duration) * 100 +
          '%">' +
          esc(s.name) +
          "</button>"
        );
      })
      .join("");
    strip.innerHTML =
      '<div class="trackRow"><span>视频</span><div>' +
      cuts +
      "</div></div>" +
      p.audio
        .map(
          (t) =>
            '<div class="trackRow sound"><span>音频</span><div><button data-track="' +
            t.id +
            '" style="left:' +
            Math.min((t.offset / duration) * 100, 100) +
            "%;width:" +
            (Math.max(0, Math.min(t.duration, duration - t.offset)) /
              duration) *
              100 +
            '%">' +
            esc(t.name) +
            "</button></div></div>",
        )
        .join("");
    e.append(strip);
    strip.querySelectorAll("[data-cut]").forEach(
      (el) =>
        (el.onclick = () => {
          const c = p.clips.find((c) => c.id === el.dataset.cut);
          chooseShot(c.shot, c.id);
        }),
    );
    strip.querySelectorAll("[data-track]").forEach(
      (el) =>
        (el.onclick = () =>
          $("inspector")
            .querySelector('[data-audio="' + el.dataset.track + '"] .at')
            ?.focus()),
    );
  }
  on("backShot", () => changeView("canvas"));
  on("audioAdd", () => importDialog("audio"));
  on("split", () => {
    let t = num(editorPlayer.position());
    for (const c of p.clips) {
      if (t >= 0.04 && t <= c.length - 0.04) {
        const tail = {
          ...c,
          id: uid(),
          start: num(c.start + t),
          length: num(c.length - t),
        };
        c.length = t;
        p.clips.splice(p.clips.indexOf(c) + 1, 0, tail);
        clipId = tail.id;
        shotId = c.shot;
        changed();
        draw();
        return;
      }
      t = num(t - c.length);
    }
    notice("请把播放头移到片段中间");
  });
}
function editInspector() {
  const c = clip(),
    s = shot();
  $("inspector").innerHTML =
    '<div class="sectionHead"><small class="smallcaps">CLIP INSPECTOR</small></div><h2>剪辑设置</h2>' +
    (c
      ? '<div class="block"><h3>' +
        esc(s.name) +
        "</h3>" +
        field(
          "源入点（秒）",
          '<input id="trimStart" type="number" min="0" step="0.01" value="' +
            c.start +
            '">',
        ) +
        field(
          "片段长度（秒）",
          '<input id="trimLength" type="number" min="0.04" step="0.01" value="' +
            c.length +
            '">',
        ) +
        field(
          "片段音量",
          '<input id="volume" type="range" min="0" max="1" step="0.01" value="' +
            c.volume +
            '">',
        ) +
        field(
          "当前片段字幕",
          '<textarea id="caption">' + esc(c.caption) + "</textarea>",
        ) +
        '<div class="actions"><button id="trim">应用剪辑</button><button id="removeClip">移出序列</button></div></div>'
      : "<p>请从镜头序列选择片段。</p>") +
    '<div class="block"><h3>音频轨道</h3>' +
    p.audio
      .map(
        (t) =>
          '<div class="block" data-audio="' +
          t.id +
          '"><strong>' +
          esc(t.name) +
          "</strong>" +
          field(
            "开始时间（秒）",
            '<input class="at" type="number" step="0.01" min="0" value="' +
              t.offset +
              '">',
          ) +
          field(
            "音量",
            '<input class="vol" type="range" min="0" max="1" step="0.01" value="' +
              t.volume +
              '">',
          ) +
          '<button class="del tiny">移除音轨</button></div>',
      )
      .join("") +
    '<button id="addTrack" class="tiny">＋ 添加音频</button></div>';
  on("addTrack", () => importDialog("audio"));
  on("trim", () => {
    const start = Number($("trimStart").value),
      len = Number($("trimLength").value),
      v = s.versions.find((v) => v.id === c.version);
    if (start < 0 || len < 0.04 || num(start + len) > v.duration)
      return notice("剪点超出素材时长（" + v.duration + " 秒）");
    Object.assign(c, {
      start,
      length: len,
      caption: $("caption").value,
      volume: Number($("volume").value),
    });
    changed();
    draw();
  });
  on("removeClip", () => {
    p.clips = p.clips.filter((i) => i !== c);
    clipId = p.clips[0]?.id;
    shotId = p.clips[0]?.shot || s.id;
    changed();
    draw();
  });
  $("inspector")
    .querySelectorAll("[data-audio]")
    .forEach((el) => {
      const t = p.audio.find((t) => t.id === el.dataset.audio);
      el.onchange = () => {
        t.offset = Math.max(0, Number(el.querySelector(".at").value));
        t.volume = Number(el.querySelector(".vol").value);
        changed();
        draw();
      };
      el.querySelector(".del").onclick = () => {
        p.audio = p.audio.filter((a) => a !== t);
        changed();
        draw();
      };
    });
}
on("preview", () => {
  if (!p.clips.length) return notice("请先将镜头加入序列");
  dialog("全片预览 · " + p.name, '<div id="fullPlayer"></div>');
  modalPlayer = player($("fullPlayer"), p, p.clips);
  modalPlayer.toggle();
});
function importDialog(type = "asset") {
  const audio = type === "audio",
    v = type === "version";
  form(
    audio ? "导入音频" : v ? "导入候选版本" : "导入素材",
    field(
      "本地文件",
      '<input required id="file" type="file" accept="' +
        (audio
          ? ".mp3,.m4a,.wav,.ogg,.aac"
          : ".jpg,.jpeg,.png,.webp,.mp4,.webm,.mov") +
        '">',
    ) +
      (!audio && !v
        ? field(
            "图片用途",
            '<select id="role"><option>角色参考</option><option>场景参考</option><option>其他参考</option></select>',
          )
        : "") +
      '<p class="footnote">' +
      (audio
        ? "音轨将从 0 秒开始，可在剪辑设置中调整。"
        : v
          ? "文件将加入当前镜头的候选版本。"
          : "图片加入当前镜头的参考素材，视频直接作为新镜头入剪。") +
      "</p>",
    async () => {
      const f = $("file").files[0],
        url = await uploadFile(f),
        name = f.name.replace(/[.][^.]+$/, "");
      if (audio) {
        p.audio.push({
          id: uid(),
          name,
          url,
          duration: await durationOf(url, true),
          offset: 0,
          volume: 1,
        });
        return;
      }
      if (v || isVideo(url)) {
        const ver = {
          id: uid(),
          url,
          name,
          duration: isVideo(url) ? num(await durationOf(url)) : 60,
        };
        if (v) {
          shot().versions.push(ver);
          shot().active = ver.id;
        } else {
          const s = {
            id: uid(),
            name,
            refs: [],
            prompt: "",
            duration: Math.min(15, ver.duration),
            x: 355,
            y: Math.max(0, ...p.shots.map((s) => s.y)) + 305,
            versions: [ver],
            active: ver.id,
          };
          p.shots.push(s);
          const c = clipFor(s, ver);
          c.length = ver.duration;
          p.clips.push(c);
          shotId = s.id;
          clipId = c.id;
        }
      } else {
        const a = {
          id: uid(),
          url,
          name,
          role: $("role").value,
          x: 0,
          y: Math.max(-222, ...p.assets.map((a) => a.y)) + 222,
        };
        p.assets.push(a);
        if (shot().refs.length < 9) shot().refs.push(a.id);
        fitted = false;
      }
    },
    "导入",
  );
}
on("upload", () => importDialog());
on("navAssets", openLibrary);
function openLibrary() {
  dialog(
    "素材库",
    '<div class="library">' +
      p.assets
        .map(
          (a) =>
            '<div class="libraryAsset"><button data-ref="' +
            esc(a.id) +
            '">' +
            media(a.url) +
            esc(a.name) +
            '</button><button class="assetDelete" data-remove="' + esc(a.id) +
            '" aria-label="删除素材：' + esc(a.name) + '">删除</button></div>',
        )
        .join("") +
      '</div><div class="actions"><button id="libImport">＋ 导入素材</button></div>',
  );
  on("libImport", () => importDialog());
  $("dialogBody").querySelectorAll("[data-ref]").forEach(el => {
    el.onclick = () => showAsset(p.assets.find(a => a.id === el.dataset.ref));
  });
  $("dialogBody").querySelectorAll("[data-remove]").forEach(el => {
    el.onclick = () => removeAsset(p.assets.find(a => a.id === el.dataset.remove));
  });
}
function showAsset(a) {
  dialog(a.name, media(a.url, "wide") + "<p>" + esc(a.role) +
    '</p><div class="actions"><button id="useRef">引用到当前镜头</button><button id="cropRef">框选视角</button><button id="deleteRef" class="assetDelete">删除素材</button></div>');
  on("cropRef", () => cropRef(a));
  on("deleteRef", () => removeAsset(a));
  on("useRef", () => {
    if (!shot().refs.includes(a.id)) {
      if (shot().refs.length >= 9) return notice("最多 9 张参考图");
      shot().refs.push(a.id);
    }
    fitted = false;
    changed();
    $("dialog").close();
    draw();
  });
}
function removeAsset(asset) {
  const users = p.shots.filter(s => s.refs.includes(asset.id));
  const impact = users.length ? '同时解除 ' + users.length + ' 个镜头的引用。' : '';
  if (!window.confirm('从当前项目删除「' + asset.name + '」？' + impact)) return;
  p.assets = p.assets.filter(a => a.id !== asset.id);
  for (const s of users) s.refs = s.refs.filter(id => id !== asset.id);
  fitted = false;
  changed();
  draw();
  openLibrary();
  notice('已从当前项目删除素材');
}
function cropRef(asset) {
  dialog(
    "框选参考视角",
    '<canvas id="cropArea" style="width:100%;touch-action:none;cursor:crosshair"></canvas><p class="footnote">在图上拖出矩形，原始三视图会保留在素材库。</p>' +
      field(
        "视角名称",
        '<input id="cropName" value="' + esc(asset.name) + ' · 局部">',
      ) +
      '<button id="saveCrop" class="primary wide" disabled>保存并引用此视角</button>',
  );
  const canvas = $("cropArea"),
    ctx = canvas.getContext("2d"),
    image = new Image();
  let start, box;
  function point(e) {
    const r = canvas.getBoundingClientRect();
    return {
      x: Math.round(
        Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * canvas.width,
      ),
      y: Math.round(
        Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) *
          canvas.height,
      ),
    };
  }
  image.onload = () => {
    canvas.width = image.width;
    canvas.height = image.height;
    ctx.drawImage(image, 0, 0);
  };
  image.src = asset.url;
  canvas.onpointerdown = (e) => {
    start = point(e);
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (!start) return;
    const end = point(e);
    box = [
      Math.min(start.x, end.x),
      Math.min(start.y, end.y),
      Math.abs(start.x - end.x),
      Math.abs(start.y - end.y),
    ];
    ctx.drawImage(image, 0, 0);
    ctx.strokeStyle = "#c7a4ff";
    ctx.lineWidth = 3;
    ctx.strokeRect(...box);
    $("saveCrop").disabled = box[2] < 8 || box[3] < 8;
  };
  canvas.onpointerup = canvas.onpointercancel = () => (start = null);
  on("saveCrop", async () => {
    if (!box) return;
    const s = shot();
    if (!s.refs.includes(asset.id) && s.refs.length >= 9)
      return notice("最多 9 张参考图");
    const out = document.createElement("canvas");
    out.width = box[2];
    out.height = box[3];
    out.getContext("2d").drawImage(image, ...box, 0, 0, out.width, out.height);
    const blob = await new Promise((resolve) =>
      out.toBlob(resolve, "image/png"),
    );
    const url = await uploadFile(new File([blob], "crop.png"));
    const a = {
      ...asset,
      id: uid(),
      name: $("cropName").value.trim() || asset.name,
      url,
      y: Math.max(...p.assets.map((i) => i.y)) + 222,
    };
    p.assets.push(a);
    s.refs = s.refs.filter((id) => id !== asset.id).concat(a.id);
    fitted = false;
    changed();
    $("dialog").close();
    draw();
  });
}
function modelSettings() {
  dialog(
    "模型设置",
    "<h3>MiniMax H3</h3><p>" +
      (configured ? "服务端已读取 API 密钥。" : "服务端尚未配置 API 密钥。") +
      '</p><p class="footnote">在项目根目录的 .env 中填写 MINIMAX_API_KEY 和 MINIMAX_BASE_URL，保存后重启服务。已有同名环境变量时优先使用环境变量。生成会向供应商提交选中的参考素材，并使用你的 API 额度。</p>',
  );
}
on("apiStatus", modelSettings);
async function generate() {
  if (!configured) return modelSettings();
  const s = shot(),
    mode = $("genMode").value;
  const refs =
    mode === "frame"
      ? [{ url: active(s)?.url, role: "镜头首帧" }]
      : p.assets
          .filter((a) => s.refs.includes(a.id))
          .map((a) => ({ url: a.url, role: a.role }));
  if (
    !s.prompt.trim() ||
    !refs.length ||
    refs.some((r) => !r.url || isVideo(r.url))
  )
    return notice("请填写镜头描述，并选择适合当前模式的图片");
  $("generate").disabled = true;
  try {
    await api("jobs", "POST", {
      id: uid(),
      kind: mode === "image" ? "image" : "video",
      spec: {
        shot: s.id,
        refs,
        prompt: s.prompt,
        duration: s.duration,
        mode: mode === "frame" ? "first_frame" : "reference_image",
      },
    });
    notice("已提交生成任务");
    await poll();
  } finally {
    if ($("generate")) $("generate").disabled = false;
  }
}
let exportId;
on("export", async () => {
  if (!p.clips.length) return notice("请先将镜头加入序列");
  exportId = uid();
  $("export").disabled = true;
  try {
    await api("jobs", "POST", { id: exportId, kind: "export", spec: p });
    await poll();
    jobList();
  } finally {
    $("export").disabled = false;
  }
});
function jobList() {
  dialog("任务记录", '<div id="jobRows"></div>');
  jobRows();
}
function jobRows() {
  if (!$("jobRows")) return;
  $("jobRows").innerHTML = jobs.length
    ? jobs
        .slice()
        .reverse()
        .map(
          (j) =>
            '<div class="job"><strong>' +
            { export: "成片导出", image: "分镜图生成", video: "视频生成" }[
              j.kind
            ] +
            "</strong>　" +
            ({
              done: "已完成",
              submitted: "已提交",
              running: "处理中",
              failed: "失败",
            }[j.status] || "处理中") +
            (j.error ? "<p>" + esc(j.error) + "</p>" : "") +
            (j.status === "failed" && (j.remote || j.result_url)
              ? '<button class="tiny" data-resume="' +
                j.id +
                '">重新查询已有任务</button>'
              : "") +
            (j.url
              ? '　<a download="' +
                esc(p.name) +
                (j.kind === "image" ? ".png" : ".mp4") +
                '" href="' +
                esc(j.url) +
                '">下载</a>'
              : "") +
            "</div>",
        )
        .join("")
    : '<p class="footnote">暂无任务。</p>';
  $("jobRows")
    .querySelectorAll("[data-resume]")
    .forEach(
      (b) =>
        (b.onclick = async () => {
          await api("jobs/" + b.dataset.resume + "/resume", "POST");
          await poll();
        }),
    );
}
on("navJobs", jobList);
async function poll() {
  if (polling) return;
  polling = true;
  try {
    jobs = await api("jobs");
    let modified = false;
    for (const j of jobs) {
      if (
        j.kind === "export" ||
        j.status !== "done" ||
        p.applied.includes(j.id)
      )
        continue;
      const s = p.shots.find((s) => s.id === j.spec.shot);
      if (!s) continue;
      const v = {
        id: j.id,
        url: j.url,
        duration: j.kind === "image" ? 60 : j.spec.duration,
        name: j.kind === "image" ? "生成分镜" : "生成视频",
        spec: j.spec,
        model: j.kind === "image" ? "MiniMax-H3-Image" : "MiniMax-H3",
      };
      s.versions.push(v);
      if (!s.active) s.active = v.id;
      p.applied.push(j.id);
      modified = true;
    }
    if (modified) {
      changed();
      draw();
    }
    jobRows();
  } finally {
    polling = false;
  }
}
async function init() {
  const [state, status] = await Promise.all([api(projectRoute), api("status")]);
  configured = status.configured;
  revision = state.revision;
  p = state.project || seed();
  shotId = p.shots[1]?.id || p.shots[0].id;
  clipId = p.clips.find((c) => c.shot === shotId)?.id;
  $("saveState").textContent = "已保存";
  draw();
  if (!state.project) changed();
  await poll();
  setInterval(() => poll().catch(() => {}), 3500);
  new ResizeObserver(() => {
    if (view === "canvas") fit();
  }).observe($("surface"));
}
init().catch((e) => notice(e.message));
