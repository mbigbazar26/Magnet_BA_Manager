# BigBazar Messaging Desk

For the Render Free + Neon testing deployment, follow [DEPLOY_RENDER_NEON.md](DEPLOY_RENDER_NEON.md). The Windows launcher continues to run the local version; the cloud service uses `npm run start:cloud`.

## Bulk contact import and offers consent

Open **Contacts > Import contacts** to upload a UTF-8 `.csv` or an Excel `.xlsx` workbook (up to 5 MB and 5,000 contacts). The first row must contain column headers. Select the worksheet for a workbook, map the name and phone columns, and choose one or more contact groups. A contact can belong to multiple groups. `.xls` files must first be saved as `.xlsx`.

For example:

```csv
name,phone
Example Customer,+919876543210
Second Customer,+919876543211
```

Format Excel phone columns as Text to preserve country codes and leading digits. Explicit `+country-code` numbers are preserved. The default country code starts at `91`; change or clear it for your source file. Indian ten-digit mobile numbers are expanded with `+91`. Scientific notation, formula cells and invalid phone numbers are rejected rather than guessed.

Select **Check schema and preview** before saving. The preview shows new contacts, existing contacts, repeated phone numbers and invalid rows, with the first 20 valid rows and up to 100 row errors. Duplicate phone numbers within a file use the first valid row. A repeat import does not create duplicate contacts or group memberships. Select **Skip contacts already saved** to import only new contacts. By default, existing contacts retain their names, group memberships and consent choices, and newly selected groups are added. New contacts begin as **Awaiting response**. Uploads are processed in memory and do not send WhatsApp messages or retain the original file.

The Contacts filters show **Awaiting response**, **Opted in** and **Opted out**, and can be combined with a group filter. A contact's category follows their consent status across all groups.

Contacts belong to exactly one of three built-in automatic groups:

- **Opted-in customers**: customers who agreed to offers.
- **Opted-out customers**: customers who declined, replied STOP or unsubscribed.
- **Awaiting response**: newly imported contacts or customers without a recorded consent choice.

A Yes reply moves the customer to Opted-in customers; a No reply, STOP or UNSUBSCRIBE moves them to Opted-out customers. Manual consent changes move them too. Existing contacts are categorized on upgrade, and groups with these names are adopted without changing their IDs. Custom groups and their memberships are preserved. The three groups display an **Automatic** badge and are managed through consent rather than manual membership or deletion.

In **Compose > A contact group**, select **Opted-in customers** to reach everyone currently opted in with one approved template. Select **Awaiting response** with the **Initial opt-in request** purpose for the configured initial template. Opted-out customers are excluded from sends. Each send rechecks consent, including if a customer opts out during a group campaign. The groups update through a PostgreSQL trigger in the same transaction as the consent change, so this works for webhook replies, manual updates and future import paths. Deployment applies `20261127010000_automatic_opted_in_group` and `20261127020000_automatic_consent_groups`; local and hosted databases each need these migrations.

In **Templates → Initial opt-in message and reply rules**, select the existing approved initial template and map its reply buttons. For `offers_optin_template` in Malayalam, the mapping is:

- Button 1, **I would not like to receive offers**: **Opted out**.
- Button 2, **I would like to receive offers**: **Opted in**.

Save the reply rules. In **Compose**, choose **Initial opt-in request** to send that configured template to a contact or group before offers consent. A contact does not need to be opted in to receive the initial request. Contacts who have explicitly opted out are excluded until fresh permission is recorded. Use contacts who have agreed to be contacted. Normal template/offer sends continue to require opted-in status. Group sends display the eligible count and skip ineligible members.

Incoming quick-reply buttons automatically update contact status when the signed Meta `messages` webhook reaches this app. Unanswered or unrelated responses leave contacts awaiting. `Yes, Send Offers` opts a contact in when they reply to a recognized opt-in request. `STOP`, `UNSUBSCRIBE` and `Stop Promotions` withdraw consent even without an opt-in request. Add other exact phrases in the optional fields, one per line. The handler associates consent replies with the original message and sender, stores consent-change events, ignores duplicate callbacks, and prevents older replies from overriding newer choices. For events sharing the same timestamp second, opt-out takes precedence. Rules are captured when an initial message is sent, so editing rules later does not reinterpret its buttons. Previously recorded zero-parameter initial templates can also be recognized after their buttons are configured.

Incoming messages and consent events are retained; older events arriving after a newer decision do not change the current contact status. Consent choices can also be corrected manually from **Edit contact**. On upgrade, existing opted-in contacts remain opted in, previously recorded STOP/UNSUBSCRIBE withdrawals remain opted out, and other contacts without offers consent become awaiting.

