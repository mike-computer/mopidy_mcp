## 1. Stop description and unit tests

- [x] 1.1 In `src/tools/playback.test.ts`, keep "Stop in consume mode removes the stopped track", add "Stop in consume mode when Mopidy keeps the stopped track" (mocked mopidy.js client), and extend "Play, stop and next descriptions warn about consume mode" to require that the `playback_stop` description says Mopidy may remove the stopped track; run it and see the description assertion fail.
- [x] 1.2 Reword the `playback_stop` description in `src/tools/playback.ts` (may remove; check `track` in the result), regenerate the tools snapshot, and make the tests from 1.1 pass. Scenarios: Play, stop and next descriptions warn about consume mode; Stop in consume mode removes the stopped track; Stop in consume mode when Mopidy keeps the stopped track.

## 2. Integration and bookkeeping

- [x] 2.1 In `test/integration/playback.test.ts`, replace the skipped test with "Stop in consume mode when Mopidy removes the stopped track or keeps it": the stop succeeds with `state: "stopped"`, and the result has `track` exactly when `tracklist_list` still holds the entry. Optional suite, not part of `pnpm check`; run it against the dev Mopidy as extra evidence.
- [x] 2.2 Mark Wave 3 merged (#21) in `openspec/ROADMAP.md`; `pnpm check` and `openspec validate fix-stop-consume --strict` pass.
