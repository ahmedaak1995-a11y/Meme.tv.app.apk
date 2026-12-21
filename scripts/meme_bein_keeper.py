#!/usr/bin/env python3
"""
MEME Streaming Platform — 25-Second Silent beIN Sports & DramaLive Auto-Keeper
==============================================================================
Zero external dependencies (Python 3 standard library only).

Runs silently every 25 seconds to:
  1. Connect to the DramaLive source via the local MEME backend and fetch ALL
     beIN Sports channels (36+), ALL their qualities (4K, FHD, HD, SD, LOW, DL,
     DLW, M+, HLS), and verify every hidden opaque playback link (/api/s/*).
  2. Rank servers automatically by speed (RTT ms), health, and quality.
  3. Every 3rd cycle (~75s), silently refresh Hot Now TV, Radio stations, and
     the VOD catalog (Series & Movies) so ALL DramaLive content stays automated.
  4. Save atomically to:
       - data/bein_sport_hidden.json
       - data/stream-registry.json
  5. Notify the running platform instantly via POST /api/registry/reload.

Usage:
  # Continuous 25-second keeper daemon:
  python3 scripts/meme_bein_keeper.py --interval 25

  # Single pass verification:
  python3 scripts/meme_bein_keeper.py --once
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
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
BEIN_PATH = DATA_DIR / "bein_sport_hidden.json"
REGISTRY_PATH = DATA_DIR / "stream-registry.json"
UA = "MemeBeinKeeper/1.0"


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


def get_json(url: str, timeout: float = 20.0) -> Optional[Any]:
    req = urllib.request.Request(url, headers={"User-Agent": UA}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception:
        return None


def post_json(
    url: str,
    payload: Optional[Dict[str, Any]] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 10.0,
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


def probe_opaque_stream(app_url: str, proxied_path: str, timeout: float = 2.4) -> Optional[int]:
    if not proxied_path.startswith("/api/s/"):
        return None
    req = urllib.request.Request(
        f"{app_url}{proxied_path}",
        headers={"User-Agent": UA, "Range": "bytes=0-1024"},
        method="GET",
    )
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            code = getattr(resp, "status", 200)
            chunk = resp.read(256)
            if 200 <= code < 300 and chunk:
                return int((time.monotonic() - t0) * 1000)
    except Exception:
        return None
    return None


def score_server(src: Dict[str, Any]) -> int:
    score = 40
    st = str(src.get("status") or "")
    if st == "verified":
        score += 42
    elif st == "embed":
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
        else:
            score += 1
    if str(src.get("format") or "") == "hls":
        score += 4
    return max(0, min(100, score))


def build_sig(sources: List[Dict[str, Any]]) -> str:
    s = ";;".join(
        f"{x.get('tag', '')}|{x.get('format', '')}|{x.get('status', '')}|{x.get('proxiedUrl', '')}"
        for x in sources
    )
    return hashlib.sha1(s.encode("utf-8")).hexdigest()[:16]


def refresh_bein_cycle(app_url: str, fg_code: str, token: str, workers: int) -> Dict[str, Any]:
    ch_resp = get_json(
        f"{app_url}/api/channels?topic=bein_sport&type=tv&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
        timeout=18.0,
    )
    channels = (ch_resp or {}).get("channels") or []

    existing_reg: Dict[str, Any] = {}
    changed_total = 0
    if REGISTRY_PATH.exists():
        try:
            old = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
            if isinstance(old, dict):
                existing_reg = dict(old.get("entries") or {})
                changed_total = int(old.get("changedCount") or 0)
        except Exception:
            pass

    bein_out: List[Dict[str, Any]] = []
    changed_now = 0
    verified_total = 0
    lock = threading.Lock()

    def worker(ch: Dict[str, Any]) -> None:
        nonlocal changed_now, changed_total, verified_total
        cid = str(ch.get("id") or "").strip()
        if not cid:
            return
        st = get_json(
            f"{app_url}/api/channel/{urllib.parse.quote(cid, safe='')}/streams"
            f"?type=tv&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
            timeout=20.0,
        ) or {}
        raw_sources = st.get("sources") or []
        ts = now_iso()
        ranked: List[Dict[str, Any]] = []

        for src in raw_sources:
            if not isinstance(src, dict):
                continue
            item = dict(src)
            p_url = str(item.get("proxiedUrl") or "")
            if p_url.startswith("/api/s/"):
                item["streamHidden"] = True
                rtt = probe_opaque_stream(app_url, p_url)
                if rtt is not None:
                    item["latencyMs"] = rtt
                    item["status"] = "verified"
            item["healthScore"] = score_server(item)
            item["verifiedAt"] = ts
            if item.get("status") == "verified":
                with lock:
                    verified_total += 1
            ranked.append(item)

        ranked.sort(
            key=lambda s: (int(s.get("healthScore") or 0), -int(s.get("latencyMs") or 9999)),
            reverse=True,
        )
        for idx, s in enumerate(ranked):
            s["label"] = f"سيرفر {idx + 1} · {s.get('tag') or 'HLS'}"

        sig = build_sig(ranked)
        with lock:
            prev = existing_reg.get(cid)
            if not prev or prev.get("signature") != sig:
                changed_now += 1
                changed_total += 1
            existing_reg[cid] = {
                "key": cid,
                "kind": "channel",
                "name": str(ch.get("name") or cid),
                "signature": sig,
                "updatedAt": ts,
                "sources": ranked,
            }
            bein_out.append(
                {
                    "id": cid,
                    "name": str(ch.get("name") or cid),
                    "logoUrl": str(ch.get("logoUrl") or ""),
                    "serversCount": len(ranked),
                    "servers": [
                        {
                            "label": s.get("label", ""),
                            "tag": s.get("tag", ""),
                            "format": s.get("format", ""),
                            "status": s.get("status", ""),
                            "latencyMs": s.get("latencyMs"),
                            "healthScore": s.get("healthScore"),
                            "streamHidden": bool(s.get("streamHidden")),
                            "proxiedUrl": s.get("proxiedUrl", ""),
                        }
                        for s in ranked
                    ],
                }
            )

    if channels:
        with concurrent.futures.ThreadPoolExecutor(max_workers=max(2, min(workers, 6))) as ex:
            list(ex.map(worker, channels))

    ts_done = now_iso()
    atomic_write_json(
        REGISTRY_PATH,
        {
            "version": 1,
            "updatedAt": ts_done,
            "changedCount": changed_total,
            "entries": existing_reg,
        },
    )
    atomic_write_json(
        BEIN_PATH,
        {
            "topic": "bein_sport",
            "fgCode": fg_code,
            "streamHidden": True,
            "totalChannels": len(bein_out),
            "channelsWithServers": sum(1 for c in bein_out if c["serversCount"] > 0),
            "totalServers": sum(c["serversCount"] for c in bein_out),
            "verifiedServers": verified_total,
            "updatedAt": ts_done,
            "channels": bein_out,
        },
    )

    headers: Dict[str, str] = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    reload_resp = post_json(f"{app_url}/api/registry/reload", payload={}, headers=headers)
    return {
        "ok": True,
        "channels": len(bein_out),
        "withServers": sum(1 for c in bein_out if c["serversCount"] > 0),
        "totalServers": sum(c["serversCount"] for c in bein_out),
        "verifiedServers": verified_total,
        "changed": changed_now,
        "reloaded": isinstance(reload_resp, dict) and bool(reload_resp.get("ok")),
        "updatedAt": ts_done,
    }


def silent_full_content_ping(app_url: str, fg_code: str) -> None:
    """Silently keep TV, Radio, and VOD catalogs warm every ~75s (every 3rd cycle)."""
    q = urllib.parse.quote(fg_code)
    get_json(f"{app_url}/api/topics?type=tv&fgCode={q}&lang=ar", timeout=12.0)
    get_json(f"{app_url}/api/topics?type=radio&fgCode={q}&lang=ar", timeout=12.0)
    get_json(f"{app_url}/api/vod/topics?fgCode={q}&lang=ar", timeout=12.0)


def main() -> int:
    parser = argparse.ArgumentParser(description="MEME 25-Second beIN Sports & DramaLive Keeper")
    parser.add_argument("--app-url", default="http://127.0.0.1:3000", help="Main MEME server URL")
    parser.add_argument("--fg-code", default="232425", help="DramaLive activation code")
    parser.add_argument("--interval", type=int, default=25, help="Refresh interval in seconds (default 25)")
    parser.add_argument("--workers", type=int, default=5, help="Concurrent worker threads")
    parser.add_argument("--token", default="", help="Optional admin Bearer token for remote reload")
    parser.add_argument("--once", action="store_true", help="Run a single cycle and exit")
    args = parser.parse_args()

    app_url = args.app_url.rstrip("/")
    interval = max(15, args.interval)

    if args.once:
        res = refresh_bein_cycle(app_url, args.fg_code, args.token, args.workers)
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0

    stop_event = threading.Event()

    def handle_stop(_signum: int, _frame: Any) -> None:
        stop_event.set()

    signal.signal(signal.SIGINT, handle_stop)
    signal.signal(signal.SIGTERM, handle_stop)

    cycle = 0
    print(f"[BEIN-KEEPER] started (interval={interval}s, app={app_url})", flush=True)
    while not stop_event.is_set():
        cycle += 1
        t0 = time.monotonic()
        try:
            res = refresh_bein_cycle(app_url, args.fg_code, args.token, args.workers)
            if cycle % 3 == 1:
                silent_full_content_ping(app_url, args.fg_code)
            elapsed = round(time.monotonic() - t0, 1)
            print(
                f"[BEIN-KEEPER] cycle={cycle} ch={res['channels']} ok={res['withServers']} "
                f"srv={res['totalServers']} verified={res['verifiedServers']} "
                f"changed={res['changed']} reloaded={res['reloaded']} time={elapsed}s",
                flush=True,
            )
        except Exception as exc:
            print(f"[BEIN-KEEPER] error={exc}", flush=True)

        wait_left = max(2.0, interval - (time.monotonic() - t0))
        stop_event.wait(wait_left)

    return 0


if __name__ == "__main__":
    sys.exit(main())