This feature adds the `20261127000000_contact_import_consent` Prisma migration. The Windows launcher and cloud launcher apply it at startup. Back up existing data before applying it to another database. Push the source and lockfile changes to the deployed Git branch before redeploying Render; local changes do not update the hosted app automatically. Configure the initial template mapping in each separate database.

Validation:

```powershell
npm.cmd run test:contacts
npm.cmd run test:contacts:integration
```

Integration tests require the local PostgreSQL server. They create and remove a disposable `desk_contacts_test_*` database, mock all Meta sends, and do not modify customer records in the app database.

The desk is a local web application for managing WhatsApp contacts, submitting text templates, and sending approved template messages. It connects to Meta's WhatsApp Cloud API from your computer. Your computer must be connected to the internet for Meta operations.

## Quick start

Open `E:\WindowsDevWorkspace\Magnet_BA_Manager` in File Explorer and double-click `Start Desk.cmd`. Keep the window open while using the desk. Visit http://127.0.0.1:3000 and sign in using the password stored in `.local/operator-password.txt` in the project folder. To stop the desk, double-click `Stop Desk.cmd`; you can also press Ctrl+C in the Start Desk window.

Double-click `Connect Meta.cmd` to enter the System User access token. The input is hidden. Press Enter at either prompt to keep its existing value. The app secret is needed to validate incoming webhooks. Restart the desk after changing credentials, then choose **Setup > Check connection**.

## Using the desk

1. Open **Contacts** and add a person's name and phone number with its country code, for example `+919876543210`. Record consent only when the person has opted in. Create groups and edit a contact to assign it to multiple groups. You can edit a contact to update or withdraw consent.
2. Open **Templates** and select **Sync from Meta** to retrieve templates for the configured Messaging Account. To create a template, supply its lowercase name, language code, category and body. Numbered body fields such as `{{1}}` need example values during submission.
3. Meta reviews new templates. Select **Sync from Meta** again to refresh their status. A pending or rejected template cannot be sent from the desk.
4. Under **Compose**, choose one opted-in contact or a contact group and an approved supported template. Group sends include only opted-in contacts; other group members are skipped. Fill each numbered field, review the recipient count and message preview, and confirm the send. The desk sends one message per eligible contact and reports accepted, not-confirmed, and skipped counts. Meta may charge for eligible messages.
5. Open **Messages** to inspect recent outgoing and incoming messages. The desk shows the most recent 250 messages. A webhook is required for delivery updates and incoming messages.

The desk supports text templates and templates with an image header and a text body, including numbered positional fields, optional static footers, quick replies and fixed URL buttons. For a new marketing image template, select a JPEG or PNG example and enter the Meta App ID when submitting it for review. Once approved and synced, select the template in Compose and choose the image to send; the image is previewed before confirmation. Images must be smaller than 5 MB. Meta may require a suitable access token for the example upload. Other header formats and button types are not supported. Offer group sends include opted-in members; the configured initial opt-in template has its own sending mode described above. Scheduling and automatic order triggers are future work.

## Message and template statuses

Synced templates with an image header, a text body, an optional static footer, quick replies and fixed URL buttons can be selected in Compose once approved. The preview shows the approved template’s button labels in order. Quick-reply responses appear through the messages webhook; mapped responses to the configured initial template automatically update offers consent.

**Pending** means the template has been submitted and awaits Meta's review. **Approved** makes a supported template selectable for sending. **Rejected** requires attention in WhatsApp Manager. **Unavailable** means a previous local template was not present in the latest completed sync.

For sent messages, **submitting** means a request is in progress, and **accepted** means Meta returned a message ID. Delivery is confirmed by later webhook updates such as **sent**, **delivered**, **read**, or **failed**. **Unknown** means the request outcome could not be confirmed. Check with the recipient or available delivery events before retrying an unknown send to avoid duplicates.

## Configuration and security

The local `.env` file contains the database URL, operator password, session secret, Meta IDs, access token, app secret and webhook verify token. It is ignored by Git. Never share its contents or commit it. `Connect Meta.cmd` updates the token and app secret without displaying them. The initial configuration contains this business's number ID and Messaging Account ID. The application reads these settings at startup.

The web server listens on `127.0.0.1:3000` and the bundled PostgreSQL server on `127.0.0.1:55432`. The operator password is stored in `.local/operator-password.txt`. Protect access to this folder because it also contains local customer and message data. The generated PostgreSQL data directory is `.local/postgres`. The project uses Next.js, React, TypeScript, Prisma and PostgreSQL.

## Troubleshooting

