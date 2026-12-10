# SOAP Client

Small. Secure. Just SOAP. A clutter-free desktop client for testing SOAP web services, for macOS and Linux.

![SOAP Client sending a request: the CapitalCity operation returns New Delhi, with all four assertions passing](docs/screenshots/request-response.png)

## Download

**macOS 11 or later** (Apple Silicon and Intel): download the latest `.dmg` from the
[Releases page](https://github.com/yedhukrishnan/soap-client/releases/latest), open it and drag
**SOAP Client** into **Applications**.

**Linux** (x86_64 and arm64): download from the same page.

- **Debian 12+ / Ubuntu 22.04+:** `sudo apt install ./soap-client_<version>_<arch>.deb`
- **Arch Linux:** `sudo pacman -U soap-client-bin-<version>-1-x86_64.pkg.tar.zst`

Secrets are kept in your keyring through the Secret Service API, so a keyring such as GNOME Keyring,
KWallet or KeePassXC must be running; without one they are kept only until the app quits.

## Getting started

The quickest way in is the sample project: click **Open the sample project** on the welcome screen
(or **Help › Open Sample Project**). It calls a free public calculator service and is already set up
with variables, two environments and a secret. The [getting started guide](https://yedhu.me/soap-client/getting-started/)
walks through it step by step, with screenshots. In short, to do the same with your own service:

1. **Import a WSDL** from a link or a file, then click an operation in the sidebar to create a request.
2. **Add variables:** open **Variables & Environments** (the `{{x}}` button next to the environment
   picker). Project variables apply to every request.
3. **Use them** by writing `{{name}}` in the body, endpoint, SOAPAction, headers or auth fields, or type
   `{{` to pick one from a list. Hover a variable in the body to see its value and where it comes from.
4. **Add environments** (e.g. one per supplier, or test and production) in the same dialog. While an
   environment is active, its variables replace project variables with the same name. Switch with the
   picker at the top of the sidebar.
5. **Mark passwords and keys as secret** with the 🔓 button. Their values go to your OS keychain and
   never into the project file; requests use them like any other variable.

## Features

- **Import a WSDL** from a link or a file, including the schemas it imports. Works offline afterwards.
- **Ready-made requests** for every operation, generated from the schemas. SOAP 1.1 and 1.2.
- **Checked against the WSDL as you type:** missing or misplaced elements, wrong namespaces, values that don't fit their type, and a mismatched SOAP version or SOAPAction are underlined in the editor. These are only warnings and can be turned off; only malformed XML stops a request from being sent.
- **Environments and variables:** use `{{name}}` anywhere in a request and switch servers or credentials in one click. Mistyped placeholders such as `{{password}` are flagged.
- **Secrets stay private:** stored in the macOS Keychain (unlocked with Touch ID) or the Linux keyring, never in project files.
- **Checks on every send:** status, XPath, contains, no SOAP Fault and response time.
- **Authentication:** HTTP Basic and WS-Security UsernameToken, plus custom headers.
- **Autosave:** your work is restored when you reopen the app. Projects can be shared as `.json` files.

<p>
  <img src="docs/screenshots/validation.png" width="49%" alt="A mistyped variable underlined in the request editor, with its warning shown on hover">
  <img src="docs/screenshots/environments.png" width="49%" alt="The Variables & Environments dialog">
  <img src="docs/screenshots/response-view.png" width="49%" alt="A pretty-printed SOAP response">
  <img src="docs/screenshots/welcome.png" width="49%" alt="The welcome screen">
</p>

## Building from source

You need Rust and Node.js 20.19+ (or 22.12+). On Linux, also install WebKitGTK
(on Debian/Ubuntu: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libdbus-1-dev build-essential`;
on Arch: `webkit2gtk-4.1 base-devel`).

```sh
npm install
npm run tauri dev     # run the app
npm run tauri build   # build packages into target/release/bundle/
cargo test            # run the tests
```

Maintainers: see [docs/RELEASING.md](docs/RELEASING.md) for macOS and Linux releases.

## Privacy and security

Secrets never leave your Keychain except to be sent to your own endpoints, shared project files can't
use your saved secrets without asking, and WSDLs from the web can't read local files.

Once a day, the app downloads `https://yedhu.me/soap-client/latest.json` to see whether a newer
version exists. It sends nothing about you or your projects; like any download, the server
(GitHub Pages) sees your IP address.
To turn it off, uncheck **Check for Updates Automatically** in the app menu (macOS) or the Help menu (Linux).

To report a security concern, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 [Yedhu Krishnan](https://yedhu.me)
