import base64
import json
import mimetypes
import os
import threading
import uuid
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

import requests
import uvicorn
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from media import DATA, MEDIA, ROOT, asset_path, render

LOCK = threading.RLock()
JOB_DIR = DATA / "jobs"
JOB_DIR.mkdir(exist_ok=True)
PROJECT = DATA / "project.json"
PROJECTS = DATA / "projects"
PROJECTS.mkdir(exist_ok=True)
load_dotenv(ROOT / ".env", override=False, encoding="utf-8-sig", interpolate=False)
API = os.environ.get("MINIMAX_BASE_URL", "https://api.minimax.io").rstrip("/")


def save(path, obj):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def update_job(job, **changes):
    with LOCK:
        job.update(changes)
        save(JOB_DIR / (job["id"] + ".json"), job)


def provider(method, route, payload=None):
    response = requests.request(
        method,
        API + route,
        json=payload,
        headers={"Authorization": "Bearer " + os.environ["MINIMAX_API_KEY"]},
        timeout=(15, 300),
    )
    if not response.ok:
        raise ValueError(
            f"MiniMax 请求失败（HTTP {response.status_code}），请检查账号区域、额度及模型权限。"
        )
    return response.json()


def download(url, suffix):
    path = MEDIA / (uuid.uuid4().hex + suffix)
    temp = path.with_suffix(".part")
    try:
        with requests.get(url, stream=True, timeout=(15, 180)) as response:
            response.raise_for_status()
            with temp.open("wb") as out:
                for chunk in response.iter_content(1024 * 1024):
                    out.write(chunk)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
    return "/media/" + path.name


def process(job):
    try:
        spec = job["spec"]
        if job["kind"] == "export":
            update_job(job, status="done", url=render(spec))
            return
        if job.get("result_url"):
            update_job(
                job,
                status="done",
                url=download(
                    job["result_url"], ".png" if job["kind"] == "image" else ".mp4"
                ),
            )
            return
        if not job.get("remote"):
            inputs = []
            for ref in spec["refs"]:
                path = asset_path(ref["url"])
                encoded = base64.b64encode(path.read_bytes()).decode()
                inputs.append(
                    "data:" + mimetypes.guess_type(path)[0] + ";base64," + encoded
                )
            prompt = (
                "；".join(f"图{i + 1}：{r['role']}" for i, r in enumerate(spec["refs"]))
                + "。"
                + spec["prompt"]
            )
            if job["kind"] == "image":
                result = provider(
                    "POST",
                    "/v1/images/edits",
                    {
                        "model": "MiniMax-H3-Image",
                        "prompt": prompt,
                        "images": [{"image_url": u} for u in inputs],
                        "response_format": "url",
                        "aspect_ratio": "16:9",
                    },
                )
                update_job(job, result_url=result["data"][0]["url"])
                url = download(job["result_url"], ".png")
                update_job(job, status="done", url=url)
                return
            content = [{"type": "text", "text": prompt}]
            content += [
                {"type": "image_url", "role": spec["mode"], "image_url": {"url": u}}
                for u in inputs
            ]
            response = provider(
                "POST",
                "/v2/video_generation",
                {
                    "model": "MiniMax-H3",
                    "content": content,
                    "duration": spec["duration"],
                    "resolution": "768P",
                    "ratio": "16:9",
                },
            )
            update_job(job, remote=str(response["task_id"]), status="running")
        import time

        while True:
            try:
                result = provider("GET", "/v2/query/video_generation/" + job["remote"])
            except requests.RequestException:
                time.sleep(15)
                continue
            result = result.get("task", result.get("data", result))
            if result["status"] == "succeeded":
                update_job(job, result_url=result["content"]["url"])
                url = download(job["result_url"], ".mp4")
                update_job(job, status="done", url=url)
                return
            if result["status"] in ("failed", "cancelled", "expired", "canceled"):
                raise ValueError("MiniMax 任务结束：" + result["status"])
            time.sleep(6)
    except Exception as error:
        msg = (
            str(error)
            if isinstance(error, ValueError)
            else "任务未完成，请检查网络、素材及模型服务。"
        )
        update_job(job, status="failed", error=msg[:550])


def launch(job):
    threading.Thread(target=process, args=(job,), daemon=True).start()


@asynccontextmanager
async def lifespan(app):
    for path in JOB_DIR.glob("*.json"):
        job = read(path)
        if job["status"] in ("running", "submitted"):
            if job.get("result_url") or (
                job.get("remote") and os.getenv("MINIMAX_API_KEY")
            ):
                launch(job)
            elif not job.get("remote"):
                update_job(
                    job,
                    status="failed",
                    error="服务在任务完成前关闭。请检查供应商任务记录后决定是否重新提交。",
                )
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)


