Flickr Manager
==============

Start on Windows
----------------
1. Extract the whole folder. If an older Flickr Manager or Organizer is
   running, close its terminal window before launching this copy.
2. Double-click Start Flickr Manager.cmd. It opens the app in your browser.
   If your browser does not open, use the address shown in the launcher.

Start on macOS
--------------
1. Extract the whole folder.
2. Double-click Start Flickr Manager.command. It opens a Terminal window
   and then the app in your browser. The first time, macOS may say the
   file is from an unidentified developer. Right-click the file, choose
   Open, then choose Open again.

Log in
------
Choose Log in to Flickr. Paste your API key and secret. If you copy both
from Flickr's page at once and paste them into the key field, the app
fills in both. Select Remember on this computer to stay signed in after a
restart, then choose Continue to Flickr. Approve the app shown on Flickr's
consent page if you recognize it. Flickr sends you straight back.
If something goes wrong, the app explains what happened and offers a fix,
for example opening API settings when Flickr doesn't recognise the key.

The portable ZIPs have the official Node.js runtime in the runtime folder,
for Windows x64, Windows on ARM, Apple Silicon Macs and Intel Macs. You can
use them without installing Node.js or setting up npm. If you downloaded
the source, install Node.js 22 or newer on your PATH, or put the official
executable for your system at runtime\node.exe (Windows) or runtime/node
(macOS).
Node downloads are available at https://nodejs.org/en/download.

To use Flickr Manager in its own window, open it in Chrome or Edge and use
the install button in the address bar or Install in the browser menu.

API credentials
---------------
Find your existing key and secret at https://www.flickr.com/services/apps/by/me
Apply for a new key at https://www.flickr.com/services/api/keys/
Flickr currently requires Pro to request a key. See
https://www.flickrhelp.com/hc/en-us/articles/4404070036884-Flickr-API
Enter your Flickr password only on Flickr's website.

Keep the launcher window open while you work. Press Ctrl+C in the launcher
or close its window when finished. The app listens only on your computer.
On Windows, Remember on this computer encrypts the key, secret and Flickr
sign-in for your Windows user in %LOCALAPPDATA%\Flickr Manager. On macOS
they go in your login Keychain as flickr-manager. Either way they stay
outside the portable folder.
A saved sign-in only reopens in the browser you logged in with. Other
browsers and programs on the computer have to log in themselves. Log out
removes the saved sign-in and keeps your API key. Use API settings to
replace the key or choose Forget API credentials to remove everything.
If Flickr no longer accepts a saved sign-in, the app asks you to log in
again.
The launcher tries port 8765, then 8766, then a free port assigned by Windows.
If you set PORT yourself, the launcher uses only that port.

Rename and describe in bulk
---------------------------
- Select photos, then choose Rename. Numbered sequence builds names from a
  pattern: zmo_{n} with 3 digits turns ZMO-001, ZMO-002 into zmo_001,
  zmo_002. Order By current title sorts 2 before 10. Choose Keep existing
  numbers to keep each photo's own number, so ZMO-010 becomes zmo_010
  even when earlier numbers are missing. {title} inserts the current title
  and {date} the date taken.
- Find and replace changes part of every title. The quick buttons turn
  dashes or spaces into underscores, or remove .jpg from the end. Letter
  case can make every title lowercase or UPPERCASE.
- Descriptions & tags adds text to the end or start of each description,
  replaces it, clears it, or finds and replaces inside it. {title}, {date}
  and {n} fill in for each photo. Add tags adds tags without removing the
  ones a photo already has.
- Both dialogs show a preview of every change before anything is sent.
  Photos that wouldn't change are skipped.

Selecting photos
----------------
- Shift-click a checkbox or thumbnail to select everything between it and
  the last photo you picked. Ctrl-click (Cmd-click on a Mac) a thumbnail
  to add or remove it without opening it.
- Ctrl+A (Cmd+A) selects every photo that matches the search and filters.
  Esc clears the selection. Press / to jump to the search box.

Tags and photos that need attention
-----------------------------------
- Tags lists every tag in your library and how many photos use it. Click a
  tag to see its photos. Rename changes a tag on all its photos. Renaming
  onto a tag that already exists merges the two.
- Possible duplicates groups tags that differ by one letter, such as
  redsea and readsea. Tags that differ only in their numbers, such as
  smash2025 and smash2026, are not grouped. Select two or more tags and
  choose Merge into one, or Remove from photos.
- The All photos menu next to the visibility filter shows photos with no
  description, no tags, no title, or a camera filename such as IMG_1234
  or DSC01234, with a count for each.

Organize, edit and upload
-------------------------
- Search albums in the sidebar. Open an album to search within it, or use
  the library and unfiled views. Use the gallery filters to narrow a batch.
- Open on Flickr opens the current album in a new tab. Reorder photos saves
  an order for the entire album. It shows every photo in the album grid
  regardless of the current filters. Drag thumbnails left or right of
  another photo, or use the up and down buttons. Drag a selected thumbnail
  to move the selection together, or use Move to top and Move to bottom to
  place the selected photos at either end. Save album order applies your draft.
  Hold a dragged thumbnail near the top or bottom of the browser window
  to scroll through the album.
- To set an album cover, open the album, select exactly one photo, and
  choose Set as album cover. The Album cover badge marks the current cover.
- Select photos to add, move, or remove them. Select all matching applies
  to every search result. A move adds to the destination first. Deleting
  an album keeps its photos in your library.
- Use a photo's preview to edit its Flickr title, description, tags and
  visibility. Enter one tag per line.
- To change visibility in bulk, select photos and choose Change visibility.
  Select all matching includes every photo in the current filter, including
  photos beyond the first page. The change applies to the photos across Flickr.
  After updating the app, restart the launcher so it loads the new controls
  and the matching server.
- In Upload photos, choose images or a folder and its subfolders. Choose an
  existing album, New album, or No album. For a new album, enter its name and
  choose Create album and upload. Flickr uses the first successful upload as
  the cover, then the rest of the batch goes into that album. The sidebar
  Create album button opens this flow if you have no selected photos.
- The queue shows relative paths. The progress panel estimates the remaining
  time and shows average speed after the first confirmed upload.
  Open View activity for errors, including photos that uploaded successfully
  but could not be added to the album.
- After an interruption, use Refresh library in View activity. Resume unsent
  photos picks up only files the queue never sent. Keep the tab open to retain
  those files. Check your Flickr library for an unconfirmed photo before
  uploading it again.
- Use Queue another upload while a batch runs. Waiting batches start in order
  with their own album and settings. If an upload is unconfirmed or you stop
  the current batch, review Activity before resuming. Waiting batches and
  unsent files stay in this tab until you close or refresh it.
- Flickr's duplicate check is on by default. If you select a folder again,
  you can choose to skip exact filenames already in the destination album.
  The upload check still runs when several files in the new queue share a
  filename. The option matches titles, so leave it off if different photos
  reuse filenames.
- Permanent photo deletion needs separate Flickr authorization. After you
  authorize, select the photos again and confirm the deletion.

Testing and releases
--------------------
Run node --test test/*.test.mjs from the folder. The tests use a stand-in
for the Flickr API, so they need no account or network. Pushing a tag such
as v1.5.0 to GitHub runs the tests and attaches Windows and macOS ZIPs to
the release.

Share the folder
----------------
Send the whole folder or ZIP. Recipients can use their own API credentials
and authorize their own Flickr account. Keep credentials out of anything
you share. The software needs internet access to connect to Flickr.

This product uses the Flickr API but is not endorsed or certified by SmugMug, Inc.
