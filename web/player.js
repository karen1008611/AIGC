import { esc, isVideo, num, time } from "./model.js";
export function player(root, project, clips, initial = 0) {
  const entries = clips
    .map((c) => {
      const s = project.shots.find((s) => s.id === c.shot);
      return { c, v: s?.versions.find((v) => v.id === c.version) };
    })
    .filter((e) => e.v);
  const total = num(entries.reduce((a, e) => a + e.c.length, 0));
  let pos = Math.min(initial, total),
    playing = false,
    frame = 0,
    epoch = 0,
    shown = "",
    currentMedia;
  root.innerHTML =
    '<div class="player"><span class="caption"></span></div><div class="playbar"><button aria-label="播放或暂停">▷</button><input aria-label="播放位置" type="range" min="0" max="' +
    total +
    '" step="0.04"><span class="mono"></span></div>';
  const screen = root.querySelector(".player"),
    caption = screen.firstChild,
    btn = root.querySelector("button"),
    slider = root.querySelector("input"),
    clock = root.querySelector(".mono");
  const tracks = project.audio.map((t) => ({ t, el: new Audio(t.url) }));
  function sync(el, at, volume) {
    el.volume = Math.min(1, Math.max(0, volume));
    if (
      Math.abs(el.currentTime - at) > 0.2 ||
      (!playing && Math.abs(el.currentTime - at) > 0.015)
    ) {
      try {
        el.currentTime = at;
      } catch {}
    }
    if (playing && el.paused) el.play().catch(() => {});
    if (!playing && !el.paused) el.pause();
  }
  function paint() {
    let begin = 0,
      entry;
    for (const e of entries) {
      entry = e;
      if (pos < begin + e.c.length || e === entries.at(-1)) break;
      begin += e.c.length;
    }
    if (entry) {
      const { c, v } = entry;
      if (shown !== c.id) {
        currentMedia?.pause?.();
        currentMedia?.remove();
        currentMedia = document.createElement(isVideo(v.url) ? "video" : "img");
        currentMedia.src = v.url;
        currentMedia.playsInline = true;
        screen.prepend(currentMedia);
        shown = c.id;
      }
      if (isVideo(v.url)) sync(currentMedia, c.start + pos - begin, c.volume);
      caption.textContent = c.caption;
    }
    for (const { t, el } of tracks) {
      if (pos >= t.offset && pos < t.offset + t.duration)
        sync(el, pos - t.offset, t.volume);
      else el.pause();
    }
    slider.value = pos;
    clock.textContent = time(pos) + " / " + time(total);
    btn.textContent = playing ? "Ⅱ" : "▷";
  }
  function tick() {
    pos = Math.min(total, (performance.now() - epoch) / 1000);
    if (pos >= total) playing = false;
    paint();
    if (playing) frame = requestAnimationFrame(tick);
  }
  function toggle() {
    if (!total) return;
    playing = !playing;
    if (playing) {
      if (pos >= total) pos = 0;
      epoch = performance.now() - pos * 1000;
      tick();
    } else {
      cancelAnimationFrame(frame);
      paint();
    }
  }
  btn.onclick = toggle;
  slider.oninput = () => {
    pos = Number(slider.value);
    epoch = performance.now() - pos * 1000;
    paint();
  };
  paint();
  return {
    toggle,
    position: () => pos,
    stop() {
      playing = false;
      cancelAnimationFrame(frame);
      currentMedia?.pause?.();
      tracks.forEach(({ el }) => el.pause());
    },
  };
}
