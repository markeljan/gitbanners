# GitHub App credentials

GitBanners reads public GitHub data with a server credential. A personal access
token (`GITHUB_TOKEN`) shares the owner's 5,000 requests/hour with everything
else they do on GitHub, so busy banner traffic can lock the owner out of their
own account. A GitHub App installation token has its own rate limit (at least
5,000 requests/hour per installation, plus GraphQL points), separate from any
person.

When all three `GITHUB_APP_*` variables are set the server uses the app
(`src/lib/github/app-auth.ts`). The installation token is cached in each
function instance until five minutes before it expires (tokens live one hour).
If the app cannot issue a token, the server falls back to `GITHUB_TOKEN`, so
keep it set until the app is confirmed working.

## Create the app (about five minutes, in GitHub's UI)

1. Open https://github.com/settings/apps/new (or the organization's
   Settings > Developer settings > GitHub Apps > New GitHub App).
2. **GitHub App name**: for example `gitbanners-data`. **Homepage URL**:
   `https://gitbanners.com`.
3. **Webhook**: uncheck **Active**. No callback URL, no setup URL.
4. **Permissions**: Repository permissions > **Metadata: Read-only** (always
   on) and **Contents: Read-only**. Account permissions: none. Organization
   permissions: none. Nothing else.
5. **Where can this GitHub App be installed?** "Only on this account".
6. Create the app. Note the **App ID** on the next page.
7. **Private keys** > **Generate a private key**. A `.pem` file downloads.
8. **Install App** (left sidebar) > Install on your account > choose
   **Only select repositories** > pick `gitbanners` (the Pro repository, so
   the stargazer check can read it). Public data of every other account and
   repository is readable by any installation token.
9. The browser now shows `https://github.com/settings/installations/<number>`.
   That number is the **installation ID**.

## Add the variables to Vercel

Project gitbanners > Settings > Environment Variables, Production and Preview,
type **Sensitive**:

| Name                         | Value                                                     |
| ---------------------------- | --------------------------------------------------------- |
| `GITHUB_APP_ID`              | the App ID from step 6                                    |
| `GITHUB_APP_INSTALLATION_ID` | the number from step 9                                    |
| `GITHUB_APP_PRIVATE_KEY`     | the whole `.pem` file (newlines, `\n` or base64 all work) |

Or from a terminal (the value is read from the file, never typed):

```sh
vercel env add GITHUB_APP_ID production
vercel env add GITHUB_APP_INSTALLATION_ID production
vercel env add GITHUB_APP_PRIVATE_KEY production --sensitive < ~/Downloads/gitbanners-data.*.private-key.pem
```

Redeploy. Then delete the `.pem` file from your downloads.

## Check it works

- Runtime logs show no `[github] app token unavailable` warnings.
- `gh api rate_limit` for your personal account stops dropping when banners
  are drawn.
- Once confirmed, `GITHUB_TOKEN` can be removed or replaced with a token of a
  separate bot account, and the old personal token revoked.
