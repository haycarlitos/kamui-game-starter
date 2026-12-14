// Presentation of the game: the piece, the trail, the burst, the toasts, the HUD numbers and the
// sounds. main.ts tells this module what happened (placed, sent, confirmed, failed) and never
// touches the DOM for it, so a game with another look replaces this file, or passes its own
// GameFx, without touching the Kamui integration. Colours and sizes come from theme.css.

export type Position = { x: number; y: number; moves: number };
export type Outcome = { direction: string; tx: string; seconds: number; at: Position };

export interface GameFx {
  /** The board is on the page: build the cells and the overlays. Idle until place() is called. */
  mount(board: HTMLElement, size: number): void;
  /** The piece is here, with no fanfare (page load, reconnect). */
  place(at: Position): void;
  /** A move left the page: show where it is heading while the chain confirms it. */
  sent(direction: string, from: Position, to: Position): void;
  /** The chain confirmed the move. */
  confirmed(outcome: Outcome): void;
  /** The move did not happen. `sentence` is what the player reads (explain.ts). */
  failed(sentence: string, direction?: string): void;
  /** Nothing was sent and nothing failed: the cap, an edge, a retry. Said, not punished. */
  notice(sentence: string): void;
  /** The status line in the panel: the last outcome in words. Announced to assistive tech too: a
   * 'bad' tone is an alert, said at once; anything else is polite and coalesced across a burst. */
  status(sentence: string, tone?: 'ok' | 'bad'): void;
  /** Moves left in the session, for the HUD. */
  budget(left: number): void;
  /** Session chip: live, running out (`low`), ended, or a message. */
  session(state: 'live' | 'low' | 'ended' | 'none' | 'preview', text?: string): void;
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id: string) => document.getElementById(id);
/** Consecutive confirmations faster than this keep the streak alive. */
const STREAK_SECONDS = 15;
const TRAIL = 10;
/** The polite live region is written at most this often. */
const ANNOUNCE_MS = 1500;

/* What a screen reader hears. The two regions (#announce, polite; #alert, role alert) are in
 * index.html from load, since a live region added later is not reliably announced, and only ever
 * get their text replaced. Routine state (a confirmed move, a notice, the moves left) is coalesced:
 * a burst of arrows within a second is one sentence, the latest state wins, at most one update per
 * ANNOUNCE_MS. A failure is said at once through the alert region and never dropped. */
class Announcer {
  private sentence = '';
  private left: number | null = null;
  private said = { sentence: '', left: null as number | null };
  private timer = 0;
  private flushed = -Infinity;

  say(sentence: string) {
    this.sentence = sentence;
    this.schedule();
  }

  budget(left: number) {
    this.left = left;
    this.schedule();
  }

  alert(sentence: string) {
    const node = $('alert');
    if (!node) return;
    // The failure replaces whatever routine sentence was waiting: the pending flush would only repeat
    // an older state over it. Moves left still go out on the next change.
    this.sentence = this.said.sentence = sentence;
    node.textContent = sentence;
  }

  private schedule() {
    if (this.timer) return;
    const wait = Math.max(0, this.flushed + ANNOUNCE_MS - performance.now());
    this.timer = window.setTimeout(() => this.flush(), wait);
  }

  private flush() {
    this.timer = 0;
    const node = $('announce');
    if (!node) return;
    const parts: string[] = [];
    if (this.sentence !== this.said.sentence) parts.push(this.sentence);
    if (this.left !== null && this.left !== this.said.left) parts.push(`${this.left} ${this.left === 1 ? 'move' : 'moves'} left`);
    this.said = { sentence: this.sentence, left: this.left };
    if (!parts.length) return;
    this.flushed = performance.now();
    node.textContent = parts.join('. ');
  }
}

/* The sound preference, kept where the browser allows it; a browser that blocks storage simply forgets it. */
function remembered(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
function remember(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* not kept */ } }

