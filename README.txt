Flickr Manager
==============

The full guide, including search syntax and shortcuts, is at
https://github.com/zzm6899/flickr-manager

Start it
--------
Windows (installed): open Flickr Manager from the Start menu.
Windows (portable ZIP): extract the whole ZIP first (right-click, Extract
All), then double-click Flickr Manager.exe. If Windows says "Windows
protected your PC", choose More info, then Run anyway.

The app opens in your browser and its icon sits by the clock. Click the icon
to open the app again. Right-click it to Show log or Quit. You can also
choose Quit at the bottom of the app's sidebar.

macOS (13.5 or later): open Flickr Manager from Applications. The first time, macOS says it
can't check the app. Open System Settings, then Privacy & Security, scroll
to Security and choose Open Anyway. You only do this once.

If the browser doesn't open, go to http://127.0.0.1:8765/.

Running from the source code instead? Install Node.js 22 or newer from
https://nodejs.org/en/download, then double-click Start Flickr Manager.cmd
(Windows) or Start Flickr Manager.command (macOS).

Get a Flickr API key (once)
---------------------------
Flickr only lets Pro members create API keys.
1. Sign in to Flickr with your Pro account.
2. Open https://www.flickr.com/services/apps/create/apply/
3. Choose Apply for a Non-Commercial Key.
4. Give it a name, such as Flickr Manager (personal), and a short
   description, such as Organizing my own photo library. Accept the terms
   and choose Submit.
5. Flickr shows your Key (32 letters and numbers) and Secret (16 letters
   and numbers). Keep that page open.
Already have a key? It's at https://www.flickr.com/services/apps/by/me
You don't need to change the app's authentication settings on Flickr.

Log in
------
1. Choose Log in to Flickr in the app.
2. Paste the key and the secret. Copying both from Flickr's page and
   pasting into the key field fills in both.
3. Leave Remember on this computer ticked to stay signed in after a restart.
4. Choose Continue to Flickr, approve Flickr Manager there, and Flickr
   sends you straight back.
You only ever type your Flickr password on flickr.com.

Things to try
-------------
- Select photos, then choose Rename. zmo_{n} with 3 digits turns ZMO-001,
  ZMO-002 into zmo_001, zmo_002, and Start at picks the first number.
  {date}_{n} with "Start the numbers again each day" numbers each day of a
  shoot from 001. {time} is the time taken.
  Keep existing numbers keeps each photo's own number. Add text puts text
  at the start or end (BLP047.jpg becomes EVENT26_BLP047_d1.jpg). Find and
  replace changes part of every title, marks the matches in the preview and
  has examples you can click, like ZMO001 to ZMO_001. The preview warns when a new title
  is already used by another photo.
- Descriptions & tags adds, replaces or rewrites descriptions on every
  selected photo, copies one photo's description to the rest, and adds or
  removes tags. Type a tag and press Enter or a comma to add it, or click a
  suggestion. Edit one by one gives each photo its own row.
- Dates moves dates taken by a set amount, for when the camera clock was
  wrong, sets one date for a batch, reads the date from titles like
  IMG_20231104_103000, or uses the upload date.
- More holds Licence, Location (paste coordinates or a Google Maps link),
  Add to a group, Safety and type, Rotate and Download originals, which
  saves to Flickr Manager in your Downloads folder.
- Comments in the sidebar lists comments from the last 30 days. Open a
  photo to answer them, and for its camera details and views.
- Tags in the sidebar lists every tag. Rename, merge or remove a tag on all
  its photos. Possible duplicates finds look-alike spellings.
- The Any issue filter finds photos with no description, no tags, no
  title, camera filenames, no date taken, dates that look wrong,
  duplicate uploads or the same name as another photo.
- Search looks in titles, descriptions and tags. Try tag:cosplay,
  "exact phrase", -blurry, taken:2026-11 or zmo-010..zmo-050. starts:ZMO_
  and ends:_d1 match the start or end of titles, ext:jpeg or ext:none the
  file ending, and like:ZMO_001 every title named the same way. has:location and
  license:0 look at locations and licences. Join two searches with OR.
