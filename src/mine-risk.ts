// Short-lived memory shared by campaign slices on one connection.
// Store the point where work was interrupted, not a guessed mob location.
type Point = { x: number; y: number; z: number };
type Site = Point & { until: number; encounters: number; pvp?: boolean };
const distance2 = (p: Point, q: Point) =>
  (p.x - q.x) ** 2 + (p.y - q.y) ** 2 + (p.z - q.z) ** 2;

export class MineRisk {
  private sites: Site[] = [];
  private clock: () => number;
  constructor(clock = Date.now) {
    this.clock = clock;
  }
  clear() {
    this.sites = this.sites.filter((s) => s.pvp && s.until > this.clock());
  }
  playerAttack({ x, y, z }: Point) {
    const now = this.clock();
    this.sites = this.sites.filter(
      (s) => s.until > now && !(s.pvp && distance2({ x, y, z }, s) < 4),
    );
    this.sites.unshift({
      x,
      y,
      z,
      pvp: true,
      until: now + 600000,
      encounters: 1,
    });
    this.sites.length = Math.min(24, this.sites.length);
  }
  recentAttack(p: Point) {
    return this.sites.some(
      (s) => s.pvp && s.until > this.clock() && distance2(p, s) <= 144,
    );
  }
  mark(p: Point) {
    const now = this.clock();
    this.sites = this.sites.filter((s) => s.until > now);
    const near = this.sites.find((s) => !s.pvp && distance2(p, s) <= 25);
    const encounters = (near?.encounters ?? 0) + 1;
    this.sites.unshift({
      x: p.x,
      y: p.y,
      z: p.z,
      encounters,
      until: now + (encounters === 1 ? 180000 : 600000),
    });
    this.sites.length = Math.min(24, this.sites.length);
    return encounters;
  }
  dangerous(p: Point, margin = 0) {
    const now = this.clock();
    return this.sites.some(
      (s) =>
        s.until > now &&
        distance2(s, p) <= ((s.pvp ? 12 : 3) + Math.max(0, margin)) ** 2,
    );
  }
  canStep(from: Point, to: Point) {
    if (!this.sites.length) return true;
    const now = this.clock();
    return this.sites.every(
      (s) =>
        s.until <= now ||
        distance2(s, to) > (s.pvp ? 144 : 9) ||
        distance2(s, to) > distance2(s, from),
    );
  }
  status() {
    const now = this.clock();
    return this.sites.filter((s) => s.until > now).length;
  }
}
