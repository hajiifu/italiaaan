# Italiaaan

スキルが出力した JSON を投下して、Web Speech API でイタリア語を読み上げる Nuxt 4 アプリ。

Node 26.15.0 / pnpm 12.29.0（`package.json` の `devEngines.runtime` で pnpm が Node を自動で用意する）

```bash
pnpm install
pnpm dev
```

- JSON は貼り付け・ファイル選択・ドラッグ&ドロップで何回でも追加できる（localStorage に保存）
- 全 JSON を1つの配列にまとめ、`scene` ごとにグループ化
- 再生範囲は「1文 / シーン / 全体」、ループの on/off
- 画面の消灯は「常に点灯 / 再生中だけ点灯 / 自動消灯」から選べる（ヘッダーのバッジをタップで切り替え）
- バックグラウンド再生: タブが裏にある間だけ聞こえない音声をループさせ、Media Session でロック画面から操作

JSON のキー名の対応は `app/utils/normalize.ts` の `*_KEYS` で調整する。
サンプルは `samples/sample.json`。

## デプロイ（AWS Amplify Hosting）

`amplify.yml` で `nuxt generate` した静的ファイル（`.output/public`）を配信する。
