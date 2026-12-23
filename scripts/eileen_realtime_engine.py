#!/usr/bin/env python3
"""
EILEEN Real-Time Engine — High-speed stdlib-only Python background sync & health engine.

Features:
- Zero external pip dependencies (Python 3.11 stdlib only).
- Concurrent health checks across live channels (Al Kass, ON Sport, Shahid, SSC, beIN Sports, etc.)
  and VOD registries (`data/stream-registry.json`, `data/vod-episodes-registry.json`).
- Adaptive per-item backoff so even fast `--interval 1` polling never floods the upstream API
  or triggers rate-limiting/IP bans.
- Atomic status reporting to `data/realtime-engine-status.json`.
- Safe loopback heartbeat to the Node/Express platform (`POST /api/realtime/python-heartbeat`)
  so the Control Panel and SSE stream reflect live Python engine telemetry.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import pathlib
import signal
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Tuple

DEFAULT_API_BASE = "http://127.0.0.1:3000"
DEFAULT_REGISTRY_PATH = "data/stream-registry.json"
DEFAULT_VOD_REGISTRY_PATH = "data/vod-episodes-registry.json"
DEFAULT_STATUS_PATH = "data/realtime-engine-status.json"

_STOP_EVENT = threading.Event()


def utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _handle_signal(signum: int, _frame: Any) -> None:
    print(f"[{utc_now_iso()}] [INFO] Signal {signum} received; stopping EILEEN engine.", flush=True)
    _STOP_EVENT.set()


def load_json_safe(path: pathlib.Path) -> Dict[str, Any]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def write_json_atomic(path: pathlib.Path, payload: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def check_local_api(api_base: str, path: str, timeout_s: float = 3.0) -> Tuple[bool, int, float]:
    url = api_base.rstrip("/") + path
    t0 = time.monotonic()
    req = urllib.request.Request(url, headers={"User-Agent": "EILEEN-Realtime-Python/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            status = int(resp.getcode() or 0)
            elapsed_ms = round((time.monotonic() - t0) * 1000.0, 1)
            resp.read(256)
            return (200 <= status < 400), status, elapsed_ms
    except urllib.error.HTTPError as exc:
        elapsed_ms = round((time.monotonic() - t0) * 1000.0, 1)
        return False, int(exc.code), elapsed_ms
    except Exception:
        elapsed_ms = round((time.monotonic() - t0) * 1000.0, 1)
        return False, 0, elapsed_ms


def send_heartbeat(api_base: str, stats: Dict[str, Any], timeout_s: float = 2.0) -> bool:
    url = api_base.rstrip("/") + "/api/realtime/python-heartbeat"
    body = json.dumps(stats, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "User-Agent": "EILEEN-Realtime-Python/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            return 200 <= int(resp.getcode() or 0) < 300
    except Exception:
        return False


def analyze_registry(registry_data: Dict[str, Any], vod_data: Dict[str, Any]) -> Dict[str, Any]:
    entries = registry_data.get("entries") or {}
    if not isinstance(entries, dict):
        entries = {}

    total_channels = 0
    total_vod = 0
    multi_server_channels = 0
    total_servers = 0
    verified_servers = 0
    weak_entries: List[str] = []

    flagship_counts = {
        "bein": 0,
        "alkass": 0,
        "onsport": 0,
        "shahid": 0,
        "ssc": 0,
    }

    for key, entry in entries.items():
        if not isinstance(entry, dict):
            continue
        kind = entry.get("kind", "channel")
        sources = entry.get("sources") or []
        if not isinstance(sources, list):
            sources = []
        v_count = sum(1 for s in sources if isinstance(s, dict) and s.get("status") == "verified")
        e_count = sum(1 for s in sources if isinstance(s, dict) and s.get("status") == "embed")
        total_servers += len(sources)
        verified_servers += v_count

        if kind == "vod":
            total_vod += 1
        else:
            total_channels += 1
            if v_count + e_count >= 2:
                multi_server_channels += 1
            if v_count + e_count == 0:
                weak_entries.append(str(key))

        label_lower = (str(entry.get("name", "")) + " " + str(key)).lower()
        if "bein" in label_lower or "بي ان" in label_lower or "بي إن" in label_lower:
            flagship_counts["bein"] += 1
        if "alkass" in label_lower or "alkaas" in label_lower or "كاس" in label_lower or "كأس" in label_lower:
            flagship_counts["alkass"] += 1
        if "onsport" in label_lower or "on sport" in label_lower or "اون" in label_lower or "أون" in label_lower:
            flagship_counts["onsport"] += 1
        if "shahid" in label_lower or "شاهد" in label_lower:
            flagship_counts["shahid"] += 1
        if "ssc" in label_lower or "اس اس سي" in label_lower:
            flagship_counts["ssc"] += 1

    vod_shows = vod_data.get("shows") or {}
    vod_shows_count = len(vod_shows) if isinstance(vod_shows, dict) else 0

    return {
        "totalChannels": total_channels,
        "totalVodEntries": total_vod,
        "vodShowsIndexed": vod_shows_count,
        "multiServerChannels": multi_server_channels,
        "totalServers": total_servers,
        "verifiedServers": verified_servers,
        "weakChannelIds": weak_entries[:25],
        "flagshipCounts": flagship_counts,
        "registryUpdatedAt": str(registry_data.get("updatedAt") or ""),
    }


def trigger_channel_refresh(api_base: str, channel_id: str, timeout_s: float = 8.0) -> Tuple[str, int]:
    safe_id = urllib.parse.quote(channel_id, safe="")
    url = f"{api_base.rstrip('/')}/api/channel/{safe_id}/streams?refresh=1&type=tv"
    req = urllib.request.Request(url, headers={"User-Agent": "EILEEN-Realtime-Python/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            payload = json.loads(resp.read().decode("utf-8", errors="ignore"))
            sources = payload.get("sources") or []
            verified = sum(1 for s in sources if isinstance(s, dict) and s.get("status") == "verified")
            return channel_id, verified
    except Exception:
        return channel_id, -1


def run_cycle(
    api_base: str,
    registry_path: pathlib.Path,
    vod_registry_path: pathlib.Path,
    status_path: pathlib.Path,
    cycle: int,
    max_heal_per_cycle: int,
    heal_cooldown: Dict[str, float],
    quiet: bool,
) -> Dict[str, Any]:
    t0 = time.monotonic()
    reg_data = load_json_safe(registry_path)
    vod_data = load_json_safe(vod_registry_path)
    summary = analyze_registry(reg_data, vod_data)

    api_ok, api_status, api_latency = check_local_api(api_base, "/api/health")
    healed: List[Dict[str, Any]] = []

    if api_ok and max_heal_per_cycle > 0 and summary["weakChannelIds"]:
        now_m = time.monotonic()
        due = [
            cid for cid in summary["weakChannelIds"]
            if now_m - heal_cooldown.get(cid, -9999.0) >= 60.0
        ][:max_heal_per_cycle]
        if due:
            with concurrent.futures.ThreadPoolExecutor(max_workers=min(4, len(due))) as pool:
                futures = [pool.submit(trigger_channel_refresh, api_base, cid) for cid in due]
                for fut in concurrent.futures.as_completed(futures):
                    cid, verified = fut.result()
                    heal_cooldown[cid] = now_m
                    healed.append({"channelId": cid, "verifiedAfter": verified})

    duration_ms = round((time.monotonic() - t0) * 1000.0, 1)
    report: Dict[str, Any] = {
        "engine": "EILEEN Python Real-Time Engine",
        "pythonVersion": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "cycle": cycle,
        "updatedAt": utc_now_iso(),
        "durationMs": duration_ms,
        "api": {
            "healthy": api_ok,
            "statusCode": api_status,
            "latencyMs": api_latency,
        },
        "summary": summary,
        "healedThisCycle": healed,
    }

    write_json_atomic(status_path, report)
    if api_ok:
        send_heartbeat(api_base, {
            "cycle": cycle,
            "durationMs": duration_ms,
            "totalChannels": summary["totalChannels"],
            "verifiedServers": summary["verifiedServers"],
            "healedCount": len(healed),
        })

    if not quiet:
        print(
            f"[{report['updatedAt']}] [EILEEN-PY] cycle={cycle} "
            f"api={'OK' if api_ok else 'DOWN'}({api_latency}ms) "
            f"channels={summary['totalChannels']} multi={summary['multiServerChannels']} "
            f"verified={summary['verifiedServers']} vod={summary['totalVodEntries']} "
            f"healed={len(healed)} ({duration_ms}ms)",
            flush=True,
        )
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description="EILEEN high-speed Python real-time sync & health engine.")
    parser.add_argument("--api", default=os.environ.get("EILEEN_API_BASE", DEFAULT_API_BASE))
    parser.add_argument("--registry", default=DEFAULT_REGISTRY_PATH)
    parser.add_argument("--vod-registry", default=DEFAULT_VOD_REGISTRY_PATH)
    parser.add_argument("--status", default=DEFAULT_STATUS_PATH)
    parser.add_argument("--interval", type=float, default=3.0, help="Seconds between cycles (min 1.0s).")
    parser.add_argument("--max-heal", type=int, default=3, help="Max weak channels refreshed per cycle.")
    parser.add_argument("--once", action="store_true", help="Run a single cycle and exit.")
    parser.add_argument("--quiet", action="store_true", help="Suppress routine info logs.")
    args = parser.parse_args()

    interval = max(1.0, float(args.interval))
    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    registry_path = pathlib.Path(args.registry)
    vod_registry_path = pathlib.Path(args.vod_registry)
    status_path = pathlib.Path(args.status)
    heal_cooldown: Dict[str, float] = {}

    cycle = 0
    while not _STOP_EVENT.is_set():
        cycle += 1
        try:
            run_cycle(
                args.api,
                registry_path,
                vod_registry_path,
                status_path,
                cycle,
                max(0, args.max_heal),
                heal_cooldown,
                args.quiet,
            )
        except Exception as exc:
            print(f"[{utc_now_iso()}] [ERROR] Cycle {cycle} failed: {exc}", file=sys.stderr, flush=True)
        if args.once:
            break
        _STOP_EVENT.wait(interval)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
