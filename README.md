# WebCat Quick Register

A tiny browser extension that does one thing: speeds up UNH WebCat registration.
It adds a small overlay in the top-right of WebCat that you can show or hide, and
it can autofill your term, RAC code, and CRNs and add them to your Summary.

**It never clicks Submit.** After the CRNs are added, you review the Summary and
click Submit yourself.

## Install (no build step)

1. Download or clone this folder.
2. **Firefox:** open `about:debugging#/runtime/this-firefox` → **Load Temporary
   Add-on…** → pick `manifest.json`. (Firefox forgets temporary add-ons when it
   closes, so repeat this each session.)
   **Chrome:** open `chrome://extensions` → turn on **Developer mode** → **Load
   unpacked** → pick this folder. (Chrome may show a harmless warning about the
   `browser_specific_settings` key.)

## Use

1. Go to `webcat.unh.edu`, log in, and open **Registration → Register for
   Classes**. A **Quick Register** button appears at the top right.
2. Click it to open the panel and enter:
   - **Term**, exactly as WebCat's dropdown shows it (e.g. `Spring 2027`)
   - **RAC code**
   - **CRNs**, one per line (or separated by commas)

   Everything saves automatically.
3. With **Autofill on WebCat** switched on, the extension will:
   1. pick your term and type your RAC code
   2. click **Continue**
   3. open the **Enter CRNs** tab, add as many boxes as needed, and fill them in
   4. click **Add to Summary**
4. Review the Summary panel, then click **Submit** (bottom right) yourself.

Click the **Quick Register** button again, press the **×**, or press
**Alt+Shift+R** to hide the panel. When it's hidden, short status messages still
pop up next to the button.

### Controls

| Control | What it does |
|---|---|
| Autofill on WebCat | Master switch. Off = the extension does nothing on its own. |
| Run now | Runs the autofill once, even if Autofill is off. |
| Click Continue… / Click Add to Summary… | Untick either if you'd rather click that button yourself. |
| Clear | Deletes the saved term, RAC code, and CRNs. |

## Good to know

- UNH's rules still apply: your registration time ticket, holds, and a valid RAC.
  If WebCat shows an error, fix it and press **Run now**. Continue is clicked only
  once per page load, so a wrong RAC is never retried in a loop.
- If you reload the Register page, the same CRNs are **not** added a second time
  automatically. Press **Run now** if you really want that.
- The term has to match the dropdown text. `Spring 2027` works; `Spring '27` won't.
- Your RAC code is stored in the extension's local storage on your computer and is
  only typed into WebCat. The extension makes no network requests.
- It only runs on `https://webcat.unh.edu/StudentRegistrationSsb/*`.

## Files

```
manifest.json   MV3 manifest (works in Firefox 115+ and Chrome)
content.js      The overlay and the autofill logic (plain JS, no dependencies)
```