/* Sound: short synthesised tones, no assets. Off when the player says so (remembered). */
class Blips {
  private ctx: AudioContext | null = null;
  enabled = remembered('kamui-game-sound') !== 'off';
  toggle(): boolean {
    this.enabled = !this.enabled;
    remember('kamui-game-sound', this.enabled ? 'on' : 'off');
    return this.enabled;
  }
  private tone(freq: number, at: number, dur: number, type: OscillatorType = 'sine', gain = 0.06) {
    if (!this.enabled) return;
    this.ctx ??= new AudioContext();
    const t = this.ctx.currentTime + at;
    const osc = this.ctx.createOscillator();
    const vol = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    vol.gain.setValueAtTime(0, t);
    vol.gain.linearRampToValueAtTime(gain, t + 0.01);
    vol.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(vol).connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }
  sent() { this.tone(520, 0, 0.08, 'triangle', 0.04); }
  confirmed(streak: number) {
    this.tone(660, 0, 0.12);
    this.tone(880, 0.09, 0.16);
    if (streak >= 3) this.tone(1320, 0.18, 0.2, 'sine', 0.05);
  }
  failed() { this.tone(180, 0, 0.25, 'sawtooth', 0.04); }
}

export class DefaultFx implements GameFx {
  private board!: HTMLElement;
  private stage!: HTMLElement;
  private piece!: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private size = 16;
  private cells: HTMLElement[] = [];
  private trail: number[] = [];
  private ghosts: HTMLElement[] = [];
  private inFlight = 0;
  /** Moves in flight per direction, so a pad key stays lit while any move of its kind is pending. */
  private pressed: Record<string, number> = {};
  private streak = 0;
  private shown = { moves: 0 };
  private blips = new Blips();
  private announcer = new Announcer();
  private particles: { x: number; y: number; vx: number; vy: number; life: number; color: string; r: number }[] = [];
  private raf = 0;

  mount(board: HTMLElement, size: number) {
    this.board = board;
    this.size = size;
    this.stage = board.parentElement!;
    board.style.setProperty('--g-size', String(size));
    this.cells = Array.from({ length: size * size }, () => {
      const cell = document.createElement('div');
      cell.className = 'cell';
      return cell;
    });
    board.replaceChildren(...this.cells);
    this.piece = document.createElement('div');
    this.piece.id = 'piece';
    this.piece.hidden = true;
    board.append(this.piece);
    board.classList.add('idle');
    this.canvas = $('fx') as HTMLCanvasElement;
    addEventListener('resize', () => { if (!this.piece.hidden) this.moveTo(this.lastAt, false); });
    const sound = $('sound') as HTMLButtonElement | null;
    if (sound) {
      const show = (on: boolean) => {
        sound.setAttribute('aria-pressed', String(on));
        sound.setAttribute('aria-label', on ? 'Sound on' : 'Sound off');
        sound.title = on ? 'Sound on' : 'Sound off';
        sound.innerHTML = `&#9835; <span>Sound ${on ? 'on' : 'off'}</span>`;
      };
      sound.hidden = false;
      show(this.blips.enabled);
      sound.onclick = () => show(this.blips.toggle());
    }
  }

  place(at: Position) {
    this.board.classList.remove('idle');
    this.piece.hidden = false;
    $('hud')!.hidden = false;
    this.moveTo(at, false);
    this.shown.moves = at.moves;
    $('hud-moves')!.textContent = String(at.moves);
    $('hud-time')!.innerHTML = '0.0<small> s</small>';
    $('hud-streak')!.textContent = '0';
  }

  budget(left: number) {
    const node = $('hud-left');
    if (node) node.textContent = String(Math.max(0, left));
    this.announcer.budget(Math.max(0, left));
  }

  status(sentence: string, tone?: 'ok' | 'bad') {
    // The visible line changes at once; the live regions get the same words, failures first.
    if (tone === 'bad') this.announcer.alert(sentence);
    else this.announcer.say(sentence);
    const line = $('status');
    if (!line) return;
    line.textContent = sentence;
    line.className = `status${tone ? ` ${tone}` : ''}`;
  }

  notice(sentence: string) {
    this.status(sentence);
    this.toast(sentence, this.lastAt, 'note');
  }

  sent(direction: string, from: Position, to: Position) {
    const ghost = this.cells[to.y * this.size + to.x];
    if (ghost && (to.x !== from.x || to.y !== from.y)) { ghost.classList.add('ghost'); this.ghosts.push(ghost); }
    this.inFlight++;
    this.piece.classList.add('pending');
    this.press(direction, true);
    this.blips.sent();
  }

