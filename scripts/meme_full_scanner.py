#!/usr/bin/env python3
"""
MEME Streaming Platform — Full Live Protocol + Episode & VOD Host Scanner
==========================================================================
Zero external dependencies (Python 3 standard library only).

Pass 1 — Live TV Protocol & Quality Scanner:
  Scans all requested live topics (default: bein_sport, hot_now, arabic_sport),
  verifies every hidden proxy server (/api/s/*), measures RTT latency, and classifies
  ALL live protocols & quality tiers:
    HLS, M+, DL, DLW, 4K, FHD, HD, SD, LOW, M3U, M3U8, IPTV, LIVESTREAM, DASH
  Saves atomically to:
    - data/stream-registry.json
    - data/live-protocol-report.json

Pass 2 — Series/Movies Episodes & Multi-Host Scanner:
  Scans VOD topics, stores all series episodes + their working servers and all movies
  + their working servers, recognizing every major host:
    MP4, MP5, RTY, VO, VS, VOE, MIXDR, UQ, VM, AF, VR, OK, DD, ST, SB
  Saves atomically to:
    - data/vod-episodes-registry.json

Auto-Merge:
  Notifies the live MEME platform immediately via:
    POST /api/registry/reload
    POST /api/episodes/registry/reload

Usage:
  # Single complete scan:
  python3 scripts/meme_full_scanner.py --once

  # Continuous silent auto-updater (every 180 seconds):
  python3 scripts/meme_full_scanner.py --daemon --interval 180

  # Deep scan (more channels, shows, and episodes):
  python3 scripts/meme_full_scanner.py --once --max-channels 60 --max-shows 20 --max-episodes 10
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
from typing import Any, Dict, List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
STREAM_REGISTRY_PATH = DATA_DIR / "stream-registry.json"
VOD_REGISTRY_PATH = DATA_DIR / "vod-episodes-registry.json"
LIVE_REPORT_PATH = DATA_DIR / "live-protocol-report.json"

UA = "MemeFullScanner/1.0"
DEFAULT_LIVE_TOPICS = ("bein_sport", "hot_now", "arabic_sport")

LIVE_PROTOCOL_KEYS = (
    "HLS", "M+", "DL", "DLW", "4K", "FHD", "HD", "SD", "LOW",
    "M3U", "M3U8", "IPTV", "LIVESTREAM", "DASH", "YT", "FM", "WEB",
)

VOD_HOST_KEYS = (
    "MP4", "MP5", "RTY", "VO", "VS", "VOE", "MIXDR", "UQ", "VM", "AF",
    "VR", "OK", "DD", "ST", "SB",
)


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


def http_get_json(url: str, timeout: float = 22.0) -> Optional[Any]:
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


def probe_hidden_proxy(app_url: str, proxied_path: str, timeout: float = 2.6) -> Optional[int]:
    if not proxied_path or not proxied_path.startswith("/api/s/"):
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
            chunk = resp.read(512)
            if 200 <= code < 300 and chunk:
                return int((time.monotonic() - t0) * 1000)
    except Exception:
        return None
    return None


def classify_live_protocol(src: Dict[str, Any]) -> str:
    tag = str(src.get("tag") or "").upper()
    label = str(src.get("label") or "").upper()
    fmt = str(src.get("format") or "").upper()
    merged = f"{tag} {label} {fmt}"
    if "4K" in merged or "2160" in merged or "UHD" in merged:
        return "4K"
    if "FHD" in merged or "1080" in merged:
        return "FHD"
    if "M+" in merged or "+M" in merged or src.get("clearKey"):
        return "M+"
    if "DLW" in merged:
        return "DLW"
    if "DL" in merged:
        return "DL"
    if "LOW" in merged or "360" in merged or "240" in merged:
        return "LOW"
    if "SD" in merged or "480" in merged:
        return "SD"
    if "HD" in merged or "720" in merged:
        return "HD"
    if "IPTV" in merged:
        return "IPTV"
    if "LIVESTREAM" in merged or "LIVE" in merged:
        return "LIVESTREAM"
    if "M3U8" in merged:
        return "M3U8"
    if "M3U" in merged:
        return "M3U"
    if "DASH" in merged or fmt == "DASH":
        return "DASH"
    if tag in ("YT", "FM", "WEB"):
        return tag
    return "HLS"


def classify_vod_host(src: Dict[str, Any]) -> str:
    tag = str(src.get("tag") or "").upper().strip()
    if tag in VOD_HOST_KEYS:
        return tag
    url = str(src.get("proxiedUrl") or src.get("url") or "").lower()
    mapping = [
        ("vidmoly", "VM"),
        ("vidspeed", "VS"),
        ("vidfast", "VS"),
        ("voe.sx", "VOE"),
        ("voe.", "VOE"),
        ("mixdrop", "MIXDR"),
        ("mixdr", "MIXDR"),
        ("uqload", "UQ"),
        ("mp5plus", "MP5"),
        (".mp5", "MP5"),
        ("mp4plus", "MP4"),
        ("mp4upload", "MP4"),
        (".mp4", "MP4"),
        ("rty", "RTY"),
        ("vidoba", "VO"),
        ("vidaraa", "VR"),
        ("anafast", "AF"),
        ("ok.ru", "OK"),
        ("dood", "DD"),
        ("streamtape", "ST"),
        ("streamsb", "SB"),
    ]
    for needle, code in mapping:
        if needle in url:
            return code
    return tag or str(src.get("format") or "VOD").upper()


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


def compute_score(src: Dict[str, Any]) -> int:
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
    return max(0, min(100, int(round(score))))


def build_sig(sources: List[Dict[str, Any]]) -> str:
    joined = ";;".join(
        f"{s.get('tag', '')}|{s.get('format', '')}|{s.get('engine', '')}|{s.get('status', '')}|{s.get('proxiedUrl', '')}"
        for s in sources
    )
    return hashlib.sha1(joined.encode("utf-8")).hexdigest()[:16]


def scan_live_protocols(
    app_url: str,
    fg_code: str,
    topics: List[str],
    max_channels: int,
    workers: int,
) -> Dict[str, Any]:
    print(f"[1/2] فحص جميع السيرفرات والبروتوكولات المباشرة ({', '.join(topics)})...")
    existing_entries: Dict[str, Any] = {}
    changed_total = 0
    if STREAM_REGISTRY_PATH.exists():
        try:
            old = json.loads(STREAM_REGISTRY_PATH.read_text(encoding="utf-8"))
            if isinstance(old, dict):
                existing_entries = dict(old.get("entries") or {})
                changed_total = int(old.get("changedCount") or 0)
        except Exception:
            pass

    channels: List[Dict[str, str]] = []
    seen = set()
    for topic in topics:
        data = http_get_json(
            f"{app_url}/api/channels?topic={urllib.parse.quote(topic)}&type=tv"
            f"&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
            timeout=20.0,
        )
        for ch in (data or {}).get("channels") or []:
            cid = str(ch.get("id") or "").strip()
            if not cid or cid in seen:
                continue
            seen.add(cid)
            channels.append({"id": cid, "name": str(ch.get("name") or cid), "topic": topic})
            if len(channels) >= max_channels:
                break
        if len(channels) >= max_channels:
            break

    protocol_counts: Dict[str, int] = {k: 0 for k in LIVE_PROTOCOL_KEYS}
    verified_servers = 0
    total_servers = 0
    changed_now = 0
    lock = threading.Lock()

    def worker(ch: Dict[str, str]) -> None:
        nonlocal verified_servers, total_servers, changed_now, changed_total
        st = http_get_json(
            f"{app_url}/api/channel/{urllib.parse.quote(ch['id'], safe='')}/streams"
            f"?type=tv&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
            timeout=26.0,
        ) or {}
        raw_sources = st.get("sources") or []
        enriched: List[Dict[str, Any]] = []
        ts = now_iso()

        for src in raw_sources:
            if not isinstance(src, dict):
                continue
            item = dict(src)
            proto = classify_live_protocol(item)
            item["engine"] = detect_engine(item)
            if str(item.get("proxiedUrl", "")).startswith("/api/s/"):
                item["streamHidden"] = True
                rtt = probe_hidden_proxy(app_url, str(item["proxiedUrl"]))
                if rtt is not None:
                    item["latencyMs"] = rtt
                    item["status"] = "verified"
            item["healthScore"] = compute_score(item)
            item["verifiedAt"] = ts
            enriched.append(item)

            with lock:
                protocol_counts[proto] = protocol_counts.get(proto, 0) + 1
                total_servers += 1
                if item.get("status") == "verified":
                    verified_servers += 1

        enriched.sort(
            key=lambda s: (int(s.get("healthScore") or 0), -int(s.get("latencyMs") or 9999)),
            reverse=True,
        )
        for idx, s in enumerate(enriched):
            s["label"] = f"سيرفر {idx + 1} · {s.get('tag') or 'HLS'}"

        sig = build_sig(enriched)
        with lock:
            prev = existing_entries.get(ch["id"])
            if not prev or prev.get("signature") != sig:
                changed_now += 1
                changed_total += 1
            existing_entries[ch["id"]] = {
                "key": ch["id"],
                "kind": "channel",
                "name": ch["name"],
                "signature": sig,
                "updatedAt": ts,
                "sources": enriched,
            }

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(2, min(workers, 6))) as ex:
        list(ex.map(worker, channels))

    atomic_write_json(
        STREAM_REGISTRY_PATH,
        {
            "version": 1,
            "updatedAt": now_iso(),
            "changedCount": changed_total,
            "entries": existing_entries,
        },
    )

    non_zero_protos = {k: v for k, v in protocol_counts.items() if v > 0}
    report = {
        "updatedAt": now_iso(),
        "channelsScanned": len(channels),
        "totalServers": total_servers,
        "verifiedServers": verified_servers,
        "changedEntries": changed_now,
        "protocolBreakdown": non_zero_protos,
    }
    atomic_write_json(LIVE_REPORT_PATH, report)
    print(
        f"    -> قنوات: {len(channels)} | سيرفرات: {total_servers} "
        f"(موثقة وسريعة: {verified_servers}) | البروتوكولات: {non_zero_protos}"
    )
    return report


def scan_vod_episodes_and_hosts(
    app_url: str,
    fg_code: str,
    max_shows: int,
    max_episodes: int,
    workers: int,
) -> Dict[str, Any]:
    print("[2/2] جلب وتخزين الحلقات والأفلام وسيرفرات MP4/MP5/RTY/VO/VS/VOE/MIXDR/UQ/VM/AF...")
    shows_store: Dict[str, Any] = {}
    streams_store: Dict[str, Any] = {}
    if VOD_REGISTRY_PATH.exists():
        try:
            old = json.loads(VOD_REGISTRY_PATH.read_text(encoding="utf-8"))
            if isinstance(old, dict):
                shows_store = dict(old.get("shows") or {})
                streams_store = dict(old.get("streams") or {})
        except Exception:
            pass

    topics_resp = http_get_json(
        f"{app_url}/api/vod/topics?fgCode={urllib.parse.quote(fg_code)}&lang=ar",
        timeout=20.0,
    )
    topics: List[Dict[str, Any]] = (topics_resp or {}).get("topics") or []
    # Prioritize Ramadan 2026 / Turkish / Arabic series + Arabic / Foreign movies
    def topic_priority(t: Dict[str, Any]) -> int:
        tid = str(t.get("id") or "").lower()
        if "ramadan2026" in tid:
            return 100
        if "arabic" in tid and "series" in tid:
            return 90
        if "turkish" in tid and "series" in tid:
            return 85
        if "arabic" in tid and "movie" in tid:
            return 80
        if "english" in tid or "foreign" in tid:
            return 75
        return 10

    sorted_topics = sorted(topics, key=topic_priority, reverse=True)[:4]
    items: List[Dict[str, Any]] = []
    seen_ids = set()
    for t in sorted_topics:
        tid = str(t.get("id") or "")
        page_resp = http_get_json(
            f"{app_url}/api/vod/items?topic={urllib.parse.quote(tid, safe='')}&page=1"
            f"&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
            timeout=22.0,
        )
        for row in (page_resp or {}).get("items") or []:
            rid = str(row.get("id") or "").strip()
            if not rid or rid in seen_ids:
                continue
            seen_ids.add(rid)
            items.append(
                {
                    "id": rid,
                    "name": str(row.get("name") or rid),
                    "isSeries": bool(row.get("isSeries")),
                    "topicId": tid,
                }
            )
            if len(items) >= max_shows:
                break
        if len(items) >= max_shows:
            break

    host_counts: Dict[str, int] = {}
    episodes_saved = 0
    servers_saved = 0
    lock = threading.Lock()

    def process_show(show: Dict[str, Any]) -> None:
        nonlocal episodes_saved, servers_saved
        sid = show["id"]
        ts = now_iso()

        if show["isSeries"]:
            ep_resp = http_get_json(
                f"{app_url}/api/vod/episodes?id={urllib.parse.quote(sid, safe='')}"
                f"&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
                timeout=22.0,
            )
            eps = (ep_resp or {}).get("episodes") or []
            with lock:
                shows_store[sid] = {
                    "id": sid,
                    "name": show["name"],
                    "isSeries": True,
                    "topicId": show["topicId"],
                    "episodesCount": len(eps),
                    "episodes": eps,
                    "updatedAt": ts,
                }
                episodes_saved += len(eps)

            targets = [(str(ep.get("id") or ""), sid) for ep in eps[:max_episodes] if ep.get("id")]
        else:
            targets = [(sid, sid)]

        for target_id, parent_id in targets:
            st_resp = http_get_json(
                f"{app_url}/api/vod/streams?id={urllib.parse.quote(target_id, safe='')}"
                f"&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
                timeout=25.0,
            ) or {}
            sources = st_resp.get("sources") or []
            host_tags: List[str] = []
            working = 0
            for src in sources:
                if not isinstance(src, dict):
                    continue
                h = classify_vod_host(src)
                src["tag"] = h
                if h not in host_tags:
                    host_tags.append(h)
                if src.get("status") in ("verified", "embed"):
                    working += 1
                with lock:
                    host_counts[h] = host_counts.get(h, 0) + 1
                    servers_saved += 1

            with lock:
                streams_store[target_id] = {
                    "id": target_id,
                    "parentShowId": parent_id,
                    "hostTags": host_tags,
                    "serversCount": len(sources),
                    "workingCount": working,
                    "sources": sources,
                    "updatedAt": ts,
                }

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(2, min(workers, 4))) as ex:
        list(ex.map(process_show, items))

    atomic_write_json(
        VOD_REGISTRY_PATH,
        {
            "version": 1,
            "updatedAt": now_iso(),
            "shows": shows_store,
            "streams": streams_store,
        },
    )
    print(
        f"    -> أعمال: {len(items)} | حلقات مخزنة: {episodes_saved} | "
        f"سيرفرات: {servers_saved} | المضيفون: {host_counts}"
    )
    return {
        "showsScanned": len(items),
        "episodesSaved": episodes_saved,
        "serversSaved": servers_saved,
        "hostBreakdown": host_counts,
    }


def notify_reload(app_url: str, token: str) -> Tuple[bool, bool]:
    headers: Dict[str, str] = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    r1 = http_post_json(f"{app_url}/api/registry/reload", payload={}, headers=headers, timeout=10.0)
    r2 = http_post_json(f"{app_url}/api/episodes/registry/reload", payload={}, headers=headers, timeout=10.0)
    return (
        isinstance(r1, dict) and bool(r1.get("ok")),
        isinstance(r2, dict) and bool(r2.get("ok")),
    )


def run_cycle(args: argparse.Namespace) -> Dict[str, Any]:
    app_url = args.app_url.rstrip("/")
    topics = [t.strip() for t in args.topics.split(",") if t.strip()] or list(DEFAULT_LIVE_TOPICS)
    live_report = scan_live_protocols(app_url, args.fg_code, topics, args.max_channels, args.workers)
    vod_report = scan_vod_episodes_and_hosts(
        app_url, args.fg_code, args.max_shows, args.max_episodes, args.workers
    )
    r_live, r_vod = notify_reload(app_url, args.token)
    print(f"    -> تحديث السيرفر الحي: القنوات={r_live} | الحلقات والأفلام={r_vod}", flush=True)
    return {"ok": True, "live": live_report, "vod": vod_report, "reloaded": {"live": r_live, "vod": r_vod}}


def main() -> int:
    parser = argparse.ArgumentParser(
        description="MEME Full Live Protocol & VOD Episodes/Hosts Scanner (stdlib only)."
    )
    parser.add_argument("--app-url", default="http://127.0.0.1:3000", help="Main MEME server URL")
    parser.add_argument("--fg-code", default="232425", help="Upstream activation code")
    parser.add_argument("--topics", default=",".join(DEFAULT_LIVE_TOPICS), help="Live topics comma list")
    parser.add_argument("--max-channels", type=int, default=36, help="Live channels to scan per cycle")
    parser.add_argument("--max-shows", type=int, default=12, help="VOD shows/movies to scan per cycle")
    parser.add_argument("--max-episodes", type=int, default=4, help="Max episodes per series per cycle")
    parser.add_argument("--workers", type=int, default=4, help="Concurrent workers")
    parser.add_argument("--interval", type=int, default=180, help="Daemon repeat interval (seconds)")
    parser.add_argument("--token", default="", help="Optional admin Bearer token for remote reload")
    parser.add_argument("--once", action="store_true", help="Run a single full scan cycle and exit")
    parser.add_argument("--daemon", action="store_true", help="Run continuously in background")
    args = parser.parse_args()

    if args.daemon and not args.once:
        stop_event = threading.Event()

        def handle_stop(_signum: int, _frame: Any) -> None:
            stop_event.set()

        signal.signal(signal.SIGINT, handle_stop)
        signal.signal(signal.SIGTERM, handle_stop)

        print(f"MEME Full Scanner daemon started (interval={args.interval}s)", flush=True)
        while not stop_event.is_set():
            try:
                run_cycle(args)
            except Exception as exc:
                print(f"[MEME-SCANNER] error={exc}", flush=True)
            stop_event.wait(max(45, args.interval))
        return 0

    run_cycle(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
