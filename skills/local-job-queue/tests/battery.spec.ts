import { expect, test } from "bun:test"
import { batteryStage, parsePower, stageWithoutReading } from "../scripts/battery.ts"

const minute = 60_000

test("the power source and the remaining charge are read from pmset output", () => {
  // Recorded on 2026-12-26 with macOS 27.4.
  const battery =
    "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=23527523)\t33%; discharging; 1:15 remaining present: true\n"
  expect(parsePower(battery)).toEqual({ onBattery: true, percent: 33 })
  // Examples in the same format; this Mac was not on AC power when the test was written.
  const ac = (rest: string) => `Now drawing from 'AC Power'\n -InternalBattery-0 (id=23527523)\t${rest} present: true\n`
  for (const rest of ["9%; charging; 1:20 remaining", "100%; charged; 0:00 remaining", "8%; AC attached; not charging"])
    expect(parsePower(ac(rest))).toEqual({ onBattery: false })
  expect(
    parsePower("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t8%; discharging; (no estimate)\n"),
  ).toEqual({
    onBattery: true,
    percent: 8,
  })
})

test("a Mac without a battery is never on battery and unknown output is no reading", () => {
  expect(parsePower("Now drawing from 'AC Power'\n")).toEqual({ onBattery: false })
  expect(parsePower("Now drawing from 'UPS Power'\n -UPS (id=1)\t5%; discharging; 0:09 remaining\n")).toEqual({
    onBattery: false,
  })
  expect(parsePower("Now drawing from 'Battery Power'\n")).toBe(undefined)
  expect(parsePower("")).toBe(undefined)
})

test("the stages begin below 30% and below 10%, and only on battery", () => {
  const stages = [100, 30, 29, 10, 9, 0].map(percent => batteryStage({ onBattery: true, percent }))
  expect(stages).toEqual([undefined, undefined, "low", "low", "critical", "critical"])
  expect(batteryStage({ onBattery: false })).toBe(undefined)
})

test("without a reading the last stage stays, but a critical one stops blocking the queue after 10 minutes", () => {
  expect(stageWithoutReading(undefined, 60 * minute)).toBe(undefined)
  expect(stageWithoutReading("low", 60 * minute)).toBe("low")
  expect(stageWithoutReading("critical", 10 * minute - 1)).toBe("critical")
  expect(stageWithoutReading("critical", 10 * minute)).toBe("low")
})
