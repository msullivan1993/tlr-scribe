# Publishing: Facebook directly, or through Publer

The Worker publishes what you approve on the review page, and the scheduled auto-posts you allow. It can send posts two ways. Choose with the `PUBLISHER` variable.

| | **Facebook directly** (`PUBLISHER=facebook`, default) | **Through Publer** (`PUBLISHER=publer`) |
|---|---|---|
| Setup | A Meta app and a never-expiring Page token (more steps, done once) | A Publer account with API access, its workspace ID and account IDs |
| Posts per day | No practical cap | **Capped per page per day by your Publer plan: Free 12, Professional 24, Business 36** (rolling 24 h) |
| API limit | Facebook's limits, far above what a scanner page uses | **100 calls per 2 minutes for your whole Publer account**, shared with anything else that uses it |
| Speed | Posted in a second or two | **Asynchronous:** upload the image, wait for the job, publish, wait again, then look up the new post (usually 5–20 s) |
| Updates to live posts | Yes. Edits you made on Facebook are detected first and kept. | Yes, but **edits made directly on Facebook can't be detected**: the next update from the bot replaces them. Edit on the review page instead. |
| Redrawn map on a live post | **Swapped on Facebook automatically** (and checked) for posts published with an attached photo (`FB_PHOTO_MODE=attach`, the default). Older posts: download the new image from the review page and replace it by hand. | Not swapped: download it from the review page and replace it by hand |
| Post link on the review page | Always | When Publer returns one |
| Other networks | Facebook only | Any network you add to `PUBLER_ACCOUNTS` that accepts long posts with an image |
| Prayer tracker (🙏, optional, `PRAYERS=on`) | Yes | Only if you also set `FB_PAGE_ID` and `FB_PAGE_TOKEN` |
| Post stats (📊 views, reach, clicks, earnings per image variant) | Yes (needs `read_insights`) | No |
| Cost | Free | Your Publer plan |

**Choose Publer if** you can't or won't set up a Meta app, you already pay for Publer, or you want the same posts on several networks. **Stay with Facebook directly if** your page is busy, since storm nights can easily exceed 24 posts. Facebook directly is also the only way to keep edits you make on Facebook.

## Setting up Publer
1. In Publer, create an API key (it needs the **posts** and **media** scopes) and find your workspace ID and the account ID of each page to post to.
2. On the review page's ⚙️ Settings tab → **Publishing** (show advanced), or as Worker variables:
   - **Publish through** (`PUBLISHER`) = `publer`
   - **Publer API key** (`PUBLER_KEY`, a secret: encrypted on the Settings tab)
   - **Publer workspace ID** (`PUBLER_WORKSPACE`)
   - **Publer account IDs** (`PUBLER_ACCOUNTS`), comma-separated
   - **Publer posts per day** (`PUBLER_DAILY_LIMIT`): your plan's posts per page per day (12, 24 or 36; default 24)
3. Open `/review/setup` (Status): it should show `publer: ok (N account(s), daily limit …)`.

## How it behaves
- **Publishing:** the map image is imported into Publer from the image Worker's URL. The post then goes out to every account in `PUBLER_ACCOUNTS`. If the image can't be imported, the post goes out as text only.
- **Daily limit:** the Worker counts posts it published through Publer in the last 24 hours. At `PUBLER_DAILY_LIMIT` it refuses further publishes with "Publer daily limit reached". Drafts wait on the review page, and a due auto-post is marked failed so you can publish it later. This stops Publer from rejecting posts silently mid-incident.
- **Rate limit:** a 429 from Publer shows as "Publer rate limit… try again in a couple of minutes". Nothing is lost; the post stays a draft.
- **Live updates:** each update edits the post on every account through Publer. If Publer didn't return the post's ID after publishing, updates can't reach that post. The review page shows the error; edit that post on the network itself.

## Networks to leave out
- **X (Twitter):** posts are usually longer than 280 characters, so X would reject them. Use the review page's "Post to X" box instead.
- **Instagram:** needs an image on every post, and links aren't clickable. Leave it out unless every post has a map image.

## More than one Facebook Page
One Worker can publish to several Pages of the same Meta app, choosing the Page by the county in the post's first line. Facebook only (not Publer). A storm roundup also goes by the county lines above its bullets. Pages are picked when the post publishes; to put a live post on one more Page later, open it on the review page and tap **Post to <Page>**. A post that is only on another Page gets **Share to <main Page>** instead of a second full copy: the other Page's post framed on the main Page under one line, "Follow <Page> for more incident reports from across <area>." (**Area it covers** and **Tag the other Page in a share** in ⚙️ Settings). Updates to the original show in the share by themselves.
**Shares by themselves:** set **Share other Pages' posts on the main Page** (`MAIN_SHARE`) to `auto`, and take the counties off the main Page's list so their posts go only to their own Page (leave `AUTO_POST_COUNTIES` alone). An auto-post is then shared once it is one of `MAIN_SHARE_TYPES`, right away or when a later update makes it one (for 3 hours). Posts you publish by hand are never shared by themselves. If you delete the original post on Facebook, tap **Remove the share** too.

1. Give the Meta app access to the new Page and get a never-expiring Page token for it, the same way as the main Page (SETUP.md step 5: select the new Page in Facebook's window, then `me/accounts` lists its token).
2. Easiest: on the review page, **⚙️ Settings → Facebook Pages → Add a Page**, then fill in its ID, token and counties, **Save** and **Test connection** (docs/SETTINGS.md; tokens need `SETTINGS_KEY` first). Or set it on the Worker, for a Page named, say, `SEOH`:
   - Variable `FB_PAGES` = `SEOH` (several: `SEOH, NORTH`)
   - Variable `FB_PAGE_ID_SEOH` = the Page's ID
   - Secret `FB_PAGE_TOKEN_SEOH` = its Page token
   - Variable `FB_PAGE_COUNTIES_SEOH` = its counties as written in post headers, separated by `;` (`Scioto County, OH; Gallia County, OH`)
   - Variable `FB_PAGE_TITLE_SEOH` (optional) = its name on the review page
3. Optionally limit the main Page the same way with `FB_PAGE_COUNTIES` (and name it with `FB_PAGE_TITLE`). Left empty, the main Page takes every post no other Page takes.
4. Open `/review/setup`: each Page should show as connected, with its counties.

How it behaves:
- **A county on two Pages is posted in full on both** (photo and text), not as a share: Facebook's API can't create a share of another Page's post.
- **A post no Page lists** (an out-of-area draft) goes to the main Page, as before.
- **Live updates** edit every copy. If someone edited one copy on Facebook, the bot stops updating that copy (the review page shows it); your own edits on the review page still go to every copy.
- **A failed copy never fails the publish.** The Worker retries it up to 3 times over the next few minutes, posts a notice to Discord, and the review page marks it.
- **Auto-post rules** (`AUTO_POST_COUNTIES`, hourly and daily caps) count a post once, however many Pages it reaches. Add the new Page's counties to `AUTO_POST_COUNTIES` if they should auto-post.
- **Post stats** are read for each post's first Page (the main Page when it is one of them). The prayer counter reads every Page; its all-time scan covers the main Page only.
