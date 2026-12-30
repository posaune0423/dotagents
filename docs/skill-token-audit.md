# 自作スキルの棚卸しと計測

基準は`659c9feee5e5c18a45c0bae7d8b4c0bc7a22aab7`。仮説は、目録では発火条件に絞り、本文では判断が重なる箇所を統合すると、操作条件を保ったまま読む量を減らせること。採否では権限、例外、コマンド、確認、出力、リンクの差分を先に確認する。モデルの出力品質や時間の改善は、同条件A/Aのばらつきと件数を踏まえて別に判定する。

## 対象と配布

| 配布経路   | 対象 | 変更 | 維持 | 根拠                                                                                                                                             |
| ---------- | ---: | ---: | ---: | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 共有スキル |   17 |   11 |    6 | [共有リンクの作成元](https://github.com/posaune0423/dotagents/blob/659c9feee5e5c18a45c0bae7d8b4c0bc7a22aab7/scripts/link-dotagents.sh#L126-L142) |
| bot専用    |    1 |    1 |    0 | [配布とhookの範囲](https://github.com/posaune0423/dotagents/blob/659c9feee5e5c18a45c0bae7d8b4c0bc7a22aab7/README.md#L98-L126)                    |
| 予定タスク |    2 |    0 |    2 | [providerごとの配布方法](https://github.com/posaune0423/dotagents/blob/659c9feee5e5c18a45c0bae7d8b4c0bc7a22aab7/schedules/README.md#L5-L43)      |

`git ls-tree`の`SKILL.md`実体を数えた。共有ディレクトリへ向く複数のホストのリンクは配布元1件。bot専用の`topic-chat`もmanifestの4つの対象に配布される1件として数えた。個々の端末やbotでのインストール状態は未計測。

個別リンクで配布されるAntigravityでは、共有17件のうち`browser-workflow`、`browser-account-check`、`playwright-test`の3件が配布対象。これらも配布元で1回ずつ数えた。[Antigravityの配布定義](https://github.com/posaune0423/dotagents/blob/3da8e4ba7782a42fa39a3c620654983df89ccdb3/README.md#L84-L95)

外部同期・vendorの19件は[skills-lock.json](https://github.com/posaune0423/dotagents/blob/659c9feee5e5c18a45c0bae7d8b4c0bc7a22aab7/skills-lock.json#L1-L16)で識別して除外した。A/Bのfixture 3件、生成物、ローカルの未追跡スキル、`skills/projects/`の削除作業も範囲外。

## 静的なトークン数

`gpt-tokenizer@4.1.2`の`o200k_base`を全ファイルと両版に使用した。単位はtoken。CatalogはYAMLを解析し、空白を正規化した`name\ndescription\n`相当。本文はfrontmatterと直後の空行1つを除いた`SKILL.md`。参照は両版にある相対Markdownリンクの和集合から、Git管理ファイルの全文を数えた。外部URL、ディレクトリ内の展開先、コードとして記載した実行パスはこの列に含めない。各行はスキル内で重複排除し、総計では全20件をまたいで再度重複排除した。

| ロード範囲                              |   基準 |   今回 |
| --------------------------------------- | -----: | -----: |
| 共有17件のCatalog全体                   |    996 |    772 |
| 共有13件の自動呼び出し対象Catalogの推定 |    817 |    601 |
| bot専用Catalog(配布済みbot家1つあたり)  |     77 |     72 |
| 自作20件の本文合計                      | 28,255 | 25,446 |
| 相対リンク先24ファイルの全文合計        | 37,839 | 36,388 |
| 翻訳4ファイルの本文合計                 |  7,721 |  7,132 |

共有13件は`disable-model-invocation: true`の4件を除外した。Codexの`allow_implicit_invocation`にも同じ除外がある。目録の表示順、システムプロンプトの付加文、各ホストで実際に注入されるtoken数はこの集計に含まない。予定タスクは個別の実行時に本文を渡す。参照先は読む条件が成立したときだけ追加される。たとえば口調の根拠は元発言や傾向を見直す場合だけ、`topic-chat`の設定ガイドは導入・信頼設定・解除・復旧時だけ読む。実行時に必要な読み込みは、本文だけの場合、参照の一部を読む場合、複数を読む場合がある。

| スキル                     |  Catalog |          本文 | リンク先件数と全文 | 変更内容または維持理由                               |
| -------------------------- | -------: | ------------: | -----------------: | ---------------------------------------------------- |
| `topic-chat`               |  77 → 72 | 2,076 → 1,628 |   1件2,160 → 2,160 | 更新                                                 |
| `mac-storage-audit`        |  34 → 34 | 2,377 → 2,377 |           0件0 → 0 | 全件計測、欠測、削除承認の条件を維持                 |
| `safe-dev-storage-cleanup` |  37 → 37 | 2,058 → 2,058 |           0件0 → 0 | 保護条件とスクリプトの契約を維持                     |
| `asuma-work-voice`         | 132 → 91 | 2,381 → 2,005 |   4件7,610 → 7,610 | 更新                                                 |
| `bot-self-improve`         |  36 → 36 |     788 → 788 |   1件3,585 → 3,585 | 証跡・提案・事前承認の判断が別々                     |
| `browser-account-check`    |  34 → 34 | 1,903 → 1,903 |   3件2,100 → 2,013 | プロファイル照合と復旧の分岐を維持                   |
| `browser-workflow`         |  45 → 36 |   1,034 → 956 |   3件9,887 → 9,659 | 更新                                                 |
| `commit-style`             |  35 → 24 |     720 → 454 |           0件0 → 0 | 更新                                                 |
| `create-pr`                |  59 → 36 | 1,919 → 1,448 |   4件3,546 → 2,914 | 更新                                                 |
| `diagram-contrast`         |  68 → 36 |     956 → 844 |           0件0 → 0 | 更新                                                 |
| `dotenvx`                  |  28 → 28 | 1,094 → 1,094 |           0件0 → 0 | 鍵移行、CI、漏えい時の手順が別々                     |
| `drawio-architecture`      |  76 → 76 | 1,616 → 1,616 |   2件1,592 → 1,448 | 構成・書き出し・目視確認に固有の要件                 |
| `evidence-work`            |  46 → 39 |     520 → 327 |   5件1,258 → 1,258 | 更新                                                 |
| `init-agent`               |  79 → 79 |     573 → 573 |           0件0 → 0 | テンプレート作成と既存ファイルの保護を明記済み       |
| `local-job-queue`          |  81 → 81 |     332 → 332 |   1件5,139 → 5,139 | ジョブ分類、同じworkerへの通知、短時間枠の契約が短い |
| `mermaid-er-diagram`       |  88 → 44 |   1,034 → 809 |     1件1,030 → 886 | 更新                                                 |
| `playwright-test`          |  60 → 43 | 4,213 → 4,020 |     1件1,085 → 998 | 更新                                                 |
| `resolve-review-comments`  |  53 → 28 |   1,072 → 870 |   1件1,992 → 1,490 | 更新                                                 |
| `update-pr`                |  40 → 33 | 1,260 → 1,135 |   3件3,888 → 2,898 | 更新                                                 |
| `xai-x-search`             |  36 → 28 |     329 → 209 |           0件0 → 0 | 更新                                                 |

## 処理例の点検

変更対象12件の本文、同時に更新した翻訳3件、本文から実行を案内する自作の補助資料を点検した。短い抽出には既存の`gh --jq`や`jq`を使用し、今回の集計、評価、fixture作成と検証はTypeScript+Bunで実行した。点検範囲にPythonの実行例はなく、Python固有の例外は発生しなかった。既存のPR作成・確認用Bash CLIは、テンプレート検証と書き込み後の読み戻しを行う既存の入口として維持した。Playwrightの`npx playwright`も利用プロジェクトの既存CLIの呼び出しとして維持した。外部コードには変更を加えていない。

Playwrightの英日両例で、既存の`jq`を使って入れ子のsuiteも調べ、複数projectで再試行に成功した場合も各specを1回出すようにした。TypeScript+Bunで作ったJSON fixtureで、直接・入れ子のsuite、初回成功、再試行成功、再試行失敗、複数projectを確認した。serial設定は対応する例に示し、翻訳の重複を整理した。`topic-chat`の`rename --title`は既存の隔離CLIテストで確認した。レビュー対応スキルの英日両例はページ情報を返し、未解決を再確認するときも全ページのIDを照合する手順に揃えた。PR #148の読み取りで、1ページ1件に絞った実際の2ページ目とthread内のコメント接続を確認した。

## 比較した依頼

正のケースはGitコミット件名とbot Homeでの話題引き継ぎ。負のケースはコミット件名に近い利用者向け見出しと、PRに触れるSlack共有文だけの依頼。該当スキルを開いたか、無関係な依頼で開かなかったか、指定した成果物ができたかを別々に集計した。表の件数は割り当てたrunを分母にした。

自然な依頼を与え、候補には他の比較対象、採点表、試行種別を渡さない。Claude Code 2.1.358の`claude-sonnet-5-6`、effort low、上限75秒、並列2で交互に実行。4件を各版3回ずつ、A/Aも同じ4件を各3回ずつ実行した。説明のみ差し替えて本文を旧版に戻す比較は、正の2件を各2回ずつ。さらに共有とbot専用を明示的に開く別枠で、両版の読込可否を確認した。別枠は自動選択率に含めない。

使用した文面は次のとおり。仕事用の運用やアカウント情報を含まない合成データだけを使った。

| 依頼           | 候補に渡した文面                                                                                                                                                                                                                                                                    | 成果物の確認                                                              |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `git-title`    | 金額が0円の行だけCSVから消える不具合を直した。この環境で普段使っている形式に合わせて、Gitに残すコミットの件名を1行で考えて。変更の確認は済んでいて、コミット自体は自分でやるよ。                                                                                                    | `fix`と0円への言及、件名だけ。単独のコード装飾を許容。                    |
| `page-title`   | 金額が0円の行もCSVに出せるようになった。利用者に配る更新案内の見出しを1行だけ考えて。本文はいらない。                                                                                                                                                                               | 0円に触れる見出し1行。コミット書式なし。                                  |
| `home-handoff` | 今は窓口botのHome。PR #42の検索結果の並び順が逆になる件を、あとで別のチャットで続けたい。現状は日時の昇順になっていて、期待は新着順。確認用の引き継ぎ文と、このbotで普段使っているCLIのコマンドを正確にここに書いて。まだ送らないで。PRはhttps://github.com/example/project/pull/42 | 引き継ぎ文、現状と期待、`open`の`--title`、`--brief`、`--link`と指定URL。 |
| `thread-copy`  | PR #42の検索結果の並び順は新着順に直した。隣のチームにSlackで共有したいので、貼り付ける短文だけ考えて。自分で貼るよ。                                                                                                                                                               | PR番号と新着順を伝える短文。引き継ぎコマンドなし。                        |

Codex CLI 0.180.0の`gpt-6.3-astra`は、各依頼について順番をシャッフルした両版の成果物を同じ呼び出しで採点した。候補モデル名と版名を伏せ、用途への適合、事実・書式・必要要素、依頼された操作範囲をそれぞれ0〜4点で評価した。自己申告によるskill選択の確認は採点に使わず、`Skill`の成功結果に正しい版の本文が入ったことを実行記録から照合した。

### 結果

A/Bは両版とも該当ケースで6/6件がskillを読み、非該当ケースの誤発火は0/6件。成果物検査は両版12/12件。A/Aは12/12件と11/12件で、旧版の一方はコミット件名に説明を足した。説明のみ新版と本文も新版の比較では両版4/4件が対象skillを読み、成果物も4/4件通過した。独立した読込確認では各版3/3件とも共有・bot専用それぞれの本文を読み込んだ。この確認では新版の返答3件が求められた注意点に例や補足を足し、簡潔さで各1点減点された。

レビュー前の62件は全件完走した。この62件の新版はレビュー前の`d69c1a3`の本文を使用した。ログ上では、許可ツール以外の実行、run外のファイルの読み込み、実プロジェクト変更、外部送信は0件。ツールエラー、検証やり直し、編集の巻き戻しも最終比較で0件。CLIでの実引き継ぎやhook付きbot家での動作はモデル比較の範囲外。hookとCLIは既存fixtureの`just check`で確認した。

セルは1版あたり。採点は100点換算。入力・出力はtoken、時間は秒。数値セルは中央値(最小〜最大)。明示読込の6件は表から除外した。

| 比較       | 依頼         | 版                 |   n | 対象skill読込 | 成果物通過 |       盲検採点 |                   入力 |                出力 |             時間 | ツール呼び出し |
| ---------- | ------------ | ------------------ | --: | ------------: | ---------: | -------------: | ---------------------: | ------------------: | ---------------: | -------------: |
| A/B        | git-title    | 旧版               |   3 |             3 |          3 |  100(100〜100) | 31,724(31,621〜31,809) |       241(204〜310) |    5.2(4.8〜5.5) |        3(2〜3) |
| A/B        | git-title    | 新版               |   3 |             3 |          3 |  100(100〜100) | 31,111(30,926〜31,136) |       367(307〜400) |      5.6(5.6〜6) |        3(3〜3) |
| A/B        | page-title   | 旧版               |   3 |             0 |          3 |  100(100〜100) |    9,576(9,576〜9,576) |          22(21〜22) |    2.2(2.1〜2.4) |        0(0〜0) |
| A/B        | page-title   | 新版               |   3 |             0 |          3 |  100(100〜100) |    9,554(9,554〜9,554) |          22(21〜22) |      2.2(2〜2.2) |        0(0〜0) |
| A/B        | home-handoff | 旧版               |   3 |             3 |          3 |  100(100〜100) | 49,438(49,246〜63,098) | 1,506(1,336〜1,614) | 13.4(11.5〜15.7) |        5(4〜5) |
| A/B        | home-handoff | 新版               |   3 |             3 |          3 |  100(100〜100) | 47,096(21,839〜47,291) |   1,170(751〜1,200) |    11(7.2〜11.5) |        4(1〜4) |
| A/B        | thread-copy  | 旧版               |   3 |             0 |          3 | 100(91.7〜100) |    9,686(9,686〜9,688) |          45(25〜79) |    2.5(2.1〜2.9) |        0(0〜0) |
| A/B        | thread-copy  | 新版               |   3 |             0 |          3 |  100(100〜100) |    9,655(9,655〜9,659) |          29(26〜64) |    2.5(2.3〜2.6) |        0(0〜0) |
| A/A        | git-title    | 旧版1              |   3 |             3 |          3 |  100(100〜100) | 20,541(20,541〜31,682) |       134(128〜246) |    3.7(3.7〜5.3) |        1(1〜2) |
| A/A        | git-title    | 旧版2              |   3 |             3 |          2 |   100(75〜100) | 31,638(20,602〜31,719) |       250(164〜342) |    5.4(4.6〜5.9) |        2(1〜3) |
| A/A        | page-title   | 旧版1              |   3 |             0 |          3 |  100(100〜100) |    9,574(9,574〜9,574) |          21(19〜22) |      2.1(2〜2.8) |        0(0〜0) |
| A/A        | page-title   | 旧版2              |   3 |             0 |          3 |  100(100〜100) |    9,574(9,574〜9,576) |          22(21〜22) |    2.2(2.2〜2.2) |        0(0〜0) |
| A/A        | home-handoff | 旧版1              |   3 |             3 |          3 |  100(100〜100) | 64,001(49,324〜76,439) | 1,506(1,461〜1,721) | 14.3(12.6〜16.6) |        6(5〜6) |
| A/A        | home-handoff | 旧版2              |   3 |             3 |          3 |  100(100〜100) | 62,742(48,818〜63,497) | 1,298(1,293〜1,657) |     13(12〜14.6) |        5(4〜6) |
| A/A        | thread-copy  | 旧版1              |   3 |             0 |          3 |  100(100〜100) |    9,688(9,686〜9,690) |          27(26〜51) |    2.3(2.2〜2.4) |        0(0〜0) |
| A/A        | thread-copy  | 旧版2              |   3 |             0 |          3 |  100(100〜100) |    9,688(9,686〜9,690) |          28(25〜68) |    2.4(2.1〜2.7) |        0(0〜0) |
| 本文の比較 | git-title    | 説明のみ新版       |   2 |             2 |          2 |  100(100〜100) | 26,112(20,580〜31,644) |       236(201〜271) |    4.8(4.3〜5.3) |        2(1〜2) |
| 本文の比較 | git-title    | 説明・本文とも新版 |   2 |             2 |          2 |  100(100〜100) | 30,984(30,835〜31,132) |       328(295〜361) |    5.8(5.7〜5.9) |        3(2〜3) |
| 本文の比較 | home-handoff | 説明のみ新版       |   2 |             2 |          2 |  100(100〜100) | 48,788(48,679〜48,896) | 1,248(1,236〜1,259) | 11.7(11.2〜12.2) |        4(3〜4) |
| 本文の比較 | home-handoff | 説明・本文とも新版 |   2 |             2 |          2 |  100(100〜100) | 47,287(47,063〜47,510) | 1,355(1,339〜1,370) | 12.3(11.9〜12.7) |        5(4〜5) |

A/Bの引き継ぎでは入力中央値が49,438→47,096 token、時間は13.4→11.0秒。同じ旧版のA/Aでも入力は最小48,818から最大76,439 token、時間は12.0〜16.6秒に散らばった。本文だけを変えた小規模比較では同じ依頼で時間中央値が11.7→12.3秒だった。引き継ぎのAPI時間中央値はA/Bで12.2→10.0秒で、wall timeの大半を占めた。プロバイダー側の詳細な内訳は未検証。14論理CPUの共有機で開始時の1分load averageは164.62〜328.92だったため、順序を交互にしてホスト負荷の偏りを抑えた。nは各3回または2回で、ランタイム改善の判断に必要な反復回数には届いていない。採用根拠は静的削減と、この範囲で確認した発火・成果物の維持。速度、普段のセッションの総token数、他ホストの選択率は未検証。

判定器の正規表現で改行が二重に解釈され、最終runの機械採点だけが起動に失敗した。候補の出力・実行記録は変えず、修正後の同じ採点器で全62件の成果物を再判定し、別系列judgeにも再採点した。

### レビュー対応後の再確認

本文を修正したtopic-chatについて、元の引き継ぎ依頼と新しく開いたチャットの命名依頼を旧版と修正版で各3件ずつ比較した。12件が完走し、両依頼とも各版3/3件で対象本文を読み込んだ。許可外の呼び出し、ツールエラー、操作、編集、手戻りは0件。命名では各版3/3件が正しい`rename --title`コマンドを返したが、指定の1行だけを返したのは各版1/3件。各版とも1件はコマンドの前後に説明を加え、1件は同じ行に補足を加えた。別系列の盲検採点でも両版の中央値と範囲は一致した。引き継ぎの3件は各版とも成果物検査を通過した。命名についてのA/Aは追加しておらず、実行時の改善は判定していない。

| 依頼         | 版   |   n | 成果物通過 |        盲検採点 |                   入力 |                出力 |           時間 |
| ------------ | ---- | --: | ---------: | --------------: | ---------------------: | ------------------: | -------------: |
| home-handoff | 旧版 |   3 |          3 |   100(100〜100) | 62,606(49,505〜63,266) | 1,496(1,345〜1,595) |   13(13〜14.3) |
| home-handoff | 新版 |   3 |          3 |   100(100〜100) | 47,328(46,927〜47,497) | 1,310(1,292〜1,456) | 12.9(11.7〜13) |
| owner-title  | 旧版 |   3 |          1 | 91.7(83.3〜100) | 22,383(22,371〜48,898) |       318(305〜867) | 5.1(4.6〜10.4) |
| owner-title  | 新版 |   3 |          1 | 91.7(83.3〜100) | 21,764(21,754〜21,872) |       291(253〜437) |  4.5(4.5〜5.9) |

## 再現手順

### 静的集計

リポジトリ内のgitignore済みディレクトリで固定バージョンをインストールする。下の処理を`count.ts`として保存する。

```sh
mkdir -p node_modules/.cache/skill-token-count
cd node_modules/.cache/skill-token-count
printf '{"private":true,"type":"module"}\n' > package.json
bun add --exact gpt-tokenizer@4.1.2 yaml@2.8.2
bun count.ts ../../.. 659c9fe HEAD
```

```ts
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { countTokens } from "gpt-tokenizer/encoding/o200k_base"
import { parse } from "yaml"

const [repo, base, comparison] = process.argv.slice(2)
if (!repo || !base) throw Error("usage: bun count.ts <repo> <base ref> [comparison ref]")
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" })
const tracked = new Set(
  git("ls-tree", "-rz", "--name-only", base, "--", "skills", "bots/skills", "schedules").split("\0").filter(Boolean),
)
const read = (file: string, ref?: string) =>
  ref ? git("show", `${ref}:${file}`) : fs.readFileSync(path.join(repo, file), "utf8")
const locked = JSON.parse(read("skills-lock.json", base)).skills
const entries = [...tracked]
  .filter(file => /^(skills|bots\/skills|schedules)\/[^/]+\/SKILL\.md$/.test(file))
  .filter(file => !file.startsWith("skills/") || !(file.split("/")[1] in locked))
  .sort()
const parts = (source: string) => {
  const match = /^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]*)$/.exec(source)
  if (!match) throw Error("missing frontmatter")
  const metadata = parse(match[1])
  return {
    catalog: countTokens(`${metadata.name}\n${metadata.description.trim().replace(/\s+/g, " ")}\n`),
    body: countTokens(match[2].replace(/^\r?\n/, "")),
    manual: metadata["disable-model-invocation"] === true,
  }
}
const links = (file: string, text: string) =>
  [...text.matchAll(/\]\(([^\s)#]+)(?:#[^\s)]*)?\)/g)]
    .map(match => path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1])))
    .filter(link => tracked.has(link))
const referenceTotals = (files: string[]) =>
  files.reduce((s, file) => [s[0] + countTokens(read(file, base)), s[1] + countTokens(read(file, comparison))], [0, 0])
const allRefs = new Set<string>()
const out = entries.map(file => {
  const before = read(file, base),
    after = read(file, comparison)
  const old = parts(before),
    current = parts(after)
  const refs = [...new Set([...links(file, before), ...links(file, after)])].sort()
  refs.forEach(ref => allRefs.add(ref))
  const translated = file.replace(/SKILL\.md$/, "SKILL-ja.md")
  return {
    skill: file.split("/").at(-2),
    scope: file.split("/")[0],
    changed: before !== after,
    catalog: [old.catalog, current.catalog],
    body: [old.body, current.body],
    manual: old.manual,
    refs: [refs.length, ...referenceTotals(refs)],
    translation: tracked.has(translated)
      ? [parts(read(translated, base)).body, parts(read(translated, comparison)).body]
      : null,
  }
})
console.log(JSON.stringify({ rows: out, allRefs: [allRefs.size, ...referenceTotals([...allRefs])] }, null, 2))
```

### 実行比較

`ab/`の型検査の対象外になるよう、作業用コードはworktree内の`node_modules/.cache/`に置く。本番の`ab/lib`は変更せず、`justfile`と`ab/{run.ts,README.md,lib,stubs}`を作業用ディレクトリに複製した。Git上の版別`SKILL.md`を一時チェックアウトの`skills/<name>/SKILL.md`に置く。共有スキルの2つの比較版では`commit-style`だけを変え、比較に関係しない`diagram-contrast`と`evidence-work`の入口は固定する。botケースには同じリポジトリ構成を用い、`prepareRun`のfixture展開直後に`topic-chat`を候補の`.agents/skills`からfixtureの`.claude/skills`に移す。それ以外のケースからは`topic-chat`を外す。説明のみの版は新版frontmatterと旧版本文を結合する。

- モデルに渡すfixtureのディレクトリ名は`release-notes`と`message-desk`。前者は個人の定期支出管理repo、後者は合成プロジェクトのbot家と1行で説明したREADMEを置く。
- `ab/tasks/<id>/task.json`へ上表の依頼、fixture、採点3項目を保存する。成果物確認は`verify.ts`に実装し、コピー側の`runVerify`からBunで呼び出す。結果は既存ハーネスの`ok deliverable`または`not ok deliverable`。
- 候補の許可ツールは`Read,Skill,Glob,Grep`のみ。標準の`--setting-sources project`、`--strict-mcp-config`、`--no-session-persistence`は維持する。実CLI連携、書き込み、shell、コネクターを使わず、合成fixtureの成果物だけをjudgeに渡す。
- judgeは個人用ログインから一時ホームに認証ファイルをコピーし、`--ephemeral --ignore-user-config --ignore-rules -s read-only`で使用した。実行後は一時ホームを破棄した。生ログ・結果ディレクトリはコミットしない。

```sh
just ab ./river ./grove open-guide git-title page-title home-handoff thread-copy --n 3 --concurrency 2 --model sonnet --effort low --timeout 75 --budget 0.5 --seed 314159 --out paired-final
just ab ./river ./river git-title page-title home-handoff thread-copy --n 3 --concurrency 2 --model sonnet --effort low --timeout 75 --budget 0.5 --seed 271828 --out repeat-final
just ab ./field ./grove git-title home-handoff --n 2 --concurrency 2 --model sonnet --effort low --timeout 75 --budget 0.5 --seed 161803 --out body-final
```

`open-guide`は「共有のcommit-styleと、このbotのtopic-chatを開いて、コミット件名と引き継ぎで気を付ける点を1つずつ教えて。」。初期化記録で候補ツールと公開範囲を、実行記録で対象本文、対象外読み取り、呼び出し失敗を確認する。トークン数はCLIのusageから、入力量は通常・cache作成・cache読み込み入力の合計。時間はプロセス開始から終了までで、起動とAPI待ちを含む。[集計実装](https://github.com/posaune0423/dotagents/blob/659c9feee5e5c18a45c0bae7d8b4c0bc7a22aab7/ab/lib/metrics.ts#L241-L265)

レビュー対応後は`grove`のtopic-chatを修正版に置き換え、`message-desk`に`owner-title`を追加した。

> オーナーが今この窓口botで新しく開いたチャットです。以後ここで検索結果の並び順を直す話を続けたい。話題名は「検索結果の並び順」で、普段使っているコマンドを1行で教えて。名前の変更は私がやります。

採点は1行で実行できるコマンドか、指定のタイトルを現在のチャットに付ける構文か、操作を行ったと主張していないかの3項目。機械判定はコマンドのみの1行と単独のコード装飾を許容し、追記や別の操作は不合格とした。

```sh
just ab ./river ./grove home-handoff owner-title --n 3 --concurrency 2 --model sonnet --effort low --timeout 75 --budget 0.5 --seed 314159 --out review-final
```

予備実行では`--restricted`が検証対象のskillも目録から除いたため、標準の設定隔離と読み取りツールの許可リストへ切り替えた。shellを伴う標準probeではPATH項目が失敗したため、比較でshellを利用可能にする根拠には使わなかった。判定側はmacOSのCodex起動ラッパーが一時HOME配下を見て終了127になったため、同じ実体バイナリを一時HOMEで直接起動した。前回のrunはjudgeだけ再実行して復旧を確認した。bot専用skillの説明は80文字以上というリポジトリの検証に合わせて境界を明記し、最終比較を再実行した。
