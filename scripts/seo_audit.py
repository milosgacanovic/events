#!/usr/bin/env python3
"""
SEO audit for events.danceresource.org.
Samples URLs from the events sitemaps, fetches them as Googlebot and checks the
rules from the round-3 handoff.

Every failure is recorded per URL. If the first pass finds any, the audit waits
--recheck-delay seconds (default 720: longer than the sitemaps' 10-minute cache),
re-fetches the sitemaps and each failing page with a cache-busting query string,
and classifies each failure:
  - transient: the URL left its sitemap, or the page now passes. Logged with the
    URL and first failure reason; does not fail the run.
  - confirmed: still listed and still failing. Fails the run (exit 1).
Transients are appended to <state-dir>/transients.jsonl. A URL that was
transient on 2+ days within 7 days is reported once as "[REPEAT]".

Usage: python3 scripts/seo_audit.py [--sample 60] [--seed 1] [--recheck-delay 720]
"""
import argparse
import json
import os
import random
import re
import sys
import time
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

BASE = "https://events.danceresource.org"
UA = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"
# Any entity left in the JSON-LD description (plain text, so it should have
# none): "&amp;", "&nbsp;", "&#039;", "&#8216;", …
ENTITY_IN_TEXT = re.compile(r"&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);")
# Text that was stored still encoded and then escaped again for HTML: shows up
# as "&amp;amp;", "&amp;#039;", "&amp;#8216;" in the page source (2026-12-02:
# venue "Musik &amp; Tanz" / "Studio de l&#039;ADC" from the importer).
DOUBLE_ENCODED = re.compile(r"&amp;(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);")

DEFAULT_STATE_DIR = "/var/lib/dr-events-seo-audit"
REPEAT_DAYS = 2      # transient on this many distinct days …
REPEAT_WINDOW = 7    # … within this many days → one [REPEAT] note

# Check key → label. Keys are stored in transients.jsonl and read by the daily report.
CHECKS = {
    "noindex": "noindex pages listed in sitemap",
    "canonical": "non-self canonicals",
    "jsonld": "pages without Event JSON-LD",
    "entity": "entity-encoding bugs",
    "desc": "descriptions >= 80 chars",
    "image": "JSON-LD image present",
    "dup_title": "duplicate titles in sample",
    "host_link": "host pages linking back to event",
    "noindex_hosts": "noindex host pages in hosts sitemap",
    "noindex_cities": "noindex city pages in cities sitemap",
    "noindex_series": "noindex series hubs in series sitemap",
}
# Landing-page sitemaps: check key → (sitemap marker, path segment, sample size)
LANDING = {
    "noindex_hosts": ("sitemap-hosts", "hosts", 10),
    "noindex_cities": ("sitemap-cities", "events/in", 5),
    "noindex_series": ("sitemap-series", "series", 5),
}


PUBLIC_BASE = BASE


def set_base(base):
    global BASE
    BASE = base.rstrip("/")


def now_ts():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def bust(url):
    """Same URL with a cache-busting query parameter."""
    return f"{url}{'&' if '?' in url else '?'}_seo_recheck={int(time.time() * 1000)}{random.randint(0, 999)}"


def get(url):
    if BASE != PUBLIC_BASE:
        url = url.replace(PUBLIC_BASE, BASE)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read().decode("utf-8", "ignore")


def sitemap_urls(sitemap_marker, path_segment, cache_bust=False):
    fetch = bust if cache_bust else (lambda u: u)
    index = get(fetch(f"{BASE}/sitemap.xml"))
    urls = []
    for sitemap in re.findall(r"<loc>([^<]+)</loc>", index):
        if sitemap_marker in sitemap:
            urls += re.findall(rf"<loc>([^<]+/{path_segment}/[^<]+)</loc>", get(fetch(sitemap)))
    return urls


def sitemap_event_urls(cache_bust=False):
    return sitemap_urls("sitemap-events", "events", cache_bust)


def page_robots_noindex(url, cache_bust=False):
    """True/False for a page's robots meta, None when the fetch fails."""
    try:
        html = get(bust(url) if cache_bust else url)
    except Exception:
        return None
    robots = re.search(r'<meta name="robots" content="([^"]*)"', html)
    return bool(robots and "noindex" in robots.group(1))


