// Impacts must be reported when things hit, stay silent when nothing moves, and give clean samples.
import { initPhysics, ChainSim } from '../src/physics.js';
import { strike, loudness, rubLoop, scrape } from '../src/sound.js';
await initPhysics();
let bad = 0;
const check = (name, ok, note) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${note}`); };
const s = new ChainSim(), run = t => { s.hits = []; for (let i = 0; i < t * s.o.hz; i++) s.step(); return s.hits; };
const count = (hits, kind) => hits.filter(h => h.kind === kind).length;

const rubbed = t => { let most = 0; for (let i = 0; i < t * 30; i++) { for (let k = 0; k < 16; k++) s.step(); most = Math.max(most, scrape(s.rubbing()).gain); } return most; };
// Largest share of the energy in any band a semitone wide. A gong puts most of it in one or two.
function pitch(v, rate) {
  const power = [], n = Math.min(v.length, 8192);
  for (let hz = 60; hz < 16000; hz *= 2 ** (1 / 48)) { let a = 0, b = 0; for (let i = 0; i < n; i++) { const p = 2 * Math.PI * hz * i / rate; a += v[i] * Math.cos(p); b += v[i] * Math.sin(p); } power.push((a * a + b * b) * hz); }
  let sum = 0, best = 0; power.forEach((p, i) => { sum += p; best = Math.max(best, power.slice(i, i + 4).reduce((x, y) => x + y, 0)); });
  return best / sum;
}
// Seconds until 99% of the energy has gone.
function length(v, rate) { const total = v.reduce((s, x) => s + x * x, 0); let sum = 0, i = 0; while (sum < total * 0.99) sum += v[i] ** 2, i++; return i / rate; }

let h = run(1); check('hanging', h.length === 0, `${h.length} impacts`);
s.lift(); run(12); h = run(2); check('held', h.length === 0, `${h.length} impacts`);
s.drop(); h = run(4); check('drop', count(h, 'link') > 10 && count(h, 'weight') > 0, `${count(h, 'link')} link, ${count(h, 'weight')} weight`);
run(22); h = run(2); check('at rest', h.length === 0, `${h.length} impacts`);
s.lift(); run(3); s.drop(); h = run(5); check('no thud in mid-air', !h.some(i => i.concrete), `${h.filter(i => i.concrete).length} thuds`);
run(22); s.throwBall(); h = run(3); check('ball', h.some(i => i.kind === 'ball' && !i.concrete) && h.some(i => i.kind === 'ball' && i.concrete), `${count(h, 'ball')} ball`);
for (const name of ['link', 'weight', 'ball', 'concrete']) {
  const v = strike(name, 48000), peak = v.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  check(`sample ${name}`, v.every(Number.isFinite) && Math.abs(peak - 1) < 1e-5 && Math.abs(v.at(-1)) < 0.01 && loudness(name, 99) <= 1, `peak ${peak.toFixed(3)}, end ${Math.abs(v.at(-1)).toFixed(4)}`);
}
for (const name of ['link', 'ball', 'weight']) {
  const all = Array.from({ length: 6 }, () => strike(name, 48000)), mean = f => all.reduce((t, v) => t + f(v, 48000), 0) / all.length;
  check(`not a gong: ${name}`, mean(pitch) < 0.25 && mean(length) < 0.12, `strongest semitone ${(mean(pitch) * 100).toFixed(0)}% of energy, gone in ${(mean(length) * 1000).toFixed(0)} ms`);
}
const boom = v => { let low = 0, all = 0, y = 0; const k = 1 - Math.exp(-2 * Math.PI * 400 / 48000); for (const x of v) { y += (x - y) * k; low += y * y; all += x * x; } return low / all; };
const booms = Array.from({ length: 6 }, () => boom(strike('weight', 48000))); check('no boom: weight', Math.max(...booms) < 0.15, `at most ${(Math.max(...booms) * 100).toFixed(0)}% low energy`);
const loop = rubLoop(1100, 48000); check('scrape loop', loop.every(Number.isFinite) && pitch(loop, 48000) < 0.15, `strongest semitone ${(pitch(loop, 48000) * 100).toFixed(0)}% of energy`);
s.reset(); s.lift(); const lifting = rubbed(1.6); s.drop(); const dropping = rubbed(2); rubbed(24); const resting = rubbed(2);
check('scrape level', lifting > 0.25 && dropping > 0.25 && resting === 0, `lifting ${lifting.toFixed(2)}, dropping ${dropping.toFixed(2)}, at rest ${resting.toFixed(2)}`);
// Dragging the weight about must not sound like dropping it, but letting it fall afterwards must.
s.reset(); run(1); s.hits = [];
const from = { ...s.weight.translation() };
s.setGrab(s.weight, { x: 0, y: -0.5, z: 0 }, from);
for (let i = 0; i < 5 * s.o.hz; i++) { const t = i * s.dt; s.grab.target = { x: from.x + 2 * Math.sin(t * 7), y: from.y + 0.5 + Math.sin(t * 5), z: 0 }; s.step(); }
const dragged = s.hits.filter(i => i.kind === 'weight');
check('dragging', dragged.every(i => i.tug), `${dragged.length} tugs, ${dragged.filter(i => !i.tug).length} crashes`);
s.setGrab(null); s.lift(); run(3); s.drop(); h = run(3); check('drop after dragging', h.some(i => i.kind === 'weight' && !i.tug), `${count(h, 'weight')} weight`);
process.exit(bad ? 1 : 0);
