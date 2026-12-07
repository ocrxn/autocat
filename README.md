# WebCat Quick Register

A small browser extension for UNH WebCat registration. It adds an overlay in the
top-right of WebCat that you can show or hide. From it you can:

- enter your **term, RAC code, and classes** (each with an optional **backup CRN**)
- see **what each CRN is** (class name, instructor, times, seats) and spot **time conflicts**
- let it **autofill** the whole flow and add the classes to your Summary

**By default it never clicks Submit.** After the CRNs are added, you review the Summary
and click Submit yourself. There is an optional **Click Submit too** checkbox if you
want it to do that as well (see below).

## Install (no build step)

1. Download or clone this folder.
2. **Firefox (127+):** open `about:debugging#/runtime/this-firefox` → **Load Temporary
   Add-on…** → pick `manifest.json`. (Firefox forgets temporary add-ons when it closes,
   so repeat this each session.)
   **Chrome:** open `chrome://extensions` → turn on **Developer mode** → **Load
   unpacked** → pick this folder. (Chrome may show harmless warnings about
   `browser_specific_settings` or `background.scripts`.)

## Use

1. Go to `webcat.unh.edu`, log in, and open **Registration → Register for Classes**.
   A **Quick Register** button appears at the top right.
2. Click it and fill in the panel:
   - **Term**, exactly as WebCat's dropdown shows it (e.g. `Spring 2027`)
   - **RAC code**
   - **Classes:** one row per class with a **Main CRN** and an optional **Backup CRN**.
     Use **+ Add class** (or press Enter in the last Backup box) for more rows. Pasting
     a list of CRNs into a Main box fills several rows at once.

   Everything saves automatically. As soon as a CRN is valid, the class name shows
   under its row.
3. Press **Check classes** to open the class check dialog (see below).
4. With **Autofill on WebCat** switched on, the extension will:
   1. pick your term and type your RAC code
   2. click **Continue**
   3. look up seat counts for classes that have a backup, and pick the main CRN
      unless it is full and the backup isn't
   4. open the **Enter CRNs** tab, add boxes as needed, and fill the chosen CRNs
   5. click **Add to Summary**
5. Review the Summary panel, then click **Submit** (bottom right) yourself. (Or tick
   **Click Submit too** and the extension does it for you; see below.)

Click the **Quick Register** button again, press **×**, or press **Alt+Shift+R** to hide
the panel. When it's hidden, short status messages still pop up next to the button.

### Check classes

A dialog with one card per CRN, main and backup side by side:

- class code and name, instructor, meeting days/times and room, credits, campus
- **live seat count**: green (open), amber (3 or fewer), red (FULL), grey (unknown)
- prerequisites and corequisites (expand to read)
- which CRN **autofill will use** for each class, and why (for example
  "Main is full → backup will be used")
- **time conflicts** between the classes autofill will register, and a warning if a
  backup would overlap another class

**Re-check** refreshes everything.

### Backup CRNs

If **Use the backup CRN if the main one is full** is on and a class has a backup,
autofill asks WebCat for the current seat counts right before filling:

| Main | Backup | Autofill registers |
|---|---|---|
| has seats | any | main |
| full | has seats | backup |
| full | full | main (you're told both look full) |
| seat count unavailable | any | main (you're told why) |

The status line after Add to Summary says exactly which backups were used. Only
**one** CRN per class is ever added.

### Controls

| Control | What it does |
|---|---|
| Autofill on WebCat | Master switch. Off = the extension does nothing on its own. |
| Use the backup CRN… | Turn off to always use the main CRN. |
| Click Continue… / Click Add to Summary… | Untick either if you'd rather click that button yourself. |
| Click Submit too | **Off by default.** When on, autofill also clicks WebCat's Submit button, which registers you right away. |
| Check classes | Opens the class check dialog. |
| Run now | Runs the autofill once, even if Autofill is off. |
| Clear | Deletes the saved term, RAC code, and CRNs. |

### Click Submit too (optional)

Off by default. When you tick it, WebCat Quick Register asks you to confirm, because
Submit actually registers you. With it on, after **Add to Summary** the extension waits
until WebCat's Summary panel lists every CRN it added, then clicks **Submit** once.

- If the Summary doesn't show the CRNs in time, or the Submit button isn't available,
  it does **not** submit and tells you in the status line.
- It needs **Click Add to Summary** to be on (unticking that turns Submit off too).
- Review your term, RAC, CRNs, and backups before turning it on. Submitting can't be
  undone from here; you would have to drop the classes in WebCat.
- It does not read WebCat's result for you. Check WebCat's messages and your schedule
  afterward.

## Good to know

- UNH's rules still apply: your registration time ticket, holds, and a valid RAC. If
  WebCat shows an error, fix it and press **Run now**. Continue is clicked only once
  per page load, so a wrong RAC is never retried in a loop.
- If you reload the Register page, the same classes are **not** added a second time
  automatically. Press **Run now** if you really want that.
- Class names, times and instructors come from the public course catalog
  (`courses.unh.edu`). Seat counts come from WebCat itself, using your login, so they
  are only available on WebCat pages after you've chosen a term. If WebCat doesn't
  return them, the dialog shows "Seats unknown" and autofill keeps your main CRNs.
- The term has to match the WebCat dropdown. `Spring 2027` works; `Spring '27` won't.
- Your RAC code is stored in the extension's local storage on your computer and is only
  typed into WebCat. The only other site contacted is `courses.unh.edu`, and it is sent
  just a term code and a CRN.
- **Firefox:** if class names say "lookup failed", open `about:addons` → WebCat Quick
  Register → **Permissions** and allow access to `courses.unh.edu`.
- It only runs on `https://webcat.unh.edu/StudentRegistrationSsb/*`.

## Files

```
manifest.json   MV3 manifest (Firefox 127+ and Chrome)
content.js      The overlay, the class check dialog, and the autofill logic
background.js   Looks up class info on courses.unh.edu for the overlay
```

## Send from UNH Schedule Studio (optional)

`bridge.js` runs only on `http://localhost` and `http://127.0.0.1` pages (any port), which is where the scheduler runs. In the scheduler, press **Send to WebCat** on any schedule (or in its "CRNs and calendar" dialog). The term, CRNs and an automatic backup CRN per class land in this extension's settings. Then open WebCat → Register for Classes and the overlay is already filled in. Your RAC code and toggles are never changed, and nothing is submitted.

If you host the scheduler somewhere other than your own computer, add that URL to the second `matches` entry in `manifest.json` and reload the extension. Firefox may also ask you to allow the extension on that site under about:addons → Permissions.
