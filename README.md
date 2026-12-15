# Italiaaan

Gemini のスキル「Playscript PDF to JSON」が戯曲 PDF から作った JSON を投下して、Web Speech API で読み上げる Nuxt 4 アプリ。

Node 26.15.0 / pnpm 12.29.0（`package.json` の `devEngines.runtime` で pnpm が Node を自動で用意する）

```bash
pnpm install
pnpm dev
```

## 入力

スキルが出力した JSON の中身（`[ … ]`）を貼るか、JSON ファイルをドロップする。追加した順に後ろへつなげる。
Gemini の返答をまるごと貼った場合は JSON の部分だけを読む。

```ts
interface Block {
  scene?: string                        // なければ直前のシーンを引き継ぐ
  kind: 'dialogue' | 'stageDirection'
  content: string
  speaker?: string                      // dialogue のとき
}
```

- 返答に「処理範囲: 1-10ページ / 全42ページ」があればページ順に並べる。同じ範囲を貼り直すと置き換え、抜けているページを表示する
- 貼ったデータは localStorage に保存
- サンプル: `samples/gemini-reply-1-10.md`（返答をまるごと）, `samples/11-20.json`（JSON の中身だけ）

## 再生

- 再生範囲は「1ブロック / シーン / 全体」、ループの on/off
- 読み上げは常に日本語。速さは 0.5 / 0.75 / 0.85 / 1 / 1.25 / 1.5 / 2
- 声は日本語の声の先頭（例: Kyoko）を全員で使い、登場人物は声の高さで分ける（差は なし/小/中/大）。ト書き・話者名は高さそのまま
- Eddy などの Eloquence 系の声は文脈で語を読み飛ばすので、他に日本語の声がなければ使わない
- 話者名の読み上げは on/off できる（同じ話者が続くときは繰り返さない）
- 長いセリフは文の切れ目で分けて読む（Chrome で途中で切れるのを避ける）
- 画面の消灯は「常に点灯 / 再生中だけ点灯 / 自動消灯」から選べる
- バックグラウンド再生: タブが裏にある間だけ聞こえない音声をループさせ、Media Session でロック画面から操作

## デプロイ（AWS Amplify Hosting）

`amplify.yml` で `nuxt generate` した静的ファイル（`.output/public`）を配信する。
