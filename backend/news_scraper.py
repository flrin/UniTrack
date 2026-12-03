"""Faculty news scraper for cs.ubbcluj.ro (feature 04).

The parsers are pure: they take HTML or RSS text and return `NewsItem`s, so tests run on fixtures.
Network access is isolated in `_default_fetch`, and `refresh_faculty_news` writes the results.
"""

import hashlib
import logging
import re
import unicodedata
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Callable, Dict, List, Optional, Sequence, Tuple, Union
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx
from bs4 import BeautifulSoup
from sqlalchemy import func
from sqlalchemy.orm import Session

from models import FacultyAnnouncement

logger = logging.getLogger(__name__)

NEWS_BASE_URL = "https://www.cs.ubbcluj.ro"
NEWS_USER_AGENT = "UniTrack-Scraper/1.0"
NEWS_TIMEOUT_S = 15.0
SUMMARY_MAX_CHARS = 300

# Ordered: the first category whose keyword matches wins. Anything unmatched is "General".
CATEGORY_KEYWORDS: Tuple[Tuple[str, Tuple[str, ...]], ...] = (
    ("Scholarships", ("bursa", "burse", "bursier", "scholarship", "sociala", "performanta", "erasmus")),
    (
        "Internships",
        ("practica", "internship", "job", "jobs", "cariera", "career", "stagiu", "companii", "practica.cs.ubbcluj.ro"),
    ),
    (
        "Tuition/Admin",
        ("taxa", "taxe", "plata", "scolarizare", "inmatriculare", "inscriere", "inscrieri", "regulament", "secretariat", "tuition", "fee", "administrative"),
    ),
    (
        "Schedule/Exams",
        ("orar", "examen", "examene", "restante", "restanta", "mariri", "sesiune", "colocviu", "schedule", "exam", "retake"),
    ),
)

# Sidebar section headings, already normalized (accent-insensitive, lowercase).
SIDEBAR_TITLES: Tuple[str, ...] = ("informatii utile", "anunturi recente", "recent posts")
SIDEBAR_SELECTORS: Tuple[str, ...] = ("aside", "nav", "[class*=widget]", "#sidebar")
NEWS_PATH_MARKERS: Tuple[str, ...] = ("/anunturi/", "/news-announcements/")
# Section index pages are navigation, not announcements.
NEWS_INDEX_PATHS: Tuple[str, ...] = ("/anunturi", "/news-announcements", "/anunturi/anunturi-studenti")


@dataclass(frozen=True)
class NewsItem:
    id: str
    title: str
    summary: Optional[str]
    url: str
    language: str
    source_section: str
    category: str
    published_at: Optional[datetime]


@dataclass(frozen=True)
class NewsSource:
    url: str
    language: str
    source_section: str
    kind: str  # "listing" (HTML page) or "rss"
    # An optional source returning 404 is skipped silently instead of counting as a failure.
    optional: bool = False


DEFAULT_SOURCES: Tuple[NewsSource, ...] = (
    NewsSource(f"{NEWS_BASE_URL}/anunturi/", "ro", "main_ro", "listing"),
    NewsSource(f"{NEWS_BASE_URL}/anunturi/anunturi-studenti/", "ro", "students_ro", "listing"),
    NewsSource(f"{NEWS_BASE_URL}/news-announcements/", "en", "news_en", "listing"),
    NewsSource(f"{NEWS_BASE_URL}/anunturi/feed/", "ro", "rss", "rss", optional=True),
    NewsSource(f"{NEWS_BASE_URL}/news-announcements/feed/", "en", "rss", "rss", optional=True),
)


class NewsSourceError(RuntimeError):
    """Raised when every required news source failed, so there is nothing to show."""


def normalize_text(value: str) -> str:
    """Lowercase, strip diacritics (ș/ş/ţ/ț and friends), and collapse whitespace."""
    decomposed = unicodedata.normalize("NFKD", value)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", stripped).strip().lower()


def _keyword_pattern(keyword: str) -> str:
    # Short keywords match whole words only ("fee" must not hit "feedback").
    # Longer ones match word starts so Romanian plurals ("taxele", "examene") still match.
    escaped = re.escape(keyword)
    if len(keyword) <= 3:
        return rf"(?<![a-z0-9]){escaped}(?![a-z0-9])"
    return rf"(?<![a-z0-9]){escaped}"