@app.middleware("http")
async def local_only(req: Request, next_handler):
    host = req.url.hostname
    origin = req.headers.get("origin")
    if host not in ("127.0.0.1", "localhost", "[::1]", "::1") or (
        origin and urlsplit(origin).netloc != req.headers.get("host")
    ):
        return JSONResponse({"detail": "仅接受本机工作台请求"}, status_code=403)
    return await next_handler(req)


@app.get("/api/status")
def status():
    return {"configured": bool(os.getenv("MINIMAX_API_KEY"))}


def project_path(key):
    if key == "default":
        return PROJECT
    try:
        return PROJECTS / (str(uuid.UUID(key)) + ".json")
    except ValueError as exc:
        raise HTTPException(400, "无效项目编号") from exc


@app.get("/api/projects")
def projects():
    with LOCK:
        files = ([PROJECT] if PROJECT.exists() else []) + list(PROJECTS.glob("*.json"))
        return [
            {
                "key": "default" if path == PROJECT else path.stem,
                "name": read(path)["project"]["name"],
            }
            for path in files
        ]


@app.get("/api/project")
def project(key: str = "default"):
    with LOCK:
        path = project_path(key)
        return read(path) if path.exists() else {"revision": 0, "project": None}


@app.put("/api/project")
def put(body: dict, key: str = "default"):
    with LOCK:
        revision = project(key)["revision"]
        if body.get("revision") != revision:
            raise HTTPException(409, "项目已在其他页面修改，请刷新后再编辑。")
        value = body["project"]
        if not all(
            isinstance(value.get(k), list)
            for k in ("assets", "shots", "clips", "audio")
        ):
            raise HTTPException(400, "项目格式错误")
        save(project_path(key), {"revision": revision + 1, "project": value})
        return {"revision": revision + 1}


@app.post("/api/upload")
async def upload(req: Request, ext: str):
    if ext.lower() not in {
        "jpg",
        "jpeg",
        "png",
        "webp",
        "mp4",
        "webm",
        "mov",
        "mp3",
        "m4a",
        "wav",
        "ogg",
        "aac",
    }:
        raise HTTPException(400, "不支持该文件格式")
    path = MEDIA / (uuid.uuid4().hex + "." + ext.lower())
    size = 0
    try:
        with path.open("wb") as out:
            async for part in req.stream():
                size += len(part)
                if size > 512 * 1024 * 1024:
                    raise HTTPException(413, "单个素材上限为 512 MB")
                out.write(part)
        if size == 0:
            raise HTTPException(400, "空文件")
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return {"url": "/media/" + path.name}


@app.get("/api/jobs")
def jobs():
    with LOCK:
        values = [read(path) for path in JOB_DIR.glob("*.json")]
        return [
            {**j, "spec": {} if j["kind"] == "export" else j["spec"]} for j in values
        ]


@app.post("/api/jobs/{identifier}/resume")
def resume(identifier: uuid.UUID):
    path = JOB_DIR / (str(identifier) + ".json")
    with LOCK:
        if not path.exists():
            raise HTTPException(404, "任务不存在")
        job = read(path)
        if job["status"] == "failed" and (job.get("remote") or job.get("result_url")):
            update_job(job, status="running", error="")
            launch(job)
    return {"id": str(identifier)}


@app.post("/api/jobs")
def submit(body: dict):
    try:
        identifier = str(uuid.UUID(body["id"]))
        kind, spec = body["kind"], body["spec"]
        if kind not in ("image", "video", "export"):
            raise ValueError("无效任务类型")
        if kind != "export":
            if not os.getenv("MINIMAX_API_KEY"):
                raise HTTPException(409, "请先在启动服务的环境中配置 MINIMAX_API_KEY")
            refs = spec["refs"]
            if not spec["prompt"].strip() or not 1 <= len(refs) <= 9:
                raise ValueError("请填写提示词并选择 1 至 9 张参考图")
            if spec["mode"] not in ("first_frame", "reference_image") or (
                spec["mode"] == "first_frame" and len(refs) != 1
            ):
                raise ValueError("首帧模式需要一张图片")
            if not 4 <= int(spec["duration"]) <= 15:
                raise ValueError("视频时长应为 4 至 15 秒")
            for ref in refs:
                if asset_path(ref["url"]).suffix not in {
                    ".png",
                    ".jpg",
                    ".jpeg",
                    ".webp",
                }:
                    raise ValueError("请选择图片作为参考")
        elif not spec.get("clips"):
            raise ValueError("时间线为空")
    except (KeyError, ValueError, TypeError) as exc:
        raise HTTPException(400, str(exc)) from exc
    path = JOB_DIR / (identifier + ".json")
    with LOCK:
        if path.exists():
            return {"id": identifier}
        job = {"id": identifier, "kind": kind, "spec": spec, "status": "submitted"}
        save(path, job)
        launch(job)
    return {"id": identifier}


app.mount("/media", StaticFiles(directory=MEDIA), name="media")
app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="web")
if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.getenv("FRAME_PORT", "8765")))
