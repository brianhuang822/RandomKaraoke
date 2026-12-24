document.addEventListener('DOMContentLoaded', () => {
  const $ = (id) => document.getElementById(id);
  const songDisplay = $('songDisplay');
  const randomBtn = $('randomBtn');
  const blindInput = $('blind');
  const presetSelect = $('preset');
  const inputs = { from: $('yearFrom'), to: $('yearTo'), top: $('topX'), skip: $('skipY') };
  const modeInputs = [...document.querySelectorAll('input[name="mode"]')];

  const KIND_NAME = { karaoke: 'karaoke version', lyricVideo: 'lyric video' };
  // name: [label, songs per year, skip the top N]
  const PRESETS = {
    beginner: ['Beginner', 5, 0],
    easy: ['Easy', 10, 5],
    medium: ['Medium', 15, 15],
    hard: ['Hard', 20, 30],
    extraHard: ['Extra Hard', 25, 50],
    songGuru: ['Song Guru', 25, 75],
    everything: ['Everything', 100, 0],
  };
  const FALLBACK_FIRST_YEAR = 2006;
  const REPO = 'https://github.com/brianhuang822/RandomKaraoke';

  const songsByYear = {};
  let years = [];
  let current = null; // { year, rank, song, key }
  let revealed = false;
  let justMarked = null; // the video of the current song just marked as bad: { id, kind }
  let showing = 0; // goes up with every video shown, so late errors from old players are ignored

  // ---- small helpers ----

  function el(tag, props = {}, children = []) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
  }

  function videoId(url) {
    const m = /(?:v=|youtu\.be\/|embed\/)([\w-]{11})/.exec(url || '');
    return m ? m[1] : null;
  }

  // Storage can be blocked or full (private windows); the page works without it.
  const store = {
    get(key) {
      try { return JSON.parse(localStorage.getItem(`randomKaraoke.${key}`)); } catch { return null; }
    },
    set(key, value) {
      try { localStorage.setItem(`randomKaraoke.${key}`, JSON.stringify(value)); } catch { /* keep going */ }
    },
  };

  // Hits often chart in two years, so "already played" goes by song, not by chart entry.
  function songKey(song) {
    const simplify = (text) => text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const title = song.title || song.songTitle || '';
    const artist = (song.artist || '').split(/,|:|\s(?:featuring|feat\.?|with|or|x|&|and)\s/i)[0];
    return `${simplify(title.replace(/\(.*?\)|\[.*?\]/g, '')) || simplify(title)}|${simplify(artist)}`;
  }

  function storedSet(key) {
    const saved = store.get(key);
    return new Set(Array.isArray(saved) ? saved : []);
  }

  const played = storedSet('played'); // song keys
  const bad = storedSet('bad'); // ids of videos marked as bad on this device

  const party = new Party(store); // see party.js
  let turn = null; // the turn on screen, once revealed
  const scoreBox = el('div', { className: 'score' }); // redrawn by itself, so scoring never restarts the video

  // ---- settings ----

  const mode = () => modeInputs.find((input) => input.checked).value; // karaoke, lyricVideo or guess
  const guessing = () => mode() === 'guess';

  function number(input, fallback, min, max) {
    const n = parseInt(input.value, 10);
    return Math.min(max, Math.max(min, Number.isFinite(n) ? n : fallback));
  }

  function readSettings() {
    const [first, last] = [years[0], years[years.length - 1]];
    const range = [number(inputs.from, first, first, last), number(inputs.to, last, first, last)].sort((a, b) => a - b);
    return { from: range[0], to: range[1], top: number(inputs.top, 5, 1, 100), skip: number(inputs.skip, 0, 0, 99) };
  }

  function rankLabel(top, skip) {
    const last = Math.min(100, skip + top);
    return skip + 1 === last ? `rank ${last}` : `ranks ${skip + 1}–${last}`;
  }

  function settingsChanged() {
    $('blindRow').hidden = guessing(); // guessing is always blind
    const { from, to, top, skip } = readSettings();
    const preset = Object.keys(PRESETS).find((name) => PRESETS[name][1] === top && PRESETS[name][2] === skip) || 'custom';
    presetSelect.value = preset;
    const name = preset === 'custom' ? 'Custom' : PRESETS[preset][0];
    $('settingsSummary').textContent = `${from === to ? from : `${from}–${to}`} · ${name} (${rankLabel(top, skip)})`;
    store.set('settings', {
      mode: mode(),
      blind: blindInput.checked,
      from: from === years[0] ? null : from,
      to: to === years[years.length - 1] ? null : to, // null = latest, so a new year joins by itself
      top,
      skip,
    });
    showProgress();
  }

  function restoreSettings() {
    const saved = store.get('settings') || {};
    const [first, last] = [years[0], years[years.length - 1]];
    for (const input of [inputs.from, inputs.to]) Object.assign(input, { min: first, max: last });
    inputs.from.value = saved.from ?? first;
    inputs.to.value = saved.to ?? last;
    inputs.top.value = saved.top ?? PRESETS.beginner[1];
    inputs.skip.value = saved.skip ?? PRESETS.beginner[2];
    blindInput.checked = saved.blind ?? true;
    const savedMode = modeInputs.find((input) => input.value === saved.mode);
    if (savedMode) savedMode.checked = true;
  }

  // ---- picking a song ----

  // Every chart entry the settings allow: ranks skip+1 to skip+top of each year in the range.
  function candidates() {
    const { from, to, top, skip } = readSettings();
    return years.filter((year) => year >= from && year <= to).flatMap((year) => songsByYear[year]
      .map((song, i) => ({ year, rank: song.rank || i + 1, song, key: songKey(song) }))
      .filter((c) => c.rank > skip && c.rank <= skip + top && !allBad(c.song)));
  }

  // Both videos marked as bad here: nothing left to play.
  function allBad(song) {
    const ids = [videoId(song.karaoke), videoId(song.lyricVideo)].filter(Boolean);
    return ids.length > 0 && ids.every((id) => bad.has(id));
  }

  function showProgress() {
    const keys = new Set(candidates().map((c) => c.key));
    const done = [...keys].filter((key) => played.has(key)).length;
    $('progress').textContent = keys.size ? `${done} of ${keys.size} songs played` : '';
    $('resetPlayed').hidden = !done;
  }

  function forget(keys) {
    keys.forEach((key) => played.delete(key));
    store.set('played', [...played]);
  }

  function randomSong(tapped) {
    const pool = candidates();
    if (!pool.length) {
      current = null;
      showMessage('No songs match these settings. Try more years or a smaller "Skip the top".');
      return;
    }
    const isNew = (c) => !played.has(c.key) && !(current && c.key === current.key);
    let choices = pool.filter(isNew);
    if (!choices.length) { // everything has been played: start over
      forget(pool.map((c) => c.key));
      choices = pool.filter(isNew);
      if (!choices.length) choices = pool;
    }
    current = choices[Math.floor(Math.random() * choices.length)];
    revealed = false;
    justMarked = null;
    turn = null;
    showCard(tapped);
  }

  // The song picked but not yet revealed.
  function showCard(tapped) {
    if (guessing()) showGuessCard(tapped);
    else if (blindInput.checked) showMystery(tapped);
    else reveal(tapped);
  }

  function reveal(tapped) {
    revealed = true;
    turn = party.newTurn();
    played.add(current.key);
    store.set('played', [...played]);
    showProgress();
    playSong(tapped);
  }

  // ---- showing it ----

  function showMessage(text) {
    showing += 1;
    songDisplay.replaceChildren(el('p', { className: 'message', textContent: text }));
  }

  // Blind mode: YouTube doesn't allow covering its player, so there is no player until Reveal.
  function showMystery(tapped) {
    showCover(tapped, 'Reveal & play', [
      el('h2', { textContent: party.current ? `Mystery song for ${party.current.name}` : 'Mystery song' }),
      el('h3', { textContent: `Hint: rank ${current.rank} in ${current.year}` }),
    ]);
  }

  // Guessing by ear: one person hosts and is the only one to see the screen, where YouTube's player
  // runs in full view. Music services' previews aren't an option: their terms rule out games.
  function showGuessCard(tapped) {
    const host = party.current ? `${party.current.name}, you host` : 'Host';
    showCover(tapped, 'Play the song', [
      el('h2', { textContent: 'Guess the song' }),
      el('p', { textContent: `${host}: keep this screen to yourself. Everyone else listens and calls out the title.` }),
      el('h3', { textContent: `Hint to read out: number ${current.rank} in ${current.year}` }),
    ]);
  }

  function showCover(tapped, action, content) {
    showing += 1;
    const button = el('button', { type: 'button', id: 'revealBtn', className: 'secondary', textContent: action });
    button.addEventListener('click', () => reveal(true));
    songDisplay.replaceChildren(el('div', { className: 'mystery' }, [...content, button]));
    if (tapped) {
      button.scrollIntoView({ block: 'nearest' });
      button.focus({ preventScroll: true });
    }
  }

  // The current song in the chosen mode, or its other video when that one is missing or won't play.
  function playSong(tapped) {
    const wanted = guessing() ? 'lyricVideo' : mode(); // guess from the original recording
    const other = wanted === 'karaoke' ? 'lyricVideo' : 'karaoke';
    const videos = [wanted, other]
      .map((kind) => ({ kind, id: videoId(current.song[kind]) }))
      .filter((v, i, all) => v.id && !bad.has(v.id) && all.findIndex((w) => w.id === v.id) === i);
    showVideo(current, wanted, videos, 0, tapped);
  }

  // "Bad video?": stop using it here right away; the report gets it replaced for everyone.
  function markBad(video, isBad) {
    if (isBad) bad.add(video.id);
    else bad.delete(video.id);
    store.set('bad', [...bad]);
    justMarked = isBad ? video : null;
    showProgress();
    playSong(true);
  }

  // tools/handle_reports.py reads the title's first words and the first YouTube link in the body.
  function reportLink({ id, kind }) {
    const { song } = current;
    const params = new URLSearchParams({
      title: `Bad video: ${song.title} - ${song.artist} (${KIND_NAME[kind]})`,
      body: `Video: https://www.youtube.com/watch?v=${id}\n\nWhat's wrong with it? (optional)\n`,
    });
    return el('a', { href: `${REPO}/issues/new?${params}`, target: '_blank', rel: 'noopener', textContent: 'Report it' });
  }

  function markedNote() {
    if (!justMarked) return '';
    const video = justMarked;
    const undo = el('button', { type: 'button', className: 'link', id: 'undoBad', textContent: 'Undo' });
    undo.addEventListener('click', () => markBad(video, false));
    return el('p', { className: 'note marked' }, [
      `That ${KIND_NAME[video.kind]} won't play here again. `, undo, el('br'),
      reportLink(video), ' on GitHub to replace it for everyone.',
    ]);
  }

  function badButton(video) {
    const button = el('button', { type: 'button', className: 'link', id: 'badBtn', textContent: 'Bad video?' });
    button.addEventListener('click', () => markBad(video, true));
    return button;
  }

  function watchLink(id, text) {
    return el('a', {
      className: 'watch-link',
      href: `https://www.youtube.com/watch?v=${id}`,
      target: '_blank',
      rel: 'noopener',
      textContent: text,
    });
  }

  function showVideo({ year, rank, song }, wanted, videos, index, tapped) {
    showing += 1;
    const thisOne = showing;
    const title = song.title || song.songTitle;
    const video = videos[index];
    const heading = el('h2', { textContent: title, tabIndex: -1 });
    const about = [
      heading,
      song.artist && el('p', { className: 'artist', textContent: song.artist }),
      el('h3', { textContent: `Rank ${rank} in ${year}` }),
    ].filter(Boolean);

    if (!video) {
      let text = 'No video is available for this song yet.';
      if (videos.length) text = "This song's videos won't play on this site right now.";
      else if (allBad(song)) text = 'You marked every video of this song as bad. Tap Random Song for another one.';
      songDisplay.replaceChildren(...about, el('p', { className: 'note', textContent: text }));
      if (videos.length) songDisplay.append(watchLink(videos[0].id, 'Watch on YouTube instead'));
      songDisplay.append(scoreBox, markedNote());
      drawScore();
      return;
    }

    if (video.kind !== wanted) {
      let reason = `No embeddable ${KIND_NAME[wanted]} was found for this song`;
      if (index > 0) reason = `The ${KIND_NAME[wanted]} won't play on this site`;
      else if (bad.has(videoId(song[wanted]))) reason = `You marked the ${KIND_NAME[wanted]} as bad`;
      about.push(el('p', { className: 'note', textContent: `${reason}, so here is the ${KIND_NAME[video.kind]}.` }));
    }
    const wrapper = el('div', { className: 'video-wrapper' });
    songDisplay.replaceChildren(...about, wrapper, el('p', { className: 'under-video' }, [
      watchLink(video.id, 'Not playing? Watch on YouTube'), badButton(video),
    ]), scoreBox, markedNote());
    drawScore();

    if (tapped) {
      heading.focus({ preventScroll: true });
      const offScreen = (node) => {
        const box = node.getBoundingClientRect();
        return box.top < 0 || box.bottom > window.innerHeight;
      };
      if (turn && offScreen(scoreBox)) songDisplay.scrollIntoView({ block: 'start' }); // video and stars together
      // YouTube only allows autoplay while the player is mostly on screen.
      if (offScreen(wrapper)) wrapper.scrollIntoView({ block: 'center' });
    }
    const params = new URLSearchParams({ enablejsapi: 1, playsinline: 1, rel: 0 });
    if (tapped) params.set('autoplay', 1);
    if (location.origin && location.origin !== 'null') params.set('origin', location.origin);
    const iframe = el('iframe', {
      src: `https://www.youtube.com/embed/${video.id}?${params}`,
      title: `${title} (${KIND_NAME[video.kind]})`,
      allow: 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture',
      allowFullscreen: true,
      referrerPolicy: 'strict-origin-when-cross-origin', // YouTube rejects embeds without a referrer
    });
    wrapper.append(iframe);

    // Region locks and videos removed since the last refresh only show up as playback errors.
    loadYouTubeApi()
      .then((YT) => new YT.Player(iframe, {
        events: {
          onError: () => {
            if (thisOne === showing) showVideo({ year, rank, song }, wanted, videos, index + 1, tapped);
          },
        },
      }))
      .catch(() => {}); // without the API the plain embed still plays
  }

  let youTubeApi = null;
  function loadYouTubeApi() {
    youTubeApi ??= new Promise((resolve, reject) => {
      window.onYouTubeIframeAPIReady = () => resolve(window.YT);
      const script = el('script', { src: 'https://www.youtube.com/iframe_api', async: true });
      script.onerror = reject;
      document.head.append(script);
    });
    return youTubeApi;
  }

  // ---- party mode ----

  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  // "Ana is up, then Ben"
  function drawTurn() {
    const { current: up, next } = party;
    const banner = $('turn');
    banner.hidden = !up;
    if (up) {
      const skip = el('button', { type: 'button', className: 'link', id: 'skipTurn', textContent: 'Skip' });
      skip.addEventListener('click', skipTurn);
      const role = guessing() ? 'hosts' : 'is up';
      banner.replaceChildren(el('strong', { textContent: up.name }), next === up ? ` ${role}` : ` ${role}, then ${next.name} `,
        ...(next === up ? [] : [skip]));
    }
  }

  function drawParty() {
    const { players } = party;
    drawTurn();
    const started = players.some((p) => p.songs || p.points);
    const leaders = party.ranking().filter(({ place }) => place === 1).map(({ player }) => player);
    let summary = 'take turns and keep score';
    if (players.length) summary = count(players.length, 'player');
    if (started) {
      const lead = count(leaders[0].points, 'point');
      summary += leaders.length > 1 ? ` · tied at ${lead}` : ` · ${leaders[0].name} leads with ${lead}`;
    }
    $('partySummary').textContent = summary;
    $('resultsBtn').hidden = !started;
    $('players').replaceChildren(...players.map((player) => {
      const remove = el('button', { type: 'button', className: 'link', textContent: 'Remove', ariaLabel: `Remove ${player.name}` });
      remove.addEventListener('click', () => removePlayer(player));
      return el('li', {}, [
        el('span', { className: 'player-name', textContent: player.name }),
        el('span', { textContent: tally(player) }),
        remove,
      ]);
    }));

    if (current && !revealed) showCard(false); // it names whose turn it is
    drawScore();
  }

  const tally = ({ points, songs }) => {
    if (songs) return `${count(points, 'point')}, ${count(songs, 'song')}`;
    return points ? count(points, 'point') : 'no points yet';
  };

  // Under the video: rate the singer or tick who guessed it, then go straight to the next song.
  function drawScore() {
    scoreBox.replaceChildren(...(turn ? [...(guessing() ? guessRow() : starRow()), turn.done && nextButton()] : []).filter(Boolean));
  }

  function nextButton() {
    const next = el('button', {
      type: 'button',
      className: 'secondary',
      id: 'nextBtn',
      textContent: `Next song: ${party.current.name}${guessing() ? ' hosts' : ''}`,
    });
    next.addEventListener('click', () => randomSong(true));
    return next;
  }

  // After an answer the row is drawn anew, so put the keyboard on the way forward.
  function answered() {
    drawParty();
    const next = $('nextBtn');
    next.scrollIntoView({ block: 'nearest' });
    next.focus({ preventScroll: true });
  }

  function guessRow() {
    const guessers = party.players.filter((p) => p !== turn.player);
    if (!guessers.length) return [el('p', { textContent: 'Add more players under Party to keep score.' })];
    const choice = (text, pressed, player) => {
      const button = el('button', { type: 'button', className: 'guesser', textContent: text });
      button.setAttribute('aria-pressed', String(pressed));
      button.addEventListener('click', () => {
        party.guess(turn, player);
        answered();
      });
      return button;
    };
    return [
      el('p', { textContent: 'Who got it? A point for each.' }),
      el('div', { className: 'guessers', role: 'group', ariaLabel: 'Who got it?' }, [
        ...guessers.map((p) => choice(p.name, turn.right.has(p), p)),
        choice('Nobody', turn.done && !turn.right.size, null),
      ]),
    ];
  }

  function starRow() {
    const { player, stars } = turn;
    const buttons = [1, 2, 3, 4, 5].map((n) => {
      const star = el('button', { type: 'button', className: n <= stars ? 'star on' : 'star', textContent: '★', ariaLabel: count(n, 'star') });
      star.setAttribute('aria-pressed', String(n === stars));
      star.addEventListener('click', () => {
        party.score(turn, n);
        answered();
      });
      return star;
    });
    return [
      el('p', { textContent: stars ? `${player.name} gets ${count(stars, 'point')}` : `How did ${player.name} do?` }),
      el('div', { className: 'stars', role: 'group', ariaLabel: `Stars for ${player.name}` }, buttons),
    ];
  }

  // An unscored song passes on to the next player.
  function skipTurn() {
    party.skip();
    if (turn && !turn.done) turn.player = party.current;
    drawParty();
  }

  function removePlayer(player) {
    if ((player.songs || player.points) && !window.confirm(`Remove ${player.name} and their ${count(player.points, 'point')}?`)) return;
    party.remove(player);
    if (turn) {
      turn.right.delete(player);
      if (turn.player === player) turn = turn.done ? null : party.newTurn();
    }
    drawParty();
  }

  function showResults() {
    showing += 1;
    current = null;
    turn = null;
    const medals = ['🥇', '🥈', '🥉'];
    const again = el('button', { type: 'button', className: 'secondary', id: 'newGame', textContent: 'New game, same players' });
    again.addEventListener('click', () => {
      party.restart();
      drawParty();
      showMessage(`Scores are back to zero. ${party.current.name} starts: tap Random Song.`);
    });
    const end = el('button', { type: 'button', className: 'link', id: 'endParty', textContent: 'End party' });
    end.addEventListener('click', () => {
      party.end();
      drawParty();
      showMessage('Party over. Tap Random Song to keep singing.');
    });
    const heading = el('h2', { textContent: 'Results', tabIndex: -1 });
    songDisplay.replaceChildren(el('div', { className: 'results' }, [
      heading,
      el('ul', {}, party.ranking().map(({ player, place }) => el('li', { className: place === 1 ? 'winner' : '' }, [
        el('span', { className: 'place', textContent: medals[place - 1] || `${place}.` }),
        el('span', { className: 'player-name', textContent: player.name }),
        el('span', { textContent: tally(player) }),
      ]))),
      again, el('p', {}, [end]),
    ]));
    drawParty();
    songDisplay.scrollIntoView({ block: 'start' });
    heading.focus({ preventScroll: true });
  }

  // ---- loading ----

  async function fetchJson(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response.json();
  }

  async function loadSongs() {
    let listed;
    try {
      listed = await fetchJson('years.json');
    } catch (error) {
      console.warn('years.json unavailable, probing each year instead', error);
      listed = [];
      for (let y = FALLBACK_FIRST_YEAR; y <= new Date().getFullYear(); y++) listed.push(y);
    }
    const results = await Promise.allSettled(listed.map((year) => fetchJson(`${year}.json`)));
    results.forEach((result, i) => {
      if (result.status === 'fulfilled' && Array.isArray(result.value)) songsByYear[listed[i]] = result.value;
    });
    years = Object.keys(songsByYear).map(Number).sort((a, b) => a - b);
    if (!years.length) {
      showMessage('Could not load the song lists. Please refresh the page.');
      return;
    }
    restoreSettings();
    settingsChanged();
    wasGuessing = guessing();
    drawParty();
    randomBtn.disabled = false;
    randomSong(false);
  }

  // ---- controls ----

  for (const [name, [label, top, skip]] of Object.entries(PRESETS)) {
    presetSelect.append(new Option(`${label} (${rankLabel(top, skip)})`, name));
  }
  presetSelect.append(new Option('Custom', 'custom'));
  presetSelect.addEventListener('change', () => {
    const preset = PRESETS[presetSelect.value];
    if (preset) [, inputs.top.value, inputs.skip.value] = preset;
    settingsChanged();
  });
  Object.values(inputs).forEach((input) => input.addEventListener('change', settingsChanged));
  let wasGuessing = false;
  modeInputs.forEach((input) => input.addEventListener('change', () => {
    settingsChanged();
    const startOrStop = guessing() !== wasGuessing;
    wasGuessing = guessing();
    drawTurn();
    if (!current) return;
    if (!revealed) showCard(!blindInput.checked && !guessing()); // still a secret, so keep the song
    else if (startOrStop) randomSong(true); // that song is no secret any more
    else playSong(true); // switch the song on screen, don't wait for the next one
  }));
  blindInput.addEventListener('change', () => {
    settingsChanged();
    if (current && !revealed && !blindInput.checked) reveal(true);
  });
  randomBtn.addEventListener('click', () => randomSong(true));
  $('resetPlayed').addEventListener('click', () => {
    forget(candidates().map((c) => c.key));
    showProgress();
  });

  $('addPlayer').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('playerName');
    const problem = party.add(input.value);
    $('playerError').textContent = problem;
    $('playerError').hidden = !problem;
    if (!problem) input.value = '';
    input.focus();
    drawParty();
  });
  $('resultsBtn').addEventListener('click', showResults);

  drawParty();
  randomBtn.disabled = true;
  showMessage('Loading songs…');
  loadSongs();
});
