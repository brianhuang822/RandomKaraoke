"""Blocking bad videos and handling reports about them. Offline: YouTube, GitHub and git are faked.

    python -m unittest discover tests
"""
import json
import os
import shutil
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from unittest import mock

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [REPO, os.path.join(REPO, "tools")]
import handle_reports as reports  # noqa: E402
import main as m  # noqa: E402

OWNER = "the-owner"


def issue(number=1, user=OWNER, title="Bad video: Lose Control - Teddy Swims (karaoke)", video="", labels=(), **extra):
    return {"number": number, "user": {"login": user}, "title": title, "labels": [{"name": n} for n in labels],
            "body": f"Video: https://www.youtube.com/watch?v={video}\n\nWhat's wrong with it?\n", **extra}


class FakeGitHub:
    def __init__(self, *issues):
        self.issues, self.closed = issues, {}

    def open_issues(self):
        return self.issues

    def answer_and_close(self, number, text):
        self.closed[number] = text


class Scratch(unittest.TestCase):
    """A scratch copy of 2024 and 2025, where "Lose Control" charted in both years."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        for year in (2024, 2025):
            shutil.copy(os.path.join(REPO, f"{year}.json"), self.dir)
        self.set_link(2024, "karaoke", "badvideo000")
        self.set_link(2025, "karaoke", "badvideo000")
        self.found = [self.video("badvideo000"), self.video("goodvideo00")]
        for patch in (mock.patch.object(m, "ROOT", self.dir), mock.patch.object(m, "_blocked", set()),
                      mock.patch.object(m, "search", lambda q: [dict(v) for v in self.found]),
                      mock.patch.object(m, "lookup", lambda vid: self.video(vid))):
            patch.start()
            self.addCleanup(patch.stop)

    @staticmethod
    def video(vid):
        return {"id": vid, "title": "Teddy Swims - Lose Control (Karaoke Version)", "channel": "Zoom Karaoke", "duration": 210}

    def read(self, name):
        with open(os.path.join(self.dir, name)) as f:
            return json.load(f)

    def song(self, year):
        return next(e for e in self.read(f"{year}.json") if e["title"] == "Lose Control")

    def set_link(self, year, kind, vid):
        entries = self.read(f"{year}.json")
        next(e for e in entries if e["title"] == "Lose Control")[kind] = m.WATCH + vid
        with open(os.path.join(self.dir, f"{year}.json"), "w") as f:
            json.dump(entries, f, indent=2, ensure_ascii=False)
            f.write("\n")

    def snapshot(self):
        files = {}
        for name in sorted(os.listdir(self.dir)):
            with open(os.path.join(self.dir, name), "rb") as f:
                files[name] = f.read()
        return files


class Blocking(Scratch):
    def test_replaced_in_every_year_and_nothing_else_changes(self):
        before = {y: self.read(f"{y}.json") for y in (2024, 2025)}
        changes = m.block_videos(["badvideo000"])
        self.assertEqual([(c["year"], c["kind"], c["new"]["id"]) for c in changes],
                         [(2024, "karaoke", "goodvideo00"), (2025, "karaoke", "goodvideo00")])
        for year in (2024, 2025):
            after = self.read(f"{year}.json")
            different = [(a["title"], k) for a, b in zip(after, before[year]) for k in a if a[k] != b[k]]
            self.assertEqual(different, [("Lose Control", "karaoke")])
        self.assertEqual(self.read("blocked_videos.json"), [
            {"id": "badvideo000", "title": "Teddy Swims - Lose Control (Karaoke Version)", "song": "Lose Control - Teddy Swims"}])

    def test_a_blocked_video_is_never_picked_or_kept_again(self):
        m.block_videos(["badvideo000"])
        song = m.Song(1, "Lose Control", "Teddy Swims")
        for stored in (None, m.WATCH + "badvideo000"):  # not even if something puts it back
            for repick in (False, True):
                self.assertEqual(m.pick(song, "karaoke", stored, repick=repick)[0], m.WATCH + "goodvideo00")
        self.found = [self.video("badvideo000")]
        self.assertIsNone(m.pick(song, "karaoke", m.WATCH + "badvideo000")[0])

    def test_no_replacement_leaves_the_link_empty(self):
        self.found = []
        self.assertIsNone(m.block_videos(["badvideo000"])[0]["new"])
        self.assertIsNone(self.song(2024)["karaoke"])
        self.assertTrue(self.song(2024)["lyricVideo"])

    def test_an_outage_changes_no_file(self):
        before = self.snapshot()

        def down(query):
            raise m.Unavailable("search is down")
        with mock.patch.object(m, "search", down), self.assertRaises(m.Unavailable):
            m.block_videos(["badvideo000"])
        self.assertEqual(self.snapshot(), before)

    def test_blocking_twice_lists_it_once(self):
        m.block_videos(["badvideo000", "badvideo000"])
        m.block_videos(["badvideo000"])
        self.assertEqual(len(self.read("blocked_videos.json")), 1)


class Approval(unittest.TestCase):
    def test_only_the_owner_or_the_label_counts(self):
        for expected, report in [
            (True, issue()),
            (True, issue(user="friend", labels=["bad-video"])),
            (False, issue(user="friend")),
            (False, issue(user="friend", labels=["bug"])),
            (False, issue(title="Idea: party mode")),  # the owner's other issues are left alone
            (False, issue(pull_request={}, labels=["bad-video"])),
        ]:
            with self.subTest(report=report):
                self.assertEqual(reports.approved(report, OWNER), expected)


class Handling(Scratch):
    def handle(self, *issues, push=None):
        github = FakeGitHub(*issues)
        self.pushed = []
        with redirect_stdout(StringIO()):
            reports.handle(github, OWNER, push=push or self.pushed.append)
        return github.closed

    def test_owner_report_is_replaced_pushed_answered_and_closed(self):
        closed = self.handle(issue(7, video="badvideo000"))
        self.assertIn("goodvideo00", self.song(2024)["karaoke"])
        self.assertEqual(self.pushed, ["Replace reported video (#7)"])
        self.assertIn("2024 #1", closed[7])
        self.assertIn(m.WATCH + "goodvideo00", closed[7])

    def test_a_strangers_report_does_nothing(self):
        before = self.snapshot()
        self.assertEqual(self.handle(issue(user="stranger", video="badvideo000")), {})
        self.assertEqual((self.snapshot(), self.pushed), (before, []))

    def test_unused_videos_and_missing_links_change_nothing(self):
        before = self.snapshot()
        closed = self.handle(issue(1, video="notusedhere"), issue(2, body=None), issue(3, body="no link"))
        self.assertEqual((self.snapshot(), self.pushed), (before, []))
        self.assertIn("nothing to replace", closed[1])
        self.assertIn("couldn't find a YouTube link", closed[2])
        self.assertIn("couldn't find a YouTube link", closed[3])

    def test_reports_stay_open_when_the_push_or_youtube_fails(self):
        def fail(message):
            raise RuntimeError("push rejected")
        github = FakeGitHub(issue(video="badvideo000"))
        with self.assertRaises(RuntimeError):
            reports.handle(github, OWNER, push=fail)
        self.assertEqual(github.closed, {})

    def test_youtube_titles_cannot_mention_people(self):
        self.found = [{**self.video("goodvideo00")}]
        with mock.patch.object(m, "lookup", lambda vid: {**self.video(vid), "title": "Teddy Swims - Lose Control (Karaoke) `@someone`"}):
            closed = self.handle(issue(video="badvideo000"))
        self.assertIn("`Teddy Swims - Lose Control (Karaoke) '@someone'`", closed[1])


if __name__ == "__main__":
    unittest.main()
