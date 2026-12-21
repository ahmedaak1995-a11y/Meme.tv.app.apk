#!/usr/bin/env python3
"""
MEME Streaming Platform — Full Catalog, Official Poster & Hidden beIN Sports Sync
==================================================================================
Zero external dependencies (Python 3 standard library only).

Features:
  1. Fetches ALL beIN Sports channels, ALL servers, and ALL qualities (4K/FHD/HD/SD/LOW/DL/DLW/M+)
     silently via the server's opaque vault proxy — zero raw stream URLs exposed.
     Saves to: data/bein_sport_hidden.json
  2. Fetches ALL series & movie topics and items (plus optional episodes & playback servers).
     Cleans noisy streaming titles automatically.
     Saves to: data/meme_full_vod.json
  3. Automatically resolves official portrait cinema posters for every series & movie missing
     one via IMDb Suggestion -> DuckDuckGo Images -> Arabic Wikipedia (zero API keys).
     Saves to: data/posters-cache.json
  4. Embeds cleaned titles, posters, series, movies, and featured channels directly into:
     data/catalog-snapshot.json (atomic write)
  5. Reloads the live server immediately via POST /api/catalog/reload.

Usage:
  python3 scripts/meme_full_sync.py
  python3 scripts/meme_full_sync.py --pages 2 --with-streams --stream-limit 40
  python3 scripts/meme_full_sync.py --base-url https://your-domain.com --token <ADMIN_TOKEN>
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import re
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
POSTERS_CACHE_PATH = DATA_DIR / "posters-cache.json"
SNAPSHOT_PATH = DATA_DIR / "catalog-snapshot.json"
BEIN_HIDDEN_PATH = DATA_DIR / "bein_sport_hidden.json"
FULL_VOD_PATH = DATA_DIR / "meme_full_vod.json"

BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
)

TRUSTED_POSTER_HOSTS = [
    "m.media-amazon.com",
    "image.tmdb.org",
    "media.elcinema.com",
    "elcinema.com",
    "static.hiamag.com",
    "etbilarabi.com",
    "images.akhbarelyom.com",
    "arcdn.scoopempire.com",
    "media.gemini.media",
    "upload.wikimedia.org",
    "thumb.wikimedia.org",
]

BLOCKED_POSTER_SUBSTRINGS = [
    "youtube.com",
    "ytimg.com",
    "facebook.com",
    "fbsbx.com",
    "instagram.com",
    "tiktok.com",
    "shutterstock",
    "istockphoto",
    "gettyimages",
    "alamy.com",
    "pinimg.com",
    "logo",
    "icon",
    "avatar",
    "sprite",
    ".svg",
]

NOISE_PREFIX_1 = re.compile(r"^(?:مشاهدة|تحميل|شاهد|مشاهده)\s+(?:و\s*تحميل\s+)?", re.IGNORECASE)
NOISE_PREFIX_2 = re.compile(r"^(?:فيلم|فلم|مسلسل|انمي|أنمي|كرتون|برنامج|مسرحية|عرض)\s+", re.IGNORECASE)
NOISE_SUFFIX = re.compile(
    r"\s*(?:كامل(?:ة)?\s*)?(?:مترجم(?:ة)?|مدبلج(?:ة)?|اون\s*لاين|أون\s*لاين|on\s*line|online|"
    r"بجودة\s*عالية|عالية\s*الجودة|فائق(?:ة)?\s*الجودة|شاهد\s*فور\s*يو|عرب\s*سيد|لاروزا|"
    r"ايجي\s*بست|ماي\s*سيما|wecima|egybest|arabseed|laroza|akwam|hd|fhd|4k|uhd|"
    r"1080p|720p|480p|bluray|web-dl|webrip|dvdrip|cam).*$",
    re.IGNORECASE,
)
YEAR_RE = re.compile(r"\b(19[6-9]\d|20[0-3]\d)\b")
VQD_RE = re.compile(r"""vqd=(["']?)([^"'&]+)\1""")
LATIN_WORD_RE = re.compile(r"[a-z]{3,}", re.IGNORECASE)


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def clean_vod_title(raw_title: str) -> str:
    title = (raw_title or "").strip()
    if not title:
        return ""
    title = NOISE_PREFIX_1.sub("", title)
    title = NOISE_PREFIX_2.sub("", title)
    title = NOISE_SUFFIX.sub("", title)
    title = re.sub(r"\s*[-–|•]+\s*$", "", title)
    title = re.sub(r"\s{2,}", " ", title).strip()
    if len(title) < 2:
        return re.sub(r"\s{2,}", " ", (raw_title or "").strip())
    return title


def extract_year(raw_title: str) -> Optional[str]:
    m = YEAR_RE.search(raw_title or "")
    return m.group(1) if m else None


def to_proxied_image(url: str) -> str:
    trimmed = (url or "").strip()
    if not (trimmed.startswith("http://") or trimmed.startswith("https://")):
        return ""
    return f"/api/logo?url={urllib.parse.quote(trimmed, safe='')}"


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


def http_get_text(
    url: str,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 12.0,
) -> Optional[str]:
    req_headers = {"User-Agent": BROWSER_UA, "Accept-Language": "ar,en;q=0.9"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read().decode("utf-8", errors="replace")
    except Exception:
        return None


def http_get_json(
    url: str,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 15.0,
    retries: int = 2,
) -> Optional[Any]:
    for attempt in range(retries + 1):
        text = http_get_text(url, headers=headers, timeout=timeout)
        if text:
            try:
                return json.loads(text)
            except json.JSONDecodeError:
                pass
        if attempt < retries:
            time.sleep(0.5 * (attempt + 1))
    return None


def http_post_json(
    url: str,
    payload: Optional[Dict[str, Any]] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 15.0,
) -> Optional[Any]:
    body = json.dumps(payload or {}).encode("utf-8")
    req_headers = {
        "User-Agent": BROWSER_UA,
        "Content-Type": "application/json",
    }
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=body, headers=req_headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            text = resp.read().decode("utf-8", errors="replace")
            return json.loads(text) if text else {}
    except Exception:
        return None


def score_image_candidate(url: str, width: int = 0, height: int = 0) -> int:
    lower = (url or "").lower()
    if not (lower.startswith("http://") or lower.startswith("https://")):
        return -999
    if any(bad in lower for bad in BLOCKED_POSTER_SUBSTRINGS):
        return -500

    score = 0
    if width > 0 and height > 0:
        ratio = width / float(height)
        if height >= width:
            if 0.56 <= ratio <= 0.82:
                score += 90
            elif 0.45 <= ratio <= 0.95:
                score += 55
            else:
                score += 15
        else:
            score -= 25
        if height >= 600:
            score += 25
        if height >= 1000:
            score += 15
        if width < 220 or height < 280:
            score -= 80

    for idx, host in enumerate(TRUSTED_POSTER_HOSTS):
        if host in lower:
            score += 65 - min(35, idx * 4)
            break

    if re.search(r"\.(jpg|jpeg|webp)(\?|$)", lower):
        score += 10
    if lower.startswith("https://"):
        score += 5
    return score


def fetch_imdb_poster(title: str) -> Optional[str]:
    cleaned = YEAR_RE.sub("", title or "").strip()
    if not cleaned:
        return None
    url = f"https://v3.sg.media-imdb.com/suggestion/x/{urllib.parse.quote(cleaned)}.json"
    data = http_get_json(url, timeout=6.0, retries=1)
    if not isinstance(data, dict):
        return None
    for entry in data.get("d") or []:
        if not isinstance(entry, dict):
            continue
        q = str(entry.get("q") or "").lower()
        img_obj = entry.get("i")
        if isinstance(img_obj, dict):
            img_url = str(img_obj.get("imageUrl") or "").strip()
            if img_url and (
                not q
                or any(k in q for k in ("feature", "tv", "series", "movie", "mini-series", "special"))
            ):
                return img_url
    return None


def fetch_ddg_poster(title: str, is_series: bool, year: Optional[str]) -> Optional[str]:
    kind_word = "مسلسل" if is_series else "فيلم"
    suffix = f" {year}" if year and year not in title else ""
    query = f"بوستر {kind_word} {title}{suffix}"
    page_url = f"https://duckduckgo.com/?q={urllib.parse.quote(query)}"
    html = http_get_text(page_url, timeout=7.0)
    if not html:
        return None
    m = VQD_RE.search(html)
    if not m:
        return None
    vqd = m.group(2)

    img_api = (
        f"https://duckduckgo.com/i.js?l=wt-wt&o=json"
        f"&q={urllib.parse.quote(query)}&vqd={urllib.parse.quote(vqd)}&f=,,,&p=1"
    )
    data = http_get_json(img_api, headers={"Referer": "https://duckduckgo.com/"}, timeout=8.0, retries=1)
    if not isinstance(data, dict):
        return None

    best_url: Optional[str] = None
    best_score = -1
    for row in (data.get("results") or [])[:18]:
        if not isinstance(row, dict):
            continue
        candidate = str(row.get("image") or "").strip()
        if not candidate:
            continue
        try:
            w = int(row.get("width") or 0)
            h = int(row.get("height") or 0)
        except (TypeError, ValueError):
            w, h = 0, 0
        sc = score_image_candidate(candidate, w, h)
        if sc > best_score:
            best_score = sc
            best_url = candidate
    return best_url if best_score >= 10 else None


def fetch_ar_wiki_poster(title: str, is_series: bool) -> Optional[str]:
    kind_word = "مسلسل" if is_series else "فيلم"
    search = f"{title} {kind_word}"
    url = (
        "https://ar.wikipedia.org/w/api.php?action=query&generator=search"
        f"&gsrsearch={urllib.parse.quote(search)}&gsrlimit=3"
        "&prop=pageimages&pithumbsize=600&format=json"
    )
    data = http_get_json(url, headers={"User-Agent": "MemeStreamingPlatform/1.0"}, timeout=6.0, retries=1)
    if not isinstance(data, dict):
        return None
    pages = (data.get("query") or {}).get("pages") or {}
    if isinstance(pages, dict):
        for p in pages.values():
            thumb = (p.get("thumbnail") or {}).get("source") if isinstance(p, dict) else None
            if thumb and isinstance(thumb, str) and ".svg" not in thumb.lower():
                return thumb
    return None


class PosterCache:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.lock = threading.Lock()
        self.entries: Dict[str, Dict[str, str]] = {}
        self.load()

    def load(self) -> None:
        if not self.path.exists():
            return
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for k, v in raw.items():
                    if isinstance(v, dict) and isinstance(v.get("url"), str):
                        self.entries[k] = v
        except Exception:
            pass

    @staticmethod
    def make_key(title: str, is_series: bool) -> str:
        prefix = "s" if is_series else "m"
        return f"{prefix}:{clean_vod_title(title).lower()}"

    def get(self, title: str, is_series: bool) -> Optional[str]:
        key = self.make_key(title, is_series)
        with self.lock:
            rec = self.entries.get(key)
        if not rec:
            return None
        url = rec.get("url", "")
        if url:
            return to_proxied_image(url)
        return None

    def resolve(self, raw_title: str, is_series: bool) -> Tuple[str, str]:
        cleaned = clean_vod_title(raw_title)
        if len(cleaned) < 2:
            return "", "skip"
        key = self.make_key(raw_title, is_series)
        with self.lock:
            existing = self.entries.get(key)
            if existing and existing.get("url"):
                return to_proxied_image(existing["url"]), existing.get("source", "cache")

        year = extract_year(raw_title)
        found_url: Optional[str] = None
        source = "none"
        has_latin = bool(LATIN_WORD_RE.search(cleaned))

        if has_latin:
            found_url = fetch_imdb_poster(cleaned)
            if found_url:
                source = "imdb"

        if not found_url:
            found_url = fetch_ddg_poster(cleaned, is_series, year)
            if found_url:
                source = "ddg"

        if not found_url and not has_latin:
            found_url = fetch_imdb_poster(cleaned)
            if found_url:
                source = "imdb"

        if not found_url:
            found_url = fetch_ar_wiki_poster(cleaned, is_series)
            if found_url:
                source = "ar_wiki"

        with self.lock:
            self.entries[key] = {
                "url": found_url or "",
                "source": source,
                "updatedAt": now_iso(),
            }

        return (to_proxied_image(found_url) if found_url else ""), source

    def save(self) -> None:
        with self.lock:
            snapshot = dict(self.entries)
        atomic_write_json(self.path, snapshot)


def sync_bein_sports(base_url: str, fg_code: str, workers: int) -> Dict[str, Any]:
    print("[1/5] جاري جلب باقة بي إن سبورت كاملة مع جميع السيرفرات والجودات (بشكل مخفي)...")
    api_url = (
        f"{base_url}/api/bein/catalog?servers=1&fgCode={urllib.parse.quote(fg_code)}&lang=ar"
    )
    data = http_get_json(api_url, timeout=90.0, retries=1)

    channels_out: List[Dict[str, Any]] = []
    if isinstance(data, dict) and isinstance(data.get("channels"), list):
        channels_out = data["channels"]
    else:
        # Fallback: list channels then resolve each channel's hidden streams concurrently
        ch_list_data = http_get_json(
            f"{base_url}/api/channels?topic=bein_sport&type=tv&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
            timeout=25.0,
        )
        raw_channels = (ch_list_data or {}).get("channels") or []

        def fetch_one(ch: Dict[str, Any]) -> Dict[str, Any]:
            cid = str(ch.get("id") or "")
            st = http_get_json(
                f"{base_url}/api/channel/{urllib.parse.quote(cid, safe='')}/streams"
                f"?type=tv&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
                timeout=30.0,
                retries=1,
            ) or {}
            sources = st.get("sources") or []
            return {
                "id": cid,
                "name": ch.get("name", ""),
                "logoUrl": ch.get("logoUrl", ""),
                "serversCount": len(sources),
                "servers": [
                    {
                        "label": s.get("label", ""),
                        "tag": s.get("tag", ""),
                        "format": s.get("format", ""),
                        "status": s.get("status", ""),
                        "latencyMs": s.get("latencyMs"),
                        "streamHidden": True,
                        "proxiedUrl": s.get("proxiedUrl", ""),
                    }
                    for s in sources
                ],
            }

        with concurrent.futures.ThreadPoolExecutor(max_workers=max(2, min(workers, 5))) as ex:
            channels_out = list(ex.map(fetch_one, raw_channels))

    with_servers = sum(1 for c in channels_out if (c.get("serversCount") or 0) > 0)
    total_servers = sum(int(c.get("serversCount") or 0) for c in channels_out)

    result = {
        "topic": "bein_sport",
        "fgCode": fg_code,
        "streamHidden": True,
        "totalChannels": len(channels_out),
        "channelsWithServers": with_servers,
        "totalServers": total_servers,
        "updatedAt": now_iso(),
        "channels": channels_out,
    }
    atomic_write_json(BEIN_HIDDEN_PATH, result)
    print(
        f"    -> تم حفظ {len(channels_out)} قناة بي إن سبورت "
        f"({with_servers} تعمل، إجمالي {total_servers} سيرفر مخفي) في {BEIN_HIDDEN_PATH.name}"
    )
    return result


def fetch_vod_catalog(
    base_url: str,
    fg_code: str,
    pages: int,
    max_topics: int,
    workers: int,
    with_streams: bool,
    stream_limit: int,
) -> Dict[str, Any]:
    print("[2/5] جاري جلب جميع أقسام وقوائم المسلسلات والأفلام...")
    topics_resp = http_get_json(
        f"{base_url}/api/vod/topics?fgCode={urllib.parse.quote(fg_code)}&lang=ar",
        timeout=25.0,
    )
    all_topics: List[Dict[str, Any]] = (topics_resp or {}).get("topics") or []
    if max_topics > 0:
        selected_topics = all_topics[:max_topics]
    else:
        selected_topics = all_topics

    series_topics = [t for t in all_topics if t.get("categoryKind") == "series"]
    movie_topics = [t for t in all_topics if t.get("categoryKind") == "movies"]

    tasks: List[Tuple[Dict[str, Any], int]] = []
    for t in selected_topics:
        for p in range(1, max(1, pages) + 1):
            tasks.append((t, p))

    def fetch_page(task: Tuple[Dict[str, Any], int]) -> List[Dict[str, Any]]:
        topic, page_num = task
        tid = str(topic.get("id") or "")
        resp = http_get_json(
            f"{base_url}/api/vod/items?topic={urllib.parse.quote(tid, safe='')}"
            f"&page={page_num}&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
            timeout=25.0,
            retries=1,
        )
        rows = (resp or {}).get("items") or []
        out = []
        for row in rows:
            if not isinstance(row, dict) or not row.get("id"):
                continue
            cleaned_name = clean_vod_title(str(row.get("name") or ""))
            if not cleaned_name:
                continue
            out.append(
                {
                    "id": str(row["id"]),
                    "name": cleaned_name,
                    "imageUrl": str(row.get("imageUrl") or ""),
                    "isSeries": bool(row.get("isSeries")),
                    "topicId": tid,
                    "topicName": str(topic.get("name") or ""),
                }
            )
        return out

    seen_ids = set()
    all_items: List[Dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(2, min(workers, 6))) as ex:
        for batch in ex.map(fetch_page, tasks):
            for item in batch:
                if item["id"] in seen_ids:
                    continue
                seen_ids.add(item["id"])
                all_items.append(item)

    if with_streams and all_items:
        target_items = all_items if stream_limit <= 0 else all_items[:stream_limit]
        print(f"    -> جاري جلب الحلقات وروابط السيرفرات لـ {len(target_items)} عمل...")

        def enrich_streams(item: Dict[str, Any]) -> None:
            item_id = item["id"]
            if item["isSeries"]:
                ep_resp = http_get_json(
                    f"{base_url}/api/vod/episodes?id={urllib.parse.quote(item_id, safe='')}"
                    f"&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
                    timeout=20.0,
                    retries=1,
                )
                episodes = (ep_resp or {}).get("episodes") or []
                item["episodesCount"] = len(episodes)
                item["episodes"] = episodes[:60]
                if episodes:
                    first_ep_id = str(episodes[0].get("id") or "")
                    if first_ep_id:
                        st_resp = http_get_json(
                            f"{base_url}/api/vod/streams?id={urllib.parse.quote(first_ep_id, safe='')}"
                            f"&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
                            timeout=22.0,
                            retries=1,
                        )
                        item["sampleStreams"] = (st_resp or {}).get("sources") or []
            else:
                st_resp = http_get_json(
                    f"{base_url}/api/vod/streams?id={urllib.parse.quote(item_id, safe='')}"
                    f"&fgCode={urllib.parse.quote(fg_code)}&lang=ar",
                    timeout=22.0,
                    retries=1,
                )
                item["sampleStreams"] = (st_resp or {}).get("sources") or []

        with concurrent.futures.ThreadPoolExecutor(max_workers=max(2, min(workers, 4))) as ex:
            list(ex.map(enrich_streams, target_items))

    series_items = [x for x in all_items if x["isSeries"]]
    movie_items = [x for x in all_items if not x["isSeries"]]
    print(
        f"    -> تم جلب {len(all_topics)} قسم VOD | "
        f"{len(series_items)} مسلسل | {len(movie_items)} فيلم"
    )
    return {
        "updatedAt": now_iso(),
        "fgCode": fg_code,
        "allTopics": all_topics,
        "seriesTopics": series_topics,
        "movieTopics": movie_topics,
        "series": series_items,
        "movies": movie_items,
        "allItems": all_items,
    }


def fetch_missing_posters(items: List[Dict[str, Any]], cache: PosterCache, workers: int) -> int:
    print("[3/5] جاري البحث عن البوسترات الرسمية لكل مسلسل وفيلم بدون صورة...")
    missing: List[Dict[str, Any]] = []
    from_cache = 0
    for item in items:
        if item.get("imageUrl"):
            continue
        cached = cache.get(item["name"], item["isSeries"])
        if cached:
            item["imageUrl"] = cached
            from_cache += 1
        else:
            missing.append(item)

    if not missing:
        print(f"    -> جميع الصور مكتملة ({from_cache} من الكاش)")
        return from_cache

    resolved_count = 0
    lock = threading.Lock()

    def worker(item: Dict[str, Any]) -> None:
        nonlocal resolved_count
        url, _source = cache.resolve(item["name"], item["isSeries"])
        if url:
            item["imageUrl"] = url
            with lock:
                resolved_count += 1

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(2, min(workers, 6))) as ex:
        list(ex.map(worker, missing))

    cache.save()
    total_ready = from_cache + resolved_count
    print(
        f"    -> تم جلب {resolved_count} بوستر جديد (+{from_cache} من الكاش) "
        f"وحفظها في {POSTERS_CACHE_PATH.name}"
    )
    return total_ready


def build_hero_slides(
    series: List[Dict[str, Any]],
    movies: List[Dict[str, Any]],
    channels: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    slides: List[Dict[str, Any]] = []
    for s in [x for x in series if x.get("imageUrl")][:3]:
        slides.append(
            {
                "id": f"hero_series_{s['id']}",
                "title": s["name"],
                "subtitle": "مسلسل مميز متوفر بجودات متعددة وسيرفرات سريعة",
                "imageUrl": s["imageUrl"],
                "targetType": "series",
                "topicId": s.get("topicId", ""),
                "vodItem": {
                    "id": s["id"],
                    "name": s["name"],
                    "imageUrl": s["imageUrl"],
                    "isSeries": True,
                    "topicId": s.get("topicId", ""),
                },
            }
        )
    for m in [x for x in movies if x.get("imageUrl")][:2]:
        slides.append(
            {
                "id": f"hero_movie_{m['id']}",
                "title": m["name"],
                "subtitle": "أحدث الأفلام المختارة للمشاهدة المباشرة بدون تقطيع",
                "imageUrl": m["imageUrl"],
                "targetType": "movie",
                "topicId": m.get("topicId", ""),
                "vodItem": {
                    "id": m["id"],
                    "name": m["name"],
                    "imageUrl": m["imageUrl"],
                    "isSeries": False,
                    "topicId": m.get("topicId", ""),
                },
            }
        )
    if len(slides) < 5 and channels:
        ch = channels[0]
        slides.append(
            {
                "id": f"hero_live_{ch.get('id', 'bein')}",
                "title": ch.get("name", "beIN Sports"),
                "subtitle": "بث مباشر رياضي بكل السيرفرات والجودات حتى 4K",
                "imageUrl": "/assets/meme-intro-poster.jpg",
                "targetType": "channel",
                "topicId": ch.get("topicId", "bein_sport"),
                "channel": ch,
            }
        )
    return slides[:6]


def embed_into_snapshot(
    base_url: str,
    fg_code: str,
    vod: Dict[str, Any],
    bein_data: Optional[Dict[str, Any]],
) -> None:
    print("[4/5] جاري تضمين المسلسلات والأفلام والبوسترات تلقائياً داخل بيانات المنصة...")
    existing_home: Dict[str, Any] = {}
    channels_count = 0
    if SNAPSHOT_PATH.exists():
        try:
            old = json.loads(SNAPSHOT_PATH.read_text(encoding="utf-8"))
            if isinstance(old, dict) and isinstance(old.get("home"), dict):
                existing_home = old["home"]
                channels_count = int(old.get("channelsCount") or 0)
        except Exception:
            pass

    if not existing_home.get("featuredChannels"):
        home_live = http_get_json(
            f"{base_url}/api/home?fgCode={urllib.parse.quote(fg_code)}&lang=ar",
            timeout=30.0,
            retries=1,
        )
        if isinstance(home_live, dict):
            existing_home = home_live

    def strip_vod_item(item: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": item["id"],
            "name": clean_vod_title(item["name"]),
            "imageUrl": item.get("imageUrl", ""),
            "isSeries": bool(item.get("isSeries")),
            "topicId": item.get("topicId", ""),
        }

    # Prioritize Ramadan 2026 / Turkish / Arabic series & Arabic / English movies with posters
    series_with_img = [x for x in vod["series"] if x.get("imageUrl")]
    series_no_img = [x for x in vod["series"] if not x.get("imageUrl")]
    movies_with_img = [x for x in vod["movies"] if x.get("imageUrl")]
    movies_no_img = [x for x in vod["movies"] if not x.get("imageUrl")]

    def sort_priority(items: List[Dict[str, Any]], tokens: List[str]) -> List[Dict[str, Any]]:
        def score(it: Dict[str, Any]) -> int:
            tid = str(it.get("topicId") or "").lower()
            for idx, tok in enumerate(tokens):
                if tok in tid:
                    return 100 - idx * 10
            return 0

        return sorted(items, key=score, reverse=True)

    ordered_series = sort_priority(series_with_img, ["ramadan2026", "turkish", "arabic"]) + series_no_img
    ordered_movies = sort_priority(movies_with_img, ["arabic", "english", "foreign"]) + movies_no_img

    latest_series = [strip_vod_item(x) for x in ordered_series[:20]]
    latest_movies = [strip_vod_item(x) for x in ordered_movies[:20]]

    featured_channels = list(existing_home.get("featuredChannels") or [])
    if not featured_channels and bein_data and bein_data.get("channels"):
        featured_channels = [
            {
                "id": c["id"],
                "name": c["name"],
                "logoUrl": c.get("logoUrl", ""),
                "topicId": "bein_sport",
                "type": "tv",
            }
            for c in bein_data["channels"][:24]
        ]

    home_payload = {
        "heroSlides": build_hero_slides(latest_series, latest_movies, featured_channels),
        "featuredChannels": featured_channels,
        "latestSeries": latest_series,
        "latestMovies": latest_movies,
        "seriesTopics": vod["seriesTopics"] or existing_home.get("seriesTopics") or [],
        "movieTopics": vod["movieTopics"] or existing_home.get("movieTopics") or [],
        "sportMatches": existing_home.get("sportMatches") or [],
        "tvTopicsCount": int(existing_home.get("tvTopicsCount") or 0),
        "updatedAt": now_iso(),
    }

    stored = {
        "fgCode": fg_code,
        "updatedAt": now_iso(),
        "home": home_payload,
        "channelsCount": max(channels_count, len(featured_channels)),
        "vodTopicsCount": len(vod["allTopics"]),
    }

    atomic_write_json(SNAPSHOT_PATH, stored)
    atomic_write_json(
        FULL_VOD_PATH,
        {
            "updatedAt": now_iso(),
            "fgCode": fg_code,
            "seriesCount": len(vod["series"]),
            "moviesCount": len(vod["movies"]),
            "seriesTopics": vod["seriesTopics"],
            "movieTopics": vod["movieTopics"],
            "series": vod["series"],
            "movies": vod["movies"],
        },
    )
    print(f"    -> تم التضمين بنجاح في {SNAPSHOT_PATH.name} و {FULL_VOD_PATH.name}")


def notify_server_reload(base_url: str, token: str) -> None:
    print("[5/5] جاري إبلاغ السيرفر الحي بإعادة تحميل البيانات الجديدة...")
    headers: Dict[str, str] = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    resp = http_post_json(f"{base_url}/api/catalog/reload", payload={}, headers=headers, timeout=15.0)
    if isinstance(resp, dict) and resp.get("ok"):
        posters = resp.get("posters") or {}
        print(
            f"    -> تم تحديث المنصة فوراً! إجمالي البوسترات المحفوظة: "
            f"{posters.get('withPoster', 0)}/{posters.get('totalCached', 0)}"
        )
    else:
        print("    -> تم حفظ الملفات على القرص بنجاح (سيقرؤها السيرفر تلقائياً).")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="MEME full catalog, official poster & hidden beIN Sports sync script (stdlib only)."
    )
    parser.add_argument("--base-url", default="http://127.0.0.1:3000", help="Server base URL")
    parser.add_argument("--fg-code", default="232425", help="Upstream activation code")
    parser.add_argument("--pages", type=int, default=1, help="Pages to fetch per VOD topic")
    parser.add_argument("--max-topics", type=int, default=0, help="Limit VOD topics (0 = all)")
    parser.add_argument("--workers", type=int, default=5, help="Concurrent worker threads")
    parser.add_argument("--with-streams", action="store_true", help="Also fetch episodes & playback servers")
    parser.add_argument("--stream-limit", type=int, default=30, help="Max VOD items for stream fetch (0 = all)")
    parser.add_argument("--skip-posters", action="store_true", help="Skip external official poster lookup")
    parser.add_argument("--skip-bein", action="store_true", help="Skip beIN Sports hidden server sync")
    parser.add_argument("--token", default="", help="Optional admin Bearer token for remote reload")
    args = parser.parse_args()

    base_url = args.base_url.rstrip("/")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    poster_cache = PosterCache(POSTERS_CACHE_PATH)

    bein_data: Optional[Dict[str, Any]] = None
    if not args.skip_bein:
        bein_data = sync_bein_sports(base_url, args.fg_code, args.workers)

    vod_data = fetch_vod_catalog(
        base_url=base_url,
        fg_code=args.fg_code,
        pages=args.pages,
        max_topics=args.max_topics,
        workers=args.workers,
        with_streams=args.with_streams,
        stream_limit=args.stream_limit,
    )

    if not args.skip_posters and vod_data["allItems"]:
        fetch_missing_posters(vod_data["allItems"], poster_cache, args.workers)

    if vod_data["allItems"]:
        embed_into_snapshot(base_url, args.fg_code, vod_data, bein_data)

    notify_server_reload(base_url, args.token)
    print("\nاكتملت المزامنة الشاملة لمنصة ميمي MEME بنجاح.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
