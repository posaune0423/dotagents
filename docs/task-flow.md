# タスク分配図の書き出しとロゴの出典

[task-flow.drawio](./task-flow.drawio)を編集し、リポジトリのルートでdraw.io DesktopのCLIを使って両テーマを書き出します。書き出しにはdraw.io Desktop 32.8.0とHiragino Sansを使いました。

```sh
drawio --export --theme light --width 1280 --output docs/task-flow.png docs/task-flow.drawio
drawio --export --theme dark --width 1280 --output docs/task-flow-dark.png docs/task-flow.drawio
```

GitHubのREADMEでは画像リンクの`#gh-light-mode-only`と`#gh-dark-mode-only`で表示を切り替えます。図内のリポジトリへのリンクはdraw.ioで開けます。READMEでは図の直下に同じリンクを置いています。

## ロゴの出典と利用条件

- Orcaには[公式の青いアプリアイコン](https://github.com/stablyai/orca/blob/d2086eb0e6e33eb378242d762446666827cfd560/resources/app-icons/orca-blue.png)を使用しています。96×96pxに縮小して図に埋め込んでいます。[配布元のMITライセンス](https://github.com/stablyai/orca/blob/d2086eb0e6e33eb378242d762446666827cfd560/LICENSE)の著作権表示と許諾文を下に掲載します。
- Slackの公式ロゴは[メディアキット](https://slack.com/intl/ja-jp/media-kit)から参照できます。[ブランド利用条件](https://slack.com/intl/ja-jp/terms-of-service/slack-brand)はロゴの配布や公開を制限しています。[Salesforceのガイドライン](https://www.salesforce.com/company/legal/tmcusageguidelines/)には製品統合や互換性を説明する図での条件付き許諾があります。今回の公開図の用途について、完成PNGへの掲載を認める根拠を確認できなかったため、Slackスレッドをテキストで示しています。国際利用向けの商標表記は[README末尾](../README.md#商標)にあります。

## OrcaのMITライセンス

```text
MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