  confirmed({ direction, seconds, at }: Outcome) {
    this.clearGhost(at);
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.press(direction, false);
    if (!this.inFlight) this.piece.classList.remove('pending');
    this.streak = seconds <= STREAK_SECONDS ? this.streak + 1 : 1;
    this.moveTo(at, true);
    this.count('hud-moves', at.moves);
    const time = `${seconds.toFixed(1)} s`;
    $('hud-time')!.innerHTML = `${seconds.toFixed(1)}<small> s</small>`;
    this.bump('hud-time');
    const streak = $('hud-streak')!;
    streak.textContent = String(this.streak);
    streak.classList.toggle('hot', this.streak >= 3);
    this.bump('hud-streak');
    // The status line gets the final numbers once (and the announcer coalesces them); the HUD count animates without a live region.
    this.status(`Moved ${direction.toLowerCase()} in ${time}. ${at.moves} ${at.moves === 1 ? 'move' : 'moves'} so far`, 'ok');
    this.toast(`+1 in ${time}`, at);
    this.burst(at, this.streak >= 5 ? 48 : 26);
    this.blips.confirmed(this.streak);
    navigator.vibrate?.(this.streak >= 3 ? [12, 40, 12] : 12);
  }

  failed(sentence: string, direction?: string) {
    this.inFlight = Math.max(0, this.inFlight - 1);
    if (direction) this.press(direction, false);
    if (!this.inFlight) { this.clearGhost(); this.piece.classList.remove('pending'); }
    this.streak = 0;
    $('hud-streak')!.textContent = '0';
    $('hud-streak')!.classList.remove('hot');
    if (!this.inFlight) { this.pressed = {}; document.querySelectorAll('#pad button.pressed').forEach((b) => b.classList.remove('pressed')); }
    // Under reduced motion the shake never runs, so animationend would never clear it: skip it.
    const cell = reduced() ? null : this.cellUnderPiece();
    cell?.classList.add('shake');
    cell?.addEventListener('animationend', () => cell.classList.remove('shake'), { once: true });
    this.status(sentence, 'bad');
    this.toast(sentence, this.lastAt, 'bad');
    this.blips.failed();
    navigator.vibrate?.(40);
  }

  session(state: 'live' | 'low' | 'ended' | 'none' | 'preview', text?: string) {
    const chip = $('hud-session')!;
    chip.className = `chip${state === 'live' || state === 'preview' ? ' live' : state === 'low' ? ' low' : ''}`;
    chip.textContent = text ?? { live: 'session live', low: 'session running out', ended: 'session ended', none: 'not connected', preview: 'preview, nothing on chain' }[state];
  }

  /* internals */

  private lastAt: Position = { x: 0, y: 0, moves: 0 };


  private moveTo(at: Position, celebrate: boolean) {
    const index = at.y * this.size + at.x;
    if (celebrate) {
      const previous = this.lastAt.y * this.size + this.lastAt.x;
      if (previous !== index) {
        this.trail = [previous, ...this.trail.filter((i) => i !== previous && i !== index)].slice(0, TRAIL);
        this.trail.forEach((i, n) => {
          const cell = this.cells[i]!;
          cell.dataset.heat = '';
          cell.style.setProperty('--heat', String(1 - n / TRAIL));
        });
        this.cells.forEach((cell, i) => {
          if (!this.trail.includes(i) && cell.dataset.heat !== undefined) { delete cell.dataset.heat; cell.style.removeProperty('--heat'); }
        });
      }
    }
    this.lastAt = at;
    const cell = this.cells[index]!;
    this.piece.style.width = `${cell.offsetWidth}px`;
    this.piece.style.height = `${cell.offsetHeight}px`;
    this.piece.style.transform = `translate(${cell.offsetLeft}px, ${cell.offsetTop}px)`;
    if (celebrate && !reduced()) {
      this.piece.classList.remove('land');
      void this.piece.offsetWidth;
      this.piece.classList.add('land');
    }
  }

  private cellUnderPiece() { return this.cells[this.lastAt.y * this.size + this.lastAt.x] ?? null; }

