#!/usr/bin/env python3
"""
MEME Channel Watchdog — Continuous, stdlib-only health monitor & quality reporter.

Monitors channels and servers registered inside the MEME platform (via the local
platform API and `data/stream-registry.json`) as well as any optional authorized
external playlist supplied via `--playlist` (JSON or M3U).

Safety & Scope:
- Designed strictly for authorized channels and the platform's own endpoints.
- Uses Python standard library only (zero pip dependencies).
- Enforces strict public-IP validation on external URLs (blocks private,
  loopback, link-local, multicast, and reserved ranges on both initial
  requests and redirects).
- Reads optional admin token only from the `MEME_ADMIN_TOKEN` environment
  variable (never hardcoded).
- Writes atomic reports to `data/channel-health-report.json` without exposing
  raw upstream stream URLs, tokens, or request headers.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import ipaddress
import json
import os
import pathlib
import re
import signal
import socket
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_API_BASE = "http://127.0.0.1:3000"
DEFAULT_REGISTRY_PATH = "data/stream-registry.json"
DEFAULT_REPORT_PATH = "data/channel-health-report.json"
MAX_READ_BYTES = 8192
STALL_LATENCY_MS = 2500
USER_AGENT = "MEME-Channel-Watchdog/1.0 (+health-monitor)"

TIER_ORDER = {"4k": 5, "fhd": 4, "hd": 3, "sd": 2, "low": 1, "unknown": 0}
RESOLUTION_RE = re.compile(r"RESOLUTION=(\d+)x(\d+)", re.IGNORECASE)
BANDWIDTH_RE = re.compile(r"BANDWIDTH=(\d+)", re.IGNORECASE)
DASH_HEIGHT_RE = re.compile(r'height="(\d+)"', re.IGNORECASE)
DASH_BW_RE = re.compile(r'bandwidth="(\d+)"', re.IGNORECASE)
EXTINF_RE = re.compile(r"#EXTINF:[^,]*,(.*)")

_STOP_EVENT = threading.Event()


def utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def log(msg: str, level: str = "INFO", quiet: bool = False) -> None:
    if quiet and level == "INFO":
        return
    print(f"[{utc_now_iso()}] [{level}] {msg}", file=sys.stderr if level == "ERROR" else sys.stdout, flush=True)


def _handle_signal(signum: int, _frame: Any) -> None:
    log(f"Received signal {signum}; shutting down gracefully...")
    _STOP_EVENT.set()


def is_ip_public(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        return False
    return bool(getattr(ip, "is_global", True))


def validate_public_url(url: str) -> Tuple[bool, str]:
    """Allow only http/https URLs whose resolved IPs are all publicly routable."""
    try:
        parsed = urllib.parse.urlparse(url.strip())
    except ValueError:
        return False, "invalid_url"
    if parsed.scheme not in ("http", "https"):
        return False, "disallowed_scheme"
    host = parsed.hostname
    if not host:
        return False, "missing_host"
    if host.lower() in ("localhost", "localhost.localdomain"):
        return False, "blocked_host"
    try:
        # Check literal IP first
        ipaddress.ip_address(host)
        if not is_ip_public(host):
            return False, "non_public_ip"
        return True, ""
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
    except socket.gaierror:
        return False, "dns_failure"
    if not infos:
        return False, "dns_empty"
    for info in infos:
        addr = info[4][0]
        if not is_ip_public(addr):
            return False, "non_public_ip"
    return True, ""


class SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Re-validate every redirect target for external authorized URLs."""

    def redirect_request(self, req: urllib.request.Request, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> Optional[urllib.request.Request]:
        ok, reason = validate_public_url(newurl)
        if not ok:
            raise urllib.error.URLError(f"redirect_blocked:{reason}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class SameOriginRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Allow redirects only within the explicitly configured local API origin."""

    def __init__(self, allowed_origin: Tuple[str, str, int]) -> None:
        super().__init__()
        self._allowed = allowed_origin

    def redirect_request(self, req: urllib.request.Request, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> Optional[urllib.request.Request]:
        parsed = urllib.parse.urlparse(newurl)
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        if (parsed.scheme, (parsed.hostname or "").lower(), port) != self._allowed:
            raise urllib.error.URLError("redirect_blocked:cross_origin")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def normalize_api_base(raw_base: str) -> Tuple[str, Tuple[str, str, int]]:
    parsed = urllib.parse.urlparse(raw_base.strip().rstrip("/"))
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("api-base must be a valid http(s) URL")
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    origin = (parsed.scheme, parsed.hostname.lower(), port)
    base = f"{parsed.scheme}://{parsed.hostname}:{port}"
    return base, origin


def infer_tier_from_height_or_bw(height: int = 0, bandwidth: int = 0) -> str:
    if height >= 2000 or bandwidth >= 12_000_000:
        return "4k"
    if height >= 1000 or bandwidth >= 4_500_000:
        return "fhd"
    if height >= 680 or bandwidth >= 1_800_000:
        return "hd"
    if height >= 420 or bandwidth >= 700_000:
        return "sd"
    if height > 0 or bandwidth > 0:
        return "low"
    return "unknown"


def detect_manifest_tier(sample: bytes, content_type: str = "") -> Tuple[str, str]:
    """Return (detected_kind, detected_tier) from first chunk of stream response."""
    text = sample.decode("utf-8", errors="ignore")
    ct = (content_type or "").lower()
    best_tier = "unknown"

    def promote(candidate: str) -> None:
        nonlocal best_tier
        if TIER_ORDER.get(candidate, 0) > TIER_ORDER.get(best_tier, 0):
            best_tier = candidate

    if "#EXTM3U" in text or "mpegurl" in ct:
        for w_s, h_s in RESOLUTION_RE.findall(text):
            promote(infer_tier_from_height_or_bw(height=int(h_s)))
        for bw_s in BANDWIDTH_RE.findall(text):
            promote(infer_tier_from_height_or_bw(bandwidth=int(bw_s)))
        return "hls", best_tier

    if "<MPD" in text or "dash+xml" in ct:
        for h_s in DASH_HEIGHT_RE.findall(text):
            promote(infer_tier_from_height_or_bw(height=int(h_s)))
        for bw_s in DASH_BW_RE.findall(text):
            promote(infer_tier_from_height_or_bw(bandwidth=int(bw_s)))
        return "dash", best_tier

    if "video/" in ct or "audio/" in ct or "octet-stream" in ct:
        return "media", best_tier

    return "unknown", best_tier


def normalize_tier_label(raw: Any) -> str:
    val = str(raw or "").strip().lower()
    if val in ("4k", "uhd", "2160p"):
        return "4k"
    if val in ("fhd", "1080p", "fullhd"):
        return "fhd"
    if val in ("hd", "720p"):
        return "hd"
    if val in ("sd", "480p", "360p"):
        return "sd"
    if val in ("low", "240p", "audio"):
        return "low"
    return "unknown"


def percentile(values: List[int], pct: float) -> int:
    if not values:
        return 0
    sorted_vals = sorted(values)
    idx = int(round((len(sorted_vals) - 1) * pct))
    return int(sorted_vals[max(0, min(len(sorted_vals) - 1, idx))])


def build_ssl_context() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    return ctx


def fetch_json_local(
    api_base: str,
    origin: Tuple[str, str, int],
    path: str,
    timeout: float,
    method: str = "GET",
    payload: Optional[Dict[str, Any]] = None,
    bearer_token: str = "",
) -> Tuple[Optional[Dict[str, Any]], int, int]:
    url = f"{api_base}{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    if bearer_token:
        headers["Authorization"] = f"Bearer {bearer_token}"

    opener = urllib.request.build_opener(SameOriginRedirectHandler(origin))
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    start = time.monotonic()
    try:
        with opener.open(req, timeout=timeout) as resp:
            raw = resp.read(2 * 1024 * 1024)
            latency_ms = int((time.monotonic() - start) * 1000)
            parsed = json.loads(raw.decode("utf-8", errors="replace")) if raw else {}
            return parsed if isinstance(parsed, dict) else {"data": parsed}, int(resp.status), latency_ms
    except urllib.error.HTTPError as err:
        latency_ms = int((time.monotonic() - start) * 1000)
        return None, int(err.code), latency_ms
    except Exception:
        latency_ms = int((time.monotonic() - start) * 1000)
        return None, 0, latency_ms


def probe_stream_url(
    url: str,
    timeout: float,
    is_local_api: bool = False,
    local_origin: Optional[Tuple[str, str, int]] = None,
) -> Dict[str, Any]:
    """Perform a lightweight first-8KB GET probe on a validated URL."""
    if not is_local_api:
        ok, reason = validate_public_url(url)
        if not ok:
            return {
                "ok": False,
                "status": "blocked",
                "httpStatus": 0,
                "latencyMs": 0,
                "detectedKind": "unknown",
                "detectedTier": "unknown",
                "reason": reason,
            }

    handlers: List[Any] = [
        SameOriginRedirectHandler(local_origin) if (is_local_api and local_origin) else SafeRedirectHandler(),
        urllib.request.HTTPSHandler(context=build_ssl_context()),
    ]
    opener = urllib.request.build_opener(*handlers)
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Range": f"bytes=0-{MAX_READ_BYTES - 1}",
            "Accept": "application/vnd.apple.mpegurl, application/dash+xml, video/*, audio/*, */*",
        },
        method="GET",
    )

    start = time.monotonic()
    try:
        with opener.open(req, timeout=timeout) as resp:
            chunk = resp.read(MAX_READ_BYTES)
            latency_ms = int((time.monotonic() - start) * 1000)
            http_status = int(resp.status)
            ct = resp.headers.get("Content-Type", "")
            kind, tier = detect_manifest_tier(chunk, ct)
            is_ok = 200 <= http_status < 400
            status = "ok" if is_ok else "down"
            if is_ok and latency_ms > STALL_LATENCY_MS:
                status = "degraded"
            return {
                "ok": is_ok,
                "status": status,
                "httpStatus": http_status,
                "latencyMs": latency_ms,
                "detectedKind": kind,
                "detectedTier": tier,
                "reason": "" if is_ok else f"http_{http_status}",
            }
    except urllib.error.HTTPError as err:
        latency_ms = int((time.monotonic() - start) * 1000)
        return {
            "ok": False,
            "status": "down",
            "httpStatus": int(err.code),
            "latencyMs": latency_ms,
            "detectedKind": "unknown",
            "detectedTier": "unknown",
            "reason": f"http_{err.code}",
        }
    except Exception as err:
        latency_ms = int((time.monotonic() - start) * 1000)
        return {
            "ok": False,
            "status": "down",
            "httpStatus": 0,
            "latencyMs": latency_ms,
            "detectedKind": "unknown",
            "detectedTier": "unknown",
            "reason": type(err).__name__,
        }


def load_registry_entries(registry_path: pathlib.Path) -> Dict[str, Any]:
    if not registry_path.is_file():
        return {}
    try:
        data = json.loads(registry_path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    entries = data.get("entries")
    return entries if isinstance(entries, dict) else {}


def load_authorized_playlist(playlist_path: Optional[pathlib.Path]) -> List[Dict[str, str]]:
    if not playlist_path or not playlist_path.is_file():
        return []
    raw = playlist_path.read_text(encoding="utf-8", errors="replace").strip()
    if not raw:
        return []

    items: List[Dict[str, str]] = []
    if playlist_path.suffix.lower() == ".json" or raw.startswith("{") or raw.startswith("["):
        try:
            parsed = json.loads(raw)
        except Exception:
            return []
        records = parsed if isinstance(parsed, list) else parsed.get("channels", [])
        if isinstance(records, list):
            for idx, rec in enumerate(records):
                if not isinstance(rec, dict):
                    continue
                url = str(rec.get("url") or "").strip()
                if not url:
                    continue
                items.append({
                    "id": str(rec.get("id") or f"pl_{idx + 1}"),
                    "name": str(rec.get("name") or rec.get("title") or f"Authorized Stream {idx + 1}"),
                    "url": url,
                })
        return items

    # Parse M3U playlist
    pending_name = ""
    idx = 0
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("#EXTINF"):
            m = EXTINF_RE.match(line)
            pending_name = m.group(1).strip() if m else ""
            continue
        if line.startswith("#"):
            continue
        idx += 1
        items.append({
            "id": f"m3u_{idx}",
            "name": pending_name or f"Authorized Channel {idx}",
            "url": line,
        })
        pending_name = ""
    return items


def report_outcome(
    api_base: str,
    origin: Tuple[str, str, int],
    entry_key: str,
    source_id: str,
    outcome: str,
    timeout: float,
) -> bool:
    if outcome not in ("ok", "fail_video", "fail_audio", "stall"):
        return False
    _, status, _ = fetch_json_local(
        api_base,
        origin,
        "/api/registry/outcome",
        timeout=min(timeout, 4.0),
        method="POST",
        payload={"entryKey": entry_key, "sourceId": source_id, "outcome": outcome},
    )
    return 200 <= status < 300


def atomic_write_json(target_path: pathlib.Path, data: Dict[str, Any]) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target_path.with_suffix(target_path.suffix + ".tmp")
    encoded = json.dumps(data, ensure_ascii=False, indent=2)
    tmp_path.write_text(encoded, encoding="utf-8")
    os.replace(str(tmp_path), str(target_path))


def map_registry_status(raw_status: Any, latency_ms: int) -> str:
    val = str(raw_status or "").strip().lower()
    if val in ("verified", "ok", "embed", "healthy"):
        return "degraded" if latency_ms > STALL_LATENCY_MS else "ok"
    if val in ("degraded", "slow", "stall"):
        return "degraded"
    if val in ("failed", "dead", "error", "down", "blocked"):
        return "down"
    return "unknown"


def run_cycle(args: argparse.Namespace, api_base: str, origin: Tuple[str, str, int], cycle: int) -> Dict[str, Any]:
    cycle_start = time.monotonic()
    admin_token = os.environ.get("MEME_ADMIN_TOKEN", "").strip()

    health_data, health_status, health_ms = fetch_json_local(api_base, origin, "/api/health", timeout=args.timeout)
    api_healthy = 200 <= health_status < 300

    stats_data, _, _ = (
        fetch_json_local(api_base, origin, "/api/registry/stats", timeout=args.timeout)
        if api_healthy
        else (None, 0, 0)
    )

    entries = load_registry_entries(pathlib.Path(args.registry))
    playlist_items = load_authorized_playlist(pathlib.Path(args.playlist) if args.playlist else None)

    channel_reports: List[Dict[str, Any]] = []
    all_latencies: List[int] = []
    tier_counts: Dict[str, int] = {"4k": 0, "fhd": 0, "hd": 0, "sd": 0, "low": 0, "unknown": 0}
    healthy_servers = 0
    degraded_servers = 0
    down_servers = 0
    unknown_servers = 0
    total_servers = 0
    outcomes_reported = 0

    def inspect_entry(entry_key: str, entry: Dict[str, Any]) -> Dict[str, Any]:
        sources = entry.get("sources") if isinstance(entry.get("sources"), list) else []
        server_items: List[Dict[str, Any]] = []
        best_tier = "unknown"
        entry_best_status = "unknown"

        for src in sources:
            if not isinstance(src, dict):
                continue
            src_id = str(src.get("id") or "")
            label = str(src.get("label") or src_id)
            tag = str(src.get("tag") or "")
            fmt = str(src.get("format") or "")
            health_score = int(src.get("healthScore") or 0)
            recorded_tier = normalize_tier_label(src.get("qualityTier"))
            recorded_latency = int(src.get("latencyMs") or 0)
            raw_status = src.get("status")
            proxied_url = str(src.get("proxiedUrl") or "").strip()

            detected_tier = recorded_tier
            http_status = 0
            latency_ms = recorded_latency
            status = map_registry_status(raw_status, recorded_latency)
            probed = False

            # Only probe local opaque proxy paths when explicitly requested and API is healthy
            if args.probe_local_proxy and api_healthy and proxied_url.startswith("/api/"):
                probe = probe_stream_url(
                    f"{api_base}{proxied_url}",
                    timeout=args.timeout,
                    is_local_api=True,
                    local_origin=origin,
                )
                probed = True
                http_status = int(probe["httpStatus"])
                latency_ms = int(probe["latencyMs"])
                status = str(probe["status"])
                if TIER_ORDER.get(probe["detectedTier"], 0) > TIER_ORDER.get(detected_tier, 0):
                    detected_tier = str(probe["detectedTier"])

                if not args.no_report_outcomes and src_id:
                    outcome = "ok" if status == "ok" else ("stall" if status == "degraded" else "fail_video")
                    outcome_sent = report_outcome(api_base, origin, entry_key, src_id, outcome, args.timeout)
                else:
                    outcome_sent = False
            else:
                outcome_sent = False

            if TIER_ORDER.get(detected_tier, 0) > TIER_ORDER.get(best_tier, 0):
                best_tier = detected_tier

            if status == "ok":
                entry_best_status = "ok"
            elif status == "degraded" and entry_best_status != "ok":
                entry_best_status = "degraded"
            elif status == "down" and entry_best_status == "unknown":
                entry_best_status = "down"

            # Never emit raw upstream URLs, tokens, or request headers
            server_items.append({
                "sourceId": src_id,
                "label": label,
                "tag": tag,
                "format": fmt,
                "status": status,
                "probed": probed,
                "httpStatus": http_status,
                "latencyMs": latency_ms,
                "detectedTier": detected_tier,
                "healthScore": health_score,
                "_outcomeSent": bool(outcome_sent),
            })

        return {
            "entryKey": entry_key,
            "name": str(entry.get("name") or entry_key),
            "kind": str(entry.get("kind") or "live"),
            "status": entry_best_status,
            "bestTier": best_tier,
            "serverCount": len(server_items),
            "workingCount": sum(1 for s in server_items if s["status"] in ("ok", "degraded")),
            "servers": server_items,
            "updatedAt": str(entry.get("updatedAt") or ""),
        }

    workers = max(1, min(20, int(args.workers)))
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        entry_futures = [
            pool.submit(inspect_entry, key, val)
            for key, val in entries.items()
            if isinstance(val, dict)
        ]
        for fut in concurrent.futures.as_completed(entry_futures):
            if _STOP_EVENT.is_set():
                break
            try:
                res = fut.result()
            except Exception:
                continue
            channel_reports.append(res)
            tier_counts[res["bestTier"]] = tier_counts.get(res["bestTier"], 0) + 1
            for srv in res["servers"]:
                total_servers += 1
                if srv.pop("_outcomeSent", False):
                    outcomes_reported += 1
                lat = int(srv.get("latencyMs") or 0)
                if lat > 0:
                    all_latencies.append(lat)
                st = srv["status"]
                if st == "ok":
                    healthy_servers += 1
                elif st == "degraded":
                    degraded_servers += 1
                elif st == "down":
                    down_servers += 1
                else:
                    unknown_servers += 1

    # Check optional authorized external playlist concurrently (SSRF-guarded)
    authorized_results: List[Dict[str, Any]] = []
    if playlist_items and not _STOP_EVENT.is_set():
        def inspect_authorized(item: Dict[str, str]) -> Dict[str, Any]:
            probe = probe_stream_url(item["url"], timeout=args.timeout, is_local_api=False)
            return {
                "id": item["id"],
                "name": item["name"],
                "status": probe["status"],
                "httpStatus": probe["httpStatus"],
                "latencyMs": probe["latencyMs"],
                "detectedKind": probe["detectedKind"],
                "detectedTier": probe["detectedTier"],
                "reason": probe["reason"],
            }

        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            pl_futures = [pool.submit(inspect_authorized, item) for item in playlist_items]
            for fut in concurrent.futures.as_completed(pl_futures):
                if _STOP_EVENT.is_set():
                    break
                try:
                    authorized_results.append(fut.result())
                except Exception:
                    continue

    # Optional auto-heal trigger when MEME_ADMIN_TOKEN is provided via env
    auto_heal_triggered = False
    if args.auto_heal and api_healthy and admin_token and total_servers > 0:
        down_ratio = down_servers / max(1, total_servers)
        if down_ratio >= 0.25:
            _, heal_status, _ = fetch_json_local(
                api_base,
                origin,
                "/api/admin/auto-heal",
                timeout=max(args.timeout, 10.0),
                method="POST",
                payload={},
                bearer_token=admin_token,
            )
            auto_heal_triggered = 200 <= heal_status < 300

    # Sort channels by status priority then name for clean display
    status_rank = {"ok": 0, "degraded": 1, "down": 2, "unknown": 3}
    channel_reports.sort(key=lambda c: (status_rank.get(c["status"], 4), c["name"].lower()))

    elapsed_ms = int((time.monotonic() - cycle_start) * 1000)
    report: Dict[str, Any] = {
        "updatedAt": utc_now_iso(),
        "cycle": cycle,
        "durationMs": elapsed_ms,
        "intervalSeconds": int(args.interval),
        "mode": "probe-local-proxy" if args.probe_local_proxy else "registry-audit",
        "api": {
            "healthy": api_healthy,
            "httpStatus": health_status,
            "latencyMs": health_ms,
            "stats": stats_data if isinstance(stats_data, dict) else {},
        },
        "summary": {
            "totalChannels": len(channel_reports),
            "totalServers": total_servers,
            "healthyServers": healthy_servers,
            "degradedServers": degraded_servers,
            "downServers": down_servers,
            "unknownServers": unknown_servers,
            "p50LatencyMs": percentile(all_latencies, 0.50),
            "p95LatencyMs": percentile(all_latencies, 0.95),
            "maxTierCounts": tier_counts,
            "outcomesReported": outcomes_reported,
            "autoHealTriggered": auto_heal_triggered,
            "authorizedChecked": len(authorized_results),
            "authorizedHealthy": sum(1 for a in authorized_results if a["status"] in ("ok", "degraded")),
        },
        "authorizedStreams": authorized_results,
        "channels": channel_reports,
    }

    atomic_write_json(pathlib.Path(args.report), report)
    if isinstance(health_data, dict) and not api_healthy:
        log("Platform API health check returned non-OK status", level="WARN", quiet=args.quiet)
    return report


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="MEME continuous channel health monitor (stdlib-only, authorized streams)."
    )
    parser.add_argument("--api-base", default=os.environ.get("MEME_API_BASE", DEFAULT_API_BASE))
    parser.add_argument("--registry", default=DEFAULT_REGISTRY_PATH)
    parser.add_argument("--report", default=DEFAULT_REPORT_PATH)
    parser.add_argument("--playlist", default="", help="Optional JSON or M3U file of authorized external streams.")
    parser.add_argument("--interval", type=int, default=30, help="Seconds between cycles (min 10).")
    parser.add_argument("--workers", type=int, default=8, help="Concurrent worker threads (1-20).")
    parser.add_argument("--timeout", type=float, default=5.0, help="Per-request timeout in seconds.")
    parser.add_argument("--probe-local-proxy", action="store_true", help="Probe local opaque /api/s/... URLs (first 8KB).")
    parser.add_argument("--no-report-outcomes", action="store_true", help="Do not POST outcomes to /api/registry/outcome.")
    parser.add_argument("--auto-heal", action="store_true", help="Trigger /api/admin/auto-heal when down ratio >= 25%% (needs MEME_ADMIN_TOKEN).")
    parser.add_argument("--once", action="store_true", help="Run a single monitoring cycle and exit.")
    parser.add_argument("--quiet", action="store_true", help="Suppress routine INFO logs.")
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    args.interval = max(10, int(args.interval))
    args.workers = max(1, min(20, int(args.workers)))
    args.timeout = max(1.0, min(20.0, float(args.timeout)))

    try:
        api_base, origin = normalize_api_base(args.api_base)
    except ValueError as err:
        log(str(err), level="ERROR")
        return 2

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    cycle = 0
    backoff = args.interval
    while not _STOP_EVENT.is_set():
        cycle += 1
        try:
            report = run_cycle(args, api_base, origin, cycle)
            s = report["summary"]
            log(
                f"Cycle {cycle}: channels={s['totalChannels']} servers={s['totalServers']} "
                f"ok={s['healthyServers']} degraded={s['degradedServers']} down={s['downServers']} "
                f"p50={s['p50LatencyMs']}ms p95={s['p95LatencyMs']}ms api={'up' if report['api']['healthy'] else 'down'} "
                f"duration={report['durationMs']}ms",
                quiet=args.quiet,
            )
            backoff = args.interval if report["api"]["healthy"] else min(120, max(args.interval, int(backoff * 1.5)))
        except Exception as err:
            log(f"Cycle {cycle} failed: {type(err).__name__}: {err}", level="ERROR")
            backoff = min(120, max(args.interval, int(backoff * 1.5)))

        if args.once:
            break
        _STOP_EVENT.wait(timeout=backoff)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
