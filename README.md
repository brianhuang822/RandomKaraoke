# Random Karaoke
Link: https://brianhuang822.github.io/RandomKaraoke/

Saw on a tiktok page where people are doing blind koraoke challenge. This helps randomize song based on billboard. You can also do lyric video for guessing songs as well as we just normal karaoke as well!

## How to play

1. Tap **Random Song**. In blind mode you only see the song's rank and year.
2. Tap **Reveal & play** and sing.

Songs don't repeat until you've played them all. Open **Songs** to choose years and difficulty; your choices are remembered on that device.

## Guess mode

Guess the song by ear. One person is the host and the only one who sees the screen, so use a phone or laptop turned away from the others, not a TV.

1. Choose **Guess** and tap **Random Song**. The host can read out the hint: the song's rank and year.
2. Tap **Play the song**. Everyone else listens and calls out the title.
3. Playing with **Party** names? Tap everyone who got it, or **Nobody**. Each gets a point, and the next person hosts.

There are no short audio previews, because the services that offer them don't allow games.

## Party mode

Open **Party** and add everyone's name. The site then says whose turn it is.

1. Tap **Random Song**, then **Reveal & play**, and the person whose turn it is sings.
2. Give them 1 to 5 stars under the video. Tapped the wrong one? Tap again.
3. Tap **Next song** for the next person.

Nobody knows the song? Tap **Random Song** again; it's still the same person's turn. **Skip** passes the turn on. **Show results** gives the ranking, and lets you start a new game or end the party. Names and points stay on the device, so a reload doesn't lose them.

## Bad videos

Wrong song, someone singing over it, bad sound? Tap **Bad video?** under the player. The song's other video plays right away, and the bad one never plays on that device again.

To replace it for everyone, tap **Report it** and submit the GitHub issue that opens. For the repository's owner that's all: within a few minutes the video is blocked for good, another one is picked, and the issue is answered and closed. Reports from other people wait until the owner adds the `bad-video` label.

If a report stays open, open the **Actions** tab, choose "Replace bad videos" and click "Run workflow" to retry. To block a video by hand: `python main.py --block <YouTube link>`.

## Updating the song data

Each `<year>.json` holds Billboard's Year-End Hot 100 for that year, with a YouTube lyric video and karaoke video per song. `years.json` lists the available years and is what the site loads.

```bash
pip install -r requirements.txt
python main.py           # add any newly published year, fill gaps, replace broken or wrong links
python main.py --check   # report broken or mismatched links without changing anything
python main.py --years 2026
```

The script only picks videos that YouTube allows to be embedded on other sites (many karaoke channels block this) and whose title matches the song and artist. Among those it prefers the artist's own official lyric video, karaoke backing tracks over videos of people singing, full versions over one-part duet or multi-key versions, widely watched uploads, and videos of the song's usual length. `python main.py --repick` re-searches every song and switches only where a clearly better video turns up; it is slow (about 40 minutes), so the monthly run doesn't use it. A normal run keeps links that still work, so it takes only a few minutes. Billboard publishes each year-end chart near the end of the year; once it is out, run the script to add that year, and the site picks it up from `years.json` automatically.

If YouTube or Billboard can't be reached, or a year would lose more than a few working links, the script stops without writing that year and exits with an error, so a bad run never damages the data.

Before committing new data, review what changed and check every link:

```bash
python -m unittest discover tests   # offline rules and safety tests
python tools/compare_links.py       # old vs new title of every changed link
python tools/audit_links.py         # every link must still play when embedded
```

`CLAUDE.md` explains how videos are chosen and the pitfalls found along the way.

### Automatic monthly refresh

`.github/workflows/refresh-songs.yml` runs `main.py` on the 2nd of every month and commits any changes, so dead videos get replaced and a new year appears once Billboard publishes it. Run it on demand from the repository's **Actions** tab ("Refresh song data" → "Run workflow"). A failed run changes nothing and GitHub emails you. GitHub pauses scheduled workflows in public repositories after 60 days without activity; if that happens, re-enable it on the Actions tab.
