// Chain sounds: clinks when steel hits steel, and a scrape while links slide on each other. They come from
// recordings of real chains, or are generated in code if the recordings can't load.
//
// A few clear tones sound like a bell or gong. Small hard links instead rattle in dozens of unrelated high
// tones that die within hundredths of a second, and they chatter: one knock is several contacts in a row.
const TAU = Math.PI * 2;

// modes: how many tones, spread between `low` and `high` Hz. fade: seconds, for the lowest tone.
// click: loudness of the noisy moment of contact, and its smoothing (0 is hissy, near 1 is dull).
// chatter: how many contacts, spread over how many seconds.
const VOICES = {
  link: { seconds: 0.16, modes: 44, low: 2300, high: 15000, fade: 0.026, click: [0.9, 0, 0.0025], chatter: [4, 0.03] },
  // The weight is heard through the chain it jerks tight, so nothing low: a boom would sound like landing on a floor.
  weight: { seconds: 0.2, modes: 46, low: 1100, high: 11000, fade: 0.03, click: [0.8, 0, 0.004], chatter: [3, 0.022] },
  ball: { seconds: 0.2, modes: 46, low: 1500, high: 13000, fade: 0.032, click: [1, 0.1, 0.004], chatter: [3, 0.035] },
  concrete: { seconds: 0.25, modes: 16, low: 70, high: 600, fade: 0.03, click: [2.5, 0.86, 0.02], chatter: [1, 0] },
};
// Impact speed, in m/s, that already sounds fairly loud, and how loud each kind can get.
const LEVEL = { link: [0.7, 0.5], weight: [0.15, 0.9], ball: [1.6, 0.7], concrete: [3, 0.9] };
const VARIANTS = 14;

// Where each clip sits in chain.mp3, in seconds. The two loops have spare audio on both sides, so the few
// milliseconds that MP3 decoding can shift things by don't cause a click.
const CLIPS = {
  link: { seconds: 0.2, at: [0.08, 0.36, 0.64, 0.92, 1.2, 1.48, 1.76, 2.04, 2.32, 2.6, 2.88, 3.16, 3.44, 3.72] },
  weight: { seconds: 0.7, at: [4.0, 4.78, 5.56, 6.34, 7.12, 7.9] },
  scrape: { seconds: 2.29, at: [8.76] },
  grind: { seconds: 3.0, at: [11.29] },
};

export const loudness = (voice, force) => LEVEL[voice][1] * (1 - Math.exp(-force / LEVEL[voice][0]));

// How loud the scrape is, and how much of it is fast grinding rather than slow, separate scratches.
export function scrape(joints) {
  let rub = 0, slide = 0, side = 0;
  for (const j of joints) { const r = j.slide * Math.min(4, j.press); rub += r; slide += j.slide; side += r * j.x; }
  const effort = Math.max(0, rub - 0.12);
  return { gain: 1.1 * effort / (effort + 2.5), fast: Math.min(1, slide / 2.5), x: rub ? side / rub : 0 };
}

const level = out => { let peak = 0; for (const v of out) peak = Math.max(peak, Math.abs(v)); return out.map(v => v / (peak || 1)); };

// One contact: a tick of noise that sets dozens of unrelated tones ringing very briefly.
function contact({ seconds, modes, low, high, fade, click }, rate, random) {
  const out = new Float32Array(Math.ceil(seconds * rate));
  for (let m = 0; m < modes; m++) {
    const hz = low * (high / low) ** random(); if (hz > rate * 0.45) continue;
    const gain = (0.3 + random()) / Math.sqrt(modes), life = fade * Math.sqrt(low / hz) * (0.5 + random()), phase = TAU * random();
    for (let i = 0, n = Math.min(out.length, life * 8 * rate); i < n; i++) out[i] += gain * Math.sin(TAU * hz * i / rate + phase) * Math.exp(-i / rate / life);
  }
  let smooth = 0;
  for (let i = 0, n = Math.min(out.length, click[2] * 8 * rate); i < n; i++) {
    smooth += (random() * 2 - 1 - smooth) * (1 - click[1]);
    out[i] += smooth * click[0] * Math.exp(-i / rate / click[2]);
  }
  return out;
}

export function strike(name, rate, random = Math.random) {
  const v = VOICES[name], out = new Float32Array(Math.ceil((v.seconds + v.chatter[1]) * rate));
  for (let k = 0; k < v.chatter[0]; k++) {
    const hit = contact(v, rate, random), from = k ? Math.floor(random() * v.chatter[1] * rate) : 0, gain = k ? 0.25 + 0.5 * random() : 1;
    for (let i = 0; i < hit.length && from + i < out.length; i++) out[from + i] += hit[i] * gain;
  }
  const end = 0.01 * rate;
  return level(out.map((x, i) => x * Math.min(1, (out.length - 1 - i) / end)));
}

// A seamless loop of rubbing: rough steel catching and letting go, `density` times a second.
export function rubLoop(density, rate, seconds = 3, random = Math.random) {
  const out = new Float32Array(Math.floor(seconds * rate));
  const grains = Array.from({ length: 12 }, () => contact({ seconds: 0.03, modes: 26, low: 1900, high: 13000, fade: 0.007, click: [1.4, 0.15, 0.002] }, rate, random));
  let at = 0;
  while (at < out.length) {
    const g = grains[Math.floor(random() * grains.length)], gain = (0.15 + random() ** 4) * (random() < 0.5 ? -1 : 1);
    for (let i = 0; i < g.length; i++) out[(at + i) % out.length] += g[i] * gain;
    at += Math.max(1, Math.floor(-Math.log(1 - random()) / density * rate));
  }
  return level(out);
}

