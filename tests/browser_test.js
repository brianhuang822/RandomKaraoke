#!/usr/bin/env node
// Browser tests for the site (index.html + app.js).
//
//   npm install playwright && npx playwright install chromium   (once)
//   node tests/browser_test.js           # page behaviour, YouTube blocked (works offline)
//   node tests/browser_test.js --online  # also the automatic fallback, against real YouTube
//
// Serves the repository itself on a local port, so it tests the working tree. Every test
// gets its own browser context (fresh storage) and they run side by side.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');

const repo = path.join(__dirname, '..');
const online = process.argv.includes('--online');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const read = (name) => JSON.parse(fs.readFileSync(path.join(repo, name)));
const years = read('years.json');
const phone = { width: 390, height: 844 };

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.join(repo, decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'));
    if (!file.startsWith(repo) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

// Drives the page the way a person would.
class Site {
  constructor(page) { this.page = page; }

  async ready() { await this.page.waitForSelector('#songDisplay h3'); }

  async set({ from, to, top, skip, blind, mode }) {
    const { page } = this;
    await page.evaluate(() => { document.getElementById('settings').open = true; });
    for (const [id, value] of Object.entries({ yearFrom: from, yearTo: to, topX: top, skipY: skip })) {
      if (value !== undefined) { await page.fill(`#${id}`, String(value)); await page.dispatchEvent(`#${id}`, 'change'); }
    }
    if (blind !== undefined && blind !== await page.isChecked('#blind')) await page.click('.toggle-row');
    if (mode) await page.click(`.segmented label:has(input[value="${mode}"])`);
  }

  random() { return this.page.click('#randomBtn'); }

  text() { return this.page.innerText('#songDisplay'); }

  src() { return this.page.evaluate(() => document.querySelector('iframe')?.src || ''); }

  progress() { return this.page.innerText('#progress'); }

  async pick() { await this.random(); return this.text(); }

  async addPlayers(...names) {
    await this.page.evaluate(() => { document.getElementById('party').open = true; });
    for (const name of names) { await this.page.fill('#playerName', name); await this.page.press('#playerName', 'Enter'); }
  }

  star(n) { return this.page.click(`.star >> nth=${n - 1}`); }

  turn() { return this.page.innerText('#turn'); }

  gotIt(name) { return this.page.click(`.guesser:text-is("${name}")`); }

  // "Ana: 4 points, 1 song" for every player, in turn order
  players() {
    return this.page.evaluate(() => [...document.querySelectorAll('#players li')]
      .map((li) => `${li.children[0].textContent}: ${li.children[1].textContent}`).join(' | '));
  }
}

const id = (url) => /v=([\w-]{11})/.exec(url || '')?.[1];

const tests = {
  'blind mode shows no title and loads no player until Reveal': async (site) => {
    await site.set({ from: 2024, to: 2024, top: 1, skip: 0 });
    const text = await site.pick();
    assert(/Mystery song/.test(text) && /rank 1 in 2024/.test(text), text);
    assert(!text.includes(read('2024.json')[0].title), 'title leaked');
    assert(await site.src() === '', 'player loaded before Reveal');
    assert(/^0 of 1 /.test(await site.progress()), 'counted as played before Reveal');
    await site.page.click('#revealBtn');
    assert((await site.text()).includes(read('2024.json')[0].title), 'title missing after Reveal');
    assert(/autoplay=1/.test(await site.src()), 'Reveal should start the video');
    assert(/^1 of 1 /.test(await site.progress()), await site.progress());
  },

  'nothing autoplays on page load, only after a tap': async (site) => {
    await site.set({ blind: false });
    await site.page.reload();
    await site.ready();
    assert(await site.src() !== '' && !/autoplay/.test(await site.src()), await site.src());
    await site.random();
    assert(/autoplay=1/.test(await site.src()), await site.src());
  },

  'songs do not repeat until all have been played': async (site) => {
    await site.set({ blind: false, from: 2012, to: 2012, top: 8, skip: 20 });
    await site.page.click('#resetPlayed').catch(() => {});
    const titles = [];
    for (let i = 0; i < 8; i++) titles.push((await site.pick()).split('\n')[0]);
    assert(new Set(titles).size === 8, `repeat within a round: ${titles}`);
    assert(await site.progress() === '8 of 8 songs played', await site.progress());
    const next = (await site.pick()).split('\n')[0];
    assert(next !== titles[7], 'same song twice in a row across rounds');
    assert(await site.progress() === '1 of 8 songs played', await site.progress());
  },

  'a hit that charted in two years counts once': async (site) => {
    // "Lose Control" by Teddy Swims: 2024 #1 and 2025 #4.
    const at = (y) => read(`${y}.json`).find((e) => e.title === 'Lose Control' && e.artist === 'Teddy Swims').rank;
    assert(at(2024) === 1 && at(2025) <= 5, 'test data moved');
    await site.set({ blind: false, from: 2024, to: 2024, top: 1, skip: 0 });
    await site.random();
    await site.set({ from: 2025, to: 2025, top: 1, skip: at(2025) - 1 });
    assert(await site.progress() === '1 of 1 songs played', await site.progress());
  },

  'switching mode changes the song on screen': async (site) => {
    const [song] = read('2025.json');
    await site.set({ blind: false, from: 2025, to: 2025, top: 1, skip: 0 });
    await site.random();
    assert((await site.src()).includes(id(song.karaoke)), 'karaoke video expected');
    await site.set({ mode: 'lyricVideo' });
    assert((await site.src()).includes(id(song.lyricVideo)), 'lyric video expected');
    assert((await site.text()).includes(song.title), 'song changed');
  },

  'settings survive a reload and "latest year" follows new years': async (site) => {
    const { page } = site;
    await page.route('**/years.json', (r) => r.fulfill({ json: years.slice(0, -1) }));
    await page.reload(); await site.ready();
    await site.set({ from: 2015, top: 7, skip: 3, blind: false, mode: 'lyricVideo' });
    assert(await page.inputValue('#yearTo') === String(years.at(-2)), 'setup');
    await page.unroute('**/years.json');
    await page.reload(); await site.ready();
    const values = await page.evaluate(() => ['yearFrom', 'yearTo', 'topX', 'skipY', 'preset']
      .map((i) => document.getElementById(i).value).concat(document.getElementById('blind').checked,
        document.querySelector('[name=mode]:checked').value).join());
    assert(values === `2015,${years.at(-1)},7,3,custom,false,lyricVideo`, values);
  },

  'difficulty presets fill the fields and hand edits become Custom': async (site) => {
    const { page } = site;
    await page.evaluate(() => { document.getElementById('settings').open = true; });
    await page.selectOption('#preset', 'hard');
    assert(await page.inputValue('#topX') === '20' && await page.inputValue('#skipY') === '30', 'preset values');
    assert(/Hard \(ranks 31–50\)/.test(await page.innerText('#settingsSummary')), await page.innerText('#settingsSummary'));
    await site.set({ top: 3 });
    assert(await page.inputValue('#preset') === 'custom', 'should be Custom');
  },

  'ranks, reversed ranges and out-of-range numbers': async (site) => {
    await site.set({ blind: false, top: 20, skip: 30 });
    for (let i = 0; i < 25; i++) {
      const rank = Number(/Rank (\d+)/.exec(await site.pick())[1]);
      assert(rank >= 31 && rank <= 50, `rank ${rank}`);
    }
    await site.set({ from: 2025, to: 2024, top: 5, skip: 0 });
    assert(/Rank [1-5] in 202[45]/.test(await site.pick()), 'reversed range');
    await site.set({ from: 1900, to: 1900, top: 0, skip: 500 });
    assert(new RegExp(`Rank 100 in ${years[0]}`).test(await site.pick()), await site.text());
  },

  'songs missing from Billboard are restored': async (site) => {
    await site.set({ blind: false, from: 2011, to: 2011, top: 1, skip: 6 });
    assert(/F\*\*k You.*Rank 7 in 2011/s.test(await site.pick()), await site.text());
    await site.set({ from: 2016, to: 2016, skip: 86 });
    assert(/All The Way Up.*Rank 87 in 2016/s.test(await site.pick()), await site.text());
  },

  'a song without karaoke shows its lyric video with a note': async (site) => {
    const [year, song] = years.flatMap((y) => read(`${y}.json`).map((e) => [y, e])).find(([, e]) => !e.karaoke) || [];
    if (!song) return;
    await site.set({ blind: false, from: year, to: year, top: 1, skip: song.rank - 1 });
    assert(/No embeddable karaoke version/.test(await site.pick()), await site.text());
    assert((await site.src()).includes(id(song.lyricVideo)), 'lyric video expected');
  },

  '"Bad video?" swaps the video at once, for good, and can be undone': async (site) => {
    const { page } = site;
    const [song] = read('2025.json');
    const only = { blind: false, from: 2025, to: 2025, top: 1, skip: 0 };
    await site.set(only);
    await site.random();
    assert((await site.src()).includes(id(song.karaoke)), 'setup');
    await page.click('#badBtn');
    assert((await site.src()).includes(id(song.lyricVideo)), 'should play the other video');
    assert(/You marked the karaoke version as bad/.test(await site.text()), await site.text());
    await page.reload(); await site.ready();
    assert((await site.pick()).includes(song.title), 'song should still be available');
    assert((await site.src()).includes(id(song.lyricVideo)), 'forgotten after a reload');
    await page.evaluate(() => localStorage.removeItem('randomKaraoke.bad'));
    await page.reload(); await site.ready();
    await site.random();
    await page.click('#badBtn');
    await page.click('#undoBad');
    assert((await site.src()).includes(id(song.karaoke)), 'Undo should bring it back');
    assert(await page.locator('.marked').count() === 0, 'note should go away');
  },

  'a song whose videos are all bad is not picked again': async (site) => {
    const { page } = site;
    await site.set({ blind: false, from: 2025, to: 2025, top: 2, skip: 0 });
    const gone = (await site.pick()).split('\n')[0];
    await page.click('#badBtn');
    await page.click('#badBtn');
    assert(/every video of this song as bad/.test(await site.text()) && await site.src() === '', await site.text());
    assert(/ of 1 songs played/.test(await site.progress()), await site.progress());
    for (let i = 0; i < 4; i++) assert((await site.pick()).split('\n')[0] !== gone, 'picked again');
  },

  'the report is pre-filled the way tools/handle_reports.py reads it': async (site) => {
    const { page } = site;
    const [song] = read('2025.json');
    await site.set({ blind: false, from: 2025, to: 2025, top: 1, skip: 0 });
    await site.random();
    await page.click('#badBtn');
    const url = new URL(await page.getAttribute('.marked a', 'href'));
    assert(url.origin + url.pathname === 'https://github.com/brianhuang822/RandomKaraoke/issues/new', url.href);
    assert(!url.searchParams.has('labels'), 'a labels parameter is a 404 for people without permission');
    assert(url.searchParams.get('title') === `Bad video: ${song.title} - ${song.artist} (karaoke version)`, url.searchParams.get('title'));
    assert(url.searchParams.get('body').startsWith(`Video: https://www.youtube.com/watch?v=${id(song.karaoke)}\n`), 'the bad video, not the new one');
  },

  'party: reveal, score, next singer, all in one place': async (site) => {
    const { page } = site;
    assert(!(await page.isVisible('#turn')) && !(await page.isVisible('#resultsBtn')), 'no party UI without players');
    await site.addPlayers('Ana', 'Ben');
    assert(/Mystery song for Ana/.test(await site.pick()), await site.text());
    assert(/Ana is up, then Ben/.test(await site.turn()), await site.turn());
    await page.click('#revealBtn');
    assert(/How did Ana do/.test(await site.text()), await site.text());
    await page.evaluate(() => { document.querySelector('iframe').dataset.same = 'yes'; });
    await site.star(4);
    assert(/Ana gets 4 points/.test(await site.text()) && /Ben is up, then Ana/.test(await site.turn()), await site.turn());
    assert(await page.locator('iframe[data-same]').count() === 1, 'scoring must not restart the video');
    assert(await page.innerText('#nextBtn') === 'Next song: Ben', await page.innerText('#nextBtn'));
    await page.click('#nextBtn');
    assert(/Mystery song for Ben/.test(await site.text()), await site.text());
    assert(await site.players() === 'Ana: 4 points, 1 song | Ben: no points yet', await site.players());
  },

  'party: correcting a score and re-rolling a song do not add turns or points': async (site) => {
    const { page } = site;
    await site.addPlayers('Ana', 'Ben');
    await site.random(); await page.click('#revealBtn');
    await site.random(); // nobody knows it: Ana gets another song
    assert(/for Ana/.test(await site.text()), await site.text());
    await page.click('#revealBtn');
    await site.star(5); await site.star(2);
    assert(await site.players() === 'Ana: 2 points, 1 song | Ben: no points yet', await site.players());
    assert(/^Ben is up/.test(await site.turn()), await site.turn());
  },

  'party: skipping passes the song on, before and after Reveal': async (site) => {
    const { page } = site;
    await site.addPlayers('Ana', 'Ben', 'Cy');
    await site.random();
    await page.click('#skipTurn');
    assert(/Mystery song for Ben/.test(await site.text()), await site.text());
    await page.click('#revealBtn');
    await page.click('#skipTurn');
    assert(/How did Cy do/.test(await site.text()), await site.text());
    await site.star(3);
    await page.click('#skipTurn'); // after scoring, only the next singer changes
    assert(await site.players() === 'Ana: no points yet | Ben: no points yet | Cy: 3 points, 1 song', await site.players());
    assert(/^Ben is up/.test(await site.turn()) && /Next song: Ben/.test(await site.text()), await site.turn());
  },

  'party: switching or replacing the video keeps the singer and the score': async (site) => {
    const { page } = site;
    await site.set({ blind: false, from: 2025, to: 2025, top: 1, skip: 0 });
    await site.addPlayers('Ana', 'Ben');
    await site.random();
    await site.set({ mode: 'lyricVideo' });
    assert(/How did Ana do/.test(await site.text()), await site.text());
    await site.star(4);
    await page.click('#badBtn');
    assert(/Ana gets 4 points/.test(await site.text()), await site.text());
    await page.click('#badBtn'); // no video left
    assert(/Ana gets 4 points/.test(await site.text()) && await site.players() === 'Ana: 4 points, 1 song | Ben: no points yet', await site.players());
  },

  'guess: only the host card shows until Play, then the original recording': async (site) => {
    const { page } = site;
    const [song] = read('2025.json');
    await site.set({ blind: false, from: 2025, to: 2025, top: 1, skip: 0, mode: 'guess' });
    assert(!(await page.isVisible('#blindRow')), 'guessing is always blind');
    const card = await site.pick();
    assert(/Host: keep this screen to yourself/.test(card) && /number 1 in 2025/.test(card), card);
    assert(!card.includes(song.title) && await site.src() === '', 'song given away');
    await page.click('#revealBtn');
    assert((await site.src()).includes(id(song.lyricVideo)) && /autoplay=1/.test(await site.src()), await site.src());
    assert(await page.locator('.score *').count() === 0, 'nothing to score without players');
  },

  'guess: switching to it from a song on screen picks a secret one': async (site) => {
    const { page } = site;
    await site.set({ blind: false, from: 2025, to: 2025, top: 3, skip: 0 });
    const title = (await site.pick()).split('\n')[0];
    await site.set({ mode: 'guess' });
    assert(/Guess the song/.test(await site.text()) && !(await site.text()).includes(title) && await site.src() === '', await site.text());
    await page.click('#revealBtn');
    const secret = (await site.text()).split('\n')[0];
    assert(secret !== title, 'everyone has just seen that song');
    await site.set({ mode: 'karaoke' });
    assert((await site.text()).split('\n')[0] !== secret && await site.src() !== '', 'back to singing, with another song');
    await site.set({ blind: true });
    await site.random();
    const hint = /rank (\d) in/.exec(await site.text())[1];
    await site.set({ mode: 'guess' }); // still a secret, so keep it
    assert(new RegExp(`number ${hint} in 2025`).test(await site.text()), await site.text());
    await page.reload(); await site.ready();
    assert(/Guess the song/.test(await site.text()), 'mode should be remembered');
  },

  'guess: the host rotates and everyone who got it scores': async (site) => {
    const { page } = site;
    await site.addPlayers('Ana', 'Ben', 'Cy');
    await site.set({ mode: 'guess' });
    assert(/^Ana hosts, then Ben/.test(await site.turn()) && /Ana, you host/.test(await site.pick()), await site.text());
    await page.click('#revealBtn');
    await page.evaluate(() => { document.querySelector('iframe').dataset.same = 'yes'; });
    assert(await page.locator('.guesser').allInnerTexts().then((t) => t.join()) === 'Ben,Cy,Nobody', 'the host cannot guess');
    await site.gotIt('Ben'); await site.gotIt('Cy');
    assert(await site.players() === 'Ana: no points yet | Ben: 1 point | Cy: 1 point', await site.players());
    await site.gotIt('Cy'); // mis-tap
    assert(await site.players() === 'Ana: no points yet | Ben: 1 point | Cy: no points yet', await site.players());
    assert(await page.innerText('#nextBtn') === 'Next song: Ben hosts' && await page.locator('iframe[data-same]').count() === 1, await page.innerText('#nextBtn'));
    await page.click('#nextBtn'); await page.click('#revealBtn');
    await site.gotIt('Nobody');
    assert(/^Cy hosts, then Ana/.test(await site.turn()), 'a round nobody got still moves on');
    await site.gotIt('Ana'); await site.gotIt('Nobody'); // Ana was wrong after all
    assert(await site.players() === 'Ana: no points yet | Ben: 1 point | Cy: no points yet', await site.players());
    assert(/^Cy hosts, then Ana/.test(await site.turn()), 'correcting must not move on again');
    await site.random(); await page.click('#revealBtn');
    await site.random(); // a song nobody could know: same host again
    assert(/Cy, you host/.test(await site.text()), await site.text());
  },

  'guess: works next to karaoke in one party, and when people leave': async (site) => {
    const { page } = site;
    page.on('dialog', (d) => d.accept());
    await site.addPlayers('Ana', 'Ben', 'Cy');
    await site.random(); await page.click('#revealBtn'); await site.star(4);
    await site.set({ mode: 'guess' });
    assert(/Ben, you host/.test(await site.text()), await site.text());
    await page.click('#revealBtn'); await site.gotIt('Ana'); await site.gotIt('Cy');
    assert(await site.players() === 'Ana: 5 points, 1 song | Ben: no points yet | Cy: 1 point', await site.players());
    await page.click('button[aria-label="Remove Cy"]');
    await site.gotIt('Ana'); // take it back: with Cy gone, that leaves nobody
    assert(await page.getAttribute('.guesser:text-is("Nobody")', 'aria-pressed') === 'true', 'Cy left but still counts');
    assert(await site.players() === 'Ana: 4 points, 1 song | Ben: no points yet', await site.players());
    await page.click('#nextBtn'); await page.click('#revealBtn');
    assert(await page.locator('.guesser').allInnerTexts().then((t) => t.join()) === 'Ben,Nobody', 'Ana hosts');
    await page.click('button[aria-label="Remove Ben"]');
    assert(/Add more players/.test(await site.text()), await site.text());
  },

  'party: survives a reload': async (site) => {
    const { page } = site;
    await site.addPlayers('Ana', 'Ben');
    await site.random(); await page.click('#revealBtn'); await site.star(5);
    await page.reload(); await site.ready();
    assert(/^Ben is up/.test(await site.turn()) && /for Ben/.test(await site.text()), await site.turn());
    assert(await site.players() === 'Ana: 5 points, 1 song | Ben: no points yet', await site.players());
  },

  'party: people can leave without upsetting the order': async (site) => {
    const { page } = site;
    const questions = [];
    page.on('dialog', (d) => { questions.push(d.message()); return questions.length === 1 ? d.dismiss() : d.accept(); });
    const remove = (name) => page.click(`button[aria-label="Remove ${name}"]`);
    await site.addPlayers('Ana', 'Ben', 'Cy', 'Di');
    await site.random(); await page.click('#revealBtn'); await site.star(1); // Ben is up
    await remove('Ana');
    assert(/Ana: 1 point, 1 song/.test(await site.players()), 'cancelled, so Ana stays');
    await remove('Ana');
    assert(questions[1] === 'Remove Ana and their 1 point?' && /^Ben is up, then Cy/.test(await site.turn()), await site.turn());
    await page.click('#skipTurn'); await page.click('#skipTurn'); // Di, the last in line
    await remove('Di');
    assert(/^Ben is up, then Cy/.test(await site.turn()), await site.turn());
    await site.random(); await page.click('#revealBtn');
    await remove('Ben'); // while singing
    assert(/How did Cy do/.test(await site.text()) && /^Cy is up/.test(await site.turn()), await site.text());
    await remove('Cy');
    assert(!(await page.isVisible('#turn')) && !/How did/.test(await site.text()) && await site.src() !== '', 'back to normal');
    assert(questions.length === 2, 'only ask when there are points to lose');
  },

  'party: results share places, and a new game keeps the players': async (site) => {
    const { page } = site;
    await site.set({ blind: false });
    await site.addPlayers('Ana', 'Ben', 'Cy', 'Di');
    for (const stars of [3, 5, 3, 1]) { await site.random(); await site.star(stars); }
    assert(/4 players · Ben leads with 5 points/.test(await page.innerText('#partySummary')), await page.innerText('#partySummary'));
    await page.click('#resultsBtn');
    const rows = await page.evaluate(() => [...document.querySelectorAll('.results li')].map((li) => li.innerText.replace(/\s+/g, ' ')));
    assert(rows.join(' | ') === '🥇 Ben 5 points, 1 song | 🥈 Ana 3 points, 1 song | 🥈 Cy 3 points, 1 song | 4. Di 1 point, 1 song', rows.join(' | '));
    assert(await site.src() === '', 'the video should stop');
    await page.click('#newGame');
    assert(await site.players() === ['Ana', 'Ben', 'Cy', 'Di'].map((n) => `${n}: no points yet`).join(' | '), await site.players());
    await site.random(); await site.star(2);
    await page.click('#resultsBtn');
    await page.click('#endParty');
    assert(await site.players() === '' && !(await page.isVisible('#turn')), 'party should be over');
    await site.random();
    assert(!/How did/.test(await site.text()), await site.text());
  },

  'party: names are tidied, unique and shown as plain text': async (site) => {
    const { page } = site;
    await site.addPlayers('  Ana   Lee ', 'ana lee');
    assert(/already playing/.test(await page.innerText('#playerError')), 'duplicate accepted');
    await site.addPlayers('   ');
    assert(/Type a name/.test(await page.innerText('#playerError')), 'blank accepted');
    await site.addPlayers('<b>Bo</b>');
    assert(await site.players() === 'Ana Lee: no points yet | <b>Bo</b>: no points yet', await site.players());
    assert(!(await page.isVisible('#playerError')) && await page.locator('#party b, #turn b').count() === 0, 'HTML in names');
  },

  'party: video and stars fit on a phone together': async (site) => {
    const { page } = site;
    await site.addPlayers('Ana', 'A very long name 123');
    // 664 and 745 are what an iPhone shows with and without Safari's toolbar: at 745 the video fits
    // but the stars don't, unless the page scrolls. Sideways there is only room for the video.
    for (const [viewport, stars] of [[{ width: 390, height: 664 }, true], [{ width: 390, height: 745 }, true], [{ width: 320, height: 568 }, true], [{ width: 844, height: 390 }, false]]) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => window.scrollTo(0, 0));
      await site.random(); await page.click('#revealBtn');
      const seen = await page.evaluate(() => {
        const part = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return (Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) / r.height; };
        return { video: part('iframe'), stars: part('.stars'), overflow: document.documentElement.scrollWidth - innerWidth };
      });
      const label = `${viewport.width}x${viewport.height}: ${JSON.stringify(seen)}`;
      assert(seen.video > 0.5 && seen.overflow <= 0 && (!stars || (seen.video === 1 && seen.stars === 1)), label);
      await site.star(3);
      const next = await page.evaluate(() => { const r = document.getElementById('nextBtn').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
      assert(next, `Next button off screen at ${label}`);
    }
  },

  "the player meets YouTube's rules": async (site) => {
    const { page } = site;
    await site.set({ blind: false });
    // The sideways phone is the one where the player starts off screen.
    for (const viewport of [{ width: 320, height: 568 }, phone, { width: 844, height: 390 }, { width: 1280, height: 720 }]) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => window.scrollTo(0, 0));
      await site.random();
      const box = await page.evaluate(() => {
        const r = document.querySelector('iframe').getBoundingClientRect();
        const shown = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
        return { w: r.width, h: r.height, visible: shown / r.height, overflow: document.documentElement.scrollWidth - innerWidth };
      });
      const label = `${viewport.width}px: ${JSON.stringify(box)}`;
      assert(box.w >= 200 && box.h >= 200, `smaller than 200x200 at ${label}`);
      assert(box.visible > 0.5, `autoplaying while mostly off screen at ${label}`);
      assert(box.overflow <= 0, `sideways scroll at ${label}`);
    }
    assert(await page.getAttribute('iframe', 'referrerpolicy') === 'strict-origin-when-cross-origin', 'no referrer');
  },

  'works with storage blocked': async (site) => {
    await site.page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } });
    });
    await site.page.reload(); await site.ready();
    await site.random();
    await site.page.click('#revealBtn');
    assert(await site.src() !== '', 'no video');
  },
};