def noindex_in_sitemap(sitemap_marker, path_segment, sample_size):
    """Sample a non-event sitemap; every listed page must be indexable."""
    urls = sitemap_urls(sitemap_marker, path_segment)
    sample = random.sample(urls, min(sample_size, len(urls)))
    with ThreadPoolExecutor(max_workers=4) as pool:
        flags = list(pool.map(page_robots_noindex, sample))
    bad = [u for u, f in zip(sample, flags) if f]
    return len(urls), len([f for f in flags if f is not None]), bad


def event_jsonld(html):
    for block in re.findall(r'<script type="application/ld\+json"[^>]*>(.*?)</script>', html, re.S):
        try:
            data = json.loads(block)
        except ValueError:
            continue
        for item in data if isinstance(data, list) else [data]:
            if isinstance(item, dict) and item.get("@type") == "Event":
                return item
    return None


def audit(url, cache_bust=False):
    try:
        html = get(bust(url) if cache_bust else url)
    except Exception as exc:  # report network errors, don't crash
        return {"url": url, "error": str(exc)}
    robots = re.search(r'<meta name="robots" content="([^"]*)"', html)
    canonical = re.search(r'<link[^>]*rel="canonical"[^>]*href="([^"]+)"', html)
    title = re.search(r"<title>([^<]*)</title>", html)
    host = re.search(r'href="(?:https://events\.danceresource\.org)?/hosts/([a-z0-9-]+)"', html)
    ld = event_jsonld(html) or {}
    description = ld.get("description") or ""
    double = DOUBLE_ENCODED.search(html)
    in_text = ENTITY_IN_TEXT.search(description)
    return {
        "url": url,
        "noindex": bool(robots and "noindex" in robots.group(1)),
        "robots": robots.group(1) if robots else "",
        "self_canonical": bool(canonical and canonical.group(1).rstrip("/") == url.replace(BASE, PUBLIC_BASE).rstrip("/")),
        "canonical": canonical.group(1) if canonical else "",
        "title": title.group(1).strip() if title else "",
        "has_ld": bool(ld),
        "has_source": "isBasedOn" in ld,
        "has_offers": "offers" in ld,
        "has_image": bool(ld.get("image")),
        "desc_len": len(description),
        "desc_ok": len(description) >= 80,
        "entity_bug": bool(double or in_text),
        "entity_match": (double or in_text).group(0) if (double or in_text) else "",
        "host": host.group(1) if host else None,
    }


def page_failures(r):
    """Per-URL check failures for one audited event page: {check: reason}."""
    out = {}
    if r["noindex"]:
        out["noindex"] = f"robots meta \"{r['robots']}\""
    if not r["self_canonical"]:
        out["canonical"] = f"canonical is {r['canonical'] or 'missing'}"
    if not r["has_ld"]:
        out["jsonld"] = "no Event JSON-LD"
    if r["entity_bug"]:
        out["entity"] = f"entity-encoded text {r['entity_match']!r}"
    if not r["has_image"]:
        out["image"] = "Event JSON-LD has no image"
    if not r["desc_ok"]:
        out["desc"] = f"description {r['desc_len']} chars"
    return out


def host_links_to(host_slug, event_url, cache_bust=False):
    slug = event_url.rstrip("/").rsplit("/", 1)[1]
    url = f"{BASE}/hosts/{host_slug}"
    html = get(bust(url) if cache_bust else url)
    # A ?date=… variant is still a link to that event page (it canonicalizes
    # to /events/<slug>); host cards use it for single-date events.
    pattern = rf'<a[^>]+href="(?:{re.escape(PUBLIC_BASE)})?/events/{re.escape(slug)}(?:\?[^"]*)?"'
    return re.search(pattern, html) is not None


# ---------- recheck ----------

