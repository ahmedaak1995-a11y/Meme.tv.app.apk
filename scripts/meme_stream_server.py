#!/usr/bin/env python3
"""
MEME Streaming Platform — Autonomous Python Stream, Server & Player Harvester Server
====================================================================================
Zero external dependencies (Python 3 standard library only).

Runs silently in the background to:
  1. Harvest all live channel servers & players (beIN Sports + Hot Now + Arabic Sport)
     plus verify responsiveness & measure RTT latency.
  2. Automatically detect the optimal player engine (`official`, `shaka`, `native`,
     `iframe`, `audio`) and quality tier (`4k`, `fhd`, `hd`, `sd`, `low`, `auto`).
  3. Rank every server by speed, verified health, and quality.
  4. Detect upstream changes (SHA-256 signature diff) and persist them atomically to:
     data/stream-registry.json (all live stream URLs remain hidden behind /api/s/*).
  5. Notify the main web app immediately via POST /api/registry/reload so updates merge
     automatically with zero downtime or manual refresh.
  6. Expose local status/control endpoints:
       GET  /health
       GET  /stats
       GET  /registry
       GET  /verify/<channel_id>
       POST /refresh

Usage:
  # Run one immediate harvest cycle and exit (great for cron/testing):
  python3 scripts/meme_stream_server.py --once

  # Run continuously as a background server on 127.0.0.1:8787 (refreshes every 120s):
  python3 scripts/meme_stream_server.py --port 8787 --interval 120
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import json
import os
import signal
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
REGISTRY_PATH = DATA_DIR / "stream-registry.json"

DEFAULT_TOPICS = ("bein_sport", "hot_now", "arabic_sport")
UA = "MemeStreamHarvester/1.0"


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
        os.replace(tmp_name, path)
    except Exception:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
        raise


def detect_engine(src: Dict[str, Any]) -> str:
    fmt = str(src.get("format") or "").lower()
    if fmt == "audio":
        return "audio"
    if fmt == "iframe":
        return "iframe"
    if fmt == "dash" or src.get("clearKey"):
        return "shaka"
    if fmt == "direct":
        return "native"
    return "official"


def classify_quality(src: Dict[str, Any]) -> str:
    merged = f"{src.get('tag', '')} {src.get('label', '')}".upper()
    if "4K" in merged or "2160" in merged or "UHD" in merged:
        return "4k"
    if "FHD" in merged or "1080" in merged:
        return "fhd"
    if "LOW" in merged or "240" in merged or "360" in merged or "144" in merged:
        return "low"
    if "SD" in merged or "480" in merged:
        return "sd"
    if "HD" in merged or "720" in merged:
        return "hd"
    return "auto"


def compute_health_score(src: Dict[str, Any]) -> int:
    score = 40
    status = str(src.get("status") or "")
    if status == "verified":
        score += 42
    elif status == "embed":
        score += 24
    else:
        score += 10

    lat = src.get("latencyMs")
    if isinstance(lat, (int, float)) and lat >= 0:
        if lat <= 120:
            score += 14
        elif lat <= 300:
            score += 10
        elif lat <= 700:
            score += 6
        elif lat <= 1500:
            score += 2
        else:
            score -= 6

    tier = str(src.get("qualityTier") or classify_quality(src))
    tier_bonus = {"4k": 5, "fhd": 5, "hd": 4, "sd": 3, "low": 2, "auto": 3}
    score += tier_bonus.get(tier, 3)

    fmt = str(src.get("format") or "")
    if fmt == "hls":
        score += 4
    elif fmt == "dash":
        score += 3
    return max(0, min(100, int(round(score))))


def build_signature(sources: List[Dict[str, Any]]) -> str:
    joined = ";;".join(
        f"{s.get('tag', '')}|{s.get('format', '')}|{s.get('engine', '')}|{s.get('status', '')}|{s.get('proxiedUrl', '')}"
        for s in sources
    )
    return hashlib.sha1(joined.encode("utf-8")).hexdigest()[:16]


def http_get_json(url: str, timeout: float = 18.0) -> Optional[Any]:
    req = urllib.request.Request(url, headers={"User-Agent": UA}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception:
        return None


def http_post_json(
    url: str,
    payload: Optional[Dict[str, Any]] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 12.0,
) -> Optional[Any]:
    body = json.dumps(payload or {}).encode("utf-8")
    req_headers = {"User-Agent": UA, "Content-Type": "application/json"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=body, headers=req_headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw else {}
    except Exception:
        return None


def quick_probe_hidden_proxy(app_url: str, proxied_path: str, timeout: float = 2.6) -> Optional[int]:
    if not proxied_path or not proxied_path.startswith("/api/s/"):
        return None
    url = f"{app_url}{proxied_path}"
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Range": "bytes=0-1024"}, method="GET")
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = getattr(resp, "status", 200)
            chunk = resp.read(512)
            rtt_ms = int((time.monotonic() - t0) * 1000)
            if 200 <= status < 300 and len(chunk) > 0:
                return rtt_ms
    except Exception:
        return None
    return None


class StreamHarvesterState:
    def __init__(self, app_url: str, fg_code: str, token: str, workers: int) -> None:
        self.app_url = app_url.rstrip("/")
        self.fg_code = fg_code
        self.token = token
        self.workers = max(2, min(workers, 6))
        self.lock = threading.Lock()
        self.running_sweep = False
        self.sweep_count = 0
        self.last_sweep_at = ""
        self.last_changed = 0
        self.entries: Dict[str, Dict[str, Any]] = {}
        self.changed_total = 0
        self._load_existing()

    def _load_existing(self) -> None:
        if not REGISTRY_PATH.exists():
            return
        try:
            raw = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and isinstance(raw.get("entries"), dict):
                self.entries = raw["entries"]
                self.changed_total = int(raw.get("changedCount") or 0)
                self.last_sweep_at = str(raw.get("updatedAt") or "")
        except Exception:
            pass

    def _enrich_and_rank(self, sources: List[Dict[str, Any]], probe_proxy: bool) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        ts = now_iso()
        for src in sources:
            if not isinstance(src, dict):
                continue
            item = dict(src)
            item["engine"] = detect_engine(item)
            item["qualityTier"] = classify_quality(item)
            item["streamHidden"] = True if str(item.get("proxiedUrl", "")).startswith("/api/s/") else item.get("streamHidden", False)
            if probe_proxy and str(item.get("proxiedUrl", "")).startswith("/api/s/"):
                rtt = quick_probe_hidden_proxy(self.app_url, str(item["proxiedUrl"]))
                if rtt is not None:
                    item["latencyMs"] = rtt
                    item["status"] = "verified"
            item["healthScore"] = compute_health_score(item)
            item["verifiedAt"] = ts
            out.append(item)

        out.sort(
            key=lambda s: (int(s.get("healthScore") or 0), -int(s.get("latencyMs") or 9999)),
            reverse=True,
        )
        for idx, s in enumerate(out):
            tag = s.get("tag") or str(s.get("qualityTier") or s.get("format") or "HLS").upper()
            s["label"] = f"سيرفر {idx + 1} · {tag}"
        return out

    def verify_channel(self, channel_id: str, name: str = "", force_refresh: bool = False) -> Dict[str, Any]:
        refresh_q = "&refresh=1" if force_refresh else ""
        url = (
            f"{self.app_url}/api/channel/{urllib.parse.quote(channel_id, safe='')}/streams"
            f"?type=tv&fgCode={urllib.parse.quote(self.fg_code)}&lang=ar{refresh_q}"
        )
        data = http_get_json(url, timeout=28.0) or {}
        raw_sources = data.get("sources") or []
        ranked = self._enrich_and_rank(raw_sources, probe_proxy=True)
        sig = build_signature(ranked)
        ch_name = name or str((data.get("channel") or {}).get("name") or channel_id)
        ts = now_iso()

        with self.lock:
            prev = self.entries.get(channel_id)
            changed = not prev or prev.get("signature") != sig
            entry = {
                "key": channel_id,
                "kind": "channel",
                "name": ch_name,
                "signature": sig,
                "updatedAt": ts,
                "sources": ranked,
            }
            self.entries[channel_id] = entry
            if changed:
                self.changed_total += 1
        return {"changed": changed, "entry": entry}

    def save_and_notify(self) -> bool:
        with self.lock:
            payload = {
                "version": 1,
                "updatedAt": now_iso(),
                "changedCount": self.changed_total,
                "entries": dict(self.entries),
            }
        atomic_write_json(REGISTRY_PATH, payload)
        headers: Dict[str, str] = {}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        resp = http_post_json(f"{self.app_url}/api/registry/reload", payload={}, headers=headers, timeout=10.0)
        return isinstance(resp, dict) and bool(resp.get("ok"))

    def run_sweep(self, topics: List[str], force_refresh: bool = False, max_channels: int = 45) -> Dict[str, Any]:
        with self.lock:
            if self.running_sweep:
                return {"skipped": True, "reason": "sweep_in_progress"}
            self.running_sweep = True

        try:
            channels: List[Dict[str, str]] = []
            seen = set()
            for topic in topics:
                data = http_get_json(
                    f"{self.app_url}/api/channels?topic={urllib.parse.quote(topic)}&type=tv"
                    f"&fgCode={urllib.parse.quote(self.fg_code)}&lang=ar",
                    timeout=20.0,
                )
                for ch in (data or {}).get("channels") or []:
                    cid = str(ch.get("id") or "").strip()
                    if not cid or cid in seen:
                        continue
                    seen.add(cid)
                    channels.append({"id": cid, "name": str(ch.get("name") or cid)})
                    if len(channels) >= max_channels:
                        break
                if len(channels) >= max_channels:
                    break

            changed_now = 0
            verified_now = 0
            if channels:
                def worker(ch: Dict[str, str]) -> Dict[str, Any]:
                    return self.verify_channel(ch["id"], ch["name"], force_refresh=force_refresh)

                with concurrent.futures.ThreadPoolExecutor(max_workers=self.workers) as ex:
                    for res in ex.map(worker, channels):
                        verified_now += 1
                        if res.get("changed"):
                            changed_now += 1

            reloaded = self.save_and_notify()
            ts = now_iso()
            with self.lock:
                self.sweep_count += 1
                self.last_sweep_at = ts
                self.last_changed = changed_now
            return {
                "ok": True,
                "channelsScanned": verified_now,
                "changedEntries": changed_now,
                "serverReloaded": reloaded,
                "updatedAt": ts,
            }
        finally:
            with self.lock:
                self.running_sweep = False

    def stats(self) -> Dict[str, Any]:
        with self.lock:
            total_servers = sum(len(e.get("sources") or []) for e in self.entries.values())
            healthy = sum(
                1
                for e in self.entries.values()
                for s in (e.get("sources") or [])
                if int(s.get("healthScore") or 0) >= 55 or s.get("status") == "verified"
            )
            return {
                "ok": True,
                "appUrl": self.app_url,
                "fgCode": self.fg_code,
                "runningSweep": self.running_sweep,
                "sweepCount": self.sweep_count,
                "totalEntries": len(self.entries),
                "totalServers": total_servers,
                "healthyServers": healthy,
                "changedTotal": self.changed_total,
                "lastChanged": self.last_changed,
                "lastSweepAt": self.last_sweep_at,
            }


def make_handler(state: StreamHarvesterState, topics: List[str], max_channels: int):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            # Keep server silent and clean
            return

        def _send_json(self, code: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            if path == "/health":
                self._send_json(200, {"ok": True, "service": "meme-stream-server"})
                return
            if path == "/stats":
                self._send_json(200, state.stats())
                return
            if path == "/registry":
                with state.lock:
                    self._send_json(
                        200,
                        {
                            "updatedAt": state.last_sweep_at,
                            "totalEntries": len(state.entries),
                            "entries": dict(state.entries),
                        },
                    )
                return
            if path.startswith("/verify/"):
                cid = urllib.parse.unquote(path[len("/verify/") :]).strip()
                if not cid:
                    self._send_json(400, {"error": "invalid_channel_id"})
                    return
                res = state.verify_channel(cid, force_refresh=True)
                state.save_and_notify()
                self._send_json(200, res)
                return
            self._send_json(404, {"error": "not_found"})

        def do_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path.rstrip("/") == "/refresh":
                res = state.run_sweep(topics, force_refresh=True, max_channels=max_channels)
                self._send_json(200, res)
                return
            self._send_json(404, {"error": "not_found"})

    return Handler


def main() -> int:
    parser = argparse.ArgumentParser(description="MEME Autonomous Python Stream Harvester Server")
    parser.add_argument("--app-url", default="http://127.0.0.1:3000", help="Main MEME server URL")
    parser.add_argument("--fg-code", default="232425", help="Upstream activation code")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host for Python server")
    parser.add_argument("--port", type=int, default=8787, help="Bind port for Python server")
    parser.add_argument("--interval", type=int, default=120, help="Silent auto-sweep interval (seconds)")
    parser.add_argument("--workers", type=int, default=4, help="Concurrent worker threads")
    parser.add_argument("--max-channels", type=int, default=45, help="Max channels scanned per sweep")
    parser.add_argument("--topics", default=",".join(DEFAULT_TOPICS), help="Comma-separated channel topics")
    parser.add_argument("--token", default="", help="Optional admin Bearer token for remote reload")
    parser.add_argument("--once", action="store_true", help="Run a single sweep cycle and exit")
    args = parser.parse_args()

    topics = [t.strip() for t in args.topics.split(",") if t.strip()] or list(DEFAULT_TOPICS)
    state = StreamHarvesterState(args.app_url, args.fg_code, args.token, args.workers)

    if args.once:
        res = state.run_sweep(topics, force_refresh=False, max_channels=args.max_channels)
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0

    stop_event = threading.Event()

    def background_loop() -> None:
        while not stop_event.is_set():
            try:
                res = state.run_sweep(topics, force_refresh=False, max_channels=args.max_channels)
                print(
                    f"[MEME-HARVESTER] sweep={state.sweep_count} "
                    f"scanned={res.get('channelsScanned', 0)} "
                    f"changed={res.get('changedEntries', 0)} "
                    f"reloaded={res.get('serverReloaded', False)}",
                    flush=True,
                )
            except Exception as exc:
                print(f"[MEME-HARVESTER] error={exc}", flush=True)
            stop_event.wait(max(30, args.interval))

    server = ThreadingHTTPServer(
        (args.host, args.port),
        make_handler(state, topics, args.max_channels),
    )

    def handle_stop(_signum: int, _frame: Any) -> None:
        stop_event.set()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, handle_stop)
    signal.signal(signal.SIGTERM, handle_stop)

    thread = threading.Thread(target=background_loop, daemon=True)
    thread.start()
    print(f"MEME Python Stream Server listening on http://{args.host}:{args.port} (interval={args.interval}s)", flush=True)
    try:
        server.serve_forever()
    finally:
        stop_event.set()
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
