// Presentation of the game: the piece, the trail, the burst, the toasts, the HUD numbers and the
// sounds. main.ts tells this module what happened (placed, sent, confirmed, failed) and never
// touches the DOM for it, so a game with another look replaces this file, or passes its own
// GameFx, without touching the Kamui integration. Colours and sizes come from theme.css.

export type Position = { x: number; y: number; moves: number };
export type Outcome = { direction: string; tx: string; seconds: number; at: Position };

export interface GameFx {
  /** The board is on the page: build the piece and the overlays. */
  mount(board: HTMLElement, size: number): void;
  /** The piece is here, with no fanfare (page load, reconnect). */
  place(at: Position): void;
  /** A move left the page: show where it is heading while the chain confirms it. */
  sent(direction: string, from: Position, to: Position): void;
  /** The chain confirmed the move. */
  confirmed(outcome: Outcome): void;
  /** The move did not happen. */
  failed(message: string): void;
  /** Session chip: live, ended, or a message. */
  session(state: 'live' | 'ended' | 'none', text?: string): void;
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id: string) => document.getElementById(id);
const px = (name: string, from: Element) => parseFloat(getComputedStyle(from).getPropertyValue(name)) || 0;
/** Consecutive confirmations faster than this keep the streak alive. */
const STREAK_SECONDS = 15;
const TRAIL = 10;

/* Sound: short synthesised tones, no assets. Off when the player says so (remembered). */
class Blips {
  private ctx: AudioContext | null = null;
  enabled = localStorage.getItem('kamui-game-sound') !== 'off';
  toggle(): boolean {
    this.enabled = !this.enabled;
    localStorage.setItem('kamui-game-sound', this.enabled ? 'on' : 'off');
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
  private ghost: HTMLElement | null = null;
  private streak = 0;
  private shown = { moves: 0 };
  private blips = new Blips();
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
    board.append(this.piece);
    this.canvas = $('fx') as HTMLCanvasElement;
    const sound = $('sound') as HTMLButtonElement | null;
    if (sound) {
      sound.hidden = false;
      sound.setAttribute('aria-pressed', String(this.blips.enabled));
      sound.onclick = () => sound.setAttribute('aria-pressed', String(this.blips.toggle()));
    }
    $('hud')!.hidden = false;
    board.hidden = false;
  }

  place(at: Position) {
    this.moveTo(at, false);
    this.shown.moves = at.moves;
    $('hud-moves')!.textContent = String(at.moves);
    $('hud-time')!.innerHTML = '0.0<small>s</small>';
    $('hud-streak')!.textContent = '0';
  }

  sent(direction: string, from: Position, to: Position) {
    this.clearGhost();
    this.ghost = this.cells[to.y * this.size + to.x] ?? null;
    if (this.ghost && (to.x !== from.x || to.y !== from.y)) this.ghost.classList.add('ghost');
    this.piece.classList.add('pending');
    this.press(direction, true);
    this.blips.sent();
  }

  confirmed({ direction, seconds, at }: Outcome) {
    this.clearGhost();
    this.press(direction, false);
    this.piece.classList.remove('pending');
    this.streak = seconds <= STREAK_SECONDS ? this.streak + 1 : 1;
    this.moveTo(at, true);
    this.count('hud-moves', at.moves);
    $('hud-time')!.innerHTML = `${seconds.toFixed(1)}<small>s</small>`;
    this.bump('hud-time');
    const streak = $('hud-streak')!;
    streak.textContent = String(this.streak);
    streak.classList.toggle('hot', this.streak >= 3);
    this.bump('hud-streak');
    this.toast(`+1  ${seconds.toFixed(1)}s`, at);
    this.burst(at, this.streak >= 5 ? 48 : 26);
    this.blips.confirmed(this.streak);
    navigator.vibrate?.(this.streak >= 3 ? [12, 40, 12] : 12);
  }

  failed(message: string) {
    this.clearGhost();
    this.piece.classList.remove('pending');
    this.streak = 0;
    $('hud-streak')!.textContent = '0';
    $('hud-streak')!.classList.remove('hot');
    document.querySelectorAll('#pad button.pressed').forEach((b) => b.classList.remove('pressed'));
    const cell = this.cellUnderPiece();
    cell?.classList.add('shake');
    cell?.addEventListener('animationend', () => cell.classList.remove('shake'), { once: true });
    this.toast(message.length > 40 ? 'not this time' : message, this.lastAt, true);
    this.blips.failed();
    navigator.vibrate?.(40);
  }

  session(state: 'live' | 'ended' | 'none', text?: string) {
    const chip = $('hud-session')!;
    chip.className = `value chip${state === 'live' ? ' live' : ''}`;
    chip.textContent = text ?? (state === 'live' ? 'live' : state === 'ended' ? 'ended' : 'none');
  }

  /* internals */

  private lastAt: Position = { x: 0, y: 0, moves: 0 };

  private step() { return px('--g-cell', this.board) + px('--g-gap', this.board); }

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
    const s = this.step();
    this.piece.style.transform = `translate(${at.x * s}px, ${at.y * s}px)`;
    if (celebrate && !reduced()) {
      this.piece.classList.remove('land');
      void this.piece.offsetWidth;
      this.piece.classList.add('land');
    }
  }

  private cellUnderPiece() { return this.cells[this.lastAt.y * this.size + this.lastAt.x] ?? null; }

  private clearGhost() { this.ghost?.classList.remove('ghost'); this.ghost = null; }

  private press(direction: string, down: boolean) {
    const button = document.querySelector<HTMLButtonElement>(`#pad button[data-direction="${direction}"]`);
    button?.classList.toggle('pressed', down);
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
    const s = this.step();
    const cell = px('--g-cell', this.board);
    const pad = this.piece.offsetLeft;
    return { x: this.board.offsetLeft + pad + at.x * s + cell / 2, y: this.board.offsetTop + pad + at.y * s + cell / 2 };
  }

  private toast(text: string, at: Position, bad = false) {
    const host = $('toasts');
    if (!host) return;
    const { x, y } = this.pieceCenter(at);
    const node = document.createElement('div');
    node.className = `toast${bad ? ' bad' : ''}`;
    node.textContent = text;
    node.style.left = `${x}px`;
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

/** No effects at all: the board and the HUD still update, nothing moves or sounds. */
export class QuietFx extends DefaultFx {
  override confirmed(outcome: Outcome) {
    this.place(outcome.at);
    this.session('live');
  }
}
