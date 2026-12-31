from pathlib import Path
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("FRAME_DATA_DIR", ROOT / "data")).resolve()
MEDIA = DATA / "media"
MEDIA.mkdir(parents=True, exist_ok=True)


def asset_path(url):
    match = re.fullmatch(
        r"/(assets|media)/([A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp|mp4|webm|mov|mp3|m4a|wav|ogg|aac))",
        str(url),
    )
    if not match:
        raise ValueError("无效的素材地址")
    path = (ROOT / "web" / "assets" if match[1] == "assets" else MEDIA) / match[2]
    if not path.is_file():
        raise ValueError("素材文件不存在")
    return path


def ffmpeg():
    installed = shutil.which("ffmpeg")
    if installed:
        return installed
    if str(ROOT / ".runtime") not in sys.path:
        sys.path.insert(0, str(ROOT / ".runtime"))
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def run(args):
    result = subprocess.run(
        [
            ffmpeg(),
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            *map(str, args),
        ],
        capture_output=True,
        timeout=900,
    )
    if result.returncode:
        raise ValueError(
            "媒体处理失败：" + result.stderr.decode(errors="replace")[-450:]
        )


def has_audio(path):
    result = subprocess.run(
        [ffmpeg(), "-hide_banner", "-i", str(path)], capture_output=True, timeout=30
    )
    return b"Audio:" in result.stderr


def caption_image(text, dest):
    fonts = [
        os.getenv("FRAME_FONT"),
        "C:/Windows/Fonts/msyh.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/System/Library/Fonts/PingFang.ttc",
        "DejaVuSans.ttf",
    ]
    for path in filter(None, fonts):
        try:
            font = ImageFont.truetype(path, 34)
            break
        except OSError:
            continue
    else:
        font = ImageFont.load_default(size=34)
    image = Image.new("RGBA", (1280, 720))
    ImageDraw.Draw(image).multiline_text(
        (640, 666),
        text,
        anchor="mm",
        align="center",
        font=font,
        fill="white",
        stroke_width=2,
        stroke_fill="black",
    )
    image.save(dest)


def render(project):
    clips = project["clips"]
    if not clips:
        raise ValueError("请先将镜头加入时间线")
    output = MEDIA / (uuid.uuid4().hex + ".mp4")
    with tempfile.TemporaryDirectory(dir=DATA) as tmp:
        work = Path(tmp)
        parts = []
        total = 0
        for index, clip in enumerate(clips):
            shot = next(s for s in project["shots"] if s["id"] == clip["shot"])
            version = next(v for v in shot["versions"] if v["id"] == clip["version"])
            path = asset_path(version["url"])
            start, duration = float(clip["start"]), float(clip["length"])
            if not 0 < duration <= 3600 or not 0 <= start <= 86400:
                raise ValueError("剪辑时长无效")
            total += duration
            still = path.suffix in {".png", ".jpg", ".jpeg", ".webp"}
            args = (["-loop", "1", "-framerate", "25"] if still else ["-ss", start]) + [
                "-i",
                path,
            ]
            video = "[0:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,format=yuv420p"
            next_input = 1
            if clip.get("caption"):
                caption_image(clip["caption"], work / "caption.png")
                args += ["-i", work / "caption.png"]
                video += "[base];[base][1:v]overlay=format=auto,format=yuv420p"
                next_input += 1
            if still or not has_audio(path):
                args += ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
                audio = f"{next_input}:a"
            else:
                audio = "0:a:0"
            part = work / f"{index:04}.mp4"
            run(
                args
                + [
                    "-filter_complex",
                    video + "[v]",
                    "-map",
                    "[v]",
                    "-map",
                    audio,
                    "-af",
                    f"volume={float(clip.get('volume', 1))},apad",
                    "-t",
                    duration,
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-ar",
                    "48000",
                    "-ac",
                    "2",
                    part,
                ]
            )
            parts.append(part)
        manifest = work / "parts.txt"
        manifest.write_text(
            "".join(f"file '{p.name}'\n" for p in parts), encoding="utf-8"
        )
        tracks = project.get("audio", [])
        args = ["-f", "concat", "-safe", "1", "-i", manifest]
        if tracks:
            streams = ["[0:a]"]
            filters = []
            for number, track in enumerate(tracks, 1):
                args += ["-i", asset_path(track["url"])]
                delay = int(max(0, float(track["offset"])) * 1000)
                filters.append(
                    f"[{number}:a]volume={float(track['volume'])},adelay={delay}:all=1[a{number}]"
                )
                streams.append(f"[a{number}]")
            filters.append(
                "".join(streams)
                + f"amix=inputs={len(streams)}:normalize=0:duration=first[a]"
            )
            args += [
                "-filter_complex",
                ";".join(filters),
                "-map",
                "0:v",
                "-map",
                "[a]",
                "-c:v",
                "copy",
                "-c:a",
                "aac",
            ]
        else:
            args += ["-c", "copy"]
        run(args + ["-t", total, "-movflags", "+faststart", work / "result.mp4"])
        (work / "result.mp4").replace(output)
    return "/media/" + output.name