The local database uses UTF-8 to store emojis and multilingual messages. The November 26 migration preserves the previous database and writes a table backup, the original connection configuration, and verification results under `.local/backups/utf8-*`. These backups contain private customer data and secrets; keep them local. The active database name is set in `.env`. Do not switch back after new writes without reconciling the newer data.

- **PostgreSQL lock file or port already in use** — another copy may be running. Stop the existing desk from its terminal before starting another. Do not delete `postmaster.pid` while PostgreSQL is running.
- **Stop Desk.cmd says the running copy is an older version** — press Ctrl+C once in the Start Desk terminal, wait for PostgreSQL to stop, and start the desk again. Subsequent runs can be stopped with `Stop Desk.cmd`.
- **Unexpected character in META_ACCESS_TOKEN** — run `Connect Meta.cmd` again and paste the token alone. The stars on screen hide the input. When it says `Saved`, restart the desk.
- **Meta connection fails** — check the token is current, the System User has the appropriate app and WhatsApp permissions, and the configured IDs refer to the intended account. Do not paste the token into chat.
- **A template remains pending** — Meta controls review. Sync again later and inspect the template in WhatsApp Manager if it is rejected.
- **A message remains accepted** — check webhook setup and the `messages` subscription. API acceptance is not delivery confirmation. Meta billing and recipient eligibility also affect delivery.
- **Login password unavailable** — find `.local/operator-password.txt`. It is generated on initial setup and should be treated as a secret.

## Project commands

Run these from the project folder in PowerShell:

```powershell
npm.cmd run setup              # update Meta credentials
npm.cmd run local              # start local PostgreSQL and the desk
npm.cmd run local -- --rebuild # rebuild after source changes and start
npm.cmd run relay              # start the webhook-only relay on port 3001
npm.cmd run db:deploy          # apply database migrations
```

Use one local desk instance at a time. PostgreSQL is embedded locally because Docker was unavailable on the original machine. The same application and database schema can later be deployed with managed PostgreSQL. A cloud deployment needs its own authentication, network and secret-management review before public use.

The local desk sends approved WhatsApp templates from +91 77366 85977. It stores contacts, consent, templates, and message history in PostgreSQL on this computer. The stack is Next.js, React, TypeScript, Prisma, PostgreSQL, and the Meta WhatsApp Cloud API.

## Start on Windows

Use Node.js 22 or newer. The current machine already has Node.js.

1. Double-click **Start Desk.cmd**. Keep its terminal open. The launcher installs dependencies on first run if needed, starts the bundled PostgreSQL server, and applies the database migrations. It does not require Docker.
2. Open http://127.0.0.1:3000 and sign in with the password in `.local/operator-password.txt` inside the app folder.
3. Double-click **Connect Meta.cmd**. Enter the System User access token privately. Enter the Meta App Secret from the developer app's basic settings if you want to receive webhooks. The app stores these in the ignored `.env` file.
4. Restart the desk and use **Setup → Check connection**. Then open **Templates → Sync from Meta**. The phone and Messaging Account IDs are filled in for Mancherikalam BigBazar.
5. Add a contact with their country code and record their WhatsApp consent. Create and submit a template if there isn't an approved one. Once approved, choose it under **Compose**, enter any numbered text values, and review the preview before sending.

The dashboard supports templates with a text body and optional numbered fields such as `{{1}}`. Meta bills eligible sends separately. An accepted send stays in history until a delivery event arrives. Existing local data lives under `.local/postgres`. Keep that directory and `.env` on this computer. Back up the database with PostgreSQL tools before moving to a different machine.

## Connect replies and delivery updates

1. Run `npm.cmd run relay` in a second terminal. Point your HTTPS tunnel at `http://127.0.0.1:3001`. The relay forwards only the webhook route.
2. In your Meta developer app's WhatsApp webhook settings, use `https://<your-tunnel-host>/api/webhook` as the callback URL and the value of `META_VERIFY_TOKEN` in `.env` as the verify token.
3. Subscribe the app to the `messages` field and confirm the app is subscribed to the production Messaging Account. Keep the desk, relay, and tunnel running. If your public URL changes, update Meta's callback URL.
4. **Messages** will show incoming text, delivery updates, and Meta's failure reasons. Incoming STOP or UNSUBSCRIBE updates the corresponding contact's consent.

## Develop or move to cloud hosting later

Run `npm.cmd run local -- --rebuild` after changing source files. The future cloud setup can use the same app and Prisma migrations with a managed PostgreSQL database. Configure `.env.example` values as server secrets, apply `npm run db:deploy`, and point Meta to the hosted server's HTTPS webhook. Review operator access and hosting network settings before exposing the dashboard to the internet.