def recheck(failures, delay):
    """failures: list of {check, url, reason}. Returns (confirmed, transient)."""
    print(f"[{now_ts()}] first pass: {len(failures)} failure(s) on "
          f"{len({f['url'] for f in failures})} URL(s); rechecking in {delay}s", flush=True)
    time.sleep(delay)
    print(f"[{now_ts()}] recheck starting", flush=True)

    listed = {}

    def still_listed(check, url):
        key = check if check in LANDING else "events"
        if key not in listed:
            try:
                if key == "events":
                    listed[key] = set(sitemap_event_urls(cache_bust=True))
                else:
                    marker, segment, _ = LANDING[key]
                    listed[key] = set(sitemap_urls(marker, segment, cache_bust=True))
            except Exception as exc:
                print(f"[{now_ts()}] recheck: sitemap fetch failed ({exc}); treating URLs as still listed")
                listed[key] = None
        return listed[key] is None or url in listed[key]

    pages = {}

    def page(url):
        if url not in pages:
            pages[url] = audit(url, cache_bust=True)
        return pages[url]

    # Duplicate titles: recompute among the re-fetched pages that are still listed.
    dup_urls = [f["url"] for f in failures if f["check"] == "dup_title"]
    titles_now = Counter(page(u).get("title") for u in dup_urls
                         if still_listed("dup_title", u) and "error" not in page(u))

    confirmed, transient = [], []
    for f in failures:
        check, url = f["check"], f["url"]
        if not still_listed(check, url):
            transient.append({**f, "why": "no longer in sitemap"})
            continue
        try:
            if check in LANDING:
                ok = page_robots_noindex(url, cache_bust=True) is False
            elif check == "host_link":
                r = page(url)
                ok = "error" not in r and (r["noindex"] or not r["host"]
                                           or host_links_to(r["host"], url, cache_bust=True))
            elif check == "dup_title":
                r = page(url)
                ok = "error" not in r and titles_now[r["title"]] < 2
            else:
                r = page(url)
                ok = "error" not in r and check not in page_failures(r)
        except Exception as exc:
            ok = False
            f = {**f, "reason": f"{f['reason']} (recheck error: {exc})"}
        if ok:
            transient.append({**f, "why": "passes on recheck"})
        else:
            confirmed.append(f)
    return confirmed, transient


# ---------- transient history ----------

