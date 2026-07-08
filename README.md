# 筋トレログ

スマホChromeで使う筋トレ記録PWA。記録は「トレ終了・保存」でGitHubのプライベートリポジトリ `Shoichiiriya/training-data` の `data.json` にコミットされる（＝Claude Codeから即読める）。

- アプリ: https://shoichiiriya.github.io/training-log/ （GitHub Pages、mainにpushで自動デプロイ）
- データ: `gh api repos/Shoichiiriya/training-data/contents/data.json --jq .content | base64 -d`

## 構成

サーバーなしの静的PWA。スマホがGitHub Contents APIに直接コミットする。

- `index.html` / `app.js` / `style.css` — vanilla JS SPA（ビルドなし）
- `sw.js` — network-first キャッシュ（オフラインでも起動する）
- 入力中の下書きは localStorage（`tl_draft`）に常時保存。ジム内の電波切れでも消えない
- 「トレ終了・保存」時に GET→マージ→PUT。同日複数回はセット追記マージ

## data.json スキーマ

```json
{
  "parts": ["胸", "背中", ...],
  "exercises": [{"id": "e1", "name": "ベンチプレス", "part": "胸"}],
  "workouts": {
    "2026-07-08": {
      "entries": [{"exerciseId": "e1", "sets": [{"w": 55, "r": 10, "memo": "任意"}]}]
    }
  }
}
```

RM計算: `w × (1 + r/40)`（O'Conner式）。総負荷量: `Σ w×r`。

## 初期設定（スマホ側・1回だけ）

1. https://github.com/settings/personal-access-tokens/new で Fine-grained PAT を作成
   - Repository access: **Only select repositories → training-data**
   - Permissions: **Contents → Read and write**
   - 有効期限は最長（切れたら再発行して設定画面で貼り直し）
2. スマホChromeでアプリを開く → 設定タブ → PAT と `Shoichiiriya/training-data` を入力 → 保存して同期テスト
3. Chromeメニュー →「ホーム画面に追加」でアプリ化
