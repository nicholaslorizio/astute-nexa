# Single sign-on and directory sync (Pro)

A workspace on Nexa Pro can connect to the company's identity provider, so:

- **Single sign-on:** people sign in with their work account through the provider, using
  OpenID Connect. The sign-in page shows a **Sign in with your work account** button (an owner
  can rename it).
- **Directory sync:** the provider adds, changes, turns off and removes people in Nexa, and keeps
  groups, using SCIM 2.0. One group can be picked to make its members admins.

Both work with any identity provider that supports OpenID Connect and SCIM 2.0. They are set up
separately, and either one works without the other. Only an **owner** can change them; admins
can see the settings.

## Before you start: `NEXA_SECRET_KEY`

Whoever runs the Nexa server sets this once. Nexa uses it to lock each workspace's client secret
before saving it, so the secret is never kept in plain text (on the cloud host, workspaces are
backed up to GitHub).

1. Make a long random value, for example with `openssl rand -base64 32`.
2. Add it as `NEXA_SECRET_KEY` (in Render: the service, then **Environment > Add Environment
   Variable**), and redeploy.
3. Keep it the same from then on. If it changes, owners have to enter their client secret again.

A self-hosted Nexa started from the download makes its own key in its data folder
(`secret.key`), so this step is only needed on hosted servers. Set `NEXA_PUBLIC_URL` (the
`https://` address people open) too, so the sign-in address Nexa gives your provider is right.
On Render, `RENDER_EXTERNAL_URL` is used when it isn't set.

## Single sign-on

1. In Nexa, open **Admin console > Single sign-on and directory sync**. Copy the
   **Sign-in redirect URI**. It looks like
   `https://your-nexa-address/w/<workspace>/auth/sso/callback` on the cloud host.
2. In your identity provider, add a new application:
   - type: **OpenID Connect** (OIDC), **web application**, with the **authorization code** flow
   - sign-in redirect URI: the address from step 1
   - scopes: `openid`, `email` and `profile`
   - optional: the **Sign-in start address** from Nexa as the app's start or login address, so
     people can open Nexa from the provider's app list
   - assign the people or groups who should be able to use Nexa
3. Copy three things from the provider back into Nexa:
   - **Issuer address**: the provider's OpenID Connect issuer. Nexa reads
     `<issuer>/.well-known/openid-configuration` from it, so it must match what that page calls
     itself exactly.
   - **Client ID** (also called application ID)
   - **Client secret**
4. Enter the **email domains** people sign in with, such as `yourcompany.com`. Only those
   addresses can use single sign-on in this workspace.
5. Choose:
   - **Give an account to anyone your provider lets in** (on by default): someone the provider
     lets in who has no account yet gets one as a member. Turn it off to let in only people
     who already have an account here, or an invite.
   - **Require it for these domains**: people on those domains can no longer sign in with a
     password, Google or Apple, or make an account with a password. **Owners always keep their
     password**, so a broken setup can't lock everyone out.
6. Press **Turn on single sign-on**. Nexa checks the issuer address before saving. Try the button
   in a private window before you sign out.

What Nexa checks on every sign-in: the provider's signature on the ID token (with the keys the
provider publishes), that the token is from your issuer and for your client ID, that it hasn't
expired, and that it answers this sign-in (state, nonce and PKCE). The email comes from the
token's `email` claim, or `preferred_username` or `upn` when that is an email address. A token
that says the email isn't verified is refused.

If a workspace leaves Pro, people can still sign in through a provider that was already set up,
but the settings can't be changed until it's back on Pro.

## Directory sync

1. In Nexa, open **Admin console > Single sign-on and directory sync** and press
   **Turn on and make a token**. Copy the token now: it is shown only once.
2. In your identity provider, turn on **SCIM 2.0 provisioning** for the Nexa application:
   - SCIM base URL (also called tenant URL or connector URL): the **SCIM base URL** Nexa shows,
     ending in `/scim/v2`
   - authentication: **bearer token** (also called HTTP header or OAuth bearer token), with the
     token from step 1
   - unique identifier for people: their **email** (`userName`)
   - actions to allow: create, update and deactivate people, and push groups if you want admins
     to come from a group
3. Test the connection in the provider, then start provisioning.

What it does:

- **New people** join as members, in the general and random channels, with no password. They sign
  in with single sign-on, so set that up too. Each one counts toward the workspace's seats like
  anyone else.
- **Changes** to name, email and job title come across.
- **Turning someone off** (deactivating) signs them out everywhere and stops them signing in.
  Turning them back on restores them.
- **Removing someone** (deleting) removes them and their data, as **Remove** in the admin console
  does.
- **Groups** come across with their members. Under **Members of this directory group are admins**,
  an owner can pick one; its members become admins, and go back to members when they leave it.
  Owners are never changed by the directory, and the last owner can't be turned off or removed.

Make a new token any time with **Make a new token**: the old one stops working at once. **Turn off**
stops sync; everyone keeps their account.

Every change the directory makes is written to the activity log.

### What the SCIM endpoint supports

- `GET/POST /Users`, `GET/PUT/PATCH/DELETE /Users/{id}`
- `GET/POST /Groups`, `GET/PUT/PATCH/DELETE /Groups/{id}`
- filters: `userName eq`, `externalId eq`, `emails eq` and `emails[type eq "work"].value eq`
  for people; `displayName eq` and `externalId eq` for groups
- paging with `startIndex` and `count` (up to 200), and `excludedAttributes=members` on groups
- `GET /ServiceProviderConfig`, `/ResourceTypes` and `/Schemas`
- PATCH with or without a `path`, operation names in any case, and `"True"`/`"False"` as text
- no bulk, sorting or ETags
