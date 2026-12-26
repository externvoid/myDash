# uv-dash

Dash アプリ風の完全オフライン **Apple API Reference DocSets Viewer** です。  
`appleref-mcp` の Docset 読み込みロジックを移植・拡張し、ローカルの `Apple_API_Reference.docset` から直接読み込んでブラウザ上で表示します。

## 特徴

- **外部依存は `brotli` のみ**（HTTP サーバーは Python 標準ライブラリ `ThreadingHTTPServer`、フロントエンドは依存ゼロの HTML/CSS/JS）
- **Dash 風 3 ペイン UI**:
  - 左サイドバー: フレームワーク一覧・フレームワーク内シンボルブラウザ（`›`）・インクリメンタル検索・ブックマーク・閲覧履歴
  - 中央ペイン: タブ表示（通常クリックで現在タブ置換、`⌘Click` / `Ctrl+Click` で新タブ）・DocC RenderJSON のリッチ HTML 表示（宣言/コードのシンタックスハイライト、型リンク、コピーボタン、Aside、テーブル、Relationships、Topics 内絞り込み、See Also）
  - 右サイドバー: **On This Page** 目次（スクロール追従）
- **Swift / ObjC 切り替え**（片方にしか無いページは自動フォールバック表示）
- **ライト / ダーク / システム自動テーマ切り替え**
- **キーボードショートカット**: `⌘K` / `/` 検索、`↑` `↓` `Enter` 選択、`⌘[` `⌘]` 戻る/進む、`⌘B` サイドバー開閉、`swiftui:List` のようなフレームワーク指定検索

## 起動方法

```bash
uv run uv-dash
```

uv-dashスクリプトは`.venv/bin`に配置されている。

オプション:

```bash
uv run uv-dash --port 8765 --no-browser --docset /path/to/Apple_API_Reference.docset
```

`--docset` を省略した場合は `APPLEREF_DOCSET` 環境変数や Dash の標準パス（`~/Library/Application Support/Dash/DocSets/Apple_API_Reference/Apple_API_Reference.docset`）を自動探索します。

## 構成

- `src/uv_dash/docset.py`: `Apple_API_Reference.docset` の読み取り・検索・brotli 展開
- `src/uv_dash/server.py`: ローカル HTTP サーバー & JSON API
- `src/uv_dash/static/`: オフライン Web UI（`index.html`, `styles.css`, `app.js`）
