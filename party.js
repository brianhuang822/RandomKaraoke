// Party mode's rules: who is up next and who has how many points. No page code in here;
// app.js draws it. `store` has get(key) and set(key, value).
//
// A turn is { player, stars, right, done }. Singing: the player gets 1-5 stars. Guessing: the
// player hosts, and everyone in `right` (a Set) gets a point. The first answer ends the turn
// (`done`) and moves on to the next player; answers after that only correct it.
class Party {
  constructor(store) {
    this.store = store;
    const saved = store.get('party') || {};
    this.players = (Array.isArray(saved.players) ? saved.players : [])
      .filter((p) => p && typeof p.name === 'string' && p.name)
      .map(({ name, points, songs }) => ({ name, points: Number(points) || 0, songs: Number(songs) || 0 }));
    this.up = this.players[saved.up] ? saved.up : 0; // index of the player whose turn it is
  }

  save() {
    this.store.set('party', { players: this.players, up: this.up });
  }

  get current() { return this.players[this.up] || null; }

  get next() { return this.players[(this.up + 1) % this.players.length] || null; }

  // Returns what's wrong with the name, or '' once added.
  add(text) {
    const name = text.trim().replace(/\s+/g, ' ').slice(0, 20);
    if (!name) return 'Type a name first.';
    if (this.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) return `${name} is already playing.`;
    this.players.push({ name, points: 0, songs: 0 });
    this.save();
    return '';
  }

  // The turn stays with whoever is up, or passes to the next player if they are the one leaving.
  remove(player) {
    const index = this.players.indexOf(player);
    if (index < 0) return;
    this.players.splice(index, 1);
    if (index < this.up) this.up -= 1;
    if (this.up >= this.players.length) this.up = 0;
    this.save();
  }

  skip() {
    if (this.players.length) this.up = (this.up + 1) % this.players.length;
    this.save();
  }

  newTurn() {
    return this.current && { player: this.current, stars: 0, right: new Set(), done: false };
  }

  finish(turn) {
    turn.done = true;
    this.up = (this.players.indexOf(turn.player) + 1) % this.players.length;
  }

  score(turn, stars) {
    if (!turn.done) {
      turn.player.songs += 1;
      this.finish(turn);
    }
    turn.player.points += stars - turn.stars;
    turn.stars = stars;
    this.save();
  }

  // Ticks or unticks someone who guessed right; null means nobody did.
  guess(turn, player) {
    if (!turn.done) this.finish(turn);
    const wrong = player ? [player].filter((p) => turn.right.has(p)) : [...turn.right];
    if (player && !wrong.length) {
      turn.right.add(player);
      player.points += 1;
    }
    wrong.forEach((p) => {
      turn.right.delete(p);
      p.points -= 1;
    });
    this.save();
  }

  // Best first. Equal points share a place: 1, 2, 2, 4.
  ranking() {
    return [...this.players].sort((a, b) => b.points - a.points)
      .map((player) => ({ player, place: 1 + this.players.filter((p) => p.points > player.points).length }));
  }

  restart() {
    this.players.forEach((p) => Object.assign(p, { points: 0, songs: 0 }));
    this.up = 0;
    this.save();
  }

  end() {
    this.players = [];
    this.up = 0;
    this.save();
  }
}
