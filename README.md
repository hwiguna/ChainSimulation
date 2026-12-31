# ChainSimulation

A 15 kg weight drops on a ten-link steel chain, in the browser. Every link is a separate rigid body held only by contact with its neighbours: there are no hidden joints.

**[▶ See it live](https://hwiguna.github.io/ChainSimulation/)** (needs a browser with WebGPU, such as a current Chrome or Edge)

[![Path-traced still of the weight falling](docs/still.jpg)](https://hwiguna.github.io/ChainSimulation/)

*A path-traced still, saved straight from the page.*

Built with [three.js](https://threejs.org) (WebGPU), [Rapier](https://rapier.rs) physics and [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer).

## Run it yourself

You need [Node.js](https://nodejs.org) (built with version 22) and a browser with WebGPU, such as a current Chrome or Edge.

```
npm install
npm run dev
```

Then open http://localhost:5183.

## Controls

| Action | Button | Key |
|---|---|---|
| Lift or drop the weight | Lift / Drop weight | Space |
| Throw a steel ball at the chain | Throw ball | B |
| Slow motion | Slow motion | S |
| Freeze the moment and path trace it | Path-traced still | P |
| Save the picture as a PNG | Save image | |
| Start over | Reset | R |
| Turn sound on or off | Sound on / off | M |

Drag a link, the weight or the ball to pull it. Drag the background to orbit, and scroll to zoom.

## How it works

- **Links with real holes.** Each link's collision shape is a ring of capsules, so links interlock the way steel ones do. The simulation runs 480 steps per second.
- **Scale matters.** Rapier assumes objects about 1 unit across. These links are far smaller, and without setting `lengthUnit` to match, a hanging chain gains energy and starts to dance by itself.
- **Coming to rest.** `drag` in `src/physics.js` stands in for friction between links. Lower it for a longer swing.
- **Sound comes from the physics.** Sudden jumps in speed trigger clinks, louder for harder hits. The scrape follows how fast links slide on each other and how hard they press.
- **Everything is generated.** The sky, concrete and rust are computed in the browser, so there are no image files to download. There is a generated version of the sound too, used if the recordings can't load.
- **Adapts to the GPU.** On slow graphics the live view drops its costly effects first, then sharpness. Stills always render at full resolution.

| File | Contents |
|---|---|
| `src/physics.js` | The chain, weight, ball and collisions, with no rendering |
| `src/scene.js` | Geometry, materials, sky and sunlight |
| `src/sound.js` | Clinks and scraping |
| `src/chain.mp3` | Clips cut from the recordings credited below |
| `src/main.js` | Rendering, controls and still mode |

## Tests

```
npm test
```

These run the same physics as the page. They check that no link comes loose when dropped, hit or yanked, that the chain hangs straight without gaining energy, that the swing stops, and that impacts make sound only when something hits.

## Running slowly?

The top-left corner shows which graphics chip is in use. On a Windows laptop with two chips, go to Settings > System > Display > Graphics, set your browser to High performance, then restart the browser fully (`chrome://restart` in Chrome).

This is a visual simulation, not an engineering tool: don't use it to judge whether a real chain or bracket would hold.

## Credits

Chain recordings from Freesound, both public domain (CC0):

- [chain-rattle-large](https://freesound.org/s/124397/)
- [heavy_chain](https://freesound.org/s/611673/)

## License

[MIT](LICENSE)
