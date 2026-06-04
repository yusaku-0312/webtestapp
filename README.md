# CF Contact Site

Cloudflare Pagesにデプロイできる、問い合わせフォーム付きの小規模Webサイトテンプレートです。サイト本体はAstro、問い合わせ送信APIはCloudflare Pages Functions、保存先はCloudflare D1、Bot対策はCloudflare Turnstile、通知メールはResendを想定しています。

現時点では独自ドメインを使わず、Cloudflare Pagesが発行する `*.pages.dev` のURLで動作確認できる構成です。

## 技術スタック

- Astro
- TypeScript
- Cloudflare Pages
- Cloudflare Pages Functions
- Cloudflare D1
- Cloudflare Turnstile
- Resend API
- npm

## ローカル起動

依存関係をインストールします。

```bash
npm install
```

Astroの開発サーバーを起動します。

```bash
npm run dev
```

通常は `http://localhost:4321` でページを確認できます。`astro dev` はAstro本体の表示確認用です。Pages Functions、D1 Binding、Turnstileの実行確認はCloudflare Pages環境、またはWranglerのPagesローカル実行で確認してください。

ビルド確認は以下です。

```bash
npm run build
npm run check
```

## ページ構成

- `/`
- `/service`
- `/about`
- `/contact`
- `/thanks`
- `/privacy`
- `/api/contact`

`/api/contact` は `functions/api/contact.ts` のPages Functionsとして実装しています。

## Cloudflare Pagesへのデプロイ

Cloudflare Pagesのプロジェクトを作成し、Gitリポジトリを接続します。ビルド設定は以下です。

```txt
Framework preset: Astro
Build command: npm run build
Build output directory: dist
Root directory: /
```

デプロイ後は、例えば以下のようなPagesのテストURLで確認します。

```txt
https://cf-contact-site.pages.dev
```

`wrangler.toml` はローカル開発や設定の参考として含めています。Cloudflare Pagesの本番Bindingや環境変数は、Cloudflare Dashboard側で設定する運用でも問題ありません。

## D1データベース作成

WranglerでD1データベースを作成します。

```bash
npx wrangler d1 create cf-contact-site-db
```

作成後に表示される `database_id` を `wrangler.toml` の `database_id` に反映してください。

## D1マイグレーション適用

マイグレーションファイルは `migrations/0001_create_contacts.sql` です。

ローカルD1へ適用する場合:

```bash
npx wrangler d1 migrations apply cf-contact-site-db --local
```

Cloudflare上のD1へ適用する場合:

```bash
npx wrangler d1 migrations apply cf-contact-site-db --remote
```

## D1 Binding設定

Cloudflare PagesのDashboardで、対象プロジェクトのSettingsからD1 database bindingを追加します。

```txt
Binding name: DB
Database: cf-contact-site-db
```

`functions/api/contact.ts` は `env.DB` というBinding名でD1に保存します。SQLはPrepared Statementを使い、ユーザー入力をSQL文字列へ直接連結しません。

## Turnstile設定

Cloudflare TurnstileでWidgetを作成し、Site KeyとSecret Keyを取得します。

フロントエンド用のSite Key:

```env
PUBLIC_TURNSTILE_SITE_KEY=
```

Pages Functions用のSecret:

```env
TURNSTILE_SECRET_KEY=
```

`PUBLIC_TURNSTILE_SITE_KEY` はフォーム表示に使います。`TURNSTILE_SECRET_KEY` は `/api/contact` 側でSiteverify APIを呼び出すために使い、フロントエンドへ含めません。

## Resend設定

ResendでAPIキーを作成し、送信元メールアドレスを設定します。独自ドメインが未設定の場合は、Resendで利用可能な送信元を使ってください。

```env
RESEND_API_KEY=
CONTACT_TO_EMAIL=
CONTACT_FROM_EMAIL=
```

これらがすべて設定されている場合のみ、問い合わせ保存後に管理者へ通知メールを送信します。未設定の場合はD1保存のみ成功させます。メール送信に失敗した場合も、D1保存が成功していればユーザーには成功として返します。

## 必要な環境変数

`.env.example` を参考に設定してください。実際のSecret値はリポジトリにコミットしないでください。

```env
PUBLIC_TURNSTILE_SITE_KEY=
TURNSTILE_SECRET_KEY=
RESEND_API_KEY=
CONTACT_TO_EMAIL=
CONTACT_FROM_EMAIL=
```

Cloudflare Pagesでは、ProductionとPreviewそれぞれの環境変数を必要に応じて設定します。`TURNSTILE_SECRET_KEY` と `RESEND_API_KEY` はSecretとして扱ってください。

## 問い合わせAPIの仕様

`POST /api/contact` は `application/json` と `application/x-www-form-urlencoded` のみ受け付けます。

サーバー側で以下を実施します。

- HTTPメソッド検証
- Content-Type検証
- 入力値検証
- Turnstile Siteverify APIによるトークン検証
- 過剰なURLを含むmessageの拒否
- HTML特殊文字のエスケープ
- D1への保存
- Resendによる通知メール送信
- 汎用エラーレスポンスの生成

成功時:

```json
{ "ok": true }
```

失敗時:

```json
{
  "ok": false,
  "message": "送信に失敗しました。時間をおいて再度お試しください。"
}
```

内部エラーの詳細はレスポンスに含めず、`console.error` に記録します。

## セキュリティ上の注意点

- ブラウザ側のバリデーションだけに依存しないでください。
- Turnstileは必ず `/api/contact` 側で検証してください。
- `TURNSTILE_SECRET_KEY` と `RESEND_API_KEY` はコードに直書きしないでください。
- D1へのINSERTはPrepared Statementを使ってください。
- ユーザー入力は保存・通知前にエスケープしています。
- エラー詳細はユーザーに返しません。
- `consent` がない送信は拒否します。
- 本番運用時はCloudflare側のWAF、Rate Limiting、ログ監視も追加してください。

## 本番ドメイン接続後にやること

- Cloudflare Pagesに独自ドメインを接続する
- Turnstileの許可ドメインを本番ドメインに合わせる
- Resendの送信ドメインを認証する
- Cloudflare WAFとRate Limitingを設定する
- 問い合わせ通知先と送信元を本番用に切り替える
- プライバシーポリシーを実運用の内容に合わせて更新する
- 必要に応じて管理画面、問い合わせ一覧、ステータス管理を追加する
