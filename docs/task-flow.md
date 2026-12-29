# Task flow diagram export and logo sources

Edit [task-flow.drawio](./task-flow.drawio) and export both themes from the repository root with the draw.io Desktop CLI. The published images were generated with draw.io Desktop 32.8.0 and Hiragino Sans.

```sh
drawio --export --theme light --width 1280 --output docs/task-flow.png docs/task-flow.drawio
drawio --export --theme dark --width 1280 --output docs/task-flow-dark.png docs/task-flow.drawio
```

GitHub uses `#gh-light-mode-only` and `#gh-dark-mode-only` on the README's image links to select the right image. Open the repository links from the diagram in draw.io or from the links below the diagram in the README.

## Logo sources and usage terms

- Orca's [official blue app icon](https://github.com/stablyai/orca/blob/d2086eb0e6e33eb378242d762446666827cfd560/resources/app-icons/orca-blue.png) is embedded at 96 × 96 px. The copyright and permission notices from the [upstream MIT license](https://github.com/stablyai/orca/blob/d2086eb0e6e33eb378242d762446666827cfd560/LICENSE) appear below.
- Slack's official logo is available from its [media kit](https://slack.com/intl/ja-jp/media-kit). The [Slack Brand Terms of Service](https://slack.com/intl/ja-jp/terms-of-service/slack-brand) restrict distribution and publication of the logo. The [Salesforce guidelines](https://www.salesforce.com/company/legal/tmcusageguidelines/) allow certain product integration and compatibility diagrams. Permission to include the logo in the published PNGs could not be confirmed for this workflow diagram, so the Slack thread uses a text label. The [README trademark notice](../README.md#trademarks) follows the wording for international use.

## Orca MIT license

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
