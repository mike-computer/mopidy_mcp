# mixer Specification

## Purpose

Lets agents read and change the volume and mute state of the Mopidy server, absolutely or relatively, and tells them clearly when Mopidy has no working mixer.

## Requirements

### Requirement: Mixer tool annotations
The `mixer` toolset SHALL contain `mixer_get_state`, declared `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, and `mixer_set_state`, declared `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, because a relative volume change repeated has a further effect.

#### Scenario: Mixer tools in read-only mode
- **GIVEN** read-only mode
- **WHEN** a client lists tools
- **THEN** `mixer_get_state` is listed with `readOnlyHint: true`, `destructiveHint: false` and `idempotentHint: true`, and `mixer_set_state` is not listed

#### Scenario: Mixer set annotations
- **WHEN** a client lists tools with the default configuration
- **THEN** `mixer_set_state` is listed with `readOnlyHint: false`, `destructiveHint: false` and `idempotentHint: false`

### Requirement: Read the mixer state
`mixer_get_state` SHALL take no input and SHALL return `volume` (an integer from 0 to 100) and `mute` (a boolean) as Mopidy reports them. A value Mopidy reports as unknown SHALL be returned as `null` without `isError`.

#### Scenario: Read volume and mute
- **GIVEN** Mopidy reports volume 37 and mute false
- **WHEN** `mixer_get_state` is called
- **THEN** the result is exactly `{ volume: 37, mute: false }`

#### Scenario: Mixer state unknown
- **GIVEN** Mopidy reports null for both volume and mute
- **WHEN** `mixer_get_state` is called
- **THEN** the result is exactly `{ volume: null, mute: null }` and has no `isError`

#### Scenario: Mixer state while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** `mixer_get_state` is called
- **THEN** the result has `isError: true` with the offline message

### Requirement: Set the mixer state
`mixer_set_state` SHALL take optional `volume` (integer 0-100), `volumeChange` (integer -100 to 100) and `mute` (boolean). At least one SHALL be given, and `volume` and `volumeChange` SHALL NOT be given together. It SHALL apply the changes, then return the volume and mute state read back from Mopidy.

#### Scenario: Set an absolute volume
- **GIVEN** Mopidy accepts volume changes and reports mute false
- **WHEN** `mixer_set_state` is called with `volume: 40`
- **THEN** Mopidy is asked to set the volume to 40, the mute state is not set, and the result is `{ volume: 40, mute: false }` as read back afterwards

#### Scenario: Mute only
- **WHEN** `mixer_set_state` is called with only `mute: true`
- **THEN** Mopidy is asked to set mute to true, no volume is set, and the result carries `mute: true` and the current volume

#### Scenario: Mopidy rejects a volume change
- **GIVEN** Mopidy answers the volume change with a JSON-RPC error of type `ValidationError`
- **WHEN** `mixer_set_state` is called with `volume: 40` and `mute: false`
- **THEN** the result has `isError: true`, includes `ValidationError` and Mopidy's message, and Mopidy is not asked to set mute

#### Scenario: Volume input out of range or contradictory
- **WHEN** `mixer_set_state` is called with `volume: 101`, with `volume: 50` and `volumeChange: 10`, or with no field at all
- **THEN** each result has `isError: true` and nothing is sent to Mopidy

### Requirement: Mute and volume order
When `mixer_set_state` is given both a volume change and `mute`, it SHALL set mute before the volume when `mute` is true, and the volume before mute when `mute` is false, so the new volume is never heard while the caller wants silence, and unmuting happens at the new volume.

#### Scenario: Set volume and unmute together
- **GIVEN** Mopidy accepts volume and mute changes
- **WHEN** `mixer_set_state` is called with `volume: 30` and `mute: false`
- **THEN** Mopidy is asked to set the volume to 30 and then to set mute to false, in that order, and the result is `{ volume: 30, mute: false }`

#### Scenario: Mute and set volume together
- **GIVEN** Mopidy accepts volume and mute changes
- **WHEN** `mixer_set_state` is called with `volume: 80` and `mute: true`
- **THEN** Mopidy is asked to set mute to true and then to set the volume to 80, in that order, and the result is `{ volume: 80, mute: true }`

### Requirement: Relative volume changes
When `volumeChange` is given, `mixer_set_state` SHALL read the current volume, add `volumeChange`, clamp the sum to 0-100, and set that volume. The read and the write are separate Mopidy requests.

#### Scenario: Change the volume relatively
- **GIVEN** Mopidy reports volume 45
- **WHEN** `mixer_set_state` is called with `volumeChange: -10`
- **THEN** Mopidy is asked to set the volume to 35

#### Scenario: Relative change is clamped
- **GIVEN** Mopidy reports volume 95
- **WHEN** `mixer_set_state` is called with `volumeChange: 10`
- **THEN** Mopidy is asked to set the volume to 100, and there is no `isError`

### Requirement: Mixer unavailable
When Mopidy reports that a volume or mute change did not succeed, or the current volume is unknown for a relative change, `mixer_set_state` SHALL fail with the unsupported-operation error, saying that Mopidy has no working mixer and naming the `mixer` setting of Mopidy's `audio` config section.

#### Scenario: Mopidy has no mixer
- **GIVEN** Mopidy answers a volume change with false
- **WHEN** `mixer_set_state` is called with `volume: 40`
- **THEN** the result has `isError: true`, says the volume cannot be set because Mopidy has no working mixer, and names the `mixer` setting in Mopidy's `audio` config

#### Scenario: Relative change without a known volume
- **GIVEN** Mopidy reports the volume as null
- **WHEN** `mixer_set_state` is called with `volumeChange: 10`
- **THEN** the result has `isError: true`, and no volume change is sent to Mopidy

#### Scenario: Mute rejected by the mixer
- **GIVEN** Mopidy answers a mute change with false
- **WHEN** `mixer_set_state` is called with `mute: true`
- **THEN** the result has `isError: true` and says mute cannot be set because Mopidy has no working mixer

#### Scenario: Volume change times out
- **GIVEN** Mopidy does not answer the volume change
- **WHEN** the call timeout elapses
- **THEN** the result has `isError: true` and says the operation may still have been applied
