// Chain physics. No rendering here, so test/physics.test.mjs runs the same code as the page.
import RAPIER from '@dimforge/rapier3d-compat';

// Sizes in scene units. A link is a stadium: straight sides 2*a long, end arcs of radius R, wire radius r.
export const LINK = { a: 0.2, R: 0.15, r: 0.05 };
export const HOOK = { y: 8, R: 0.2, r: 0.06 };
export const EYE = { R: 0.15, r: 0.05 };
export const WEIGHT = { rTop: 0.38, rBottom: 0.6, top: -0.13, bottom: -1.03, bevel: 0.07 };
export const BALL = { radius: 0.32 };
export const WALL = -4.4;
export const WALL_TOP = 11;
// Triangular gusset under the beam: along the beam from the wall, and down the wall.
export const GUSSET = { out: 3.1, down: 2.3, thick: 0.09, flange: 0.4 };
export const BEAM = HOOK.y + 0.85; // underside
export const COUNT = 10;
export const PITCH = 2 * (LINK.a + LINK.R - LINK.r);              // centre spacing when taut
const TOP = HOOK.y - HOOK.R + HOOK.r + LINK.r - LINK.a - LINK.R;   // centre of the first link
export const REST = { x: 0, y: TOP - PITCH * (COUNT - 1) - (LINK.a + LINK.R + EYE.R - 2 * LINK.r), z: 0 };
export const RAISED = { x: 2.5, y: 7.2, z: 0 };

export const DEFAULTS = { hz: 480, iterations: 8, frequency: 120, weightMass: 15, linkMass: 1, ballMass: 6, arc: 6, pull: 25, friction: 0.35, drag: 0.42, spinDrag: 1 };

// Softest impact worth hearing, in m/s.
const QUIETEST = { link: 0.12, weight: 0.05, ball: 0.15 };

const HALF_TURN = Math.SQRT1_2;
const ease = t => t * t * (3 - 2 * t);

// Centreline of a link in its own XY plane, long axis Y, as a closed list of points.
export function linkPoints(arc = 6) {
  const p = [];
  for (let i = 0; i <= arc; i++) { const t = Math.PI * i / arc; p.push([LINK.R * Math.cos(t), LINK.a + LINK.R * Math.sin(t), 0]); }
  for (let i = 0; i <= arc; i++) { const t = Math.PI + Math.PI * i / arc; p.push([LINK.R * Math.cos(t), -LINK.a + LINK.R * Math.sin(t), 0]); }
  return p;
}

// The hook in world space: shank, open bowl, and a spring latch closing the mouth.
export function hookPoints(n = 20) {
  const p = [[0, HOOK.y + 0.85, 0], [0, HOOK.y + 0.42, 0]];
  for (let i = 0; i <= n; i++) {
    const t = (75 - 255 * i / n) * Math.PI / 180;
    p.push([HOOK.R * Math.cos(t), HOOK.y + HOOK.R * Math.sin(t), 0]);
  }
  p.push([-HOOK.R - 0.03, HOOK.y + 0.1, 0]);
  return p;
}
export const LATCH = { from: [-HOOK.R - 0.01, HOOK.y + 0.08, 0], to: [0.02, HOOK.y + 0.34, 0], r: 0.025 };

function ringPoints(R, n) {
  return Array.from({ length: n }, (_, i) => [R * Math.cos(2 * Math.PI * i / n), R * Math.sin(2 * Math.PI * i / n), 0]);
}

// One capsule per segment, so the hole through each link is a real hole.
function capsules(points, radius, closed) {
  const out = [];
  for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], len = Math.hypot(...d);
    const [x, y, z] = d.map(v => v / len);
    // Shortest rotation taking +Y onto the segment.
    let rot = { x: z, y: 0, z: -x, w: 1 + y };
    const n = Math.hypot(rot.x, rot.z, rot.w);
    rot = n < 1e-6 ? { x: 1, y: 0, z: 0, w: 0 } : { x: rot.x / n, y: 0, z: rot.z / n, w: rot.w / n };
    out.push(RAPIER.ColliderDesc.capsule(len / 2, radius)
      .setTranslation((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2).setRotation(rot));
  }
  return out;
}

