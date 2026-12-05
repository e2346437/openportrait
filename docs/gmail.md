# Sending email with Gmail

OpenPortrait can send your studio's email through your own Gmail or Google Workspace account instead of an SMTP server and app password. Messages come from your address and appear in that account's **Sent** folder.

It asks Google for one permission only: **send email on your behalf** (`gmail.send`). It can't read, search or delete anything in your mailbox.

The same steps are in the app under **Settings > Email > Gmail**. This page is the reference version, with the Google screens.

## Before you start

- A **public address** for your studio (**Settings > Internet access**). Google sends you back to it after you sign in.
- A Google account to send from. A free Gmail account works.
- About ten minutes. You do this once.

You use your own Google Cloud project, so no one else's servers sit between you and Google. If you already connected Google Calendar, you can reuse the same project and client: enable the Gmail API, add the `gmail.send` scope, and add the Gmail redirect address from step 4.

## Setup

### 1. Create a project and turn on the Gmail API

1. Open [console.cloud.google.com/projectcreate](https://console.cloud.google.com/projectcreate). Name the project (for example `OpenPortrait Email`) and click **Create**.

    ![Naming the new Google Cloud project, then clicking Create](img/gmail-1-new-project.png)

2. Open the [Gmail API page](https://console.cloud.google.com/apis/library/gmail.googleapis.com) for that project and click **Enable**.

    ![The Gmail API page with the Enable button](img/gmail-2-enable-api.png)

### 2. Set up the consent screen

Open **Google Auth Platform** in the console (older consoles call it **APIs & Services > OAuth consent screen**). If it asks you to get started, fill in the app information and choose **External**.

1. **Branding.** Enter an app name (for example `OpenPortrait`) and your email as the support address.

    ![Branding page with the app name and support email](img/gmail-3-app-info.png)

2. **Audience.** Choose **External**.

    ![Audience step with External selected](img/gmail-4-audience.png)

3. **Data Access.** Click **Add or remove scopes**, filter for `gmail.send`, tick **Send email on your behalf**, and click **Update**, then **Save**. Pick `gmail.send`, not `gmail.send.self`, which only sends to yourself.

    ![Ticking the gmail.send scope](img/gmail-5-scope.png)

4. **Branding, again.** Google won't let you publish until the app has a **home page**, a **privacy policy link** and an **authorized domain**. Use your studio's website, or any public page you control, and the domain it's on. Add your developer contact email and click **Save**.

    ![Home page, privacy policy link and authorized domain filled in](img/gmail-6-branding-links.png)

    The domain of your studio's address, used in step 3, is added to the authorized domains automatically when you create the client.

5. **Audience.** Click **Publish app**, then **Confirm**, so the status reads **In production**.

    ![The Push to production confirmation](img/gmail-7-publish.png)

    This step matters. While an app is in **Testing**, Google expires the sign-in every 7 days and email stops until you reconnect. Publishing an app for your own use doesn't need Google's review. Google shows "Your app requires verification" and an **unverified app** warning when you sign in. Both are expected: choose **Advanced > Go to OpenPortrait**. An unverified app is limited to 100 users, which is plenty for one studio.

### 3. Create the credentials

1. Open **Clients > Create client**.
2. Application type **Web application**. Name it `OpenPortrait Gmail`.
3. Under **Authorized redirect URIs**, add the address shown in **Settings > Email > Gmail**. It looks like `https://your-studio-address/api/studio/gmail/callback`. It must match exactly, with `https://` and no trailing slash.
4. Click **Create**.

    ![The OAuth client form with the redirect URI and the Create button](img/gmail-8-client.png)

5. Google shows the **Client ID** and **Client secret** once. Copy both now. The secret can't be shown again; if you lose it, create a new one on the Clients page.

New settings can take 5 minutes to a few hours to take effect.

### 4. Connect

In **Settings > Email**, choose **Gmail** (1), paste the client ID and secret, and click **Save**. Make sure the client ID is the one from the client you created in step 3, not one left over from an earlier project. Then click **Connect Gmail** and sign in with the account you want email to come from.

Google shows an **unverified app** notice. This is expected for your own app: choose **Advanced**, then continue. On the next screen, **tick Send email on your behalf** (1) and click **Continue** (2). The box starts unticked, and without it OpenPortrait can't send.

![Google's permission screen: tick Send email on your behalf, then Continue](img/gmail-10-google-consent.png)

You're sent back to **Settings > Email**, which now reads **Connected** (2) with the address it will send from. Click **Send a test email** (3) to check it. The test goes to that address.

![Settings > Email with Gmail selected, connected, and the test email button](img/gmail-9-email-settings.png)

The Gmail redirect address ends in `/api/studio/gmail/callback`. It is different from Google Calendar's (`/api/studio/google/callback`), so if you use both, add both under **Authorized redirect URIs**.

## Choosing which account sends

**Settings > Email** has a **Send email with** choice: Gmail, an SMTP server, and Microsoft 365 when the Pro add-on is connected. Email goes out through the one you choose and nowhere else. If the chosen account isn't connected, nothing is sent and Settings says so; OpenPortrait never quietly switches to another account.

## Troubleshooting

| What you see | What it means and what to do |
|---|---|
| `redirect_uri_mismatch` on Google's page | The redirect address in Google Cloud doesn't exactly match the one in Settings, or the client ID saved in Settings belongs to a different client than the one you added the address to. Copy the address again, and check the client ID in Settings matches the client on Google's **Clients** page. New settings can also take a few minutes to apply. |
| "Gmail wasn't given permission to send email" | You unticked the send permission on Google's screen. Connect again and leave it ticked. |
| Connection works for a week, then "Reconnect needed" | The app is still in **Testing**. Publish it (step 2, part 5), then reconnect. |
| "The Gmail API isn't turned on for your Google Cloud project" | Enable it (step 1, part 2), wait a minute, and try again. |
| Google says the app is blocked or needs verification | You may have added a scope other than `gmail.send`. Remove it under **Data Access**. |
