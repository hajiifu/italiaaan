# Italiano Speaker

スキルが出力した JSON を投下して、Web Speech API でイタリア語を読み上げる Nuxt 4 アプリ。

```bash
pnpm install
pnpm dev
```

- JSON は貼り付け・ファイル選択・ドラッグ&ドロップで何回でも追加できる（localStorage に保存）
- 全 JSON を1つの配列にまとめ、`scene` ごとにグループ化
- 再生範囲は「1文 / シーン / 全体」、ループの on/off
- タブ表示中は Wake Lock で画面を消灯させない
- バックグラウンド再生: 無音に近い音声をループさせ、Media Session でロック画面から操作

JSON のキー名の対応は `app/utils/normalize.ts` の `*_KEYS` で調整する。
サンプルは `samples/sample.json`。