export const initPhysics = () => RAPIER.init();

export class ChainSim {
  constructor(options = {}) {
    this.o = { ...DEFAULTS, ...options };
    this.dt = 1 / this.o.hz;
    this.reset();
  }

  reset() {
    this.world?.free();
    const w = this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    w.timestep = this.dt;
    w.integrationParameters.numSolverIterations = this.o.iterations;
    // Links are far smaller than the 1-unit bodies Rapier assumes. Without this it separates them so hard
    // that a hanging chain gains energy and starts to dance by itself.
    w.integrationParameters.lengthUnit = 0.02;
    w.integrationParameters.contact_natural_frequency = this.o.frequency;
    this.time = 0;
    this.left = 0;
    this.grab = null;
    this.ball = null;
    this.phase = 'hanging';
    this.idle = 0;
    this.settled = false;
    this.hits = [];
    this.motion = new Map();

    const steel = d => d.setFriction(this.o.friction).setRestitution(0.05);
    const fixed = w.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const c of capsules(hookPoints(), HOOK.r)) w.createCollider(steel(c), fixed);
    for (const c of capsules([LATCH.from, LATCH.to], LATCH.r)) w.createCollider(steel(c), fixed);
    w.createCollider(steel(RAPIER.ColliderDesc.cuboid(30, 0.5, 30)).setTranslation(0, -0.5, 0).setFriction(0.7), fixed);
    w.createCollider(steel(RAPIER.ColliderDesc.cuboid(32, WALL_TOP / 2, 0.4)).setTranslation(0, WALL_TOP / 2, WALL - 0.4), fixed);
    const { out, down, flange } = GUSSET, wedge = [];
    for (const x of [-flange / 2, flange / 2]) wedge.push(x, BEAM, WALL, x, BEAM, WALL + out, x, BEAM - down, WALL);
    w.createCollider(steel(RAPIER.ColliderDesc.convexHull(new Float32Array(wedge))), fixed);

