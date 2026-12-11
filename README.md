# Monument to Ctrl+Z

A monument to the one who never asked "Are you sure?". Made for
[Advent of AI Slop, day 11: Building monuments](https://advent-of-slop.quesma.com/day/11/).

**Play it:** https://luxipux.github.io/advent-of-slop-11-building-monuments/

## How to play

- **Click or hold** on the marble to carve. The stone breaks off exactly where you hit it
  and cracks around the blow; hit the cracks to take off more. Drag next to the stone
  to look around.
- Your chisel will slip. Press **Ctrl+Z** (**⌘Z** on a Mac) or the **Undo** button and the broken piece flies back.
- **Hold** Ctrl+Z to rewind everything, back to the untouched block.
- Clear all the rough stone to unveil the monument. Then try **Demolish monument**.

## Sources

- [Three.js](https://threejs.org/) for the 3D scene.
- No external pictures or sounds: the marble veins are procedural (a shader) and all sounds are synthesised with
  Web Audio.

## How it was made

- Model: Claude Sonnet 5.5.
- Agent: Claude Code (Claude Agent SDK) running in OpenBot, from a written spec.
- Tokens used: not reported by the harness.

## Running it

```sh
pnpm install
pnpm dev      # http://localhost:5173/
pnpm build
```
