// After a drop the weight must swing for a while, then actually stop.
import { initPhysics, ChainSim } from '../src/physics.js';
await initPhysics();
const s = new ChainSim(JSON.parse(process.argv[2] ?? '{}')), run = t => { for (let i = 0; i < t * s.o.hz; i++) s.step(); };
s.lift(); run(2); s.drop();
const reach = []; // widest swing in each 3 s
for (let k = 0; k < 14; k++) { let w = 0; for (let i = 0; i < 30; i++) { run(0.1); const p = s.weight.translation(); w = Math.max(w, Math.hypot(p.x, p.z)); } reach.push(w); }
const still = reach.findIndex(w => w < 0.1), ok = still > 1 && still <= 11 && reach[1] > 0.5;
console.log(`${ok ? 'PASS' : 'FAIL'} settle ${process.argv[2] ?? ''}: ${still < 0 ? 'still swinging after 42 s' : `still after ${still * 3} s`}; swing per 3 s: ${reach.map(w => w.toFixed(2)).join(' ')}`);
process.exit(ok ? 0 : 1);
