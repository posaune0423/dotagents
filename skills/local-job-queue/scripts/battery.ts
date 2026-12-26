import { readFileSync } from "node:fs"
import { limitRate } from "./process.ts"

export type Power = { onBattery: false } | { onBattery: true; percent: number }
/** `low` starts one job at a time. `critical` starts none. */
export type BatteryStage = "low" | "critical"

const lowPercent = 30
const criticalPercent = 10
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

/** The stage to use while the battery cannot be read. `unreadMs` is the time since the last successful read. */
export function stageWithoutReading(last: BatteryStage | undefined, unreadMs: number) {
  return last === "critical" && unreadMs >= criticalWithoutReadingMs ? "low" : last
}

/** Whether the power must have been connected since a notification, even if no runner was alive to see it. */
export function hasCharged(power: Power) {
  // The estimate can rise by a little on battery, but not from below 30% to 40%.
  return !power.onBattery || power.percent >= lowPercent + 10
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
