# Nimbus

**Private image hosting that runs entirely on Cloudflare.** Sign in with the identity provider you already use (Authentik, Keycloak, Okta and other OpenID Connect providers), drop in a screenshot, and get a link you can paste anywhere.

<p align="center">
  <img src="docs/landing.jpg" alt="Nimbus landing page" width="49%">
  <img src="docs/gallery.jpg" alt="Nimbus gallery with uploaded images" width="49%">
</p>

- **Upload in seconds**: drag and drop, paste from the clipboard, or pick several files at once.
- **Share anywhere**: copy a direct link, a short link, or ready-made Markdown, HTML and BBCode.
- **Keep some private**: make an image private and share it through links that expire on their own, or revoke them early.
- **Upload from your tools**: personal API keys work with ShareX, PicGo, Typora and anything that can send an HTTP request.
- **Fast everywhere**: images are stored in Cloudflare Images and delivered in the best format for each device.
- **Your accounts, your rules**: people sign in through your identity provider, and its groups decide how many images each person may keep.
- **Cheap to run**: one Worker, a D1 database and Cloudflare Images. Visitors who aren't signed in cost no Worker requests at all.

## How it works

```
Browser ──▶ Nimbus Worker  (your domain)
  │            /auth/*   sign in with your OpenID Connect provider
  │            /api/*    upload links, gallery, delete, API keys
  │            /api/v1/upload  uploads from other apps, with an API key
  │            /i/:slug  short link → image (or an expiring link to a private image)
  │
  └──▶ Cloudflare Images   file uploads go straight here, never through the Worker
```

The Worker hands the browser a one-time upload link, so file bytes from the browser never pass through your Worker. Uploads from other apps with an API key are the exception: the Worker receives the file and stores it in Cloudflare Images itself. D1 keeps users, sessions and a record of each image.

## What you need

