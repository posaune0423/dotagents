#!/usr/bin/env node
import { listBrowsers, sessionAccount } from "./inventory.mjs"

const account = sessionAccount()
const inventory = await listBrowsers()
console.log(
  JSON.stringify({
    ...inventory,
    sessionAccount: account,
    extensionAccount: null,
    chromeProfile: null,
  }),
)
if (inventory.status === "unavailable") process.exitCode = 1
