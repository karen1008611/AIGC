"""Run with python -m unittest discover -s tests (Playwright + Edge required)."""

import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import requests
from playwright.sync_api import sync_playwright
from media import ROOT, ffmpeg


class Provider(BaseHTTPRequestHandler):
    submissions = []

    def log_message(self, *args):
        pass

    def send(self, data, content_type="application/json"):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.end_headers()
        self.wfile.write(data if isinstance(data, bytes) else json.dumps(data).encode())

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.submissions.append((self.path, body))
        if self.path.endswith("edits"):
            self.send({"data": [{"url": self.base + "/image"}]})
        else:
            self.send({"task_id": "test-task"})

    def do_GET(self):
        if self.path == "/image":
            self.send((ROOT / "web/assets/waiting.jpg").read_bytes(), "image/jpeg")
        elif self.path == "/video":
            self.send(self.sample.read_bytes(), "video/mp4")
        else:
            self.send(
                {
                    "task": {
                        "status": "succeeded",
                        "content": {"url": self.base + "/video"},
                    }
                }
            )


class Workflow(unittest.TestCase):
    def test_edit_export_and_generate(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            Provider.submissions = []
            mock = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
            Provider.base = f"http://127.0.0.1:{mock.server_port}"
            Thread(target=mock.serve_forever, daemon=True).start()
            self.addCleanup(mock.server_close)
            self.addCleanup(mock.shutdown)
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            base = f"http://127.0.0.1:{port}"
            env = {
                **os.environ,
                "FRAME_PORT": str(port),
                "FRAME_DATA_DIR": str(work),
                "MINIMAX_BASE_URL": Provider.base,
                "MINIMAX_API_KEY": "fixture",
            }
            service = subprocess.Popen(
                [sys.executable, "server.py"],
                cwd=ROOT,
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            try:
                for _ in range(100):
                    try:
                        if requests.get(base + "/api/status", timeout=0.5).ok:
                            break
                    except requests.ConnectionError:
                        pass
                    time.sleep(0.1)
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(
                        channel=os.getenv("FRAME_TEST_BROWSER", "msedge")
                    )
                    page = browser.new_page(viewport={"width": 1400, "height": 850})
                    errors = []
                    page.on("pageerror", lambda e: errors.append(str(e)))
                    page.goto(base)
                    page.wait_for_selector(".node.hero")
                    page.click("#overview")
                    self.assertEqual(page.locator(".node").count(), 5)
                    page.click("#overview")
                    page.locator('[data-version="vAlt"]').click()
                    page.click("#replace")
                    page.fill("#newStart", "1")
                    page.click("#applyReplace")
                    page.click("#navEdit")
                    page.fill("#trimLength", "3")
                    page.fill("#caption", "雨夜")
                    page.click("#trim")
                    page.locator("#editPlayer input").fill("6")
                    page.click("#split")
                    self.assertEqual(page.locator(".clip").count(), 4)
                    audio = work / "ambient.wav"
                    with wave.open(str(audio), "wb") as f:
                        f.setparams((1, 2, 16000, 0, "NONE", ""))
                        f.writeframes(bytes(32000))
                    page.click("#addTrack")
                    page.set_input_files("#file", audio)
                    page.locator("#form .primary").click()
                    page.wait_for_selector("[data-audio]")
                    page.click("#export")
                    page.wait_for_selector("#jobRows a", timeout=120000)
                    output = (
                        work
                        / "media"
                        / page.locator("#jobRows a")
                        .first.get_attribute("href")
                        .split("/")[-1]
                    )
                    Provider.sample = output
                    info = subprocess.run(
                        [ffmpeg(), "-i", str(output)], capture_output=True
                    ).stderr.decode(errors="replace")
                    self.assertIn("1280x720", info)
                    self.assertIn("Audio: aac", info)
                    self.assertRegex(info, r"Duration: 00:00:13\.")
                    page.click("#close")
                    page.click("#upload")
                    page.set_input_files("#file", output)
                    page.locator("#form .primary").click()
                    page.wait_for_function(
                        "document.querySelectorAll('.clip').length===5"
                    )
                    page.click("#navCanvas")
                    page.locator(".clip").nth(1).click()
                    page.click("#generate")
                    page.wait_for_selector(
                        '.version:has-text("生成视频")', timeout=20000
                    )
                    page.select_option("#genMode", "image")
                    page.click("#generate")
                    page.locator('.version:has-text("生成分镜")').wait_for(
                        timeout=20000
                    )
                    page.locator('.version:has-text("生成分镜")').click()
                    page.select_option("#genMode", "frame")
                    page.click("#generate")
                    page.wait_for_function(
                        "[...document.querySelectorAll('.version')].filter(e=>e.textContent.includes('生成视频')).length===2",
                        timeout=20000,
                    )
                    submitted = Provider.submissions
                    self.assertEqual(
                        [i["role"] for i in submitted[0][1]["content"][1:]],
                        ["reference_image", "reference_image"],
                    )
                    self.assertEqual(submitted[1][0], "/v1/images/edits")
                    self.assertEqual(
                        submitted[2][1]["content"][1]["role"], "first_frame"
                    )
                    page.wait_for_function(
                        "document.getElementById('saveState').textContent==='已保存'"
                    )
                    page.reload()
                    page.wait_for_selector(".clip")
                    self.assertEqual(page.locator(".clip").count(), 5)
                    stored = requests.get(base + "/api/project").json()["project"]
                    self.assertEqual(stored["clips"][1]["start"], 1)
                    self.assertEqual(stored["clips"][1]["version"], "vAlt")
                    self.assertEqual(stored["clips"][1]["caption"], "雨夜")
                    self.assertEqual(stored["clips"][1]["length"], 1)
                    page.click("#navAssets")
                    remove = page.locator('[data-remove="person"]')
                    page.once("dialog", lambda d: d.dismiss())
                    remove.click()
                    self.assertEqual(remove.count(), 1)
                    page.once("dialog", lambda d: d.accept())
                    remove.click()
                    self.assertEqual(remove.count(), 0)
                    page.wait_for_function("document.getElementById('saveState').textContent==='已保存'")
                    page.reload()
                    page.wait_for_selector(".node.hero")
                    updated = requests.get(base + "/api/project").json()["project"]
                    self.assertNotIn("person", [a["id"] for a in updated["assets"]])
                    self.assertTrue(all("person" not in s["refs"] for s in updated["shots"]))
                    self.assertEqual(updated["clips"], stored["clips"])
                    self.assertEqual([s["versions"] for s in updated["shots"]], [s["versions"] for s in stored["shots"]])
                    page.click("#projectName")
                    page.click("#createProject")
                    page.fill("#newTitle", "空白项目")
                    page.locator("#createForm button").click()
                    page.wait_for_url("**/?project=*")
                    page.wait_for_selector(".node.hero")
                    self.assertEqual(page.locator(".clip").count(), 0)
                    page.click("#upload")
                    page.set_input_files("#file", ROOT / "web/assets/character.jpg")
                    page.locator("#form .primary").click()
                    page.wait_for_selector(".refLine img")
                    page.click("#navAssets")
                    page.locator("[data-ref]").click()
                    page.click("#cropRef")
                    area = page.locator("#cropArea").bounding_box()
                    page.mouse.move(area["x"] + 5, area["y"] + 5)
                    page.mouse.down()
                    page.mouse.move(area["x"] + 80, area["y"] + 80)
                    page.mouse.up()
                    page.click("#saveCrop")
                    page.wait_for_function(
                        "document.querySelector('#inspector').textContent.includes('局部')"
                    )
                    page.locator('.node:not(.hero) .thumb').click()
                    page.once("dialog", lambda d: d.accept())
                    page.click("#deleteRef")
                    self.assertEqual(page.locator("[data-ref]").count(), 1)
                    self.assertEqual(errors, [])
                    browser.close()
            finally:
                service.terminate()
                service.wait(timeout=10)
