---
name: playwright-test
description: Playwright Test (E2E) のベストプラクティスとリファレンス。テストの書き方、固定 wait 回避、ネットワークトリガー、DnD、GitHub Actions での shard/retry 設定など。Playwright テストを書く・レビュー・CI 設定するときに使用。
---

# Playwright Test

## 設定テンプレート

```ts
// playwright.config.ts
import { defineConfig, devices } from "@playwright/test"

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI, // CI で .only を禁止
  retries: process.env.CI ? 2 : 0, // CI のみリトライ
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI
    ? [["html"], ["github"]] // CI: HTML + GitHub annotations
    : [["html"]],
  use: {
    baseURL: "http://localhost:3000",
    trace: "on-first-retry", // リトライ時のみトレース記録
    screenshot: "only-on-failure",
    video: "on-first-retry",
  },
  projects: [
    { name: "setup", testMatch: /.*\.setup\.ts/ },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], storageState: "playwright/.auth/user.json" },
      dependencies: ["setup"],
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"], storageState: "playwright/.auth/user.json" },
      dependencies: ["setup"],
    },
  ],
  webServer: {
    command: "npm run dev",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
})
```

## GitHub Actions

### Linuxフォント (CI必須)

Ubuntu/Debian ではデフォルトで日本語・CJKフォントがない。スクリーンショットの文字化けやレイアウト崩れの原因になる:

```yaml
- name: Install fonts
  run: |
    sudo apt-get update
    sudo apt-get install -y fonts-noto-cjk fonts-noto-color-emoji
```

`--with-deps`はシステム依存と基本的なフォントをいくつか入れる。スクリーンショットの日本語を毎回同じ見た目にするには、上のパッケージを足す。

### 基本 (shardなし)

```yaml
name: E2E Tests
on: [push, pull_request]

jobs:
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
      - run: npx playwright install chromium --with-deps
      - run: sudo apt-get install -y fonts-noto-cjk fonts-noto-color-emoji
      - run: npx playwright test
      - uses: actions/upload-artifact@v4
        if: ${{ !cancelled() }}
        with:
          name: playwright-report
          path: playwright-report/
          retention-days: 14
```

### Shard実行 (並列分割)

テストを複数ジョブに分割して高速化:

```yaml
name: E2E Tests (Sharded)
on: [push, pull_request]

jobs:
  e2e:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        shard: [1/4, 2/4, 3/4, 4/4]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
      - run: npx playwright install chromium --with-deps
      - run: npx playwright test --shard=${{ matrix.shard }}
      - uses: actions/upload-artifact@v4
        if: ${{ !cancelled() }}
        with:
          name: blob-report-${{ strategy.job-index }}
          path: blob-report/
          retention-days: 1

  merge-reports:
    if: ${{ !cancelled() }}
    needs: e2e
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
      - uses: actions/download-artifact@v4
        with:
          path: all-blob-reports
          pattern: blob-report-*
          merge-multiple: true
      - run: npx playwright merge-reports --reporter html ./all-blob-reports
      - uses: actions/upload-artifact@v4
        with:
          name: playwright-report
          path: playwright-report/
          retention-days: 14
```

shard用にconfigでblob reporterを追加:

```ts
reporter: process.env.CI
  ? [['blob'], ['github']]    // shard 用: blob で出力
  : [['html']],
```

### Shard × Browser Matrix(複数ブラウザ並列)

複数ブラウザ × 複数shardで組み合わせて実行する場合、`matrix` 軸を2つ持つ:

```yaml
jobs:
  e2e:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        browser: [chromium, firefox, webkit]
        shard: [1/4, 2/4, 3/4, 4/4]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
      - run: npx playwright install ${{ matrix.browser }} --with-deps
      - run: sudo apt-get install -y fonts-noto-cjk fonts-noto-color-emoji
      - run: npx playwright test --project=${{ matrix.browser }} --shard=${{ matrix.shard }}
      - uses: actions/upload-artifact@v4
        if: ${{ !cancelled() }}
        with:
          name: blob-${{ matrix.browser }}-${{ strategy.job-index }}
          path: blob-report/
          retention-days: 1
```

