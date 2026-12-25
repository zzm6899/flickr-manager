# Flickr Manager

An app by Zac Morgan for organizing a Flickr library. It installs like any other app on Windows and macOS and opens in your browser. It's free, and your keys and photos only ever go between your computer and Flickr.

![An album in Flickr Manager with three photos selected and the bulk tools showing](docs/screenshots/library.png)

## Why I built it

I can use Flickr's search to find albums by name or photos in my photostream. Once I open an album, there's no field to search for photo titles. [Flickr's search guide](https://www.flickrhelp.com/hc/en-us/articles/4404058806420-Search-Flickr-to-find-photos-people-or-groups)

I built Flickr Manager so I could type part of a photo title in a large album and see the matching thumbnails. From there I can select photos to rename, describe, tag, date, move, remove from the album, or reorder.

## What you can do

| Rename hundreds of photos, numbered per day | Describe and tag them in bulk | See what needs fixing |
| --- | --- | --- |
| ![Rename preview numbering photos from 001 on each day](docs/screenshots/rename.png) | ![Bulk descriptions and tags with tag chips and suggestions](docs/screenshots/bulk-edit.png) | ![Stats page with views per day and library totals](docs/screenshots/stats.png) |

The screenshots use made-up sample photos.


- **Rename in bulk.** Number photos in order from any starting number (ZMO-001, ZMO-002 → zmo_001, zmo_002, or start at 100), keep each photo's existing number (ZMO003-Edit stays 003), add text to the start or end (BLP047.jpg → EVENT26_BLP047_d1.jpg), or find and replace, which marks every match in the preview, says how many titles have it and has worked examples to click (ZMO001 → ZMO_001, remove .jpg, remove -Edit). `{name}` is the title without .jpg, and `{date}` and `{time}` the date and time taken. Numbers can start again each day for shoots over several days, and Letter case can make titles lowercase, UPPERCASE or Title Case. You see every new title before anything changes, with a warning when a new title is already used by another photo. Previews list 300 rows at first, with **Show more** and **Show all** for the rest.
- **Rewrite descriptions in bulk.** Add text to the start or end, replace, clear, find and replace, or copy one photo's description and tags to the rest. `{title}`, `{date}` and `{n}` fill in for each photo. **Edit one by one** gives you a row per photo when each needs its own words.
- **Tags.** Tags show as chips you can remove with one click. Type a tag and press Enter or a comma to add it, and a tag with spaces stays one tag. Suggestions come from tags that usually go with the photo, the album you're in and your most used tags. Add and remove tags across a selection the same way. The Tags page shows every tag with its count, spots look-alike spellings like redsea and readsea, and renames, merges or removes a tag on all its photos.
- **Dates.** Move dates taken by a set amount when the camera clock was wrong, set one date for a batch, read the date from titles like IMG_20231104_103000 or PXL_…, or use the upload date.
- **Licences and locations.** Set the licence or the place on a whole selection. For a location, paste coordinates or a Google Maps link, or pick a place you've named or used before. Photos that already have a location are left alone unless you say otherwise. Both can be undone.
- **Download originals.** Save a selection at full size to a folder in Downloads, named after the photos' titles. Run it again and it skips what's already there.
- **Groups.** Add a selection to one of your groups. It stops when the group's posting limit is reached and says how many photos are waiting for a moderator.
- **Comments.** The Comments page lists what people have said on your photos in the last 30 days. Open a photo to read, answer or delete its comments and see who faved it.
- **One photo in depth.** Open a photo for its details, comments and faves, camera settings, albums and groups, and its views for the last 14 days (needs Flickr Pro stats). **Previous** and **Next** move through the photos you were looking at.
- **Rotate, safety level and type.** Change them on a whole selection from **More**.
- **Find what needs fixing.** Filter to photos with no description, no tags, no title, camera filenames like IMG_1234, no date taken, dates that look wrong, likely duplicate uploads, or the same name as another photo (two cameras that both made BKA001.jpg).
- **Search properly.** Search titles, descriptions and tags, with exact phrases, exclusions, tags, dates, number ranges, how titles start or end, their file ending and naming style (see [Search](#search)).
- **Pages.** Show 10, 25, 50, 100 or 200 photos a page and move with the arrows or the ← and → keys. **Size** makes the photos smaller or larger.
- **Progress you can plan around.** Every job, from renames to uploads, shows how many are done, about how long is left and how long it's been. When it finishes it says how long it took, and × closes the card.
- **Select like a file manager.** Shift-click for a range, Ctrl-click (⌘-click on a Mac) to pick photos, or turn on Select mode. Your selection stays while you search again.
- **Albums.** Create an album from a selection with the cover and order you choose, add or move photos (including into a new album), pick a cover from the album's photos in **Edit album**, and drag to reorder. In the sidebar, albums whose names start the same way ("Show 26 | Stage", "Show 26 | Crew") sit together under that start, which folds away. Each album shows its cover, and you can sort them in Flickr's order, A–Z, by most photos or newest. **Use this order on Flickr too** puts them in that order on your Flickr page.
- **Upload** files or whole folders into an existing or new album, with speed, time remaining and resume.
- **Undo bulk edits.** Before every bulk edit and tag change, the app saves the titles, descriptions, tags, dates, licences and locations it's about to change. **Undo** appears when the job finishes, and **Backups** at the bottom of the sidebar lists the last 50, so you can undo older ones or download them.
- **Delete safely.** Deleting shows the photos first, asks you to type *delete* for big batches, and offers to just remove them from the album instead.
- **Stats.** All-time views, views per day for the last two weeks, your most viewed photos and where views come from (these need Flickr Pro stats). Alongside them: uploads per year and month, who can see your photos, top tags, biggest and most viewed albums, most faved photos, your busiest shooting days, licences, how many photos have a location, how your titles are named (BLP_###, ZMO### …) and which file endings they carry. Click a naming style or ending to see those photos. **What needs fixing** shows each problem's photos or opens the tool that fixes them. Use × to stop counting a check you don't care about, or select photos and choose **Mark as fine** to leave them out of one.
- **Light and dark.** The app follows your computer's light or dark setting, or you can pick one at the bottom of the sidebar.
- **Stays inside Flickr's limits.** Flickr asks each API key to stay under 3,600 calls an hour, and has switched off keys that went over. Flickr Manager counts every call (uploads included). Big jobs pause just under the limit with a countdown, then carry on by themselves.
- **Copes with hiccups.** When Flickr is busy or the connection drops, calls are retried. An upload whose reply got lost is checked against Flickr's duplicate detection, so a retry never stores a second copy.
- **Updates itself.** New versions install automatically when nothing is running, or you can switch that off and update with one click. Updates also bring Node.js security fixes.
- **Starts when you sign in, if you like.** Tick **Start when I sign in** in the sidebar and it starts quietly in the background each time.

## Set it up

You need a Flickr account with **Flickr Pro** to create an API key, and about five minutes the first time.

### 1. Install the app

**Windows (10 or 11)**

1. Download the installer for your PC: [Windows x64](https://github.com/zzm6899/flickr-manager/releases/latest/download/Flickr-Manager-Setup-Windows-x64.exe) for most PCs, or [Windows on ARM](https://github.com/zzm6899/flickr-manager/releases/latest/download/Flickr-Manager-Setup-Windows-ARM64.exe) for Snapdragon laptops.
2. Open it. Windows may say *Windows protected your PC*, because the app isn't from a paid-up publisher. Choose **More info**, then **Run anyway**.
3. The installer doesn't need an administrator password and takes a few seconds. Leave **Launch Flickr Manager** ticked and choose **Finish**.
4. Flickr Manager opens in your browser, and its icon appears by the clock. Click that icon to open the app again, or right-click it to **Quit**. Next time, start it from the Start menu.

Prefer not to install? Download the portable ZIP ([x64](https://github.com/zzm6899/flickr-manager/releases/latest/download/Flickr-Manager-Windows-x64.zip) or [ARM](https://github.com/zzm6899/flickr-manager/releases/latest/download/Flickr-Manager-Windows-ARM64.zip)), choose **Extract All**, and double-click **Flickr Manager.exe** in the extracted folder.

**macOS 13.5 or later (Apple Silicon or Intel)**

1. Download [Flickr-Manager-macOS.dmg](https://github.com/zzm6899/flickr-manager/releases/latest/download/Flickr-Manager-macOS.dmg). It's one download for every Mac.
2. Open it, and drag **Flickr Manager** onto the **Applications** folder beside it.
3. Open Flickr Manager from Applications. The first time, macOS says it can't check the app for malicious software, because it isn't from a paid-up Apple developer. Choose **Done**, then open **System Settings → Privacy & Security**, scroll down to **Security**, choose **Open Anyway** next to Flickr Manager, and confirm with your password. You only do this once.
4. Flickr Manager opens in your browser. To open it again, open the app again. To stop it, choose **Quit** at the bottom of the sidebar.

Everything the app needs, Node.js included, comes with it.

### 2. Get your Flickr API key and secret

Flickr Manager uses your own API key, so nothing goes through anyone else's server.

1. Sign in to Flickr with your Pro account.
2. Go to [Request an API key](https://www.flickr.com/services/apps/create/apply/) in Flickr's App Garden.
3. Choose **Apply for a Non-Commercial Key**. Managing your own photos is non-commercial.
4. Give it a name, for example *Flickr Manager (personal)*, and a short description such as *Organizing my own photo library*. Accept the terms and choose **Submit**.
5. Flickr shows your **Key** (32 letters and numbers) and **Secret** (16 letters and numbers). Leave that page open.

Already have a key? Find it any time under [Apps by you](https://www.flickr.com/services/apps/by/me). You don't need to change the app's authentication settings on Flickr.

### 3. Log in

1. In Flickr Manager, choose **Log in to Flickr**.
2. Paste the key and secret. Tip: copy both from Flickr's page in one go and paste into the key field. The app fills in both.
3. Leave **Remember on this computer** ticked if you want to stay signed in after a restart.
4. Choose **Continue to Flickr**. Flickr asks you to let Flickr Manager edit your photos. Approve it and Flickr sends you straight back.

You only ever type your Flickr password on flickr.com. If anything goes wrong, the app says what happened and offers a fix.

### 4. Optional: give it its own window

In Chrome or Edge, use the install button in the address bar, or **Install** in the browser menu. Flickr Manager then opens in its own window instead of a browser tab.

## Search

Search looks in titles, descriptions and tags, and every word has to match. Press `/` to jump to the search box.

| Type | Finds |
| --- | --- |
| `sunset bondi` | photos with both words anywhere |
| `"opening night"` | that exact phrase |
| `-blurry` | leaves out photos with that word |
| `tag:cosplay` | photos with that tag |
| `title:zmo` · `desc:stage` | only looks in the title or the description |
| `zmo-010..zmo-050` | numbered titles in that range (`zmo-010..050` works too) |
| `taken:2026-11` | taken in that year, month or day |
| `after:2026-11-04` · `before:2026` | taken on or after, or before, a date |
| `starts:ZMO_` · `ends:_d1` | titles that start or end with this (`ends:` looks past .jpg) |
| `ext:jpeg` · `ext:none` | titles ending in .jpeg, or with no file ending (`-ext:jpg` leaves .jpg out) |
| `has:location` · `-has:location` | photos with, or without, a location (also `has:comments`, `has:faves`, `has:views`, `has:date`) |
| `license:0` · `license:attribution` | photos under a licence, by its number or part of its name |
| `like:ZMO_001` | titles named the same way with any number: ZMO_002 and ZMO_150, but not ZMO001 |
| `like:ZMO001 OR like:ZMO_001` | photos that match either side |

## Keyboard and mouse

| Do this | To |
| --- | --- |
| Shift-click a photo or checkbox | select everything since the last photo you picked |
| Ctrl-click (⌘-click) a photo | add or remove it without opening it |
| Ctrl+A (⌘A) | select every photo that matches |
| Esc | clear the selection |
| `/` | jump to search (the **?** in the search box lists every search, and clicking one runs it) |
| ← → | previous or next page |

## Updating

Flickr Manager updates itself. When it opens, and every few hours after, it checks GitHub for a new version. If one is out and nothing is running, it installs it, keeps your settings and sign-in, and restarts in a few seconds. The previous version is kept in a `.previous-version` folder.

To update by hand instead, choose the version number at the bottom of the sidebar and untick **Install updates automatically**. A button then appears when a new version is out, along with a link to the full download.

Updates also keep the Node.js that comes with the app up to date. GitHub checks for Node.js security releases every week and publishes a small patch release when there is one. The app downloads the new Node.js, checks it, swaps it in and restarts. Version 1.0.0 doesn't have the updater, and 1.1.0 runs from a script window, so download 1.2.0 or later once by hand to get the installer and the tray icon.

## Troubleshooting

- **Windows says *Windows protected your PC*.** Choose **More info**, then **Run anyway**. Windows shows this for apps from publishers who haven't bought a code-signing certificate.
- **macOS says the app can't be opened or checked.** Open **System Settings → Privacy & Security** and choose **Open Anyway** next to Flickr Manager. The button stays there for about an hour after you try to open the app.
- **"Flickr's hourly limit for your API key is used up".** Flickr Manager has made about 3,300 calls in the last hour, which leaves a little room under Flickr's 3,600. Wait the minutes it shows. Bulk jobs wait by themselves, and **Stop after current** works while they're waiting.
- **Nothing happens when I open it.** It may already be running: click the Flickr Manager icon by the clock (Windows), or open the app again (Mac), and it opens in your browser. On Windows, right-click the icon and choose **Show log** to see what it's doing. On a Mac the log is in `~/Library/Logs/Flickr Manager.log`.
- **"Flickr doesn't recognise that API key" or "rejected the API secret".** Check you copied the whole key and the secret that belongs to it from [Apps by you](https://www.flickr.com/services/apps/by/me). Open **API settings** in the sidebar to paste them again.
- **"Flickr rejected the request time".** Your computer's clock is off. Turn on automatic date and time, then try again.
- **The browser didn't open.** Go to `http://127.0.0.1:8765/` in your browser.
- **Port in use.** The app tries 8765, then 8766, then any free port. On Windows, **Show log** on the tray icon shows the address it picked.
- **Signed out after a restart.** Tick **Remember on this computer** when you log in. The saved sign-in only works in the browser you logged in with.
- **A bulk edit went wrong.** Choose **Undo** when it finishes, or **Backups** at the bottom of the sidebar for an earlier one. Undo puts back titles, descriptions, tags, dates, licences and locations. It can't bring back deleted photos or undo album, visibility, group, safety, type or rotation changes.
- **Locations won't save.** Flickr first needs to know who can see your locations. Choose that in your privacy settings on flickr.com, then try again.
- **Can't delete photos.** Flickr asks for a separate approval the first time you delete. Your selection is kept while you approve it.
- **Stats say they're turned off.** View stats need Flickr Pro, and you switch them on from your Stats page on flickr.com. The library charts work without them.

## Privacy

The app only listens on your own computer. Your keys, sign-in and photo details only go to Flickr, and update checks only go to GitHub. The hourly call count is saved on your computer against a scrambled form of your key, never the key itself. **Remember on this computer** saves your API key and sign-in encrypted for your Windows user, or in your macOS Keychain. **Log out** removes the saved sign-in, and **Forget API credentials** removes everything.

## For developers

You'll need Node.js 22 or newer. There are no npm dependencies.

- Run it: `node flickr-server.mjs --open`, or double-click `Start Flickr Manager.cmd` / `Start Flickr Manager.command`.
- Test it: `node --test test/*.test.mjs`. The tests use a stand-in for Flickr and GitHub, so they need no account or network.
- Release it: set the version in `version.json`, then push a matching tag such as `v1.3.0`. GitHub Actions runs the tests and builds everything with Node.js bundled. Windows gets the installers and portable ZIPs (`packaging/windows`: a small tray app in C#, and an Inno Setup script). macOS gets one `Flickr Manager.app` for Apple Silicon and Intel, on a disk image (`packaging/mac`; the .dmg layout is built with dmgbuild). Each release's notes start with the download links (`packaging/release-downloads.md`). It also builds the app-only ZIP and `SHA256SUMS.txt` that the updater installs from. Each build is installed, started, opened a second time and quit on real Windows and Mac machines before it's published. Pull requests that touch the packaging run the same checks without publishing.
- Node.js updates: every week `.github/workflows/node-update.yml` compares the newest Node.js 24 with the one in the latest release. When there's a newer one, it runs the Release workflow on that release's tag as the next patch version. Each release also carries `Flickr-Manager-runtime-*.zip`, which the updater uses to replace the bundled Node.js. GitHub pauses scheduled workflows in repositories with no activity for 60 days. Run it by hand from the Actions tab to start it again.
- Change the icon: edit `icon.svg`, then run `python3 packaging/make-icons.py`.

Montserrat is © The Montserrat Project Authors, bundled under the SIL Open Font License (see `montserrat-OFL.txt`).

This product uses the Flickr API but is not endorsed or certified by SmugMug, Inc.
