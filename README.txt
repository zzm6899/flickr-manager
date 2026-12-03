Flickr Manager
==============

The full guide, including search syntax and shortcuts, is at
https://github.com/zzm6899/flickr-manager

Start it
--------
Windows: extract the whole ZIP first (right-click, Extract All). Then
double-click Start Flickr Manager.cmd. If Windows asks whether to run a
downloaded file, choose Run.

macOS: double-click Start Flickr Manager.command. The first time, macOS
says it's from an unidentified developer. Right-click the file, choose
Open, then choose Open again. You only need to do this once.

A black window (Windows) or Terminal (macOS) opens, then the app opens in
your browser. Keep that window open while you use the app. Close it or
press Ctrl+C in it when you're done. If the browser doesn't open, copy the
address shown in the window, usually http://127.0.0.1:8765/.

The ZIPs include Node.js. If you downloaded the source code instead,
install Node.js 22 or newer from https://nodejs.org/en/download.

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
  ZMO-002 into zmo_001, zmo_002. Keep existing numbers keeps each photo's
  own number. Find and replace changes part of every title.
- Descriptions & tags adds, replaces or rewrites descriptions on every
  selected photo, copies one photo's description to the rest, and adds or
  removes tags. Edit one by one gives each photo its own row.
- Dates moves dates taken by a set amount, for when the camera clock was
  wrong, or sets one date for a batch.
- Tags in the sidebar lists every tag. Rename, merge or remove a tag on all
  its photos. Possible duplicates finds look-alike spellings.
- The All photos filter finds photos with no description, no tags, no
  title, camera filenames, date problems or duplicate uploads.
- Search looks in titles, descriptions and tags. Try tag:cosplay,
  "exact phrase", -blurry, taken:2026-11 or zmo-010..zmo-050.
- Shift-click selects a range and Ctrl-click (Cmd-click on a Mac) picks
  photos. Ctrl+A selects everything matching and Esc clears it. The
  selection stays while you search again.
- New album makes an album from the selection with the order and cover you
  choose. Add to album and Move can create a new album too.
- Stats shows all-time views, views per day, most viewed photos and where
  views come from (these need Flickr Pro stats), plus uploads per year and
  month, visibility, top tags, biggest albums and what needs fixing.
- The sidebar switch picks Auto, Light or Dark. Auto follows your computer.
- Delete shows the photos first, asks you to type delete for big batches,
  and can remove photos from just the album instead. Flickr asks for a
  separate approval the first time. Your selection is kept while you do.

Updates
-------
Flickr Manager checks GitHub when it opens and every few hours. When a new
version is out and nothing is running, it installs it, keeps your settings
and sign-in, restarts, and keeps the old files in the .previous-version
folder. To update by hand, choose the version number at the bottom of the
sidebar and untick Install updates automatically. Update checks only
contact GitHub.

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
- Another copy is running: close its window first. The app tries port 8765,
  then 8766, then any free port. If you set PORT yourself, only that port
  is used.

Share the folder
----------------
Send the whole folder or ZIP. Recipients use their own API key and
authorize their own Flickr account. Keep credentials out of anything you
share.

Montserrat is (c) The Montserrat Project Authors, under the SIL Open Font
License in montserrat-OFL.txt.

This product uses the Flickr API but is not endorsed or certified by SmugMug, Inc.