mergeジョブで全blobを1つのHTMLに統合。ブラウザ × shardでartifact名が `blob-chromium-0` / `blob-firefox-1` ... のように変わるので、patternは `blob-*` にする:

```yaml
merge-reports:
  if: ${{ !cancelled() }}
  needs: e2e
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4
    - uses: actions/setup-node@v4
      with: { node-version: 24 }
    - run: npm ci
    - uses: actions/download-artifact@v4
      with:
        path: all-blob-reports
        pattern: blob-* # ブラウザ横断で回収
        merge-multiple: true
    - run: npx playwright merge-reports --reporter html ./all-blob-reports
    - uses: actions/upload-artifact@v4
      with:
        name: playwright-report
        path: playwright-report/
        retention-days: 14
```

job数は `browsers × shards` 倍になるので組み合わせ数に注意(3 × 4 = 12ジョブ)。`fail-fast: false` で1ジョブ失敗時に他を止めない。`workers: 1` は **shard内** の並列度(shard自体が既に並列なのでCIでは1で良い、ローカル開発は `undefined` でauto)。

### Retry戦略

```ts
// playwright.config.ts
export default defineConfig({
  retries: process.env.CI ? 2 : 0, // CI で最大 2 回リトライ

  use: {
    trace: "on-first-retry", // リトライ時にトレース取得
    screenshot: "only-on-failure",
    video: "on-first-retry",
  },
})
```

グループ単位でリトライ:

```ts
test.describe("payment flow", () => {
  test.describe.configure({ retries: 3 })
  // ...
})
```

### Trace / Screenshot / Videoの選択基準

| 設定                  | 取得タイミング | 用途・サイズ                                            |
| --------------------- | -------------- | ------------------------------------------------------- |
| `'on'`                | 全テスト       | デバッグ時のみ。CIでは非推奨(artifactが膨らむ)          |
| `'on-first-retry'`    | リトライ時のみ | **CIデフォルト推奨**。flakyの原因調査に十分、サイズ最小 |
| `'retain-on-failure'` | 失敗時に保持   | 失敗を1発で確実に捕まえたい場合。retryなしの環境で有用  |
| `'off'`               | 取得なし       | 大規模suiteでartifact容量を節約                         |

選択基準: **retryを1回以上設定するなら `on-first-retry`**(初回失敗 → リトライ時にトレース、サイズ ½)。**retryなしor 1回失敗を即座に見たいなら `retain-on-failure`**。要件「failure のみ」と言われたら通常 `retain-on-failure` を指す。

### Browser別の条件付きテスト

特定ブラウザでのみskip / 動作差異を扱う:

```ts
import { test } from "@playwright/test"

// ブラウザ条件で 1 テストを skip
test("webkit only feature", async ({ page, browserName }) => {
  test.skip(browserName !== "webkit", "Safari-specific behavior")
  // ...
})

// describe 単位で skip
test.describe("chromium-only suite", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "Uses CDP")
  test("uses cdp api", async ({ page }) => {
    /* ... */
  })
})

// describe 単位で retry / mode 変更
test.describe("payment flow", () => {
  test.describe.configure({ retries: 3, mode: "serial" })
  test("step 1", async ({ page }) => {
    /* ... */
  })
  test("step 2", async ({ page }) => {
    /* step 1 の状態を引き継ぐ */
  })
})
```

`browserName` は `chromium` / `firefox` / `webkit` の3値。tagを使ったCLI絞り込み (`--grep @chromium-only`) と組み合わせるとCI設定の柔軟性が上がる。

### Flaky検出運用

CIでflakyを検出してPRコメント / 集計するにはJSON reporterを加える:

```ts
reporter: process.env.CI
  ? [['blob'], ['github'], ['json', { outputFile: 'test-results/results.json' }]]
  : [['html']],
```