_CATEGORY_PATTERNS: Tuple[Tuple[str, "re.Pattern[str]"], ...] = tuple(
    (
        category,
        re.compile("|".join(_keyword_pattern(keyword) for keyword in keywords)),
    )
    for category, keywords in CATEGORY_KEYWORDS
)


def classify_announcement(title: str, summary: Optional[str] = None) -> str:
    text = normalize_text(f"{title} {summary or ''}")
    for category, pattern in _CATEGORY_PATTERNS:
        if pattern.search(text):
            return category
    return "General"


def canonical_url(url: str) -> str:
    """Scheme and host lowercased, query, fragment and trailing slash removed."""
    parts = urlsplit(url.strip())
    path = parts.path.rstrip("/") or "/"
    return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), path, "", ""))


def news_item_id(url: Optional[str], title: str) -> str:
    """SHA-256 of the canonical URL. Only a link-less item falls back to its normalized title."""
    key = canonical_url(url) if url else f"sidebar:{normalize_text(title)}"
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def _clean_text(value: Optional[str]) -> str:
    return re.sub(r"\s+", " ", value or "").strip()


def _truncate(text: str, limit: int = SUMMARY_MAX_CHARS) -> Optional[str]:
    if not text:
        return None
    if len(text) <= limit:
        return text
    return text[: limit - 1].rstrip() + "…"


def _parse_datetime(value: str) -> Optional[datetime]:
    value = (value or "").strip()
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        try:
            parsed = parsedate_to_datetime(value)
        except (TypeError, ValueError):
            return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _is_http_url(url: str) -> bool:
    return urlsplit(url).scheme in ("http", "https") and bool(urlsplit(url).netloc)


def _make_item(
    title: str,
    summary: Optional[str],
    url: str,
    language: str,
    source_section: str,
    published_at: Optional[datetime],
) -> NewsItem:
    return NewsItem(
        id=news_item_id(url, title),
        title=title,
        summary=summary,
        url=url,
        language=language,
        source_section=source_section,
        category=classify_announcement(title, summary),
        published_at=published_at,
    )


def _dedupe(items: Sequence[NewsItem]) -> List[NewsItem]:
    seen: Dict[str, NewsItem] = {}
    for item in items:
        seen.setdefault(item.id, item)
    return list(seen.values())


def _anchor_items(container, page_url: str, language: str) -> List[NewsItem]:
    page_key = canonical_url(page_url)
    items: List[NewsItem] = []
    for anchor in container.select("a[href]"):
        url = urljoin(page_url, anchor["href"])
        title = _clean_text(anchor.get_text(" "))
        if not title or not _is_http_url(url) or canonical_url(url) == page_key:
            continue
        if urlsplit(url).path.rstrip("/") in NEWS_INDEX_PATHS:
            continue
        items.append(_make_item(title, None, url, language, "sidebar", None))
    return items


def extract_sidebar_items(
    soup: BeautifulSoup,
    page_url: str,
    language: str,
) -> List[NewsItem]:
    """Sticky notices from the sidebar. The first selector with a matching section wins.

    If no sidebar section matches, fall back to any announcement-path link in <main> or <body>.
    """
    for selector in SIDEBAR_SELECTORS:
        for container in soup.select(selector):
            text = normalize_text(container.get_text(" "))
            if not any(title in text for title in SIDEBAR_TITLES):
                continue
            items = _anchor_items(container, page_url, language)
            if items:
                return _dedupe(items)

    scope = soup.find("main") or soup.body or soup
    fallback = [
        item
        for item in _anchor_items(scope, page_url, language)
        if any(marker in item.url for marker in NEWS_PATH_MARKERS)
    ]
    return _dedupe(fallback)