    const body = (x, y, z, turned) => w.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z)
      .setRotation(turned ? { x: 0, y: HALF_TURN, z: 0, w: HALF_TURN } : { x: 0, y: 0, z: 0, w: 1 })
      .setLinearDamping(this.o.drag).setAngularDamping(this.o.spinDrag).setCanSleep(false).setCcdEnabled(true));

    this.links = [];
    for (let i = 0; i < COUNT; i++) {
      const b = body(0, TOP - i * PITCH, 0, i % 2 === 0);
      const parts = capsules(linkPoints(this.o.arc), LINK.r, true);
      for (const c of parts) w.createCollider(steel(c).setMass(this.o.linkMass / parts.length), b);
      this.links.push(b);
    }

    this.weight = body(REST.x, REST.y, REST.z, true);
    for (const c of capsules(ringPoints(EYE.R, 2 * this.o.arc), EYE.r, true)) w.createCollider(steel(c).setMass(this.o.weightMass * 0.002), this.weight);
    const { rTop, rBottom, top, bottom, bevel } = WEIGHT, cone = [];
    for (let i = 0; i < 24; i++) {
      const c = Math.cos(Math.PI * i / 12), n = Math.sin(Math.PI * i / 12);
      cone.push((rTop - bevel) * c, top - bevel, (rTop - bevel) * n, (rBottom - bevel) * c, bottom + bevel, (rBottom - bevel) * n);
    }
    w.createCollider(steel(RAPIER.ColliderDesc.roundConvexHull(new Float32Array(cone), bevel)).setMass(this.o.weightMass * 0.972), this.weight);

    this.bodies = [...this.links, this.weight];
    this.snapshot();
    this.prev = this.curr;
  }

  // Take hold of the weight and carry it up beside the hook.
  lift(seconds = 1.6) {
    this.grab = null;
    this.weight.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    this.carry = { t: 0, seconds, from: { ...this.weight.translation() }, rot: { ...this.weight.rotation() } };
    this.phase = 'lifting';
  }

  drop() {
    if (this.phase !== 'held') return false;
    this.weight.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    this.weight.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.weight.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.phase = 'dropped';
    return true;
  }

  // Lob a loose steel ball at the middle of the chain.
  throwBall() {
    if (this.ball) { this.motion.delete(this.ball); this.world.removeRigidBody(this.ball); }
    const target = this.links[6].translation(), from = { x: -5.5, y: 6.5, z: 2.2 }, t = 0.75;
    this.ball = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(from.x, from.y, from.z)
      .setLinvel((target.x - from.x) / t, (target.y - from.y) / t + 9.81 * t / 2, (target.z - from.z) / t)
      .setAngularDamping(0.4).setLinearDamping(0.05).setCcdEnabled(true));
    this.world.createCollider(RAPIER.ColliderDesc.ball(BALL.radius).setMass(this.o.ballMass).setRestitution(0.3).setFriction(0.4), this.ball);
    this.bodies = [...this.links, this.weight, this.ball];
    this.snapshot();
    this.prev = this.curr;
  }

  // Pull a body by a point, given in its own axes, toward a world position.
  setGrab(body, local, target) { this.grab = body ? { body, local, target } : null; }

  step() {
    if (this.phase === 'lifting') {
      const c = this.carry;
      c.t = Math.min(1, c.t + this.dt / c.seconds);
      const s = ease(c.t), l = (p, q) => p + (q - p) * s;
      this.weight.setNextKinematicTranslation({ x: l(c.from.x, RAISED.x), y: l(c.from.y, RAISED.y), z: l(c.from.z, RAISED.z) });
      const sign = c.rot.y * HALF_TURN + c.rot.w * HALF_TURN < 0 ? -1 : 1;
      const q = { x: l(c.rot.x, 0), y: l(c.rot.y, sign * HALF_TURN), z: l(c.rot.z, 0), w: l(c.rot.w, sign * HALF_TURN) };
      const n = Math.hypot(q.x, q.y, q.z, q.w);
      this.weight.setNextKinematicRotation({ x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n });
      if (c.t === 1) this.phase = 'held';
    }
    this.push = null;
    if (this.grab) this.pull();
    this.rest();
    this.world.step();
    this.time += this.dt;
    this.listen();
  }

  // Note impacts, for sound: jumps in speed beyond gravity and the steady pull of a taut chain.
  // `force` is the size of the jump in m/s. The page empties `hits` every frame.
  listen() {
    for (const body of this.bodies) {
      const v = body.linvel(), m = this.motion.get(body);
      if (!body.isDynamic() || !m) { this.motion.set(body, { v, steady: 0, quiet: this.time + 0.05 }); continue; }
      const by = this.push?.body === body ? this.push : { x: 0, y: 0, z: 0 }; // the mouse's own pull is not an impact
      const jump = Math.hypot(v.x - m.v.x - by.x, v.y - m.v.y - by.y + 9.81 * this.dt, v.z - m.v.z - by.z), force = jump - m.steady;
      m.v = v; m.steady += (jump - m.steady) * 0.1;
      const kind = body === this.weight ? 'weight' : body === this.ball ? 'ball' : 'link';
      if (force < QUIETEST[kind] || this.time < m.quiet || this.hits.length > 200) continue;
      m.quiet = this.time + 0.04;
      const p = body.translation(), reach = kind === 'weight' ? 1.15 : kind === 'ball' ? BALL.radius + 0.05 : 0.42;
      this.hits.push({ kind, force, tug: kind === 'weight' && !!this.grab, x: p.x, time: this.time, concrete: p.y < reach || p.z < WALL + (kind === 'weight' ? 0.8 : reach) });
    }
  }

  // Static friction in the joints: once the weight has crept along for a second, bring it to a full stop.
  rest() {
    const v = this.weight.linvel(), slow = this.phase !== 'lifting' && !this.grab && Math.hypot(v.x, v.y, v.z) < 0.25;
    this.idle = slow ? (this.idle ?? 0) + this.dt : 0;
    const settled = this.idle > 1;
    if (settled === this.settled) return;
    this.settled = settled;
    for (const b of [...this.links, this.weight]) b.setLinearDamping(settled ? 3 : this.o.drag);
  }

  pull() {
    const { body, local, target } = this.grab;
    if (!body.isValid() || !body.isDynamic()) return;
    const p = toWorld(body, local), v = body.velocityAtPoint(p), m = Math.max(body.mass(), 2);
    const f = k => m * (90 * (target[k] - p[k]) - 14 * v[k]);
    const F = { x: f('x'), y: f('y'), z: f('z') }, size = Math.hypot(F.x, F.y, F.z), max = this.o.pull * m;
    const s = this.dt * Math.min(1, max / (size || 1));
    this.push = { body, x: F.x * s / body.mass(), y: F.y * s / body.mass(), z: F.z * s / body.mass() };
    body.applyImpulseAtPoint({ x: F.x * s, y: F.y * s, z: F.z * s }, p, true);
  }

  // How hard steel is rubbing on steel, for sound: at each joint, how fast the two surfaces slide (m/s)
  // and how firmly they press, as a multiple of a link's own weight.
  rubbing() {
    const chain = [...this.links, this.weight], out = [];
    for (let i = 0; i < chain.length; i++) {
      const b = chain[i], c = b.translation(), up = i && chain[i - 1], u = up ? up.translation() : { x: 0, y: HOOK.y, z: 0 };
      const k = up ? 0.5 : (LINK.a + LINK.R) / (HOOK.y - TOP);
      const at = { x: c.x + (u.x - c.x) * k, y: c.y + (u.y - c.y) * k, z: c.z + (u.z - c.z) * k };
      const v = b.velocityAtPoint(at), w = up ? up.velocityAtPoint(at) : { x: 0, y: 0, z: 0 };
      const slide = Math.hypot(v.x - w.x, v.y - w.y, v.z - w.z), press = (this.motion.get(b)?.steady ?? 0) / (9.81 * this.dt);
      out.push({ slide, press, x: at.x });
    }
    return out;
  }

  snapshot() {
    this.curr = this.bodies.map(b => ({ p: { ...b.translation() }, q: { ...b.rotation() } }));
  }

  // Advance by `seconds` of simulated time. `alpha` then says how far to blend prev toward curr.
  advance(seconds) {
    this.left += seconds;
    while (this.left >= this.dt) {
      this.left -= this.dt;
      if (this.left < this.dt) { this.snapshot(); this.prev = this.curr; }
      this.step();
      if (this.left < this.dt) this.snapshot();
    }
    this.alpha = this.left / this.dt;
  }

  // How far each joint is stretched past the point where steel touches steel. Big means a link came loose.
  stretch() {
    const at = b => b.translation(), d = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
    const out = [d(at(this.links[0]), { x: 0, y: HOOK.y, z: 0 }) - (HOOK.y - TOP)];
    for (let i = 1; i < COUNT; i++) out.push(d(at(this.links[i - 1]), at(this.links[i])) - PITCH);
    out.push(d(at(this.links[COUNT - 1]), at(this.weight)) - (LINK.a + LINK.R + EYE.R - 2 * LINK.r));
    return out;
  }
}

export function toWorld(body, l) {
  const t = body.translation(), q = body.rotation();
  const tx = 2 * (q.y * l.z - q.z * l.y), ty = 2 * (q.z * l.x - q.x * l.z), tz = 2 * (q.x * l.y - q.y * l.x);
  return {
    x: t.x + l.x + q.w * tx + q.y * tz - q.z * ty,
    y: t.y + l.y + q.w * ty + q.z * tx - q.x * tz,
    z: t.z + l.z + q.w * tz + q.x * ty - q.y * tx,
  };
}
