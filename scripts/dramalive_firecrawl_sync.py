#!/usr/bin/env python3
"""
DramaLive Continuous Live TV + Series & Movies (VOD) Sync (Firecrawl + Live Source API)
======================================================================================
- Uses Firecrawl headless browser actions on https://web.dramalive.cc/ to:
  1) Automatically bypass the Terms & Conditions gate.
  2) Automatically inject and activate FG verification code `232425`.
  3) Refresh runtime settings & verify web player accessibility.
- Continuously polls:
  A) Live TV / Sports / Radio channels & ALL servers (decoding _econfig, sorting fastest verified streams first)
  B) Series & Movies (VOD) topics, episodes, and multi-server direct/embed links
- Writes:
  - Live JSON feed (`dramalive_channels.json`)
  - Live M3U IPTV playlist (`dramalive_live.m3u`)
  - Series & Movies VOD JSON feed (`dramalive_vod.json`)

Usage:
  export FIRECRAWL_API_KEY="fc-YOUR_KEY"
  python3 scripts/dramalive_firecrawl_sync.py --interval 60
  python3 scripts/dramalive_firecrawl_sync.py --once --topics bein_sport arabic_sport --vod-topics Arabseed_ramadan2026_series
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import signal
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import requests
from Crypto.Cipher import AES
from Crypto.Util.Padding import pad, unpad

try:
    from firecrawl import FirecrawlApp  # type: ignore
except ImportError:
    FirecrawlApp = None  # Falls back cleanly to Firecrawl REST API via requests


TARGET_WEB_URL = "https://web.dramalive.cc/"
DEFAULT_FG_CODE = os.getenv("DEFAULT_FG_CODE", "232425").strip() or "232425"
AES_KEY = b"0123456789abcdef"
MAIN_BOOTSTRAP_URL = "https://main.fastconnections.online/api/live/livedrama/v13.0.0/"
DEFAULT_LIVE_URL = "https://li.highperformanceconnect.shop/api/live/livedrama/v13.0.0/"
DEFAULT_SMART_SEARCH_URL = "https://sh.highperformanceconnect.shop/search/v3/"
DEFAULT_REDIRECT_URL = "https://re.highperformanceconnect.shop/redirect/"
REAL_CHROME_UA = (
    "Mozilla/5.0 (Linux; Android 13; SM-S918B) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/130.0.0.0 Mobile Safari/537.36"
)

_STOP_REQUESTED = False


def _handle_signal(_signum: int, _frame: Any) -> None:
    global _STOP_REQUESTED
    _STOP_REQUESTED = True
    print("\n[sync] Stop requested, finishing current step...", flush=True)


signal.signal(signal.SIGINT, _handle_signal)
signal.signal(signal.SIGTERM, _handle_signal)


def encrypt_payload(plain_text: str) -> str:
    iv = os.urandom(16)
    cipher = AES.new(AES_KEY, AES.MODE_CBC, iv)
    encrypted = cipher.encrypt(pad(plain_text.encode("utf-8"), AES.block_size))
    return f"{base64.b64encode(encrypted).decode('ascii')}:{base64.b64encode(iv).decode('ascii')}"


def decrypt_payload(cipher_bundle: str) -> str:
    trimmed = cipher_bundle.strip()
    sep = trimmed.rfind(":")
    if sep == -1:
        raise ValueError("Invalid encrypted payload format")
    ct = base64.b64decode(trimmed[:sep])
    iv = base64.b64decode(trimmed[sep + 1 :])
    cipher = AES.new(AES_KEY, AES.MODE_CBC, iv)
    return unpad(cipher.decrypt(ct), AES.block_size).decode("utf-8")


def decode_econfig(econfig: str) -> dict[str, Any] | None:
    try:
        order = [2, 0, 3, 1]
        raw = base64.b64decode(econfig.strip()).decode("utf-8")
        if len(raw) < 16:
            return None
        chunk_len = (len(raw) + 3) // 4
        chunks = [raw[i * chunk_len : (i + 1) * chunk_len] for i in range(4)]
        reordered = ["", "", "", ""]
        for i in range(4):
            cleaned = chunks[i][:3] + chunks[i][4:]
            reordered[order[i]] = base64.b64decode(cleaned).decode("utf-8")
        decoded_json = base64.b64decode("".join(reordered)).decode("utf-8")
        return json.loads(decoded_json)
    except Exception:
        return None


def unpack_dean_edwards(html: str) -> str:
    match = re.search(
        r"eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\('([\s\S]*?)',\s*(\d+),\s*(\d+),\s*'([^']*)'\.split\('\|'\)",
        html,
    )
    if not match:
        return ""
    try:
        p = match.group(1)
        a = int(match.group(2))
        c = int(match.group(3))
        k = match.group(4).split("|")

        def encode_base(n: int) -> str:
            digits = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
            if n == 0:
                return "0"
            out = ""
            while n > 0:
                rem = n % a
                n //= a
                ch = chr(rem + 29) if rem > 35 else digits[rem]
                out = ch + out
            return out

        while c > 0:
            c -= 1
            if c < len(k) and k[c]:
                token = encode_base(c)
                p = re.sub(rf"\b{re.escape(token)}\b", k[c], p)
        return p
    except Exception:
        return ""


def extract_econfig_urls(html: str) -> list[str]:
    urls: list[str] = []
    match = re.search(r"_econfig\s*=\s*['\"]([A-Za-z0-9+/=_-]+)['\"]", html)
    if match:
        cfg = decode_econfig(match.group(1))
        if cfg:
            for field in ("stream_url_nop2p", "stream_url"):
                val = cfg.get(field)
                if isinstance(val, str) and val.startswith("http") and val not in urls:
                    urls.append(val)
    corpus = f"{html}\n{unpack_dean_edwards(html)}"
    for m3u8 in re.findall(r"https?://[^\s\"'<>\\]+?\.m3u8(?:\?[^\s\"'<>\\]*)?", corpus, flags=re.I):
        clean = m3u8.replace("\\", "")
        if clean not in urls:
            urls.append(clean)
    return urls


def classify_quality_tier(tag: str, url: str = "", clear_key: Any = None, fmt: str = "hls") -> str:
    """Normalizes upstream server tag & URL into a crisp MEME quality badge."""
    merged = f"{tag} {url}".lower()
    if "4k" in merged or "2160" in merged or "uhd" in merged:
        return "4K"
    if "fhd" in merged or "1080" in merged:
        return "FHD"
    if "dlw" in merged:
        return "DLW"
    if re.search(r"\bdl\b", merged):
        return "DL"
    if clear_key or "+m" in merged or "m+" in merged or re.search(r"\bm\b", tag.lower()):
        return "M+"
    if "low" in merged or "240" in merged or "360" in merged:
        return "LOW"
    if "sd" in merged or "480" in merged:
        return "SD"
    if "hd" in merged or "720" in merged:
        return "HD"
    if fmt == "dash":
        return "DASH"
    if fmt == "iframe":
        return "WEB"
    return (tag or "HLS").upper()[:6]



def extract_vod_media_urls(html: str) -> list[dict[str, str]]:
    found: list[dict[str, str]] = []
    seen: set[str] = set()
    corpus = f"{html}\n{unpack_dean_edwards(html)}"
    for m3u8 in re.findall(r"https?://[^\s\"'<>\\]+?\.m3u8(?:\?[^\s\"'<>\\]*)?", corpus, flags=re.I):
        clean = m3u8.replace("\\", "")
        if clean not in seen:
            seen.add(clean)
            found.append({"url": clean, "format": "hls"})
    for mp4 in re.findall(r"https?://[^\s\"'<>\\]+?\.mp4(?:\?[^\s\"'<>\\]*)?", corpus, flags=re.I):
        clean = mp4.replace("\\", "")
        if clean not in seen:
            seen.add(clean)
            found.append({"url": clean, "format": "direct"})
    return found


def scrape_with_firecrawl(
    api_key: str,
    fg_code: str = DEFAULT_FG_CODE,
    target_url: str = TARGET_WEB_URL,
) -> dict[str, Any] | None:
    """
    Uses Firecrawl browser actions on https://web.dramalive.cc/ to bypass
    the Terms & Conditions screen, inject FG code `232425`, and capture
    post-activation page state.
    """
    if not api_key:
        print(
            "[firecrawl] FIRECRAWL_API_KEY not set — skipping Firecrawl browser step and running direct sync.",
            flush=True,
        )
        return None

    bypass_js = f"""
    (() => {{
      try {{
        localStorage.setItem('flutter.terms_accepted', 'true');
        localStorage.setItem('flutter.privacy_accepted', 'true');
        localStorage.setItem('flutter.fg_code', '{fg_code}');
        localStorage.setItem('fg_code', '{fg_code}');

        const acceptRegex = /(موافق|الموافقة|قبول|متابعة|استمرار|accept|agree|continue|ok)/i;
        for (const el of document.querySelectorAll('button, [role="button"], flt-semantics')) {{
          const txt = (el.textContent || el.getAttribute('aria-label') || '').trim();
          if (acceptRegex.test(txt)) {{
            el.click();
          }}
        }}

        const inputs = document.querySelectorAll('input');
        for (const inp of inputs) {{
          inp.focus();
          inp.value = '{fg_code}';
          inp.dispatchEvent(new Event('input', {{ bubbles: true }}));
          inp.dispatchEvent(new Event('change', {{ bubbles: true }}));
        }}

        const activateRegex = /(تفعيل|دخول|إرسال|activate|submit|enter|verify)/i;
        for (const el of document.querySelectorAll('button, [role="button"], flt-semantics')) {{
          const txt = (el.textContent || el.getAttribute('aria-label') || '').trim();
          if (activateRegex.test(txt)) {{
            el.click();
          }}
        }}
      }} catch (e) {{}}
    }})();
    """

    actions = [
        {"type": "wait", "milliseconds": 2200},
        {"type": "executeJavascript", "script": bypass_js},
        {"type": "wait", "milliseconds": 2500},
        {"type": "executeJavascript", "script": bypass_js},
        {"type": "wait", "milliseconds": 2000},
    ]

    try:
        if FirecrawlApp is not None:
            app = FirecrawlApp(api_key=api_key)
            if hasattr(app, "scrape_url"):
                result = app.scrape_url(
                    target_url,
                    params={
                        "formats": ["markdown", "html"],
                        "actions": actions,
                        "onlyMainContent": False,
                        "timeout": 45000,
                    },
                )
                return result if isinstance(result, dict) else getattr(result, "__dict__", None)

        resp = requests.post(
            "https://api.firecrawl.dev/v1/scrape",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={
                "url": target_url,
                "formats": ["markdown", "html"],
                "actions": actions,
                "onlyMainContent": False,
                "timeout": 45000,
            },
            timeout=60,
        )
        resp.raise_for_status()
        return resp.json()
    except Exception as exc:
        print(f"[firecrawl] Scrape warning (continuing with API sync): {exc}", flush=True)
        return None


class DramaLiveClient:
    def __init__(self, fg_code: str = DEFAULT_FG_CODE, language: str = "ar") -> None:
        self.fg_code = fg_code.strip() or DEFAULT_FG_CODE
        self.language = language
        self.device_id = str(uuid.uuid4())
        self.session = requests.Session()
        self.session.headers.update(
            {
                "Origin": "https://web.dramalive.cc",
                "Referer": "https://web.dramalive.cc/",
                "User-Agent": REAL_CHROME_UA,
            }
        )
        self.main_url = MAIN_BOOTSTRAP_URL
        self.live_url = DEFAULT_LIVE_URL
        self.smart_search_url = DEFAULT_SMART_SEARCH_URL
        self.redirect_url = DEFAULT_REDIRECT_URL
        self.redirect_down_until = 0.0

    def base_payload(self, fg_override: str | None = None, lang_override: str | None = None) -> dict[str, Any]:
        return {
            "user_id": "empty",
            "device_id": self.device_id,
            "device_api": "241",
            "version_name": "web_13.0.3",
            "language": lang_override or self.language,
            "timezone": "Etc/GMT",
            "device_type": "phone",
            "os_platform": "web",
            "os": "Chrome/130.0.0.0",
            "KEY_ACTIVATED_TYPE": fg_override or self.fg_code,
            "store": "web",
            "isStoreVersion": True,
            "isPremium": False,
            "isCoupon_active": False,
            "hideAds": False,
            "appCount": json.dumps({"runCount": 1, "adsLoaded": 0, "adsShowed": 0, "adsFailed": 0}),
            "mainServer": self.main_url,
        }

    def post_encrypted(self, url: str, payload: dict[str, Any], timeout: float = 10.0) -> dict[str, Any]:
        body = encrypt_payload(json.dumps(payload, separators=(",", ":")))
        res = self.session.post(url, data=body, timeout=timeout)
        res.raise_for_status()
        text = res.text.strip()
        if ":" not in text or text.startswith("<") or "Fatal error" in text:
            raise ValueError("Unexpected unencrypted response from upstream")
        return json.loads(decrypt_payload(text))

    def bootstrap_and_activate(self) -> None:
        try:
            settings = self.post_encrypted(
                f"{MAIN_BOOTSTRAP_URL}getSettings",
                self.base_payload(fg_override="KEY_ACTIVATED", lang_override="en"),
            )
            model = (settings.get("settings") or {}).get("serverSettingsModel") or {}
            if model.get("server_url"):
                self.main_url = str(model["server_url"])
            if model.get("live_url"):
                self.live_url = str(model["live_url"])
            if model.get("smart_search_url"):
                self.smart_search_url = str(model["smart_search_url"])
            if model.get("redirect_url"):
                self.redirect_url = str(model["redirect_url"])
        except Exception as exc:
            print(f"[api] getSettings fallback used: {exc}", flush=True)

        # Auto-activate FG code (terms gate bypassed automatically)
        try:
            act_payload = self.base_payload(fg_override="KEY_ACTIVATED", lang_override="en")
            act_payload["code"] = self.fg_code
            self.post_encrypted(f"{self.live_url.rstrip('/')}/activate", act_payload)
        except Exception as exc:
            print(f"[api] activate warning: {exc}", flush=True)

    # ---------------- Live TV / Radio ----------------
    def get_topics(self, kind: str = "tv") -> list[dict[str, str]]:
        payload = self.base_payload()
        payload["type"] = kind
        data = self.post_encrypted(f"{self.live_url.rstrip('/')}/getliveTopics", payload)
        topics = []
        for item in data.get("live_topics") or []:
            if item.get("id_topic") and item.get("name_topic"):
                topics.append(
                    {
                        "id": str(item["id_topic"]),
                        "name": str(item["name_topic"]),
                        "icon": str(item.get("img_url_topic") or ""),
                    }
                )
        return topics

    def get_channels(self, topic_id: str, kind: str = "tv") -> list[dict[str, Any]]:
        payload = self.base_payload()
        payload["type"] = kind
        payload["topic"] = topic_id
        data = self.post_encrypted(f"{self.live_url.rstrip('/')}/getLiveByTopic", payload)
        return [c for c in (data.get("live") or []) if c.get("id_live") and c.get("name")]

    def _parse_candidate(self, raw_seg: str, default_agent: str) -> list[dict[str, Any]]:
        seg = raw_seg.strip()
        if not seg:
            return []
        sep = seg.rfind(" -- ")
        body = seg[:sep].strip() if sep != -1 else seg
        agent = seg[sep + 4 :].strip() if sep != -1 else default_agent

        if ".LS.V2" in body:
            return [{"redirect_token": body, "agent": agent or "redirect"}]

        headers: dict[str, str] = {"User-Agent": REAL_CHROME_UA}
        target_url = ""
        tag = "HLS"
        clear_key = None
        accept_ssl = False

        if body.startswith("{"):
            try:
                obj = json.loads(body)
            except Exception:
                return []
            target_url = str(obj.get("url") or obj.get("iframe") or "").strip()
            if isinstance(obj.get("headers"), dict):
                for k, v in obj["headers"].items():
                    if isinstance(v, str) and v.strip():
                        headers[k] = v.strip()
            headers["User-Agent"] = REAL_CHROME_UA
            tag = re.sub(r"^description_|_$", "", str(obj.get("description") or "")) or "HLS"
            accept_ssl = obj.get("acceptSSL") in ("1", True)
            drm = obj.get("drm") or {}
            ck = drm.get("clearkey")
            if isinstance(ck, str) and ":" in ck:
                kid_b64, k_b64 = ck.split(":", 1)
                clear_key = {"kid": kid_b64, "k": k_b64}
        else:
            target_url = body

        if not target_url.startswith(("http://", "https://")):
            return []

        return [
            {
                "url": target_url,
                "headers": headers,
                "tag": tag,
                "accept_ssl": accept_ssl,
                "clear_key": clear_key,
            }
        ]

    def _resolve_redirect_tokens(self, channel_id: str, tokens: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if not tokens or time.time() < self.redirect_down_until:
            return []
        resolved: list[dict[str, Any]] = []
        base_redirect = self.redirect_url.rstrip("/")
        for tok in tokens:
            try:
                payload = self.base_payload()
                payload.update(
                    {
                        "id": channel_id,
                        "url": tok["redirect_token"],
                        "agent": tok.get("agent") or "redirect",
                    }
                )
                res = self.post_encrypted(f"{base_redirect}/glbr", payload, timeout=3.5)
                if res.get("result") == 0 and isinstance(res.get("data"), dict):
                    d = res["data"]
                    raw_items = [str(d.get("url") or "")]
                    if d.get("backup"):
                        raw_items.extend(str(d["backup"]).split(" -;- "))
                    for item in raw_items:
                        resolved.extend(self._parse_candidate(item, str(d.get("agent") or "")))
            except Exception:
                self.redirect_down_until = time.time() + 20.0
                break
        return resolved

    def _probe_candidate(self, cand: dict[str, Any]) -> list[dict[str, Any]]:
        url = cand["url"]
        headers = dict(cand.get("headers") or {"User-Agent": REAL_CHROME_UA})
        verify_tls = not cand.get("accept_ssl", False)

        if any(host in url for host in ("quotarevival.net", "ordernap.net", "shoof.alkass.net")):
            try:
                origin = f"{urlparse(url).scheme}://{urlparse(url).netloc}"
                page_headers = {**headers, "User-Agent": REAL_CHROME_UA, "Referer": headers.get("Referer") or f"{origin}/"}
                page = requests.get(url, headers=page_headers, timeout=5.0, verify=False)
                if 200 <= page.status_code < 300:
                    edges = extract_econfig_urls(page.text)
                    stream_headers = {"User-Agent": REAL_CHROME_UA, "Referer": f"{origin}/", "Origin": origin}
                    working: list[dict[str, Any]] = []
                    for edge_url in edges:
                        t0 = time.monotonic()
                        try:
                            probe = requests.get(edge_url, headers=stream_headers, timeout=4.0, verify=False)
                            latency_ms = int((time.monotonic() - t0) * 1000)
                            if 200 <= probe.status_code < 300 and "#EXTM3U" in probe.text[:200].upper():
                                working.append(
                                    {
                                        "url": edge_url,
                                        "format": "hls",
                                        "tag": cand.get("tag") or "HLS",
                                        "headers": stream_headers,
                                        "status": "verified",
                                        "latency_ms": latency_ms,
                                    }
                                )
                        except Exception:
                            continue
                    if working:
                        return working
            except Exception:
                pass
            return [{**cand, "format": "iframe", "status": "backup"}]

        t0 = time.monotonic()
        fmt = "dash" if ".mpd" in url.lower() else "hls"
        try:
            probe = requests.get(url, headers=headers, timeout=4.0, verify=verify_tls)
            latency_ms = int((time.monotonic() - t0) * 1000)
            head = probe.text.lstrip()[:200].upper()
            valid = ("#EXTM3U" in head) if fmt == "hls" else ("<MPD" in head or "dash" in probe.headers.get("Content-Type", ""))
            if 200 <= probe.status_code < 300 and valid:
                return [
                    {
                        "url": url,
                        "format": fmt,
                        "tag": cand.get("tag") or fmt.upper(),
                        "headers": headers,
                        "clear_key": cand.get("clear_key"),
                        "status": "verified",
                        "latency_ms": latency_ms,
                    }
                ]
        except Exception:
            pass
        return [{**cand, "format": fmt, "status": "backup"}]

    def fetch_channel_streams(self, channel_id: str) -> list[dict[str, Any]]:
        payload = self.base_payload()
        payload["id"] = channel_id
        data = self.post_encrypted(f"{self.live_url.rstrip('/')}/getLiveAllStreamsById", payload)
        live = data.get("live")
        if not isinstance(live, dict):
            return []

        raw_segments = [str(live.get("url") or "")]
        if live.get("backup"):
            raw_segments.extend(str(live["backup"]).split(" -;- "))

        default_agent = str(live.get("agent") or "")
        direct_cands: list[dict[str, Any]] = []
        redirect_tokens: list[dict[str, Any]] = []

        for seg in raw_segments:
            for item in self._parse_candidate(seg, default_agent):
                if "redirect_token" in item:
                    redirect_tokens.append(item)
                else:
                    direct_cands.append(item)

        redirect_resolved = self._resolve_redirect_tokens(channel_id, redirect_tokens)
        all_cands = redirect_resolved + direct_cands

        servers: list[dict[str, Any]] = []
        seen_urls: set[str] = set()
        for cand in all_cands:
            for resolved in self._probe_candidate(cand):
                u = resolved["url"]
                if u not in seen_urls:
                    seen_urls.add(u)
                    servers.append(resolved)

        def rank_key(srv: dict[str, Any]) -> tuple[int, int]:
            tier = 0 if srv.get("status") == "verified" else 1
            return (tier, int(srv.get("latency_ms", 99999)))

        servers.sort(key=rank_key)
        enriched: list[dict[str, Any]] = []
        for idx, srv in enumerate(servers, start=1):
            quality_tier = classify_quality_tier(
                str(srv.get("tag") or ""),
                str(srv.get("url") or ""),
                srv.get("clear_key"),
                str(srv.get("format") or "hls"),
            )
            enriched.append(
                {
                    **srv,
                    "server_index": idx,
                    "quality_tier": quality_tier,
                    "label": f"{idx} {quality_tier}",
                }
            )
        return enriched

    # ---------------- Series & Movies (VOD) ----------------
    def get_vod_topics(self) -> list[dict[str, Any]]:
        data = self.post_encrypted(
            f"{self.smart_search_url.rstrip('/')}/getShowsTopics",
            self.base_payload(),
            timeout=10.0,
        )
        topics = []
        for item in data.get("data") or []:
            if item.get("id") and item.get("name"):
                topics.append(
                    {
                        "id": str(item["id"]),
                        "name": str(item["name"]),
                        "image": str(item.get("image") or ""),
                    }
                )
        return topics

    def get_vod_page(self, topic_id: str, page: int = 1) -> list[dict[str, Any]]:
        payload = self.base_payload()
        payload["id"] = topic_id
        payload["page"] = page
        data = self.post_encrypted(
            f"{self.smart_search_url.rstrip('/')}/getShowsPage",
            payload,
            timeout=10.0,
        )
        items = []
        for item in data.get("data") or []:
            if item.get("id") and item.get("name"):
                items.append(
                    {
                        "id": str(item["id"]),
                        "name": str(item["name"]),
                        "image": str(item.get("image") or ""),
                    }
                )
        return items

    def get_vod_episodes(self, show_id: str) -> list[dict[str, Any]]:
        payload = self.base_payload()
        payload["id"] = show_id
        data = self.post_encrypted(
            f"{self.smart_search_url.rstrip('/')}/getShowEpisodes",
            payload,
            timeout=10.0,
        )
        return [
            {
                "id": str(ep["id"]),
                "name": str(ep.get("name") or ep["id"]),
                "parent_id": str(ep.get("parent_id") or show_id),
            }
            for ep in (data.get("data") or [])
            if ep.get("id")
        ]

    def fetch_vod_streams(self, item_id: str) -> list[dict[str, Any]]:
        payload = self.base_payload()
        payload["id"] = item_id
        data = self.post_encrypted(
            f"{self.smart_search_url.rstrip('/')}/analyzeSearchObject",
            payload,
            timeout=12.0,
        )
        rows = data.get("data") or []
        if not rows or not isinstance(rows[0], dict):
            return []

        raw_segments = []
        if rows[0].get("id"):
            raw_segments.append(str(rows[0]["id"]))
        if rows[0].get("backup"):
            raw_segments.extend(str(rows[0]["backup"]).split(" -;- "))

        servers: list[dict[str, Any]] = []
        seen_urls: set[str] = set()
        for seg in raw_segments:
            seg = seg.strip()
            if not seg:
                continue
            target_url = ""
            is_iframe = False
            headers: dict[str, str] = {"User-Agent": REAL_CHROME_UA}
            if seg.startswith("{"):
                try:
                    obj = json.loads(seg)
                except Exception:
                    continue
                target_url = str(obj.get("iframe") or obj.get("url") or "").strip()
                is_iframe = bool(obj.get("iframe"))
                if isinstance(obj.get("headers"), dict):
                    for k, v in obj["headers"].items():
                        if isinstance(v, str) and v.strip():
                            headers[k] = v.strip()
            else:
                target_url = seg

            if not target_url.startswith(("http://", "https://")) or target_url in seen_urls:
                continue
            seen_urls.add(target_url)

            if is_iframe:
                try:
                    origin = f"{urlparse(target_url).scheme}://{urlparse(target_url).netloc}"
                    page = requests.get(
                        target_url,
                        headers={**headers, "Referer": headers.get("Referer") or f"{origin}/"},
                        timeout=4.5,
                        verify=False,
                    )
                    if 200 <= page.status_code < 300:
                        extracted = extract_vod_media_urls(page.text)
                        for media in extracted:
                            if media["url"] not in seen_urls:
                                seen_urls.add(media["url"])
                                servers.append(
                                    {
                                        "url": media["url"],
                                        "format": media["format"],
                                        "headers": {**headers, "Referer": f"{origin}/", "Origin": origin},
                                        "status": "verified",
                                    }
                                )
                        if extracted:
                            continue
                except Exception:
                    pass
                servers.append({"url": target_url, "format": "iframe", "headers": headers, "status": "embed"})
            else:
                fmt = "dash" if ".mpd" in target_url.lower() else ("hls" if ".m3u8" in target_url.lower() else "direct")
                servers.append({"url": target_url, "format": fmt, "headers": headers, "status": "verified"})

        return servers


def write_live_outputs(channels_data: list[dict[str, Any]], json_path: Path, m3u_path: Path, fg_code: str) -> None:
    payload = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "source": TARGET_WEB_URL,
        "fg_code": fg_code,
        "terms_bypassed": True,
        "channels_count": len(channels_data),
        "channels": channels_data,
    }
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    m3u_lines = ["#EXTM3U"]
    for ch in channels_data:
        servers = ch.get("servers") or []
        best = next((s for s in servers if s.get("status") == "verified" and s.get("format") == "hls"), None)
        if not best:
            best = next((s for s in servers if s.get("status") == "verified"), None)
        if not best:
            continue
        logo = ch.get("logo") or ""
        group = ch.get("topic_name") or "Live TV"
        name = ch.get("name") or ch.get("id")
        m3u_lines.append(f'#EXTINF:-1 tvg-id="{ch["id"]}" tvg-logo="{logo}" group-title="{group}",{name}')
        headers = best.get("headers") or {}
        if headers.get("User-Agent"):
            m3u_lines.append(f'#EXTVLCOPT:http-user-agent={headers["User-Agent"]}')
        if headers.get("Referer"):
            m3u_lines.append(f'#EXTVLCOPT:http-referrer={headers["Referer"]}')
        m3u_lines.append(best["url"])

    m3u_path.write_text("\n".join(m3u_lines) + "\n", encoding="utf-8")


def write_vod_output(vod_data: list[dict[str, Any]], vod_path: Path, fg_code: str) -> None:
    series_items = [item for item in vod_data if item.get("is_series")]
    movie_items = [item for item in vod_data if not item.get("is_series")]
    payload = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "brand": "MEME",
        "source": TARGET_WEB_URL,
        "fg_code": fg_code,
        "terms_bypassed": True,
        "shows_count": len(vod_data),
        "series_count": len(series_items),
        "movies_count": len(movie_items),
        "series": series_items,
        "movies": movie_items,
        "shows": vod_data,
    }
    vod_path.parent.mkdir(parents=True, exist_ok=True)
    vod_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def write_unified_meme_catalog(
    channels_data: list[dict[str, Any]],
    vod_data: list[dict[str, Any]],
    catalog_path: Path,
    fg_code: str,
) -> None:
    payload = {
        "brand": "ميمي MEME",
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "source": TARGET_WEB_URL,
        "fg_code": fg_code,
        "terms_bypassed": True,
        "channels_count": len(channels_data),
        "series_count": sum(1 for item in vod_data if item.get("is_series")),
        "movies_count": sum(1 for item in vod_data if not item.get("is_series")),
        "channels": channels_data,
        "series": [item for item in vod_data if item.get("is_series")],
        "movies": [item for item in vod_data if not item.get("is_series")],
    }
    catalog_path.parent.mkdir(parents=True, exist_ok=True)
    catalog_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")



def sync_once(
    client: DramaLiveClient,
    firecrawl_key: str,
    topic_filter: list[str],
    vod_topic_filter: list[str],
    vod_limit: int,
    max_workers: int,
    json_path: Path,
    m3u_path: Path,
    vod_path: Path,
) -> None:
    scrape_with_firecrawl(firecrawl_key, fg_code=client.fg_code)
    client.bootstrap_and_activate()

    # 1) Sync Live TV / Sports / Radio Channels
    topics = client.get_topics("tv")
    if topic_filter:
        wanted = {t.lower() for t in topic_filter}
        topics = [t for t in topics if t["id"].lower() in wanted or t["name"].lower() in wanted]

    channel_jobs: list[tuple[dict[str, str], dict[str, Any]]] = []
    seen_ids: set[str] = set()
    for topic in topics:
        for ch in client.get_channels(topic["id"], "tv"):
            cid = str(ch["id_live"])
            if cid in seen_ids:
                continue
            seen_ids.add(cid)
            channel_jobs.append((topic, ch))

    results: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        future_map = {
            pool.submit(client.fetch_channel_streams, str(ch["id_live"])): (topic, ch)
            for topic, ch in channel_jobs
        }
        for fut in as_completed(future_map):
            topic, ch = future_map[fut]
            try:
                servers = fut.result()
            except Exception:
                servers = []
            results.append(
                {
                    "id": str(ch["id_live"]),
                    "name": str(ch["name"]),
                    "topic_id": topic["id"],
                    "topic_name": topic["name"],
                    "logo": str(ch.get("img_url") or ""),
                    "servers": servers,
                }
            )

    results.sort(key=lambda item: (item["topic_id"], item["name"]))
    write_live_outputs(results, json_path, m3u_path, client.fg_code)
    verified_count = sum(1 for c in results if any(s.get("status") == "verified" for s in c["servers"]))

    # 2) Sync Series & Movies (VOD)
    vod_results: list[dict[str, Any]] = []
    try:
        vod_topics = client.get_vod_topics()
        if vod_topic_filter:
            wanted_vod = {t.lower() for t in vod_topic_filter}
            vod_topics = [
                t for t in vod_topics if t["id"].lower() in wanted_vod or t["name"].lower() in wanted_vod
            ]
        else:
            vod_topics = vod_topics[:3]

        for vtopic in vod_topics:
            items = client.get_vod_page(vtopic["id"], 1)[:vod_limit]
            for item in items:
                is_series = (
                    "series" in vtopic["id"].lower()
                    or "/selary/" in item["id"].lower()
                    or "مسلسل" in item["name"]
                )
                episodes_out: list[dict[str, Any]] = []
                if is_series:
                    eps = client.get_vod_episodes(item["id"])[:5]
                    for ep in eps:
                        try:
                            srvs = client.fetch_vod_streams(ep["id"])
                        except Exception:
                            srvs = []
                        episodes_out.append({**ep, "servers": srvs})
                else:
                    try:
                        srvs = client.fetch_vod_streams(item["id"])
                    except Exception:
                        srvs = []
                    episodes_out.append({"id": item["id"], "name": item["name"], "servers": srvs})

                vod_results.append(
                    {
                        "id": item["id"],
                        "name": item["name"],
                        "topic_id": vtopic["id"],
                        "topic_name": vtopic["name"],
                        "image": item.get("image") or "",
                        "is_series": is_series,
                        "episodes": episodes_out,
                    }
                )
    except Exception as exc:
        print(f"[vod] Sync warning: {exc}", flush=True)

    write_vod_output(vod_results, vod_path, client.fg_code)
    unified_path = vod_path.parent / "meme_catalog.json"
    write_unified_meme_catalog(results, vod_results, unified_path, client.fg_code)

    print(
        f"[sync] {datetime.now().strftime('%H:%M:%S')} | MEME LiveChannels={len(results)} (Playable={verified_count}) | VODShows={len(vod_results)} -> {json_path}, {m3u_path}, {vod_path}, {unified_path}",
        flush=True,
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Continuously fetch and update DramaLive Live TV & Series/Movies via Firecrawl + live sync."
    )
    parser.add_argument("--api-key", default=os.getenv("FIRECRAWL_API_KEY", ""), help="Firecrawl API key")
    parser.add_argument("--fg-code", default=DEFAULT_FG_CODE, help="FG activation code (default: 232425)")
    parser.add_argument(
        "--topics",
        nargs="*",
        default=["bein_sport", "arabic_sport", "hot_now"],
        help="Live TV topic IDs to sync (empty for all topics)",
    )
    parser.add_argument(
        "--vod-topics",
        nargs="*",
        default=["Arabseed_ramadan2026_series", "Laroza_arabic_series", "Laroza_arabic_movies"],
        help="Series/Movies topic IDs to sync",
    )
    parser.add_argument("--vod-limit", type=int, default=6, help="Max shows per VOD topic (default: 6)")
    parser.add_argument("--interval", type=int, default=60, help="Refresh interval in seconds (default: 60)")
    parser.add_argument("--workers", type=int, default=8, help="Concurrent stream probes (default: 8)")
    parser.add_argument("--output", default="dramalive_channels.json", help="Live JSON output path")
    parser.add_argument("--m3u", default="dramalive_live.m3u", help="Live M3U playlist output path")
    parser.add_argument("--vod-output", default="dramalive_vod.json", help="VOD JSON output path")
    parser.add_argument("--once", action="store_true", help="Run a single sync cycle and exit")
    args = parser.parse_args()

    requests.packages.urllib3.disable_warnings()  # type: ignore[attr-defined]

    client = DramaLiveClient(fg_code=args.fg_code)
    json_path = Path(args.output)
    m3u_path = Path(args.m3u)
    vod_path = Path(args.vod_output)

    while not _STOP_REQUESTED:
        sync_once(
            client=client,
            firecrawl_key=args.api_key,
            topic_filter=args.topics,
            vod_topic_filter=args.vod_topics,
            vod_limit=args.vod_limit,
            max_workers=args.workers,
            json_path=json_path,
            m3u_path=m3u_path,
            vod_path=vod_path,
        )
        if args.once or _STOP_REQUESTED:
            break
        for _ in range(max(1, args.interval)):
            if _STOP_REQUESTED:
                break
            time.sleep(1)

    return 0


if __name__ == "__main__":
    sys.exit(main())
