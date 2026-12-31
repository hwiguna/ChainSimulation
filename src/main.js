import * as THREE from 'three/webgpu';
import { pass, mrt, normalView, screenUV, builtinAOContext, renderOutput } from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { sharpen } from 'three/addons/tsl/display/SharpenNode.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu';
import { ChainSim, initPhysics, COUNT } from './physics.js';
import { Sound } from './sound.js';
import { buildScene } from './scene.js';

const STILL_SAMPLES = 40; // where a still stops refining
const GOOD_SAMPLES = 15;  // where it already looks finished at a glance
const SOFTEN = 0.3;       // live sharpening: 0 is strongest, 2 is barely there
const $ = id => document.getElementById(id);
const say = text => { $('status').textContent = text; };

async function start() {
  if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) throw new Error('This page needs WebGPU. Try a current version of Chrome or Edge with hardware acceleration on.');
  await initPhysics();

  const renderer = new THREE.WebGPURenderer({ antialias: true });
  const sharp = Math.min(devicePixelRatio, 2);
  renderer.setPixelRatio(sharp);
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  await renderer.init();
  $('stage').append(renderer.domElement);

  const { scene, movers, ball, shiny } = buildScene(COUNT);
  const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 0.1, 600);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 5.5, 0);
  controls.enableDamping = true;
  controls.minDistance = 2.5; controls.maxDistance = 34;
  controls.maxPolarAngle = Math.PI * 0.54;
  controls.minAzimuthAngle = -1.2; controls.maxAzimuthAngle = 1.2;
  camera.position.set(-0.6, -0.1, 1).normalize().multiplyScalar(22.5 * Math.max(1, 1.0 / camera.aspect)).add(controls.target);
  controls.update();

  // Live reflections: photograph the wall, floor and sky from where the chain hangs. With the sky alone,
  // polished steel has nothing dark to reflect and looks frosted. The path tracer works this out for itself.
  const around = new THREE.CubeRenderTarget(512, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const probe = new THREE.CubeCamera(0.1, 600, around);
  probe.position.set(0, 4.5, 0.8); scene.add(probe);
  movers.forEach(m => { m.visible = false; });
  probe.update(renderer, scene);
  movers.forEach(m => { m.visible = true; });
  around.texture.needsPMREMUpdate = true;
  for (const m of shiny) { m.envMap = around.texture; m.needsUpdate = true; }

  // Live view: contact shading, a trace of bloom, tone mapping, then sharpening.
  const pre = pass(scene, camera, { samples: 0 }); pre.transparent = false;
  pre.setMRT(mrt({ output: normalView }));
  const depth = pre.getTextureNode('depth'), normal = pre.getTextureNode();
  const occlusion = ao(depth, normal, camera);
  occlusion.radius.value = 0.6;
  occlusion.resolutionScale = 0.5;
  const clean = denoise(occlusion.getTextureNode(), { depth, normal, camera });
  const beauty = pass(scene, camera);
  beauty.contextNode = builtinAOContext(clean.getTextureNode().sample(screenUV).r);
  const post = new THREE.RenderPipeline(renderer);
  post.outputColorTransform = false; // done below, because sharpening needs finished colors
  const finish = node => renderOutput(node, renderer.toneMapping, renderer.outputColorSpace);
  // The light version drops contact shading, bloom and sharpening, for GPUs that can't keep up.
  const looks = { full: sharpen(finish(beauty.add(bloom(beauty, 0.05, 0.4, 2))), SOFTEN), light: finish(pass(scene, camera)) };
  const setLook = name => { if (post.outputNode !== looks[name]) { post.outputNode = looks[name]; post.needsUpdate = true; } };
  setLook('full');

  // Start with the weight already held up, so the first press drops it.
  const sim = new ChainSim();
  const skip = seconds => { for (let i = 0; i < seconds * sim.o.hz; i++) sim.step(); };
  function prepare() { sim.reset(); skip(0.1); sim.lift(1.2); skip(2); sim.snapshot(); sim.prev = sim.curr; sim.hits = []; ball.removeFromParent(); }
  prepare();

  const p = new THREE.Vector3(), q = new THREE.Quaternion();
  function pose() {
    sim.curr.forEach((c, i) => {
      const was = sim.prev[i] ?? c, m = movers[i];
      m.position.copy(was.p).lerp(p.copy(c.p), sim.alpha ?? 1);
      m.quaternion.copy(was.q).slerp(q.copy(c.q), sim.alpha ?? 1);
    });
  }

  // Path-traced still: freezes the moment and refines it.
  let still = false, tracer = null, busy = false, slow = false;
  async function setStill(on) {
    if (busy || on === still) return;
    release();
    if (!on) { still = false; tracer.pause = true; setSharpness(live); frames = spent = 0; say(''); return refresh(); }
    busy = true; sound.rub(); refresh(); say('Preparing still…');
    await new Promise(r => setTimeout(r, 30));
    try {
      if (!tracer) {
        tracer = new WebGPUPathTracer(renderer);
        tracer.maxSamples = STILL_SAMPLES; tracer.maxBounces = 8; tracer.filterGlossyFactor = 0.3; tracer.clampIndirect = 12; tracer.targetFrameTime = 40;
        tracer.addEventListener('progress', e => {
          if (!still) return;
          if (e.stage === 'rendering' && e.samples) {
            const { avg, samplesPerSecond: rate } = e.samples, left = Math.ceil((STILL_SAMPLES - avg) / rate);
            const eta = avg < 3 || !Number.isFinite(left) ? '' : left > 90 ? `, about ${Math.round(left / 60)} min left` : `, about ${left} s left`;
            say(avg < GOOD_SAMPLES ? `Refining still${eta}` : `Good enough to save. Still removing fine grain${eta}`);
          }
          else if (e.stage !== 'rendering') say(e.stage === 'compiling' ? 'Compiling path tracer. The first time can take a while…' : 'Building scene…');
        });
        tracer.addEventListener('complete', () => { if (still) say('Still finished'); });
      }
      pose(); scene.updateMatrixWorld(true); camera.updateMatrixWorld();
      setSharpness(sharp);
      still = true; tracer.pause = false;
      await tracer.setScene(scene, camera);
    } catch (e) { still = false; console.error(e); say(`Path tracing failed: ${e.message}`); }
    busy = false; refresh();
  }
  controls.addEventListener('change', () => { if (still && !busy) tracer.updateCamera(); });

  function save() {
    draw();
    renderer.domElement.toBlob(blob => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `chain-${still ? 'still' : 'live'}.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
  }

  // Controls
  function refresh() {
    const held = sim.phase === 'held';
    $('drop').textContent = held ? 'Drop weight' : 'Lift weight';
    $('drop').disabled = still || busy || sim.phase === 'lifting';
    $('ball').disabled = $('slow').disabled = still || busy;
    $('mute').textContent = sound.muted ? 'Sound off' : 'Sound on';
    $('slow').setAttribute('aria-pressed', slow);
    $('still').textContent = still ? 'Back to live' : 'Path-traced still';
    $('still').disabled = busy;
    const touch = matchMedia('(pointer: coarse)').matches;
    $('hint').textContent = still ? `Drag to change the angle. ${touch ? 'Pinch' : 'Scroll'} to zoom.`
      : `Grab the chain or weight and pull it. Drag the wall to look around. ${touch ? 'Pinch' : 'Scroll'} to zoom.`;
  }
  const sound = new Sound();
  for (const type of ['pointerdown', 'pointerup', 'keydown']) addEventListener(type, () => sound.wake(), true);
  const act = {
    mute() { sound.mute(!sound.muted); refresh(); },
    drop() { if (!sim.drop()) sim.lift(); refresh(); },
    ball() { sim.throwBall(); scene.add(ball); },
    slow() { slow = !slow; refresh(); },
    still() { setStill(!still); },
    save,
    reset() { if (busy) return; setStill(false); prepare(); refresh(); },
  };
  for (const id in act) $(id).onclick = e => { act[id](); e.currentTarget.blur(); };
  addEventListener('keydown', e => {
    const id = { ' ': 'drop', b: 'ball', s: 'slow', p: 'still', r: 'reset', m: 'mute' }[e.key.toLowerCase()];
    if (!id || e.repeat || e.ctrlKey || e.metaKey || e.altKey || (e.key === ' ' && e.target.tagName === 'BUTTON')) return;
    e.preventDefault(); if (!$(id).disabled) act[id]();
  });

  // Drag any link, the weight or the ball.
  const ray = new THREE.Raycaster(), plane = new THREE.Plane(), hit = new THREE.Vector3(), mouse = new THREE.Vector2();
  const aim = e => { mouse.set(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2); ray.setFromCamera(mouse, camera); };
  const under = () => {
    const h = ray.intersectObjects(movers.filter(m => m.parent), true)[0]; if (!h) return null;
    let i; for (let o = h.object; o; o = o.parent) if ((i = movers.indexOf(o)) >= 0) break;
    return { point: h.point, index: i };
  };
  // Links are thin, so a near miss counts too. Fingers get more leeway than a mouse.
  const pick = e => {
    aim(e); let h = under();
    for (const r of e.pointerType === 'touch' ? [10, 22] : [6, 12]) for (let k = 0; k < 8 && !h; k++) {
      aim({ clientX: e.clientX + r * Math.cos(k * Math.PI / 4), clientY: e.clientY + r * Math.sin(k * Math.PI / 4) }); h = under();
    }
    aim(e); return h;
  };
  let dragging = false;
  function release() { dragging = false; sim.setGrab(null); controls.enabled = true; renderer.domElement.style.cursor = ''; }
  renderer.domElement.addEventListener('pointerdown', e => {
    if (still || e.button) return;
    const h = pick(e); if (!h) return;
    if (sim.bodies[h.index] === sim.weight && sim.drop()) refresh(); // pulling the held weight lets it go
    controls.enabled = false; dragging = true; renderer.domElement.setPointerCapture(e.pointerId);
    plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), h.point);
    const local = movers[h.index].worldToLocal(h.point.clone());
    sim.setGrab(sim.bodies[h.index], local, h.point.clone()); renderer.domElement.style.cursor = 'grabbing';
  }, true);
  renderer.domElement.addEventListener('pointermove', e => {
    if (still) return;
    if (dragging) { aim(e); if (sim.grab && ray.ray.intersectPlane(plane, hit)) sim.grab.target = hit.clone(); }
    else if (!e.buttons) renderer.domElement.style.cursor = pick(e) ? 'grab' : '';
  });
  for (const type of ['pointerup', 'pointercancel']) renderer.domElement.addEventListener(type, () => { if (dragging) release(); });

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight);
    if (still && !busy) tracer.updateCamera();
  });

  // Trade resolution for smoothness on slower GPUs. Stills always render at full resolution.
  // Looks matter more here than frame rate, so nothing drops until the page falls below about 20 fps.
  let live = sharp, frames = 0, spent = 0;
  const setSharpness = ratio => { if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio); };
  const queue = renderer.backend.device.queue; let gpu = 0, probing = false;
  function adapt(ms) {
    // Browsers slow down pages that are covered up. GPU time tells that apart from a GPU that can't keep up.
    if (!probing) { probing = true; const t = performance.now(); queue.onSubmittedWorkDone().then(() => { gpu = performance.now() - t; probing = false; }); }
    if (document.hidden) { frames = spent = 0; return; }
    if (++frames <= 3) return; // let a change take effect before timing it
    spent += Math.min(ms, gpu || ms);
    if (frames < 8 || (frames < 24 && spent < 600)) return;
    const average = spent / (frames - 3); frames = spent = 0;
    if (average <= 52) return;
    if (post.outputNode !== looks.light) return setLook('light'); // costly effects go first, then sharpness
    live = Math.max(sharp * 0.4, live * Math.max(0.5, Math.sqrt(45 / average)));
    setSharpness(live);
  }

  // Which chip is drawing, and how fast.
  const info = renderer.backend.device.adapterInfo ?? {}, chip = ({ intel: 'Intel graphics', nvidia: 'NVIDIA graphics', amd: 'AMD graphics' })[info.vendor] ?? info.vendor ?? 'Unknown graphics';
  let shown = 0; const began = { t: performance.now() };
  function meter(now) {
    shown++; if (now - began.t < 1000) return;
    $('meter').textContent = `${chip}, ${Math.round(shown * 1000 / (now - began.t))} fps`; shown = 0; began.t = now;
  }

  let last = performance.now(), phase = '';
  function draw() { if (still) tracer.renderSample(); else post.render(); }
  renderer.setAnimationLoop(now => {
    const ms = now - last, dt = Math.min(ms / 1000, 1 / 30); last = now;
    if (!still && !busy) adapt(ms);
    meter(now);
    controls.update();
    if (!still && !busy) { const speed = slow ? 0.15 : 1; sim.advance(dt * speed); pose(); if (sim.hits.length) { sound.play(sim.hits, sim.time, speed); sim.hits = []; } sound.rub(sim.rubbing(), speed); }
    if (sim.phase !== phase) { phase = sim.phase; refresh(); }
    if (!busy || !still) draw();
  });
  refresh(); say(''); document.body.classList.add('ready');
  if (import.meta.env.DEV) window.app = { sound, sim, scene, camera, controls, renderer, act, THREE, setLook, get gpuMs() { return gpu; }, get tracer() { return tracer; } };
}

start().catch(e => { console.error(e); say(e.message); document.body.classList.add('failed'); });
