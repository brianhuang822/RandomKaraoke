#!/usr/bin/env python3
"""Block and replace the videos reported in open "Bad video" GitHub issues.

Run by .github/workflows/bad-video.yml. The site's "Bad video?" button opens a
pre-filled issue. Anyone can open issues on a public repository, so only these count:

- issues opened by the repository's owner, and
- issues carrying the "bad-video" label, which only the owner (or a collaborator) can add.

Every run handles all open reports, so one that failed (YouTube down) or whose run was
cancelled by a newer one is picked up next time. An issue is answered and closed only
after its replacement has been pushed.
"""
import os
import subprocess
import sys

import requests

REPO_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO_DIR)
import main as m  # noqa: E402

LABEL = "bad-video"
TITLE = "Bad video"  # app.js starts its issue titles with this
KIND_NAME = {"karaoke": "karaoke", "lyricVideo": "lyric video"}


def approved(issue, owner):
    if "pull_request" in issue:
        return False
    if any(label["name"] == LABEL for label in issue["labels"]):
        return True
    return issue["user"]["login"] == owner and issue["title"].startswith(TITLE)


def quoted(text):
    """YouTube titles are other people's text: show them as code so they can't mention anyone or add links."""
    return f"`{' '.join(text.replace('`', chr(39)).split())}`"


def answer(video, changes):
    if not video:
        return "I couldn't find a YouTube link in this report, so nothing was changed."
    if not changes:
        return "The site doesn't use this video (any more), so there was nothing to replace."
    lines = ["Done: this video is blocked and won't be picked again.", ""]
    for c in changes:
        where = f"- {quoted(c['song'])}, {c['year']} #{c['rank']}, {KIND_NAME[c['kind']]}: "
        if c["new"]:
            where += f"now {quoted(c['new']['title'])} by {quoted(c['new']['channel'])} ({m.WATCH}{c['new']['id']})"
        else:
            where += "nothing else fits, so the site plays the song's other video"
        lines.append(where)
    return "\n".join(lines + ["", "The site updates in a minute or two. If the new one is bad too, report it the same way."])


class GitHub:
    def __init__(self, repo, token):
        self.base = f"https://api.github.com/repos/{repo}/issues"
        self.session = requests.Session()
        self.session.headers.update({"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"})

    def call(self, method, path="", **kwargs):
        response = self.session.request(method, self.base + path, timeout=30, **kwargs)
        response.raise_for_status()
        return response.json()

    def open_issues(self):
        return self.call("GET", params={"state": "open", "per_page": 100, "direction": "asc"})

    def answer_and_close(self, number, text):
        self.call("POST", f"/{number}/comments", json={"body": text})
        self.call("PATCH", f"/{number}", json={"state": "closed"})


def push(message):
    def git(*args, check=True):
        return subprocess.run(["git", "-C", REPO_DIR, *args], check=check).returncode == 0
    git("add", "--", "*.json")
    git("commit", "-m", message)
    for _ in range(3):  # the monthly refresh may have pushed meanwhile
        if git("push", check=False):
            return
        git("pull", "--rebase")
    raise RuntimeError("could not push the replacement")


def handle(github, owner, push=push):
    reports = [(issue, m.video_id(issue["body"])) for issue in github.open_issues() if approved(issue, owner)]
    # Only touch videos the site really uses: a report can't fill the block list with anything else.
    _, uses = m.uses_of({video for _, video in reports if video})
    used = sorted({m.video_id(entry[kind]) for _, entry, kind in uses})
    changes = m.block_videos(used) if used else []
    if changes:
        numbers = ", ".join(f"#{issue['number']}" for issue, video in reports if video in used)
        push(f"Replace reported video{'s' if len(used) > 1 else ''} ({numbers})")
    for issue, video in reports:
        text = answer(video, [c for c in changes if c["old"] == video])
        github.answer_and_close(issue["number"], text)
        print(f"#{issue['number']}: {text}\n")
    print(f"{len(reports)} reports handled, {len(changes)} links changed")


if __name__ == "__main__":
    try:
        handle(GitHub(os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_TOKEN"]), os.environ["GITHUB_REPOSITORY_OWNER"])
    except m.Unavailable as e:
        sys.exit(f"{e}. Nothing was changed; the reports stay open and the next run retries them.")