def record_transients(state_dir, transients):
    """Append today's transients; return URLs transient on REPEAT_DAYS+ days in
    REPEAT_WINDOW days that have not been reported in that window yet."""
    os.makedirs(state_dir, exist_ok=True)
    hist_path = os.path.join(state_dir, "transients.jsonl")
    notified_path = os.path.join(state_dir, "repeat-notified.json")
    now = datetime.now(timezone.utc)
    with open(hist_path, "a") as fh:
        for t in transients:
            fh.write(json.dumps({"ts": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "date": now.strftime("%Y-%m-%d"),
                                 "check": t["check"], "url": t["url"], "reason": t["reason"],
                                 "why": t["why"]}) + "\n")

    cutoff = (now - timedelta(days=REPEAT_WINDOW)).strftime("%Y-%m-%d")
    days, checks = defaultdict(set), defaultdict(set)
    with open(hist_path) as fh:
        for line in fh:
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get("date", "") > cutoff:
                days[e["url"]].add(e["date"])
                checks[e["url"]].add(e["check"])
    try:
        with open(notified_path) as fh:
            notified = json.load(fh)
    except (OSError, ValueError):
        notified = {}
    notified = {u: d for u, d in notified.items() if d > cutoff}

    repeats = []
    for url, ds in days.items():
        if len(ds) >= REPEAT_DAYS and url not in notified:
            repeats.append({"url": url, "days": sorted(ds), "checks": sorted(checks[url])})
            notified[url] = now.strftime("%Y-%m-%d")
    with open(notified_path, "w") as fh:
        json.dump(notified, fh, indent=1, sort_keys=True)
    return repeats


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sample", type=int, default=60)
    parser.add_argument("--seed", type=int, default=None)
    parser.add_argument("--base", default=BASE, help="site origin (e.g. a local build); sitemap URLs are rewritten to it")
    parser.add_argument("--recheck-delay", type=int, default=720,
                        help="seconds to wait before rechecking failures (default 720 = 12 min)")
    parser.add_argument("--state-dir", default=DEFAULT_STATE_DIR,
                        help="where transients.jsonl lives (use a temp dir for tests)")
    args = parser.parse_args()
    set_base(args.base)
    random.seed(args.seed)

    urls = sitemap_event_urls()
    sample = random.sample(urls, min(args.sample, len(urls)))
    with ThreadPoolExecutor(max_workers=8) as pool:
        rows = list(pool.map(audit, sample))
    ok = [r for r in rows if "error" not in r]
    n = len(ok)

    failures = []  # {check, url, reason}

    def fail(check, url, reason):
        failures.append({"check": check, "url": url, "reason": reason})

    for r in ok:
        for check, reason in page_failures(r).items():
            if check != "desc":
                fail(check, r["url"], reason)
    # Descriptions: up to 5% short is tolerated; above that, every short one is a failure.
    short = [r for r in ok if not r["desc_ok"]]
    if n - len(short) < 0.95 * n:
        for r in short:
            fail("desc", r["url"], f"description {r['desc_len']} chars")
    by_title = defaultdict(list)
    for r in ok:
        by_title[r["title"]].append(r["url"])
    for title, group in by_title.items():
        if len(group) > 1:
            for u in group:
                fail("dup_title", u, f"title shared by {len(group)} sampled pages: {title}")

    with_source = [r for r in ok if r["has_source"]]
    offers_ratio = (sum(r["has_offers"] for r in with_source) / len(with_source)) if with_source else 1.0
    host_checks = [r for r in ok if r["host"] and not r["noindex"]][:5]
    for r in host_checks:
        if not host_links_to(r["host"], r["url"]):
            fail("host_link", r["url"], f"host page /hosts/{r['host']} has no link to the event")
    landing_totals = {}
    for check, (marker, segment, size) in LANDING.items():
        total, checked, bad = noindex_in_sitemap(marker, segment, size)
        landing_totals[check] = (total, checked)
        for u in bad:
            fail(check, u, "listed in sitemap but page is noindex")

    print(f"Event URLs in sitemaps: {len(urls)} | sampled: {len(sample)} | fetch errors: {len(rows) - n}", flush=True)
    for f in failures:
        print(f"  [FIRST-PASS] {CHECKS[f['check']]}: {f['url']} — {f['reason']}")

    confirmed, transient = (recheck(failures, args.recheck_delay) if failures else ([], []))
    bad_by_check = defaultdict(list)
    for f in confirmed:
        bad_by_check[f["check"]].append(f)

    def nbad(check):
        return len(bad_by_check[check])

    results = [
        ("noindex", nbad("noindex")),
        ("canonical", nbad("canonical")),
        ("jsonld", nbad("jsonld")),
        ("entity", nbad("entity")),
        # Informational only: offers is intentionally NOT emitted (no price
        # fields in the DB; a price-less Offer just trades one GSC warning
        # for another — see commit bbc982b and SEO round 3 decision).
        (None, f"offers coverage (info, not enforced): {offers_ratio:.0%}"),
        ("dup_title", nbad("dup_title")),
        ("desc", f"{n - len(short)}/{n}" + (f" ({nbad('desc')} confirmed short)" if nbad("desc") else "")),
        ("image", f"{n - nbad('image')}/{n}"),
        ("host_link", f"{len(host_checks) - nbad('host_link')}/{len(host_checks)}"),
    ] + [(c, f"{nbad(c)}/{landing_totals[c][1]}") for c in LANDING]

    print(f"[{now_ts()}] results (after recheck)" if failures else f"[{now_ts()}] results")
    for check, value in results:
        if check is None:
            print(f"  [INFO] {value}")
            continue
        label = CHECKS[check]
        if check in LANDING:
            label += f" ({landing_totals[check][0]} listed)"
        print(f"  [{'FAIL' if nbad(check) else 'PASS'}] {label}: {value}")
        for f in bad_by_check[check]:
            print(f"      {f['url']} — {f['reason']}")
    for t in transient:
        print(f"  [TRANSIENT] {CHECKS[t['check']]}: {t['url']} — {t['why']}; first failure: {t['reason']}")

    try:
        repeats = record_transients(args.state_dir, transient)
    except OSError as exc:
        print(f"  [WARN] could not update transient history in {args.state_dir}: {exc}")
        repeats = []
    for rp in repeats:
        print(f"  [REPEAT] transient on {len(rp['days'])} days in {REPEAT_WINDOW}: {rp['url']} "
              f"({', '.join(CHECKS[c] for c in rp['checks'])}; {', '.join(rp['days'])})")

    sys.exit(1 if confirmed else 0)


if __name__ == "__main__":
    main()
