import os
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import _news_refresh_minutes, app
from models import FacultyAnnouncement, User, UserAnnouncementRead
from news_scraper import (
    NewsSource,
    NewsSourceError,
    canonical_url,
    classify_announcement,
    collect_news,
    news_item_id,
    normalize_text,
    parse_listing_page,
    parse_rss_feed,
    refresh_faculty_news,
)

from auth_support import bearer_value

LISTING_URL = "https://www.cs.ubbcluj.ro/anunturi/"
RSS_URL = "https://www.cs.ubbcluj.ro/anunturi/feed/"

# Classic WordPress archive with a widget sidebar.
CLASSIC_LISTING = """<html><body><main>
<article class="type-post">
  <h2 class="entry-title"><a href="/anunturi/bursa-erasmus-2026/">Bursa Erasmus pentru semestrul 1</a></h2>
  <time datetime="2026-11-02T09:30:00+02:00">2 noiembrie 2026</time>
  <div class="entry-summary"><p>Depunerea dosarelor se face pana pe 15 noiembrie. Detalii la secretariat.</p></div>
</article>
<article class="type-post">
  <h2 class="entry-title"><a href="/anunturi/examene-restante-iarna/">Examene de restanta in ianuarie</a></h2>
  <time datetime="2026-11-05T10:00:00+02:00">5 noiembrie 2026</time>
  <div class="entry-summary"><p>Programarea examenelor de restanta.</p></div>
</article>
<article class="type-post">
  <h2 class="entry-title"><a href="https://practica.cs.ubbcluj.ro/">Oferte de practica</a></h2>
  <time datetime="2026-11-06T08:00:00Z">6 noiembrie 2026</time>
  <p>Companiile partenere au publicat noi oferte.</p>
</article>
<article class="type-post">
  <h2 class="entry-title"><a href="/anunturi/program-biblioteca/">Program biblioteca</a></h2>
</article>
</main>
<aside class="widget-area">
  <section class="widget"><h2 class="widget-title">Informații utile</h2>
    <ul>
      <li><a href="/anunturi/taxe-2026/">Taxe universitare 2026</a></li>
      <li><a href="/anunturi/bursa-erasmus-2026/">Bursa Erasmus pentru semestrul 1</a></li>
    </ul>
  </section>
</aside></body></html>
"""

# Block theme: the sidebar is a <nav> with no widget classes.
BLOCK_THEME_LISTING = """<html><body>
<nav><p>Informatii utile</p><a href="/anunturi/regulament/">Regulament studii</a></nav>
<main><article><h2><a href="/anunturi/orar-sala/">Orar sala C310</a></h2></article></main>
</body></html>
"""

# No sidebar at all: only the announcement-path fallback applies. The section index link is ignored.
NO_SIDEBAR_LISTING = """<html><body><main>
<a href="/anunturi/">Anunturi</a>
<a href="/anunturi/program-examene/">Program examene</a>
<a href="/contact/">Contact</a>
</main></body></html>
"""

RSS_FEED = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>FMI</title>
<item>
  <title>Burse sociale semestrul 1</title>
  <link>https://www.cs.ubbcluj.ro/anunturi/burse-sociale/</link>
  <description>&lt;p&gt;Cererile se depun &lt;b&gt;pana pe 20&lt;/b&gt; noiembrie.&lt;/p&gt;</description>
  <pubDate>Mon, 02 Nov 2026 09:00:00 +0200</pubDate>
