import { expect, test } from "bun:test"
import { batteryHold, batteryStage, parsePower, updateBattery, type BatteryRecord } from "../scripts/battery.ts"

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

/** Feeds the charges in order, with "AC" for connected power, and returns the notified ones. */
function notified(...readings: (number | "AC" | undefined)[]) {
  let record: BatteryRecord | undefined
  const percents: number[] = []
  for (const reading of readings) {
    const power = reading === "AC" ? { onBattery: false as const } : { onBattery: true as const, percent: reading! }
    const next = updateBattery(record, reading === undefined ? undefined : power, 0)
    record = next.record
    if (next.notify !== undefined) percents.push(next.notify)
  }
  return percents
}

test("each stage is notified once until the power is connected", () => {
  expect(notified(31, 30, 29, 28, 31, 29, 10, 9, 10, 8)).toEqual([29, 9])
  expect(notified(29, "AC", 29, 9, "AC", 29, 9)).toEqual([29, 29, 9, 29, 9])
  // Going straight below 10% needs one notification, not two.
  expect(notified(50, 7, 11)).toEqual([7])
  expect(notified(29, undefined, 28)).toEqual([29])
})

test("a charge that rose by 5% or more shows that the power was connected while no runner was alive", () => {
  expect(notified(29, 34, 29)).toEqual([29, 29])
  expect(notified(29, 12, 25, 9)).toEqual([29, 25, 9])
  expect(notified(9, 6, 20, 9)).toEqual([9, 20, 9])
})

test("nothing is saved while the battery is fine", () => {
  expect(updateBattery(undefined, { onBattery: true, percent: 30 }, 0).record).toBe(undefined)
  const low = updateBattery(undefined, { onBattery: true, percent: 5 }, 0).record
  expect(updateBattery(low, { onBattery: false }, 0).record).toBe(undefined)
})

test("without a reading the last stage stays, but a critical one stops blocking the queue after 10 minutes", () => {
  expect(batteryHold(undefined, 60 * minute)).toBe(undefined)
  const read = (percent: number, now: number) => updateBattery(undefined, { onBattery: true, percent }, now).record
  const failed = (record: BatteryRecord | undefined, now: number) =>
    batteryHold(updateBattery(record, undefined, now).record, now)
  expect(failed(read(29, 0), 60 * minute)).toBe("low")
  expect(failed(read(9, minute), 11 * minute - 1)).toBe("critical")
  expect(failed(read(9, minute), 11 * minute)).toBe("low")
  // A later successful read starts the 10 minutes again.
  const again = updateBattery(read(9, minute), { onBattery: true, percent: 9 }, 5 * minute).record
  expect(failed(again, 11 * minute)).toBe("critical")
})