// Real videos: one that plays, one whose owner disabled embedding, one that was deleted.
const OK = 'dQw4w9WgXcQ'; const NO_EMBED = 'OndurWrYr1Y'; const GONE = 'ToOQd-i7z_Q';
const fallbacks = {
  'online: blocked karaoke switches to the lyric video': [{ karaoke: NO_EMBED, lyricVideo: OK }, OK, /won't play on this site, so here is the lyric video/],
  'online: both blocked gives a message and a link': [{ karaoke: NO_EMBED, lyricVideo: GONE }, null, /videos won't play on this site/],
  'online: a playable video stays': [{ karaoke: OK, lyricVideo: GONE }, OK, null],
};

async function fallbackTest(site, [links, expectId, expectNote]) {
  const { page } = site;
  const watch = (v) => `https://youtube.com/watch?v=${v}`;
  await page.route('**/years.json', (r) => r.fulfill({ json: [2006] }));
  await page.route('**/2006.json', (r) => r.fulfill({ json: [{
    rank: 1, title: 'Test Song', artist: 'Tester', karaoke: watch(links.karaoke), lyricVideo: watch(links.lyricVideo),
  }] }));
  await page.reload(); await site.ready();
  await page.click('#revealBtn');
  await page.waitForTimeout(12000); // let the player report errors and the page react
  const src = await site.src();
  const note = await page.evaluate(() => document.querySelector('.note')?.textContent || null);
  assert(expectId ? src.includes(expectId) : src === '', `iframe ${src}`);
  assert(expectNote ? expectNote.test(note || '') : note === null, `note ${note}`);
}

(async () => {
  const server = await serve();
  const base = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch();
  const all = Object.entries(tests).map(([name, fn]) => [name, fn, false]);
  if (online) Object.entries(fallbacks).forEach(([name, spec]) => all.push([name, (site) => fallbackTest(site, spec), true]));

  let failures = 0;
  const run = async ([name, fn, real]) => {
    const context = await browser.newContext({ viewport: phone });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (!real) await page.route(/youtube\.com/, (r) => r.abort());
    try {
      await page.goto(base);
      const site = new Site(page);
      await site.ready();
      await fn(site);
      assert(!errors.length, `page errors: ${errors.join('; ')}`);
      console.log(`ok   ${name}`);
    } catch (e) {
      failures += 1;
      console.log(`FAIL ${name}\n     ${e.message.split('\n')[0]}`);
    }
    await context.close();
  };
  const queue = [...all];
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await run(queue.shift()); }));
  await browser.close();
  server.close();
  console.log(failures ? `${failures} of ${all.length} failed` : `all ${all.length} passed`);
  process.exit(failures ? 1 : 0);
})();
