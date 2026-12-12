// Tiny persistent store: rooms, waitlist and device plans/quotas.
// State lives in memory and is flushed to a JSON file atomically (tmp + rename).
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

export const PLANS = Object.freeze({
  free:  { id: 'free',  name: 'مجاني', priceBHD: 0,   gamesPerWeek: 3 },
  pro:   { id: 'pro',   name: 'برو',   priceBHD: 4.5, gamesPerWeek: 15 },
  plus:  { id: 'plus',  name: 'بلس',   priceBHD: 7.5, gamesPerWeek: 40 },
  ultra: { id: 'ultra', name: 'ألترا', priceBHD: 10,  gamesPerWeek: Infinity },
});

const WEEK_MS = 7 * 24 * 3600 * 1000;
// Weeks start on Monday 00:00 UTC (epoch day 0 was a Thursday, so shift by 4 days).
export const weekKey = (now) => Math.floor((now - 4 * 24 * 3600 * 1000) / WEEK_MS);

export class Store {
  constructor(file) {
    this.file = file;
    this.rooms = new Map();
    this.waitlist = []; // {email, plan, createdAt}
    this.devices = {};  // deviceId -> {plan, week, used}
    this.dirty = false;
    this.timer = null;
    this.load();
  }

  load() {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const d = JSON.parse(readFileSync(this.file, 'utf8'));
      this.waitlist = d.waitlist ?? [];
      this.devices = d.devices ?? {};
      for (const r of d.rooms ?? []) this.rooms.set(r.code, r);
    } catch (e) {
      console.error('store: could not read data file, starting empty:', e.message);
    }
  }

  markDirty() {
    this.dirty = true;
    if (this.timer || !this.file) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 500);
    this.timer.unref?.();
  }

  flush() {
    if (!this.file || !this.dirty) return;
    this.dirty = false;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({
      waitlist: this.waitlist,
      devices: this.devices,
      rooms: [...this.rooms.values()],
    }));
    renameSync(tmp, this.file);
  }

  // ---- waitlist
  addWaitlist(email, plan, now) {
    const existing = this.waitlist.findIndex((w) => w.email === email);
    if (existing >= 0) return { position: existing + 1, duplicate: true };
    this.waitlist.push({ email, plan, createdAt: now });
    this.markDirty();
    return { position: this.waitlist.length, duplicate: false };
  }

  // ---- plans & weekly quota (per device id)
  device(id, now) {
    const wk = weekKey(now);
    let d = this.devices[id];
    if (!d) d = this.devices[id] = { plan: 'free', week: wk, used: 0 };
    if (d.week !== wk) { d.week = wk; d.used = 0; }
    return d;
  }

  quota(id, now) {
    const d = this.device(id, now);
    const limit = PLANS[d.plan].gamesPerWeek;
    return { plan: d.plan, used: d.used, limit: Number.isFinite(limit) ? limit : null };
  }

  consumeGame(id, now) {
    const d = this.device(id, now);
    const limit = PLANS[d.plan].gamesPerWeek;
    if (d.used >= limit) return false;
    d.used += 1;
    this.markDirty();
    return true;
  }

  refundGame(id, now) {
    const d = this.device(id, now);
    if (d.used > 0) d.used -= 1;
    this.markDirty();
  }

  setPlan(id, plan, now) {
    this.device(id, now).plan = plan;
    this.markDirty();
  }

  // ---- housekeeping
  sweepRooms(now, maxIdleMs = 24 * 3600 * 1000) {
    let n = 0;
    for (const [code, r] of this.rooms) {
      if (now - r.updatedAt > maxIdleMs) { this.rooms.delete(code); n++; }
    }
    if (n) this.markDirty();
    return n;
  }
}
