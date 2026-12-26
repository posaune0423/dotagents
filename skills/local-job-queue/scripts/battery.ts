import { readFileSync } from "node:fs"
import { limitRate } from "./process.ts"

export type Power = { onBattery: false } | { onBattery: true; percent: number }
/** `low` starts one job at a time. `critical` starts none. */
export type BatteryStage = "low" | "critical"

const lowPercent = 30
const criticalPercent = 10
// The estimate can rise by a little on battery.
const chargedPercent = 5
// A critical stage starts no job, so a read that never succeeds again must not keep it for ever.
const criticalWithoutReadingMs = 10 * 60_000

/** Reads the output of `pmset -g batt`. A UPS or a Mac without a battery counts as not on battery. */
export function parsePower(text: string): Power | undefined {
  const source = /^Now drawing from '(.+)'/m.exec(text)?.[1]
  if (source === undefined) return
  if (source !== "Battery Power") return { onBattery: false }
  const percent = /InternalBattery.*?\t(\d+)%/.exec(text)?.[1]
  return percent === undefined ? undefined : { onBattery: true, percent: Number(percent) }
}

export function batteryStage(power: Power): BatteryStage | undefined {
  if (!power.onBattery || power.percent >= lowPercent) return
  return power.percent < criticalPercent ? "critical" : "low"
}

/** What the next runner must know to keep the gate as it is and not to repeat a notification. */
export type BatteryRecord = {
  /** The stage of the last successful read, and the minute of that read. */
  stage?: BatteryStage
  readAt: number
  /** The last stage the owner was told about, and the lowest charge read since. */
  notified?: { stage: BatteryStage; lowest: number }
}

/** Applies a reading. `notify` is the charge to show when the owner must be told about a new stage. */
export function updateBattery(
  last: BatteryRecord | undefined,
  power: Power | undefined,
  now: number,
): { record?: BatteryRecord; notify?: number } {
  if (!power) return { record: last }
  if (!power.onBattery) return {}
  const { percent } = power
  const stage = batteryStage(power)
  // The power can be connected while the queue is empty and no runner sees it. Only charging explains such a rise.
  const told = last?.notified && percent < last.notified.lowest + chargedPercent ? last.notified : undefined
  const entered = stage !== undefined && stage !== told?.stage && told?.stage !== "critical"
  const notified = entered
    ? { stage, lowest: percent }
    : told && { stage: told.stage, lowest: Math.min(told.lowest, percent) }
  if (!stage && !notified) return {}
  // Whole minutes, so that an unchanged battery is saved at most once a minute.
  const record = { stage, readAt: Math.floor(now / 60_000) * 60_000, notified }
  return entered ? { record, notify: percent } : { record }
}

/** The stage that limits the starts now. Without a new reading it is the last one. */
export function batteryHold(record: BatteryRecord | undefined, now: number) {
  if (record?.stage === "critical" && now - record.readAt >= criticalWithoutReadingMs) return "low"
  return record?.stage
}

// Tests name a file that holds the pmset output instead of depending on the host.
const batteryFile = process.env.LOCAL_JOB_QUEUE_BATTERY_FILE
// One read takes about 17 ms, and one percent lasts minutes.
const batteryReadMs = 10_000
const batteryReadTimeoutMs = 3000

function readPmset() {
  try {
    if (batteryFile) return parsePower(readFileSync(batteryFile, "utf8"))
    if (process.platform !== "darwin") return
    const result = Bun.spawnSync(["/usr/bin/pmset", "-g", "batt"], {
      timeout: batteryReadTimeoutMs,
      killSignal: "SIGKILL",
    })
    return result.exitCode === 0 ? parsePower(result.stdout.toString()) : undefined
  } catch {
    return
  }
}

/** The current power source, or undefined when it cannot be read. */
export const readPower = batteryFile ? readPmset : limitRate(readPmset, batteryReadMs)

/**
 * Shows a macOS notification. It is detached because the runner may exit right after this. A failure is ignored,
 * because jobs matter more than the message.
 */
export function notifyBattery(percent: number) {
  try {
    const text = `電池の残りは${percent}%です。電源をつないでください`
    Bun.spawn(
      [
        process.env.LOCAL_JOB_QUEUE_OSASCRIPT ?? "/usr/bin/osascript",
        "-e",
        `display notification "${text}" with title "local-job-queue"`,
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true, timeout: 10_000, killSignal: "SIGKILL" },
    ).unref()
  } catch {
    // The command could not be started.
  }
}
