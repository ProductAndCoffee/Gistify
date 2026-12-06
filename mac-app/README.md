# Gistify for macOS

Gistify is a single local app for the Firefox bookmark job. The built app includes the Node runtime, the bookmark engine, and Git. It needs macOS 13 or later and a build for the Mac's processor.

## Set up

1. Open `Gistify.app` and go to **Settings**.
2. Use **Import CLI settings…** to keep an existing bookmark folder, model, checkout, and bookmark state. For a new setup, choose a Firefox profile containing `places.sqlite` and a local Git checkout. You can also clone a GitHub repository from Settings.
3. Choose a provider and save its API key. **Test key** sends a short test request to the selected model. For a private HTTPS repository, you can save a GitHub token with **Contents: Read and write** access to that repository.
4. Use **Run now** for a manual date window. Use **Enable schedule** for hourly intervals or a nightly run. If macOS asks, allow Gistify in System Settings. Scheduling uses the app's launch agent while you are signed in. If you already installed the old CLI schedule, disable that schedule when switching to the app.

**Stop** lets the current bookmark finish and saves the work completed so far. **Restart** uses the last run's original date window and skips bookmarks the job already saved. The **Runs** page shows live output, past runs, and earlier CLI logs from the imported log directory. **Repository** shows the local summary index and links to the configured GitHub repository.

App settings, schedule state, and run logs live in `~/Library/Application Support/Gistify`. The app stores provider credentials and optional repository-specific tokens in macOS Keychain.

## Build from source

On a Mac with Xcode Command Line Tools and an official Node 22 or later binary, run `./mac-app/build.sh` from the repository root. The app is generated at `mac-app/dist/Gistify.app`. The build downloads pinned Git source, builds it for the current architecture, and bundles Node and the bookmark job dependencies.

For an offline build, supply the Git 2.52.0 source tarball through `GISTIFY_GIT_ARCHIVE` and the matching Node license through `GISTIFY_NODE_LICENSE`. Bookmark-job dependencies must already be installed. Set `GISTIFY_SIGNING_IDENTITY` to sign the app with your own identity. The default build is signed ad hoc for local use.
