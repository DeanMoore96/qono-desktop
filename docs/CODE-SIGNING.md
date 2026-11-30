# Code signing Qono for Windows

Windows Defender flagged the unsigned installer from Actions run
[46358607289](https://github.com/DeanMoore96/qono-desktop/actions/runs/46358607289).
That file was `Qono-Setup-1.2.0.exe`, built by electron-builder as an NSIS
installer and never signed.

## Likely cause

Two things line up with how Defender's machine-learning detections treat this
kind of file. The exact detection name was not recorded on the download, so
this is the usual pattern rather than a quote from that scan.

1. **Unsigned NSIS installer.** An Authenticode signature is missing, so
   Defender SmartScreen and the cloud ML models have no publisher reputation.
   For unsigned Electron NSIS installers the detection name is very often
   `Trojan:Win32/Wacatac.B!ml`. `Trojan:Win32/Vigorf.A` shows up on the same
   class of file. The `.ml` suffix means a machine-learning verdict, not a
   named virus signature.
2. **A runtime PowerShell dropper in that build.** The outside-window code
   wrote a `.ps1` to a temp folder and launched
   `powershell.exe -ExecutionPolicy Bypass`, and that script compiled C# that
   called `SendInput` and UI Automation. Behavior detections on that pattern
   are often named like `Trojan:Win32/PowerShellRunner` or a
   `Behavior:Win32/Execution` verdict. Screen capture, a global hotkey, and
   click/type are normal for an assistive desktop app, but together with an
   unsigned packed installer and a spawned script they add weight.

The build no longer writes or launches PowerShell, or any other script, to
click or type. Those calls stay inside the Qono process. The installer uses
normal NSIS settings (assisted install, per-user, `compression: normal`,
which uses zlib and not maximum solid packing) and embeds the product name, version, description, and
icon. Login at startup is still only the existing Electron login item, and
only after the user turns on "Start with Windows". None of that gives an
unsigned file a reputation. A signature is what stops the false positive from
coming back on every new build.

Do not turn Defender off, and do not add an exclusion. That only hides the
warning on one PC.

## Free signing: SignPath Foundation

This is the signing path to use. It costs nothing if SignPath Foundation
accepts the project. The certificate is issued to **SignPath Foundation**, not
to Qono. SignPath checks that the signed bytes came from this public GitHub
repository via GitHub-hosted Actions. Each signing request needs a person to
approve it in SignPath.

Application form: <https://signpath.org/apply.html>

Rules: <https://signpath.org/terms.html>

Product page: <https://about.signpath.io/product/open-source>

GitHub build rules: <https://docs.signpath.io/trusted-build-systems/github>

There is no paid certificate and no paid signing service in this setup. Do not
create a self-signed certificate, and do not install any certificate into
Windows as a trusted root. A private root only changes one computer, and it
trains users to weaken trust settings. It does not help anyone else who
downloads Qono.

### What Dean has to decide before applying

The repository is already public: `https://github.com/DeanMoore96/qono-desktop`.
These items are not done, and this change does not invent them:

- **An OSI-approved license.** `package.json` says `UNLICENSED`, and there is
  no `LICENSE` file. SignPath requires an OSI-approved license on the whole
  project, with no commercial dual license. Pick the license (MIT, Apache-2.0,
  GPL, or another OSI license) and add `LICENSE` at the repository root.
  Do that as a separate decision. This branch does not add one.
- **A "Code signing policy" section on the project home page.** SignPath looks
  for the heading "Code signing policy" on the README and on the download
  page. Add it when you apply, not before the text is true. Use this wording,
  with the repository owner as the only committer, reviewer, and approver
  unless someone else joins:

  ```markdown
  ## Code signing policy

  Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

  - Committers and reviewers: [DeanMoore96](https://github.com/DeanMoore96)
  - Approvers: [DeanMoore96](https://github.com/DeanMoore96)

  Privacy: screen images, region captures, and messages the user chooses to send go to Qono's service and to the AI model the user connected. See the consent text in the app and on [qono.net](https://qono.net). Qono does not add a Windows startup entry unless the user turns on "Start with Windows".
  ```

  Do not use SignPath's sample sentence that says the program will not transfer
  any information. That sentence is false for Qono.
- **SignPath's "no hacking tools" rule.** The app, after consent and while its
  indicator is showing, reads the screen and can click or type in another
  window the user pointed at. It refuses password, payment, and Windows
  security windows. It does not scan for vulnerabilities or bypass OS
  permission dialogs. Say that plainly on the application. SignPath can still
  decline. Their rule is quoted at
  <https://signpath.org/terms.html>.
- **Multi-factor authentication** on the GitHub account and on the SignPath
  account.
- **A released build users can already download.** Point the form at the
  existing GitHub Releases page and at <https://qono.net>. The project must
  already be released in the form you want signed.
- **A short public description** of what Qono is, who it is for, and that the
  Windows download is an NSIS `.exe` (`Qono-Setup-<version>.exe`, currently 1.2.2) plus the
  installed `Qono.exe`.

### Application steps

1. Choose the OSI license and add `LICENSE`. Put the same SPDX name in
   `package.json` `"license"` when you do that.
2. Turn on MFA for GitHub.
3. Add the "Code signing policy" section to `README.md` and to the qono.net
   download page.
4. Open <https://signpath.org/apply.html> and submit:
   - Project URL: `https://github.com/DeanMoore96/qono-desktop`
   - License name and the `LICENSE` file
   - Download URL: the GitHub Releases page and `https://qono.net`
   - What the app does, including consented screen reading and click/type
   - That Windows artifacts are `Qono-Setup-<version>.exe` and `Qono.exe`
5. Wait for SignPath Foundation to accept or refuse the project. Acceptance is
   their decision. There is no fee either way.
6. After acceptance, in SignPath:
   - Create the organization and project for this repository.
   - Install the SignPath GitHub App on `DeanMoore96/qono-desktop`.
   - Add the trusted build system "GitHub.com" and link it to the project.
   - Create a signing policy whose slug you will store below. The policy must
     allow this repository's GitHub Actions builds. Every request still needs
     a manual approval by the approver named above.
   - Create an artifact configuration whose slug you will store below. It must
     sign both executables in the uploaded artifact: `Qono-Setup-*.exe` (the
     installer) and `Qono.exe` (the app). Set the product-name metadata check
     to `Qono` and the version to the `package.json` version (`1.2.2` for this
     branch). SignPath refuses files whose version resources do not match.
   - Create an API token for a user who is allowed to submit signing requests.
7. In the GitHub repository settings, add:

   | Name | Where | Value |
   | --- | --- | --- |
   | `SIGNPATH_API_TOKEN` | Actions secret | The SignPath API token |
   | `SIGNPATH_ORGANIZATION_ID` | Actions variable | SignPath organization id |
   | `SIGNPATH_PROJECT_SLUG` | Actions variable | Project slug |
   | `SIGNPATH_SIGNING_POLICY_SLUG` | Actions variable | Signing policy slug |
   | `SIGNPATH_ARTIFACT_SLUG` | Actions variable | Artifact configuration slug |

   Until every one of those is set, `.github/workflows/build.yml` skips
   SignPath and uploads the unsigned installer, as it does today.
8. Push a commit, or re-run the Windows workflow. The job uploads
   `qono-windows-unsigned`, then
   `signpath/github-action-submit-signing-request@v3` submits it. Open the
   signing-request URL from the job log and approve it. The job waits up to
   30 minutes. The signed files are uploaded as the `qono-windows` artifact.
9. Submit that signed file to Microsoft as well (below). A new signature is a
   new file. Reputation still takes time.

The workflow only signs files built by GitHub-hosted Actions from this
repository. Do not ask SignPath to sign a binary built on a laptop.

## Optional certificate already in hand

If a code-signing certificate already exists, the Windows job will pass it to
electron-builder. This is a plug-in, not a recommendation to buy a certificate.

| Secret | Value |
| --- | --- |
| `WIN_CSC_LINK` | Base64 of the `.pfx`, or an `https://` URL electron-builder can download |
| `WIN_CSC_KEY_PASSWORD` | Password for that `.pfx` |

Leave both empty to stay unsigned. Do not generate a self-signed `.pfx` for
this. When a real signature is in use, `publisherName` in `package.json`
`build.publish` can be set to the certificate's publisher so auto-update will
check it. Leave it unset while builds are unsigned, or updates will fail.

## Submit a false positive to Microsoft

Do this for every new installer that Defender flags, including this branch's
artifact. Microsoft's form is free:
<https://www.microsoft.com/en-us/wdsi/filesubmission>

1. Download the exact installer from that build's Actions artifact, for example `Qono-Setup-1.2.2.exe`. Do not
   rename it and do not re-zip it before you upload. If the artifact is a zip,
   upload the `.exe` inside it.
2. Open the form and choose the Microsoft Defender Antivirus / software
   developer submission for a file you believe was detected incorrectly.
3. Upload that `.exe`. If the installed `Qono.exe` was flagged after install,
   submit that file too, in its own submission.
4. Company name: Qono. Product name: Qono. Version: the `package.json` version of that build (`1.2.2` for the current release; do not bump it just to resubmit).
5. Detection name: copy it from the Defender toast or from
   *Windows Security → Protection history*. If the toast did not keep it, say
   the file is an unsigned Qono NSIS installer and that the expected pattern
   is `Trojan:Win32/Wacatac.B!ml` or a similar `.ml` verdict.
6. File origin: the GitHub Actions run URL for that exact build, and
   `https://github.com/DeanMoore96/qono-desktop`.
7. What it is: the Qono desktop installer. It is unsigned until SignPath
   Foundation accepts the project. It does not drop scripts. Click and type
   run inside `Qono.exe` only after the user agrees and while the on-screen
   indicator is showing.
8. Submit. Microsoft emails the result. A "clean" result applies to that
   file's hash. The next build is a different hash, so a later flag needs
   another submission. A signature is what makes later builds stop depending
   on this form.

## What this branch still uploads

With no SignPath variables and no `WIN_CSC_LINK`, the Windows job uploads an
unsigned `qono-windows` artifact: `Qono-Setup-1.2.2.exe`, its blockmap, and
`latest.yml`. That is expected. It is not a release.
