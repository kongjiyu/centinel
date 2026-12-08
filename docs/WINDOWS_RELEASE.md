# Building the Windows release

This builds the Windows installer for a Centinel version that is already on GitHub, for example **v0.3.3**. The macOS files for that version are built and published separately.

## 1. One-time setup

Install these on a 64-bit Windows 10 or 11 PC:

- **Git**: <https://git-scm.com/download/win>
- **Node.js 22 LTS**: <https://nodejs.org>. The build copies this Node into the app, so use version 22.
- **pnpm**: in PowerShell, run `corepack enable`. The repository pins the pnpm version.
- **Rust**: <https://rustup.rs>, with the default `x86_64-pc-windows-msvc` toolchain.
- **Visual Studio Build Tools**: <https://visualstudio.microsoft.com/visual-cpp-build-tools/>, with the **Desktop development with C++** workload.
- WebView2 is already part of Windows 10 and 11.

## 2. Get the code and settings

```powershell
git clone https://github.com/kongjiyu/centinel.git
cd centinel
git checkout v0.3.3
pnpm install
```

Put the **`.env.production.local`** file you received from Ji Yu (Windows may hide a name that starts with a dot or add `.txt`; check it is exactly `.env.production.local`) in the repository root (the `centinel` folder, next to `package.json`). It points the app at the hosted Supabase project. Without it, the app is built against whatever `.env` you have and nobody can sign in. It holds only public values, but keep it out of chats and commits anyway. It is already git-ignored.

Make sure no `SUPABASE_URL` variable is set in your PowerShell session: it would override the file.

## 3. Build

```powershell
pnpm build
```

The first build takes a while because Rust compiles everything. When it ends, the installers are in:

- `centinel\src-tauri\target\release\bundle\msi\Centinel_0.3.3_x64_en-US.msi`
- `centinel\src-tauri\target\release\bundle\nsis\Centinel_0.3.3_x64-setup.exe` (if the NSIS bundle is produced)

The build may end with an error saying a public key was found but no private key (`TAURI_PRIVATE_KEY`). That step only signs in-app updates, and it runs after the installers are written. Check that the files above exist, then carry on. Do not try to work around it with a new key: the app only trusts updates signed with the existing one.

Next to the `.msi` you may also find `Centinel_0.3.3_x64_en-US.msi.zip`. Keep it: it is what installed apps download when they update.

## 4. Test before sending

1. Install the `.msi` on your PC.
2. Open Centinel. Windows shows **Windows protected your PC** because the installer is not code-signed. Click **More info**, then **Run anyway**.
3. Sign in, open a project and run a check on `examples\sample-shop`.
4. Confirm that **Settings → App Version** shows 0.3.3.

## 5. Hand over the files

Send Ji Yu these files from the bundle folder:

- `Centinel_0.3.3_x64_en-US.msi`
- `Centinel_0.3.3_x64_en-US.msi.zip`, if it was produced
- `Centinel_0.3.3_x64-setup.exe`, if it was produced

Ji Yu signs the update archive on the release Mac, adds the Windows entry to `latest.json` and uploads everything to the GitHub release. The update signing key never leaves that Mac.

If you have write access to the repository, you can upload the installers yourself instead:

```powershell
gh release upload v0.3.3 "centinel\src-tauri\target\release\bundle\msi\Centinel_0.3.3_x64_en-US.msi"
```

Still send the `.msi.zip` to Ji Yu so that installed Windows apps can update themselves.
