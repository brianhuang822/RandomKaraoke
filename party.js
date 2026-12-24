// Party mode's rules: who sings next and who has how many points. No page code in here;
// app.js draws it. `store` has get(key) and set(key, value).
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

  // turn: { player, stars }. The first score ends the turn; scoring again only corrects it.
  score(turn, stars) {
    const index = this.players.indexOf(turn.player);
    if (index < 0) return;
    if (!turn.stars) {
      turn.player.songs += 1;
      this.up = (index + 1) % this.players.length;
    }
    turn.player.points += stars - turn.stars;
    turn.stars = stars;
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
