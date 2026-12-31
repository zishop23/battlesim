# BATTLESIM: instructions for coding agents

The project notes are in `CLAUDE.md`. Read it first and follow it: it holds the design rules, the decisions, how the code fits together, the testing rule, and where the build stands (see "Done", and the "Step 4a: IN PROGRESS" section for the current state). Then read `docs/BUILD_GUIDE.md` for the step you are working on. `docs/PLAN.md` is the full goal.

Short version of the rules:

- Work on one build step per session. Test it with headless seeded tests (`npm test`), record the numbers in `CLAUDE.md`, and push finished work to `main`.
- Simulation code in `src/sim` never uses `Math.random`, the real clock or the browser; drawing lives in `src/ui`.
- `World.issue(command)` is the only way to change what a unit does.
- Update `CLAUDE.md` when a step or a piece of one is done, so the next session knows where things stand.