`results.json` には各テストの `status` / `retries` / `duration` が入る。後段で抽出:

```bash
# retry > 0 で最終 pass = flaky 候補
jq '.suites[].specs[] | select(.tests[].results | length > 1 and .[-1].status == "passed")' \
  test-results/results.json
```

GitHub Actionsでartifact保存し、別ジョブで集計 → 過去N回分の傾向をtrackする運用が定番。厳格なCIではPlaywright configに `failOnFlakyTests: !!process.env.CI` を設定するか、CLIで `--fail-on-flaky-tests` を渡す。

## 鉄則: 固定waitを使わない

Playwrightは要素がアクション可能になるまで自動で待機する。`waitForTimeout()` は禁止。

```ts
// BAD
await page.waitForTimeout(3000)
await page.click("#submit")

// GOOD: 自動待機
await page.getByRole("button", { name: "Submit" }).click()

// GOOD: web-first assertion (自動リトライ)
await expect(page.getByText("Success")).toBeVisible()

// BAD: リトライなし
expect(await page.getByText("Success").isVisible()).toBe(true)
```

**One-shot読み取りAPIはauto-retryしない**:

| 形式                                                                      | 挙動                                    |
| ------------------------------------------------------------------------- | --------------------------------------- |
| `expect(locator).toBeVisible()` / `toHaveText(...)` 等                    | **auto-retryあり**(既定5s)。これを使う  |
| `await locator.isVisible()` / `innerText()` / `count()` / `textContent()` | **1発読み取り、retryなし**。flakyの温床 |

flakyなら高確率でone-shot APIをweb-first assertionに置換できる:

```ts
// BAD
const n = await page.locator(".row").count()
expect(n).toBeGreaterThan(0)

// GOOD
await expect(page.locator(".row")).not.toHaveCount(0)
```

明示的な待機が必要なケース:

```ts
await page.waitForURL("**/dashboard") // ナビゲーション後
await page.waitForResponse("**/api/data") // API レスポンス待ち
```

## ネットワークトリガー

**アクションの前に** Promiseをセットアップする:

```ts
const responsePromise = page.waitForResponse("**/api/users")
await page.getByRole("button", { name: "Save" }).click()
const response = await responsePromise
expect(response.status()).toBe(200)

// 条件付きマッチ
const responsePromise = page.waitForResponse(
  resp => resp.url().includes("/api/users") && resp.request().method() === "POST",
)
```

**`waitForResponse` が永久待機する罠**: 対象APIがそもそも呼ばれない(SPAで全データを初期bundleに持つ、cache hitでskipする 等)ケースではtimeoutまで止まる。**fallback順位**:

1. まず `waitForResponse` が必須かを判定(API呼出しが副作用の確定タイミングなら必要)
2. APIが呼ばれないなら **web-first assertion単独** で十分(`await expect(page.getByTestId('result')).toBeVisible()`)
3. timeoutを短く制限したい場合は `{ timeout: 5_000 }` を渡す
4. 任意レスポンスをカウントしたい場合は `page.on('response', ...)` でlistener化(waitForではなくevent集計)

### APIモック

`page.route()` は `page.goto()` の**前に**登録する:

```ts
await page.route("**/api/items", route =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ items: [{ id: 1, name: "Test" }] }),
  }),
)

// レスポンスを改変
await page.route("**/api/data", async route => {
  const response = await route.fetch()
  const json = await response.json()
  json.debug = true
  await route.fulfill({ response, json })
})

// リソースブロック（高速化）
await page.route("**/*.{png,jpg,jpeg}", route => route.abort())
```

### HARによるネットワーク記録・再生

実際のAPIレスポンスを記録して、テスト時にそのまま再生できる:

```ts
// 記録: テスト実行時に HAR ファイルを生成
test("record HAR", async ({ page }) => {
  await page.routeFromHAR("tests/fixtures/api.har", {
    url: "**/api/**",
    update: true, // true で記録モード、false で再生モード
  })
  await page.goto("/")
  // ...操作すると API レスポンスが HAR に保存される
})

// 再生: 記録済み HAR からレスポンスを返す（ネットワーク不要）
test("replay from HAR", async ({ page }) => {
  await page.routeFromHAR("tests/fixtures/api.har", {
    url: "**/api/**",
    update: false, // 再生モード
  })
  await page.goto("/")
  await expect(page.getByText("data from API")).toBeVisible()
})
```

CLIでHARを記録する方法:

```bash
npx playwright open --save-har=tests/fixtures/api.har https://example.com
```

### リクエスト・レスポンスの検証

```ts
// リクエストボディを検証
const requestPromise = page.waitForRequest("**/api/submit")
await page.getByRole("button", { name: "Submit" }).click()
const request = await requestPromise
expect(request.method()).toBe("POST")
expect(JSON.parse(request.postData()!)).toEqual({ name: "test" })

// レスポンスボディを検証
const responsePromise = page.waitForResponse("**/api/submit")
await page.getByRole("button", { name: "Submit" }).click()
const response = await responsePromise
const body = await response.json()
expect(body.id).toBeDefined()
```

### Contextレベルのルーティング

全ページに共通のモックを適用する場合は `context.route()` を使う:

```ts
test("context-level mock", async ({ context, page }) => {
  // context 内の全ページに適用
  await context.route("**/api/config", route =>
    route.fulfill({
      status: 200,
      json: { featureFlag: true },
    }),
  )
  await page.goto("/")
  const popup = await page.waitForEvent("popup") // 新しいタブにも適用される
  await expect(popup.getByText("Feature enabled")).toBeVisible()
})
```

## Drag and Drop

### シンプルなケース

```ts
await page.locator("#source").dragTo(page.locator("#target"))
```

### DnDライブラリ (react-dnd, dnd-kit, SortableJS)

ポインターイベントベースのライブラリは `dragTo` が動かないことが多い:

```ts
async function dragAndDrop(page: Page, source: Locator, target: Locator) {
  const srcBox = (await source.boundingBox())!
  const tgtBox = (await target.boundingBox())!

  await page.mouse.move(srcBox.x + srcBox.width / 2, srcBox.y + srcBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(tgtBox.x + tgtBox.width / 2, tgtBox.y + tgtBox.height / 2, { steps: 10 })
  await page.mouse.up()
}
```

- `{ steps: 10 }` で中間の `pointermove`/`dragover` イベントを生成
- `DataTransfer` を使うライブラリは `page.evaluate()` で合成イベントが必要な場合あり
- アニメーションではなく最終状態(要素の順序・位置)をアサートする

## モーダル / Dialogの扱い

モーダルは `getByRole('dialog')` でスコープして内部要素を引く。閉じ確認は `toBeHidden()`:

```ts
// 開く
await page.getByRole("button", { name: "New Project" }).click()
const dialog = page.getByRole("dialog")
await expect(dialog).toBeVisible()

// 内部操作はスコープ内で
await dialog.getByLabel("Name").fill("My Project")
await dialog.getByRole("button", { name: "Save" }).click()

// 閉じ確認（fade out アニメーション中は toBeHidden が auto-retry で待つ）
await expect(dialog).toBeHidden()

// 反映結果を外側で確認
await expect(
  page.getByRole("list", { name: "projects" }).getByRole("listitem").filter({ hasText: "My Project" }),
).toBeVisible()
```

`role="alertdialog"` は警告系ダイアログ(削除確認など)で `getByRole('alertdialog')` を使う。

## 認証の再利用

```ts
// tests/auth.setup.ts
setup("authenticate", async ({ page }) => {
  await page.goto("/login")
  await page.getByLabel("Email").fill("user@test.com")
  await page.getByLabel("Password").fill("password")
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.waitForURL("/dashboard")
  await page.context().storageState({ path: "playwright/.auth/user.json" })
})
```

認証不要なテスト: `test.use({ storageState: { cookies: [], origins: [] } })`
