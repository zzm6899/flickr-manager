# Flickr Manager

A portable app by Zac Morgan for organizing a Flickr library from your browser. It runs on Windows and macOS.

## Why I built it

I can use Flickr's search to find albums by name or photos in my photostream. Once I open an album, there's no field to search for photo titles. [Flickr's search guide](https://www.flickrhelp.com/hc/en-us/articles/4404058806420-Search-Flickr-to-find-photos-people-or-groups)

I built Flickr Manager so I could type part of a photo title in a large album and see the matching thumbnails. From there I can select photos to rename, describe, tag, move, remove from the album, or reorder.

## Get started

**Windows**

1. Download the ZIP for your PC: [Windows x64](https://github.com/zzm6899/flickr-manager/releases/latest/download/Flickr-Manager-Windows-x64.zip) or [Windows on ARM](https://github.com/zzm6899/flickr-manager/releases/latest/download/Flickr-Manager-Windows-ARM64.zip). Extract the whole folder.
2. Double-click **Start Flickr Manager.cmd**. Keep its window open while you use the app.

**macOS**

1. Download the ZIP for your Mac: [Apple Silicon](https://github.com/zzm6899/flickr-manager/releases/latest/download/Flickr-Manager-macOS-Apple-Silicon.zip) or [Intel](https://github.com/zzm6899/flickr-manager/releases/latest/download/Flickr-Manager-macOS-Intel.zip). Extract it.
2. Double-click **Start Flickr Manager.command**. Keep its Terminal window open while you use the app. The first time, macOS may say the file is from an unidentified developer. If it does, right-click the file, choose **Open**, then **Open** again.

**Then log in**

3. Click **Log in to Flickr**, paste your own Flickr API key and secret, and approve the app on Flickr. You can [find your existing keys](https://www.flickr.com/services/apps/by/me) or [request a key](https://www.flickr.com/services/api/keys/). If you copy both from Flickr's page and paste them into the key field, the app fills in both.
4. Tick **Remember on this computer** if you don't want to log in again after a restart.

Want it in its own window? In Chrome or Edge, use the install button in the address bar, or **Install** in the browser menu.

The ZIPs include Node.js. To run a source checkout, install [Node.js 22 or newer](https://nodejs.org/en/download) on your PATH and use the same launcher. There are no npm dependencies.

## What you can do

- **Rename photos in bulk.** Number them in order (ZMO-001, ZMO-002 → zmo_001, zmo_002), keep each photo's existing number, or find and replace. You see every new title before anything changes.
- **Edit descriptions in bulk.** Add text to the start or end, replace or clear the description, or find and replace inside it. You can add tags to the same photos at once. `{title}`, `{date}` and `{n}` fill in for each photo.
- **Tidy tags across the whole library.** See every tag with how many photos use it, spot look-alike spellings like redsea and readsea, and rename, merge or remove a tag on all its photos.
- **Find photos that need attention.** Filter to photos with no description, no tags, no title, or camera filenames like IMG_1234.
- **Select like a file manager.** Shift-click selects a range and Ctrl-click (⌘-click on a Mac) picks several. Ctrl/⌘+A selects everything matching and Esc clears the selection.
- Search albums and photo titles, browse thumbnails, and find photos that aren't in any album.
- Create albums, set album covers, and add, move, or remove photos in bulk.
- Drag to reorder thumbnails, or move selected photos to the top or bottom while keeping their relative order. Click **Save album order** to apply the draft.
- Queue files or folders, including subfolders. Upload to an existing album or create one during upload. The queue shows upload speed and estimated time remaining. If an upload stops, you can resume the files the queue never sent.
- Edit a single photo's title, description, tags, and visibility, or change visibility in bulk. Permanent photo deletion uses separate Flickr authorization.

## Privacy

The app listens only on your computer. Your keys, sign-in and photo details only go to Flickr. **Remember on this computer** saves your API key and sign-in encrypted for your Windows user, or in your macOS Keychain. Only the browser you signed in with gets signed back in. **Log out** removes the saved sign-in. You only ever enter your Flickr password on Flickr's website. See [README.txt](README.txt) for details.

## For developers

Run `node --test test/*.test.mjs`. The tests use a stand-in for the Flickr API, so you don't need an account or a network connection. To publish a release, push a tag like `v1.5.0`. GitHub Actions then runs the tests and attaches the Windows and macOS ZIPs, with Node.js bundled, to the release.

This product uses the Flickr API but is not endorsed or certified by SmugMug, Inc.
