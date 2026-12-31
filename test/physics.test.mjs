// Lift, drop, hit with a ball, yank about: no link may come loose at any step.
// Usage: node test/physics.test.mjs [scenario] ['{"hz":480}']
import { initPhysics, ChainSim } from '../src/physics.js';
const [, , only = 'all', json = '{}'] = process.argv;
await initPhysics();
const LOOSE = 0.05; // one wire radius: past this, links are passing through each other

const scenarios = {
  drop(s, run) { run(0.5); s.lift(); run(2.6); s.drop(); run(8); },
  redrop(s, run) { run(0.2); for (let i = 0; i < 3; i++) { s.lift(); run(2); s.drop(); run(1.1 + i * 0.37); } },
  ball(s, run) { run(0.3); for (let i = 0; i < 4; i++) { s.throwBall(); run(1.7); } },
  yank(s, run) {
    run(0.2);
    for (let i = 0; i < 16; i++) {
      const body = i % 2 ? s.weight : s.links[(i * 3) % 10];
      s.setGrab(body, { x: 0, y: 0, z: 0 }, { x: 5 * Math.sin(i * 2.1), y: 4 + 4 * Math.sin(i * 1.3), z: 2 * Math.cos(i * 1.7) });
      run(0.5);
    }
    s.setGrab(null); run(2);
  },
};
let bad = 0;
for (const [name, play] of Object.entries(scenarios)) {
  if (only !== 'all' && only !== name) continue;
  const s = new ChainSim(JSON.parse(json));
  let worst = 0, where = 0, when = 0, steps = 0, ok = true;
  const t0 = performance.now();
  play(s, seconds => {
    for (let i = 0; i < seconds * s.o.hz; i++) {
      s.step(); steps++;
      s.stretch().forEach((v, j) => { if (!(v <= worst)) { worst = v; where = j; when = s.time; } });
    }
  });
  const ms = performance.now() - t0;
  const tail = Math.max(...s.stretch()), y = s.weight.translation().y;
  ok = worst < LOOSE && Number.isFinite(y);
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${json}: worst stretch ${worst.toFixed(4)} at joint ${where}, t=${when.toFixed(2)}s; end ${tail.toFixed(4)}; weight y=${y.toFixed(2)}; ${(ms / steps * s.o.hz / 1000).toFixed(2)}x realtime cost`);
}
process.exit(bad ? 1 : 0);
