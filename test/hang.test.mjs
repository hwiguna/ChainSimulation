// A loaded chain must hang straight and still, both undisturbed and after a drop. Catches a solver that adds energy.
// Usage: node test/hang.test.mjs [rest|drop]
import { initPhysics, ChainSim, REST } from '../src/physics.js';
await initPhysics();
let bad = 0;
for (const mode of process.argv[2] ? [process.argv[2]] : ['rest', 'drop']) {
  const s = new ChainSim(), run = t => { for (let i = 0; i < t * s.o.hz; i++) s.step(); };
  // Kinetic (moving and spinning) plus potential, about each body's centre of mass.
  const energy = () => s.bodies.reduce((e, b) => {
    const v = b.linvel(), w = b.angvel(), I = b.principalInertia(), f = b.principalInertiaLocalFrame(), r = b.rotation();
    const back = (u, q) => { const c = { x: -q.x, y: -q.y, z: -q.z }, t = { x: 2 * (c.y * u.z - c.z * u.y), y: 2 * (c.z * u.x - c.x * u.z), z: 2 * (c.x * u.y - c.y * u.x) };
      return { x: u.x + q.w * t.x + c.y * t.z - c.z * t.y, y: u.y + q.w * t.y + c.z * t.x - c.x * t.z, z: u.z + q.w * t.z + c.x * t.y - c.y * t.x }; };
    const l = back(back(w, r), f);
    return e + b.mass() * ((v.x ** 2 + v.y ** 2 + v.z ** 2) / 2 + 9.81 * b.worldCom().y) + (I.x * l.x ** 2 + I.y * l.y ** 2 + I.z * l.z ** 2) / 2;
  }, 0);
  let gain = 0;
  if (mode === 'drop') {
    s.lift(); run(2); s.drop();
    let low = energy(); for (let i = 0; i < 12; i++) { run(0.5); const e = energy(); gain = Math.max(gain, e - low); low = Math.min(low, e); }
    s.bodies.forEach(b => b.setLinearDamping(3)); run(5);
  } else run(6);
  const tilt = Math.max(...s.links.map(b => { const q = b.rotation(); return Math.acos(Math.min(1, Math.abs(1 - 2 * (q.x ** 2 + q.z ** 2)))) * 180 / Math.PI; }));
  const spin = Math.max(...s.links.map(b => { const v = b.angvel(); return Math.hypot(v.x, v.y, v.z); }));
  const high = s.weight.translation().y - REST.y, ok = high < 0.1 && tilt < 9 && spin < 1.5 && gain < 15;
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'} hang ${mode}: ${high.toFixed(3)} above ideal, tilt ${tilt.toFixed(1)} deg, spin ${spin.toFixed(2)} rad/s, energy gained ${gain.toFixed(1)} J of ~${(15 * 9.81 * 5).toFixed(0)}`);
}
process.exit(bad ? 1 : 0);