- **A Cloudflare account** with:
  - Workers. The free plan is enough to start.
  - D1. The free plan is enough.
  - **Cloudflare Images with a paid storage plan.** This is what stores your images. See [Images pricing](https://developers.cloudflare.com/images/pricing/).
- **An OpenID Connect provider** that supports:
  - the authorization code flow
  - confidential clients (with a client secret)
  - ID tokens signed with RS256 or ES256 and published through a JWKS URL

  Most providers do this by default.
- **Node.js 22 or newer.**
- Optional but recommended: **a domain on Cloudflare**, so Nimbus and your images live at something like `images.example.com`.

## Set it up

### 1. Get the code

```bash
git clone https://github.com/sam13142023/nimbus.git
cd nimbus
npm install
cp wrangler.jsonc wrangler.local.jsonc
```

Edit **`wrangler.local.jsonc`** in the following steps. It's git-ignored, and every `npm run` command uses it when it exists, so your domain and IDs never end up in git. (You can edit `wrangler.jsonc` directly instead if you prefer.)

### 2. Create the Cloudflare resources

Log Wrangler in to your account:

```bash
npx wrangler login
```

Create the database, and paste the `database_id` it prints into your config:

```bash
npx wrangler d1 create nimbus-db
```

Create the tables:

```bash
npm run db:migrate
```

Then, in the Cloudflare dashboard:

1. Go to **Images → Hosted images → Delivery** and add a variant named **`thumb`**: width 320, height 320, fit **Cover**. It's used for gallery thumbnails. Nimbus also uses the default `public` variant.
2. Copy your **account hash** from **Images → Hosted images → Developer resources**. You'll need it in step 4.

### 3. Register Nimbus with your identity provider

Create an OpenID Connect application (sometimes called a client or provider) with these settings:

| Setting | Value |
|---|---|
| Client type | Confidential, with a client secret |
| Grant type | Authorization code (Nimbus always uses PKCE) |
| Redirect URI | `https://<your Nimbus address>/auth/callback` |
| Scopes | `openid email profile`, plus whatever your provider needs to include groups |
| Signing | RS256 or ES256 |
| Launch URL (optional) | `https://<your Nimbus address>/launch`, for a dashboard tile that signs people straight in |

Then create the groups that will be your tiers, for example `nimbus-admin`, `nimbus-paid` and `nimbus-free`, and add people to them.

<details>
<summary><b>Provider notes</b></summary>

Only Authentik has been tested end to end so far. The others follow each provider's documented setup; if something doesn't work, please open an issue.

- **Authentik** (tested): create an *OAuth2/OpenID Provider* (confidential), choose a signing key, and attach it to an application. The default `profile` scope already includes a `groups` claim. Set the authorization flow to *implicit consent* so people aren't asked to approve Nimbus every time.
- **Keycloak**: turn on *Client authentication*. Add a *Group Membership* mapper to the client's dedicated scope, with claim name `groups` and *Full group path* off. Or use realm roles with `OIDC_GROUPS_CLAIM` set to `realm_access.roles`.
- **Okta**: in the app's *Sign On* settings, add a groups claim named `groups` with a filter such as "starts with nimbus-". Add the `groups` scope to `OIDC_SCOPES` if your authorization server requires it.
- **Auth0**: Auth0 has no groups claim built in. Add a post-login Action that puts the user's roles in a namespaced claim, for example `https://nimbus/groups`, and set `OIDC_GROUPS_CLAIM` to that name.
- **Microsoft Entra ID**: the `groups` claim contains group *IDs*, not names, so use those IDs in `TIERS`. Or define app roles and set `OIDC_GROUPS_CLAIM` to `roles`.
- **Providers without groups** (for example Google): use a single tier with `"group": "*"`. ⚠️ That lets in **anyone** who can sign in to the provider, so only use it when the provider itself is restricted, such as a Google Workspace app limited to your organisation.

</details>

### 4. Configure Nimbus

Fill in the values marked `CHANGE ME` in your config:

| Setting | What to put there |
|---|---|
| `routes` / `workers_dev` | Your domain (recommended), or leave `workers_dev` on to use `nimbus.<you>.workers.dev` |
| `database_id` | From step 2 |
| `OIDC_ISSUER` | Your provider's issuer URL, the part before `/.well-known/openid-configuration` |
| `OIDC_CLIENT_ID` | From step 3 |
| `IMAGE_DELIVERY_BASE` | `https://imagedelivery.net/<account hash>`, or with a custom domain `https://<your domain>/cdn-cgi/imagedelivery/<account hash>` |
| `TIERS` | Your groups and image limits (see [Tiers](#tiers)) |

Optional settings are explained in [Configuration](#configuration).

### 5. Deploy

```bash
npm run deploy
```

Store the client secret as an encrypted Worker secret. It asks for the value:

```bash
npm run wrangler -- secret put OIDC_CLIENT_SECRET
```

### 6. Try it

Open your Nimbus address, click **Sign in**, and upload an image. If sign-in fails, Nimbus shows a short message, and the Worker logs in the Cloudflare dashboard (*Workers → nimbus → Logs*) say what the provider sent back.

To update later, pull the latest code and run `npm run deploy` again. If an update adds files to `migrations/`, run `npm run db:migrate` too.

## Tiers

Tiers decide who may use Nimbus and how many images each person may keep. Only the **number** of images is limited, because Cloudflare Images bills per stored image.

```jsonc
"TIERS": [
  { "group": "nimbus-admin", "name": "Admin", "maxImages": null, "admin": true },
  { "group": "nimbus-paid",  "name": "Paid",  "maxImages": 5000 },
  { "group": "nimbus-free",  "name": "Free",  "maxImages": 500 }
]
```

- **Order matters:** the first tier whose group the user belongs to wins.
- **`maxImages: null`** means unlimited.
- **`admin: true`** lets that tier see and delete everyone's images.
- **`"group": "*"`** matches every signed-in user.
- **A user in none of the groups** can't sign in.
- **Uploads in progress** count toward the limit, so it can't be dodged. An upload that fails in the browser gives its slot back at once; one abandoned some other way (a closed tab) is cleared within an hour by the cron job.
- **Files over 10 MB** are turned away in the browser before they take a slot, since Cloudflare Images won't accept them.

Group membership is read at every sign-in, and sessions last 24 hours. Removing someone from all tier groups also ends their other open sessions the next time they sign in.

## Pages

| Path | What it does | Worker requests |
|---|---|---|
| `/` | Landing page with a short introduction and a sign-in button. People who have signed in before go straight to their gallery | None for new visitors (it's a static file) |
| `/launch` | Signs in automatically. Use it as the Launch URL of a dashboard tile in your provider | The sign-in round trip |
| `/signed-out` | Where **Sign out** leads. Never signs you back in by itself | None |
| `/i/<slug>` | Short link that redirects to the full-size image | One |
| `/i/<token>` | Expiring link to a private image (see [Private images](#private-images)) | One |

## Private images

Open an image and choose **Make private**. From then on:

- Its direct link, short link and every link copied before stop working. Cloudflare Images only serves it through URLs that Nimbus signs.
- You make links for it in the same dialog, each lasting 1 hour, 1 day, 7 days, 30 days or a year. Copy one as a plain link, Markdown, HTML or BBCode.
- A link stops working when it expires or when you **Revoke** it. A revoked link can keep working for up to a minute where a browser cached it.
- You still see it in your gallery, marked with a lock.

Each link redirects to an image URL signed by Cloudflare Images for at most an hour, so someone who kept that address loses access within an hour of the link ending. **Make public** turns the image back into a normal one and deletes its private links. Admins can do all of this for anyone's images. An image can have up to 50 live links.

Nothing extra to set up: the Images binding signs URLs with your account's default signing key, which Cloudflare creates for you (*Images → Hosted images → Keys*). Signed URLs are served from `imagedelivery.net`, even when `IMAGE_DELIVERY_BASE` uses your own domain.

Images uploaded from other apps before private images existed were stored under an ID Nimbus chose, and Cloudflare Images can't make those private. Upload such an image again to make it private.

## Upload from other apps

Each person can create personal API keys under **API keys** at the top of their gallery, and use them to upload from other apps. The dialog has ready-made setup for:

- **ShareX**: download a `.sxcu` file and open it.
- **PicGo**: install the `web-uploader` plugin and copy in four values.
- **Typora**: paste a custom upload command (macOS and Linux), or upload through PicGo.

A key is shown once, when it is created. It can only upload to its owner's account, within their tier's limit. It can't list or delete images. Revoke a key at any time in the same dialog. Each person can have up to 20 keys.

For anything else, send the image to `POST /api/v1/upload`:

```bash
curl -H "Authorization: Bearer nmb_..." -F "file=@screenshot.png" https://<your Nimbus address>/api/v1/upload
```

| | |
|---|---|
| Key | `Authorization: Bearer <key>`, or `X-API-Key: <key>` |
| Body | `multipart/form-data` with the image in a field named `file` (any file field works), or the raw image with an `image/*` content type (add `?filename=name.png` to keep a name) |
| Files | JPEG, PNG, GIF, WebP, SVG, HEIC or AVIF, up to 10 MB |
| Response | JSON with `url`, `shareUrl`, `thumbUrl`, `markdown`, `id`, `slug`, `filename` and `createdAt`. Add `?format=url` to get only the URL as plain text |
| Errors | JSON `{ "error": "..." }` with status 401 (missing, invalid or revoked key), 403 (at the image limit, or no longer in a tier group), 413 (too large) or 415 (not an image) |

A key keeps the access its owner had at their last sign-in: Nimbus reads group membership only when someone signs in. To cut off someone's keys right away, remove them from your tier groups and have them sign in once, or delete their keys from D1.

## Configuration

All settings live in `vars` in your Wrangler config, except the client secret.

| Setting | Required | Default | Description |
|---|---|---|---|
| `OIDC_ISSUER` | yes | | Issuer URL of your provider |
| `OIDC_CLIENT_ID` | yes | | Client ID |
| `OIDC_CLIENT_SECRET` | yes | | Client secret, stored as a Worker secret, not in `vars` |
| `OIDC_SCOPES` | no | `openid email profile` | Scopes requested at sign-in |
| `OIDC_GROUPS_CLAIM` | no | `groups` | Claim with the user's groups or roles. Nested paths (`realm_access.roles`) and URL claims (`https://example.com/groups`) work too. If the ID token doesn't have it, Nimbus checks the userinfo endpoint |
| `IMAGE_DELIVERY_BASE` | yes | | Base URL for image links (see step 4) |
| `FULL_VARIANT` | no | `public` | Images variant used for full-size links |
| `THUMB_VARIANT` | no | `thumb` | Images variant used for gallery thumbnails |
| `TIERS` | yes | | See [Tiers](#tiers) |

Nimbus sends the client secret the way your provider says it supports (HTTP Basic or form field), so there's nothing to choose there.

## Local development

```bash
cp .dev.vars.example .dev.vars   # then add your client secret
npm run db:migrate:local
npm run dev                      # http://localhost:5173
```

Add `http://localhost:5173/auth/callback` as a second redirect URI in your provider.

Locally, Wrangler simulates Cloudflare Images offline, so nothing is uploaded or billed. With `IMAGE_DELIVERY_BASE=local` (already set in `.dev.vars.example`) the gallery shows those local images. To use your real Images account instead, add `"remote": true` to the `images` binding.

## Security

- **Sign-in** uses the authorization code flow with PKCE, `state` and `nonce`. ID tokens are verified against your provider's published keys, including the issuer and audience.
- **API keys** are 256-bit random tokens starting with `nmb_`. Only a SHA-256 hash is stored in D1, next to the first few characters so people can tell keys apart.
- **Private links** are 128-bit random tokens with an expiry, stored in D1. A private image requires signed URLs in Cloudflare Images, so its plain delivery URL doesn't work.
- **Sessions** use a random token in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie. Only a SHA-256 hash of the token is stored in D1.
- **Cross-site requests** that change data are rejected.
- **Quota checks** happen in a single database statement, so parallel uploads can't go past a limit.
- **The client secret** is a Worker secret, never part of the code or the config file.
- **The `nimbus_hint` cookie** contains no secret. It only tells the landing page that this browser has signed in before.

## Roadmap

- [x] API keys for PicGo, ShareX and Typora
- [x] Private images shared through signed, expiring links
- [ ] Albums

## License

[MIT](LICENSE)