- Choose 10, 25, 50, 100 or 200 photos a page. The arrows, or the left and
  right arrow keys, move between pages.
- Jobs show how many are done and about how long is left. When one
  finishes, x closes its card. Previews list 300 rows, with Show more and
  Show all for the rest.
- In the sidebar, albums that start the same way (Show 26 | Stage, Show 26
  | Crew) are grouped under that start, which folds away. Sort albums with
  the box next to +.
- Shift-click selects a range and Ctrl-click (Cmd-click on a Mac) picks
  photos. Ctrl+A selects everything matching and Esc clears it. The
  selection stays while you search again.
- New album makes an album from the selection with the order and cover you
  choose. Add to album and Move can create a new album too. Edit album
  lets you pick the cover from the album's photos.
- Stats shows all-time views, views per day, most viewed photos and where
  views come from (these need Flickr Pro stats), plus uploads per year and
  month, visibility, top tags, biggest and most viewed albums, most faved
  photos, busiest shooting days, licences, locations, how titles are named,
  file endings and what needs fixing.
  In What needs fixing, Fix... opens the right tool, x stops counting a
  check, and Mark as fine leaves selected photos out of one.
- The sidebar switch picks Auto, Light or Dark. Auto follows your computer.
- Delete shows the photos first, asks you to type delete for big batches,
  and can remove photos from just the album instead. Flickr asks for a
  separate approval the first time. Your selection is kept while you do.

Flickr's hourly limit
---------------------
Flickr asks each API key to stay under 3,600 calls an hour. Every photo
edited or uploaded is at least one call, because Flickr has no call that
changes many photos at once. Flickr Manager counts the calls. Near the limit,
bulk jobs pause with a countdown and then carry on. Stop after current works
while they wait. If Flickr is busy or the connection drops, calls are tried
again, and a retried upload never stores a second copy.

Undo and backups
----------------
Before every bulk edit and tag change, the app saves the titles,
descriptions, tags, dates, licences and locations it's about to change.
Choose Undo when the job finishes, or Backups at the bottom of the sidebar
for the last 50. Undo can't bring back deleted photos, or album,
visibility, group, safety, type or rotation changes.

Start when I sign in
--------------------
Tick Start when I sign in in the sidebar (installed Windows app and the Mac
app). It then starts in the background without opening the browser.

Updates
-------
Flickr Manager checks GitHub when it opens and every few hours. When a new
version is out and nothing is running, it installs it, keeps your settings
and sign-in, restarts, and keeps the old files in the .previous-version
folder. Updates also bring Node.js security fixes. To update by hand, choose
the version number at the bottom of the sidebar and untick Install updates
automatically. Update checks only contact GitHub.

Privacy
-------
The app only listens on your own computer. Remember on this computer saves
your key and sign-in encrypted for your Windows user (in
%LOCALAPPDATA%\Flickr Manager) or in your macOS Keychain. The saved sign-in
only works in the browser you logged in with. Log out removes it, and
Forget API credentials in API settings removes everything.

Problems
--------
- Flickr doesn't recognise the key, or rejects the secret: copy both again
  from https://www.flickr.com/services/apps/by/me into API settings.
- Flickr rejects the request time: turn on automatic date and time.
- Nothing seems to happen: it may already be running. Click its icon by the
  clock (Windows) or open the app again (Mac). On Windows, right-click the
  icon and choose Show log. On a Mac the log is in
  ~/Library/Logs/Flickr Manager.log.
- The app tries port 8765, then 8766, then any free port. If you set PORT
  yourself, only that port is used.

Share it
--------
Send the link to https://github.com/zzm6899/flickr-manager/releases/latest
or the whole folder. Recipients use their own API key and authorize their
own Flickr account. Keep credentials out of anything you share.

Montserrat is (c) The Montserrat Project Authors, under the SIL Open Font
License in montserrat-OFL.txt.

This product uses the Flickr API but is not endorsed or certified by SmugMug, Inc.
