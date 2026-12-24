# Random Karaoke: notes for agents

Static site (GitHub Pages, served from `main`) that picks a random Billboard Year-End Hot 100 song
and plays a YouTube lyric video (guessing mode) or karaoke video (singing mode).

## Files

- `index.html`, `app.js`, `style.css`: the site. No build step. `party.js` holds party mode's rules
  (turns, points, ranking) without any page code; `app.js` draws it.
- `<year>.json`: one file per year, 100 songs in rank order:
  `{"rank", "songTitle", "title", "artist", "lyricVideo", "karaoke"}`. A link can be `null` when no
  embeddable video exists; the site then shows the song's other video with a note.
- `blocked_videos.json`: videos a person rejected, `{"id", "title", "song"}`. Never picked or kept again.
- `years.json`: list of available years. The site reads it; never hardcode years in `app.js`.
- `main.py`: builds and repairs the year files (Billboard chart + YouTube search). See `--help`.
- `tests/`: `test_scoring.py`, `test_failsafe.py` and `test_reports.py` (offline, run in under a
  second), and `browser_test.js` for the site.
- `tools/`: `audit_links.py` (health/quality report), `compare_links.py` (review a run's changes),
  `check_embeds.js` (load sampled videos in the real embedded player), `handle_reports.py` (see below).
- `.github/workflows/refresh-songs.yml`: monthly refresh. Runs the offline tests, then `main.py`,
  then commits to `main`.
- `.github/workflows/bad-video.yml`: replaces videos reported in "Bad video" issues.

## The site's behaviour

- **Blind mode** (on by default) shows only rank and year until Reveal. The player isn't loaded before
  that. Don't "improve" this by covering or hiding a playing video: YouTube forbids overlays on its
  player, so an audio-only guessing mode isn't possible with embeds.
- **Autoplay** only follows a tap, and only with the player mostly on screen; the player is never
  smaller than 200x200. These are YouTube's rules too:
  https://developers.google.com/youtube/terms/required-minimum-functionality
- **No repeats** until every song in the current selection has been revealed. Songs are identified by
  title + main artist, because hits often chart in two years.
- Settings and played songs live in `localStorage` (`randomKaraoke.*`), and the page must work when
  storage is blocked. "To year" is stored as `null` when it is the latest year, so new years join in.
- **Guess mode** is guessing by ear: one person hosts and is the only one to see the screen, where
  YouTube's player runs uncovered; in a party the host rotates and taps who got it (a point each).
  It always starts from a card without the title, whatever the blind setting. Don't replace this with
  30-second previews: Apple's are "not for entertainment purposes", Spotify says "Do not create a
  game", and Deezer needs approval and allows clips only in its widget (terms read December 2026).
- **Party mode** is on whenever there are players. A turn ends when the song is scored or skipped, never
  by picking another song, so re-rolls and bad videos cost nobody their turn. Scoring again corrects
  the same song. The answers live in their own element: redrawing them must never restart the video.

## Bad videos

"Bad video?" on the site marks a video on that device (`randomKaraoke.bad`), plays the song's other
video, and links to a pre-filled GitHub issue. `tools/handle_reports.py` then blocks the video, picks
another in every year that uses it, pushes, and answers and closes the issue.

- By hand: `python main.py --block <YouTube link>`. To unblock, delete the entry from
  `blocked_videos.json`.
- Blocking works in one place: `oembed()` returns `None` for blocked ids, so they count as broken
  everywhere. Use `lookup()` to read a blocked video's title.
- **Anyone can open issues here**, so only the owner's reports count, or ones given the `bad-video`
  label (which needs write or triage access). Never auto-apply that label (for example with an issue
  form), and don't put `labels=` in the site's link: GitHub answers 404 to people without permission.
- Every run handles all open reports, because GitHub cancels a waiting run when a newer one queues.
- When a report shows a pattern, also fix the rule in `score()`, with a test.

## Updating song data

Never commit data you haven't reviewed. A full update:

```bash
pip install -r requirements.txt
python -m unittest discover tests     # must pass before any scraper run
python main.py                        # ~4 min: re-checks every link, re-searches only bad ones
python tools/compare_links.py         # read the old/new titles of every changed link
python tools/audit_links.py           # must report every link at oEmbed 200, ranks contiguous
```

To go faster, run separate `--years` ranges side by side (three at once has been fine).

`python main.py --repick` re-searches every song (~40 min) and switches only to clearly better
videos. Use it after changing the scoring rules, then review the changes as above.
`python main.py --check` reports problems without writing anything.

Browser checks need Playwright (`npm install playwright && npx playwright install chromium`):
`node tests/browser_test.js --online` and `node tools/check_embeds.js`.

## How main.py chooses videos

Each rule in `score()` exists because of a real wrong pick, and each has a regression test in
`tests/test_scoring.py`. When you change a rule, add a test for the case that motivated it, and
check that a deliberately broken rule makes some test fail.

- **Embeddable only.** The site plays videos in an iframe. Many uploads block that, including most
  big karaoke channels (Sing King, KaraFun, karaoke SESH, Sing2Piano). Embeddability is checked
  with YouTube's oEmbed endpoint: 200 plays, 401 embedding disabled, 403 private/removed,
  404 deleted. These codes were verified against the real player; `tools/check_embeds.js`
  re-checks that.
- **Right song.** The title must appear as a whole phrase ("I Ain't Coming Back" ≠ "She Ain't
  Coming Back") and a credited artist must appear in the title or channel ("Hello" by Adele ≠ by
  Lionel Richie). Dotted names and titles (T.I., E.T., H.O.L.Y.) also match in compact form. A number
  after the title is a different song ("Te Bote 2"), unless it starts an artist name ("No Lie -
  2 Chainz"), or Billboard merged versions with "Or" in the credit ("Beat Box 3 ft. DaBaby").
- **Right type, ranked first.** A lyric video always outranks a music video, and a karaoke track
  always outranks an instrumental, however popular the other is. A bare "karaoke" earns full credit
  only with track-style wording ("(Karaoke Version)", "- Karaoke", "[Karaoke]") or a
  karaoke/instrumental channel, because "Vinny Karaoke 'I'm a Flirt'" is a person singing. Uploads on
  auto-generated "- Topic" channels rank like instrumentals: they are audio over a still album cover,
  so there are no lyrics to read. Search often hides the "- Topic" suffix; only oEmbed shows it, so
  `pick()` re-judges each candidate on the oEmbed channel name.
- **Then quality:** the artist's own channel or VEVO, view count and verified channel (search
  results only), a length near the typical length among matches, and penalties for covers,
  remixes, loops, sped-up, one-part duets ("you sing as Rumi"), multi-key videos, "lyrics in
  description", another key ("Lower"), acoustic/piano versions, and Taylor's Version re-recordings.
- **Stability.** A good stored link is kept without searching. A working link is replaced only by a
  better type of video, or by the same type scoring `MARGIN` higher. Popularity counts only when
  both videos have view data.
- **Fail closed.** If YouTube or Billboard can't be checked, a chart parses implausibly short, or a
  year would lose more than `MAX_LOST_LINKS` links, nothing is written for that year and the script
  exits non-zero (`tests/test_failsafe.py`).

## Facts learned the hard way

- `billboard.py` raises `ValueError` for an unpublished year-end chart. The year-end chart appears
  near the end of the year; `main.py` picks it up automatically on the next run.
- Billboard's year-end pages omit 2011 #7 ("F**k You (Forget You)") and 2016 #87 ("All The Way
  Up"). They are restored from Wikipedia via `MISSING_FROM_BILLBOARD` so position always equals
  rank.
- Billboard sometimes changes artist capitalization between fetches, so entries are matched to
  stored data on a normalized key, not exact strings.
- YouTube search sometimes returns nothing for one phrasing and plenty for another ("All The Way
  BigXthaPlug ... lyric video"), hence the fallback queries.
- From cloud and datacenter IPs, `yt-dlp` flat search and oEmbed work, but full video extraction
  hits "Sign in to confirm you're not a bot". Don't build on full extraction; view counts come
  from search results. After heavy use the embedded player stalls there too (HTTP 429/403) or
  reports error 150 for videos that are fine: compare with the live site, or with videos known to be
  good, before blaming a code change or a link.
- YouTube rejects embeds that send no referrer ("Error 153"). The iframe sets
  `referrerpolicy="strict-origin-when-cross-origin"`.
- About 1 in 15 videos that pass oEmbed is still region-locked somewhere. The site uses the YouTube
  IFrame API to detect playback errors and fall back to the song's other video, then to a
  "Watch on YouTube" link.
- The repo is public, so GitHub Actions on standard runners (`ubuntu-latest`) costs no minutes.

## Known trade-offs

- About 40 mostly rap songs have no embeddable karaoke video with lyrics on screen, so their karaoke
  link is an instrumental or audio over a still image. 2023 #88 has none, and the site falls back to
  the lyric video.
- An ambiguous bare "karaoke" on a personal channel ranks like an instrumental. That's right for
  people singing, slightly unfair to home-made lyric karaoke tracks.
- Billboard sometimes lists a remix's credits under the original title (2018 "Te Bote"). The
  "remix" junk filter can then reject the actual charting remix; the original is picked instead.