  /** Drops the ghost of a confirmed position (or every ghost). Confirmations arrive in order. */
  private clearGhost(at?: Position) {
    if (!at) { this.ghosts.forEach((g) => g.classList.remove('ghost')); this.ghosts = []; return; }
    const cell = this.cells[at.y * this.size + at.x];
    const i = this.ghosts.indexOf(cell!);
    const gone = i >= 0 ? this.ghosts.splice(0, i + 1) : this.ghosts.splice(0, 1);
    gone.forEach((g) => g.classList.remove('ghost'));
  }

  private press(direction: string, down: boolean) {
    this.pressed[direction] = Math.max(0, (this.pressed[direction] ?? 0) + (down ? 1 : -1));
    const button = document.querySelector<HTMLButtonElement>(`#pad button[data-direction="${direction}"]`);
    button?.classList.toggle('pressed', this.pressed[direction]! > 0);
  }

  private bump(id: string) {
    const stat = $(id)!.closest('.stat');
    if (!stat || reduced()) return;
    stat.classList.remove('bump');
    void (stat as HTMLElement).offsetWidth;
    stat.classList.add('bump');
  }

  /** Counts the HUD number up to its new value, the way a scoreboard does. */
  private count(id: string, to: number) {
    const node = $(id)!;
    const from = this.shown.moves;
    this.shown.moves = to;
    this.bump(id);
    if (reduced() || to <= from) { node.textContent = String(to); return; }
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 500);
      const eased = 1 - Math.pow(1 - t, 3);
      node.textContent = String(Math.round(from + (to - from) * eased));
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  private pieceCenter(at: Position) {
    const cell = this.cells[at.y * this.size + at.x]!;
    return { x: this.board.offsetLeft + cell.offsetLeft + cell.offsetWidth / 2, y: this.board.offsetTop + cell.offsetTop + cell.offsetHeight / 2 };
  }

  private toast(text: string, at: Position, tone?: 'bad' | 'note') {
    const host = $('toasts');
    if (!host) return;
    const { x, y } = this.pieceCenter(at);
    const node = document.createElement('div');
    node.className = `toast${tone ? ` ${tone}` : ''}`;
    node.textContent = text;
    // A sentence over a piece near the edge stays inside the stage.
    const width = this.stage.clientWidth;
    node.style.left = `${Math.min(Math.max(x, width * 0.2), width * 0.8)}px`;
    node.style.top = `${y - 18}px`;
    host.append(node);
    node.addEventListener('animationend', () => node.remove(), { once: true });
    if (reduced()) setTimeout(() => node.remove(), 1200);
  }

  private burst(at: Position, n: number) {
    if (reduced()) return;
    const colors = getComputedStyle(this.board).getPropertyValue('--g-burst').split(',').map((c) => c.trim()).filter(Boolean);
    const { x, y } = this.pieceCenter(at);
    for (let i = 0; i < n; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 90 + Math.random() * 180;
      this.particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 60, life: 0.7 + Math.random() * 0.4, color: colors[i % colors.length] ?? '#fff', r: 2 + Math.random() * 2.5 });
    }
    if (!this.raf) this.animate(performance.now());
  }

  private animate(last: number) {
    const ctx = this.canvas.getContext('2d')!;
    const dpr = devicePixelRatio || 1;
    const w = this.stage.clientWidth, h = this.stage.clientHeight;
    if (this.canvas.width !== w * dpr || this.canvas.height !== h * dpr) { this.canvas.width = w * dpr; this.canvas.height = h * dpr; }
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      this.particles = this.particles.filter((p) => (p.life -= dt) > 0);
      for (const p of this.particles) {
        p.vy += 420 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        ctx.globalAlpha = Math.min(1, p.life * 2);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      this.raf = this.particles.length ? requestAnimationFrame(frame) : 0;
      if (!this.raf) ctx.clearRect(0, 0, w, h);
    };
    this.raf = requestAnimationFrame(frame);
  }
}

/** No effects at all: the board, the HUD and the status line still update, nothing moves or sounds. */
export class QuietFx extends DefaultFx {
  override confirmed(outcome: Outcome) {
    this.place(outcome.at);
    this.status(`Moved ${outcome.direction.toLowerCase()} in ${outcome.seconds.toFixed(1)} s. ${outcome.at.moves} ${outcome.at.moves === 1 ? 'move' : 'moves'} so far`, 'ok');
  }
}