</item>
<item><title>Item without a link</title><link></link></item>
<item><title>Burse sociale duplicate</title><link>https://www.cs.ubbcluj.ro/anunturi/burse-sociale</link></item>
</channel></rss>
""".encode("utf-8")


def _engine():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    return engine


class TestClassifier(unittest.TestCase):
    def test_categories_are_accent_insensitive(self):
        self.assertEqual(classify_announcement("Burse sociale", None), "Scholarships")
        self.assertEqual(classify_announcement("Înscrieri la master", None), "Tuition/Admin")
        self.assertEqual(classify_announcement("Taxele de școlarizare", None), "Tuition/Admin")
        self.assertEqual(classify_announcement("Sesiunea de examene", None), "Schedule/Exams")
        self.assertEqual(classify_announcement("Oferte de practică", None), "Internships")

    def test_short_keywords_match_whole_words_only(self):
        self.assertEqual(classify_announcement("Feedback despre cursuri", None), "General")
        self.assertEqual(classify_announcement("Program biblioteca", None), "General")

    def test_summary_contributes_and_order_breaks_ties(self):
        self.assertEqual(classify_announcement("Anunț", "Depunerea la secretariat"), "Tuition/Admin")
        # Scholarships outranks Schedule/Exams when both match.
        self.assertEqual(classify_announcement("Bursa și examenul", None), "Scholarships")

    def test_normalize_strips_diacritics(self):
        self.assertEqual(normalize_text("  Informații  Utile "), "informatii utile")


class TestUrlIdentity(unittest.TestCase):
    def test_canonical_url_drops_query_fragment_and_trailing_slash(self):
        self.assertEqual(
            canonical_url("HTTPS://WWW.cs.ubbcluj.ro/anunturi/x/?utm=1#top"),
            "https://www.cs.ubbcluj.ro/anunturi/x",
        )

    def test_same_article_gets_same_id_across_spellings(self):
        first = news_item_id("https://www.cs.ubbcluj.ro/anunturi/x/", "Titlu")
        second = news_item_id("https://www.cs.ubbcluj.ro/anunturi/x?ref=sidebar", "Alt titlu")
        self.assertEqual(first, second)


class TestListingParser(unittest.TestCase):
    def test_classic_layout_yields_articles_and_dedupes_sidebar(self):
        items = parse_listing_page(CLASSIC_LISTING, LISTING_URL, "ro", "main_ro")
        titles = [item.title for item in items]
        self.assertEqual(
            titles,
            [
                "Bursa Erasmus pentru semestrul 1",
                "Examene de restanta in ianuarie",
                "Oferte de practica",
                "Program biblioteca",
                "Taxe universitare 2026",
            ],
        )
        bursa = items[0]
        self.assertEqual(bursa.url, "https://www.cs.ubbcluj.ro/anunturi/bursa-erasmus-2026/")
        self.assertEqual(bursa.category, "Scholarships")
        self.assertEqual(bursa.source_section, "main_ro")
        self.assertEqual(bursa.language, "ro")
        self.assertEqual(bursa.published_at, datetime(2026, 11, 2, 7, 30, tzinfo=timezone.utc))
        self.assertIn("secretariat", bursa.summary)

        self.assertEqual(items[2].category, "Internships")
        self.assertEqual(items[2].url, "https://practica.cs.ubbcluj.ro/")  # external links are kept
        self.assertIsNone(items[3].published_at)
        self.assertIsNone(items[3].summary)
        self.assertEqual(items[4].source_section, "sidebar")
        self.assertEqual(items[4].category, "Tuition/Admin")

    def test_sidebar_layout_variants(self):
        block = parse_listing_page(BLOCK_THEME_LISTING, LISTING_URL, "ro", "main_ro")
        self.assertEqual(
            [(item.title, item.source_section) for item in block],
            [("Orar sala C310", "main_ro"), ("Regulament studii", "sidebar")],
        )

        no_sidebar = parse_listing_page(NO_SIDEBAR_LISTING, LISTING_URL, "ro", "main_ro")
        self.assertEqual([item.title for item in no_sidebar], ["Program examene"])

    def test_summary_is_truncated(self):
        long_text = "cuvant " * 200
        html_doc = f'<article><h2><a href="/anunturi/long/">Lung</a></h2><p>{long_text}</p></article>'
        (item,) = parse_listing_page(html_doc, LISTING_URL, "ro", "main_ro")
        self.assertLessEqual(len(item.summary), 300)
        self.assertTrue(item.summary.endswith("…"))


class TestRssParser(unittest.TestCase):
    def test_items_are_cleaned_and_deduped(self):
        items = parse_rss_feed(RSS_FEED, "ro")
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual(item.title, "Burse sociale semestrul 1")
        self.assertEqual(item.summary, "Cererile se depun pana pe 20 noiembrie.")
        self.assertEqual(item.category, "Scholarships")
        self.assertEqual(item.source_section, "rss")
        self.assertEqual(item.published_at, datetime(2026, 11, 2, 7, 0, tzinfo=timezone.utc))

    def test_malformed_xml_raises(self):
        with self.assertRaises(Exception):
            parse_rss_feed(b"<rss><channel>", "ro")


class TestCollectAndRefresh(unittest.TestCase):
    def setUp(self):
        self.engine = _engine()
        self.SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)
        self.db = self.SessionLocal()

    def tearDown(self):
        self.db.close()

    def _fetcher(self, routes):
        def fetch(url):
            value = routes.get(url, None)
            if isinstance(value, Exception):
                raise value
            return value

        return fetch

    def _routes(self):
        return {
            "https://www.cs.ubbcluj.ro/anunturi/": CLASSIC_LISTING.encode("utf-8"),
            "https://www.cs.ubbcluj.ro/anunturi/anunturi-studenti/": CLASSIC_LISTING.encode("utf-8"),
            "https://www.cs.ubbcluj.ro/news-announcements/": CLASSIC_LISTING.encode("utf-8"),
            RSS_URL: RSS_FEED,
            # The English feed is absent (404), which is allowed for optional sources.
            "https://www.cs.ubbcluj.ro/news-announcements/feed/": None,
        }

    def test_refresh_inserts_then_is_idempotent(self):
        first = refresh_faculty_news(self.db, fetcher=self._fetcher(self._routes()))
        self.assertEqual(first, {"created": 6, "total": 6, "failed_sources": []})

        second = refresh_faculty_news(self.db, fetcher=self._fetcher(self._routes()))
        self.assertEqual(second["created"], 0)
        self.assertEqual(second["total"], 6)

    def test_one_failing_source_is_reported_and_others_still_store(self):
        routes = self._routes()
        routes["https://www.cs.ubbcluj.ro/anunturi/anunturi-studenti/"] = httpx.ConnectTimeout("timeout")
        result = refresh_faculty_news(self.db, fetcher=self._fetcher(routes))
        self.assertEqual(result["failed_sources"], ["https://www.cs.ubbcluj.ro/anunturi/anunturi-studenti/"])
        self.assertEqual(result["created"], 6)

    def test_all_required_sources_failing_raises(self):
        routes = {
            "https://www.cs.ubbcluj.ro/anunturi/": httpx.ConnectError("down"),
            "https://www.cs.ubbcluj.ro/anunturi/anunturi-studenti/": None,
            "https://www.cs.ubbcluj.ro/news-announcements/": httpx.ConnectError("down"),
        }
        with self.assertRaises(NewsSourceError):
            refresh_faculty_news(
                self.db,
                sources=[
                    NewsSource("https://www.cs.ubbcluj.ro/anunturi/", "ro", "main_ro", "listing"),
                    NewsSource("https://www.cs.ubbcluj.ro/anunturi/anunturi-studenti/", "ro", "students_ro", "listing"),
                    NewsSource("https://www.cs.ubbcluj.ro/news-announcements/", "en", "news_en", "listing"),
                ],
                fetcher=self._fetcher(routes),
            )
        self.assertEqual(self.db.query(FacultyAnnouncement).count(), 0)

    def test_collect_keeps_first_occurrence_across_sources(self):
        items, failed = collect_news(
            sources=[
                NewsSource("https://www.cs.ubbcluj.ro/anunturi/", "ro", "main_ro", "listing"),
                NewsSource("https://www.cs.ubbcluj.ro/news-announcements/", "en", "news_en", "listing"),
            ],
            fetcher=self._fetcher(self._routes()),
        )
        self.assertEqual(failed, [])
        self.assertEqual(len(items), 5)
        self.assertTrue(all(item.source_section != "news_en" for item in items))


class TestSchedulerConfig(unittest.TestCase):
    def test_interval_env_parsing(self):
        with patch.dict(os.environ, {"NEWS_REFRESH_MINUTES": "0"}):
            self.assertEqual(_news_refresh_minutes(), 0)
        with patch.dict(os.environ, {"NEWS_REFRESH_MINUTES": "30"}):
            self.assertEqual(_news_refresh_minutes(), 30)
        with patch.dict(os.environ, {"NEWS_REFRESH_MINUTES": "soon"}):
            self.assertEqual(_news_refresh_minutes(), 120)


class TestNewsApi(unittest.TestCase):
    def setUp(self):
        self.engine = _engine()
        self.SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(app)

        db = self.SessionLocal()
        try:
            db.add(User(id="student-1", name="Test Student", role="student", group="933/1", optionals=[]))
            db.add_all(
                [
                    FacultyAnnouncement(
                        id="a-old",
                        title="Bursa veche",
                        summary=None,
                        url="https://www.cs.ubbcluj.ro/anunturi/a-old",
                        language="ro",
                        source_section="main_ro",
                        category="Scholarships",
                        published_at=datetime(2026, 10, 1, tzinfo=timezone.utc),
                        scraped_at=datetime(2026, 10, 2, tzinfo=timezone.utc),
                    ),
                    FacultyAnnouncement(
                        id="a-new",
                        title="Examene restante",
                        summary="Programarea",
                        url="https://www.cs.ubbcluj.ro/anunturi/a-new",
                        language="ro",
                        source_section="main_ro",
                        category="Schedule/Exams",
                        published_at=datetime(2026, 11, 5, tzinfo=timezone.utc),
                        scraped_at=datetime(2026, 11, 5, tzinfo=timezone.utc),
                    ),
                    FacultyAnnouncement(
                        id="a-undated",
                        title="Faculty news",
                        summary=None,
                        url="https://www.cs.ubbcluj.ro/news-announcements/undated",
                        language="en",
                        source_section="news_en",
                        category="General",
                        published_at=None,
                        scraped_at=datetime(2026, 11, 3, tzinfo=timezone.utc),
                    ),
                ]
            )
            db.commit()
        finally:
            db.close()

    def tearDown(self):
        app.dependency_overrides.clear()

    def _auth(self, token="student-1"):
        return {"Authorization": bearer_value(token)}

    def test_requires_bearer_token(self):
        response = self.client.get("/api/news")
        self.assertEqual(response.status_code, 401)

    def test_feed_is_newest_first_with_null_dates_ordered_by_scrape_time(self):
        response = self.client.get("/api/news", headers=self._auth())
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual([item["id"] for item in body["items"]], ["a-new", "a-undated", "a-old"])
        self.assertEqual(body["unread_count"], 3)
        self.assertFalse(body["items"][0]["is_read"])

    def test_filters_and_pagination(self):
        by_category = self.client.get("/api/news", params={"category": "Scholarships"}, headers=self._auth()).json()
        self.assertEqual([item["id"] for item in by_category["items"]], ["a-old"])

        by_language = self.client.get("/api/news", params={"language": "en"}, headers=self._auth()).json()
        self.assertEqual([item["id"] for item in by_language["items"]], ["a-undated"])

        page = self.client.get("/api/news", params={"limit": 2, "offset": 2}, headers=self._auth()).json()
        self.assertEqual([item["id"] for item in page["items"]], ["a-old"])

        self.assertEqual(self.client.get("/api/news", params={"limit": 0}, headers=self._auth()).status_code, 422)
        self.assertEqual(
            self.client.get("/api/news", params={"category": "Sport"}, headers=self._auth()).status_code,
            422,
        )

    def test_mark_read_is_idempotent_and_updates_counts(self):
        first = self.client.post("/api/news/a-new/read", headers=self._auth())
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json(), {"unread_count": 2})

        second = self.client.post("/api/news/a-new/read", headers=self._auth())
        self.assertEqual(second.json(), {"unread_count": 2})

        db = self.SessionLocal()
        try:
            self.assertEqual(db.query(UserAnnouncementRead).count(), 1)
        finally:
            db.close()

        feed = self.client.get("/api/news", params={"unread_only": True}, headers=self._auth()).json()
        self.assertEqual([item["id"] for item in feed["items"]], ["a-undated", "a-old"])
        self.assertEqual(feed["unread_count"], 2)

    def test_mark_read_rejects_unknown_announcement_and_user(self):
        self.assertEqual(
            self.client.post("/api/news/missing/read", headers=self._auth()).status_code,
            404,
        )
        self.assertEqual(
            self.client.post("/api/news/a-new/read", headers=self._auth("nobody")).status_code,
            404,
        )

    def test_read_all_marks_everything(self):
        response = self.client.post("/api/news/read-all", headers=self._auth())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"unread_count": 0})

        again = self.client.post("/api/news/read-all", headers=self._auth())
        self.assertEqual(again.json(), {"unread_count": 0})

        feed = self.client.get("/api/news", headers=self._auth()).json()
        self.assertTrue(all(item["is_read"] for item in feed["items"]))

    def test_refresh_endpoint_reports_result_and_maps_failure_to_502(self):
        with patch(
            "main.refresh_faculty_news",
            return_value={"created": 2, "total": 5, "failed_sources": []},
        ):
            ok = self.client.post("/api/news/refresh", headers=self._auth())
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.json(), {"created": 2, "total": 5, "failed_sources": []})

        with patch("main.refresh_faculty_news", side_effect=NewsSourceError("No faculty news source could be reached")):
            down = self.client.post("/api/news/refresh", headers=self._auth())
        self.assertEqual(down.status_code, 502)
        self.assertIn("No faculty news source", down.json()["detail"])


if __name__ == "__main__":
    unittest.main()