def parse_listing_page(
    content: Union[bytes, str],
    page_url: str,
    language: str,
    source_section: str,
) -> List[NewsItem]:
    """Articles from a WordPress archive page, then sidebar notices. Duplicates are dropped."""
    soup = BeautifulSoup(content, "html.parser")
    items: List[NewsItem] = []

    for article in soup.select("article, .type-post"):
        link = article.select_one(".entry-title a[href], h1 a[href], h2 a[href], h3 a[href]")
        if link is None:
            continue
        url = urljoin(page_url, link["href"])
        title = _clean_text(link.get_text(" "))
        if not title or not _is_http_url(url):
            continue
        time_tag = article.select_one("time[datetime]")
        published_at = _parse_datetime(time_tag["datetime"]) if time_tag else None
        excerpt_tag = article.select_one(".entry-summary, .entry-content, p")
        summary = _truncate(_clean_text(excerpt_tag.get_text(" ")) if excerpt_tag else "")
        items.append(_make_item(title, summary, url, language, source_section, published_at))

    items.extend(extract_sidebar_items(soup, page_url, language))
    return _dedupe(items)


def _strip_html(value: str) -> str:
    return _clean_text(BeautifulSoup(value or "", "html.parser").get_text(" "))


def parse_rss_feed(content: bytes, language: str) -> List[NewsItem]:
    """RSS 2.0 items. Raises ET.ParseError on malformed XML; the caller counts that as a failure."""
    root = ET.fromstring(content)
    items: List[NewsItem] = []
    for entry in root.iter("item"):
        title = _clean_text(entry.findtext("title"))
        link = (entry.findtext("link") or "").strip()
        if not title or not _is_http_url(link):
            continue
        summary = _truncate(_strip_html(entry.findtext("description") or ""))
        published_at = _parse_datetime(entry.findtext("pubDate") or "")
        items.append(_make_item(title, summary, link, language, "rss", published_at))
    return _dedupe(items)


def _default_fetch(url: str) -> Optional[bytes]:
    """Returns the body, or None on 404. Other HTTP and network errors raise."""
    with httpx.Client(
        timeout=NEWS_TIMEOUT_S,
        follow_redirects=True,
        headers={"User-Agent": NEWS_USER_AGENT},
    ) as client:
        response = client.get(url)
    if response.status_code == 404:
        return None
    response.raise_for_status()
    return response.content


Fetcher = Callable[[str], Optional[bytes]]


def collect_news(
    sources: Sequence[NewsSource] = DEFAULT_SOURCES,
    fetcher: Fetcher = _default_fetch,
) -> Tuple[List[NewsItem], List[str]]:
    """Fetches and parses every source. Returns (items, failed source URLs)."""
    items: List[NewsItem] = []
    failed: List[str] = []
    for source in sources:
        try:
            body = fetcher(source.url)
        except Exception as exc:  # network error, timeout, 5xx
            logger.warning("News source %s failed: %s", source.url, exc)
            failed.append(source.url)
            continue
        if body is None:
            if not source.optional:
                failed.append(source.url)
            continue
        try:
            if source.kind == "rss":
                items.extend(parse_rss_feed(body, source.language))
            else:
                items.extend(
                    parse_listing_page(body, source.url, source.language, source.source_section)
                )
        except Exception as exc:  # malformed XML or unexpected markup
            logger.warning("News source %s could not be parsed: %s", source.url, exc)
            failed.append(source.url)
    return _dedupe(items), failed


def refresh_faculty_news(
    db: Session,
    sources: Sequence[NewsSource] = DEFAULT_SOURCES,
    fetcher: Fetcher = _default_fetch,
    now: Optional[datetime] = None,
) -> Dict[str, object]:
    """Inserts announcements not yet stored. Returns created, total and failed_sources.

    Raises NewsSourceError when every required source failed.
    """
    items, failed = collect_news(sources, fetcher)

    required = [source for source in sources if not source.optional]
    if required and all(source.url in failed for source in required):
        raise NewsSourceError("No faculty news source could be reached")

    scraped_at = now or datetime.now(timezone.utc)
    known_ids = {row[0] for row in db.query(FacultyAnnouncement.id).all()}
    created = 0
    for item in items:
        if item.id in known_ids:
            continue
        db.add(
            FacultyAnnouncement(
                id=item.id,
                title=item.title,
                summary=item.summary,
                url=item.url,
                language=item.language,
                source_section=item.source_section,
                category=item.category,
                published_at=item.published_at,
                scraped_at=scraped_at,
            )
        )
        known_ids.add(item.id)
        created += 1
    db.commit()

    total = db.query(func.count(FacultyAnnouncement.id)).scalar() or 0
    return {"created": created, "total": int(total), "failed_sources": failed}