export class Sound {
  constructor() { this.muted = false; this.context = null; this.played = 0; this.banks = {}; this.busy = 0; }

  // Browsers only allow sound after a click, tap or key press, so call this from one.
  wake() {
    if (this.context) { if (this.context.state === 'suspended') this.context.resume(); return; }
    const c = this.context = new AudioContext({ latencyHint: 'interactive' });
    this.out = c.createGain(); this.out.gain.value = this.muted ? 0 : 1;
    const limit = c.createDynamicsCompressor(); limit.threshold.value = -6; limit.ratio.value = 6; limit.attack.value = 0.001; limit.release.value = 0.06;
    this.out.connect(limit).connect(c.destination);
    this.pan = c.createStereoPanner(); this.pan.connect(this.out);
    const buffer = data => { const b = c.createBuffer(1, data.length, c.sampleRate); b.copyToChannel(data, 0); return b; };
    const loop = (b, start = 0, end = b.duration) => {
      const source = c.createBufferSource(), gain = c.createGain(); gain.gain.value = 0;
      Object.assign(source, { buffer: b, loop: true, loopStart: start, loopEnd: end });
      source.connect(gain).connect(this.pan); source.start(0, start);
      return { source, gain: gain.gain };
    };
    const hits = {};
    for (const name in VOICES) hits[name] = Array.from({ length: VARIANTS }, () => buffer(strike(name, c.sampleRate)));
    this.banks.generated = { hits, rubs: [70, 1100].map(density => loop(buffer(rubLoop(density, c.sampleRate)))) };

    fetch(new URL('./chain.mp3', import.meta.url)).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
      .then(data => c.decodeAudioData(data)).then(all => {
        const samples = all.getChannelData(0), cut = kind => CLIPS[kind].at.map(at => {
          // Start exactly on the hit, wherever decoding put it.
          let from = Math.max(0, Math.floor((at - 0.03) * all.sampleRate)); while (Math.abs(samples[from]) < 0.02) from++;
          return buffer(samples.slice(from, from + Math.floor(CLIPS[kind].seconds * all.sampleRate)));
        });
        const rub = kind => loop(all, CLIPS[kind].at[0], CLIPS[kind].at[0] + CLIPS[kind].seconds);
        this.banks.recorded = { hits: { ...hits, link: cut('link'), weight: cut('weight') }, rubs: [rub('scrape'), rub('grind')] };
      }).catch(e => console.warn('Using generated sound, because the recordings did not load:', e));
  }

  // Generated sounds until the recordings are ready.
  get bank() { return this.banks.recorded ?? this.banks.generated; }

  mute(on) { this.muted = on; this.out?.gain.setTargetAtTime(on ? 0 : 1, this.context.currentTime, 0.01); }

  // Call every frame with the state of the joints, or with nothing to fall silent.
  rub(joints = [], speed = 1) {
    if (this.context?.state !== 'running') return;
    const { gain, fast, x } = scrape(joints), now = this.context.currentTime;
    for (const bank of Object.values(this.banks)) bank.rubs.forEach((r, i) => {
      r.gain.setTargetAtTime(bank !== this.bank ? 0 : gain * (i ? fast : 1 - 0.6 * fast), now, 0.02);
      r.source.playbackRate.setTargetAtTime((0.75 + 0.4 * fast) * (speed < 1 ? 0.55 : 1), now, 0.04);
    });
    this.pan.pan.setTargetAtTime(Math.max(-0.7, Math.min(0.7, x / 8)), now, 0.05);
  }

  // Play this frame's impacts. `now` is simulated time, which keeps their spacing within the frame.
  play(hits, now, speed = 1) {
    if (this.context?.state !== 'running' || this.muted) return;
    for (const h of [...hits].sort((a, b) => b.force - a.force).slice(0, 12)) {
      const at = this.context.currentTime + Math.max(0, 0.034 - (now - h.time) / speed);
      // The chain going tight in your hand is a clink, not the crash of a falling weight.
      if (h.tug) this.voice('link', { ...h, force: h.force * 3 }, at, speed);
      else this.voice(h.kind, h, at, speed);
      if (h.concrete) this.voice('concrete', h, at, speed);
    }
  }

  voice(name, { force, x }, at, speed) {
    const c = this.context, bank = this.bank, clips = bank.hits[name];
    // A recorded crash is a whole chain landing, so let one play out a little before the next.
    if (name === 'weight' && bank !== this.banks.generated) { if (at < this.busy) return; this.busy = at + 0.18; }
    const source = c.createBufferSource(), gain = c.createGain(), pan = c.createStereoPanner();
    source.buffer = clips[Math.floor(Math.random() * clips.length)];
    source.playbackRate.value = (0.85 + 0.3 * Math.random()) * (speed < 1 ? 0.6 : 1); // deeper in slow motion
    gain.gain.value = loudness(name, force);
    pan.pan.value = Math.max(-0.7, Math.min(0.7, x / 8));
    source.connect(gain).connect(pan).connect(this.out); source.start(at); this.played++;
  }
}
