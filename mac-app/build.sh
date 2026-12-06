#!/bin/bash
set -euo pipefail

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
output_dir="$project_dir/mac-app/dist"
node_binary="${GISTIFY_NODE_BINARY:-$(command -v node)}"
architecture="$(uname -m)"
node_version="$("$node_binary" -p 'process.versions.node')"
"$node_binary" -e 'require("node:sqlite")' 2>/dev/null
git_version=2.52.0
git_checksum=6880cb1e737e26f81cf7db9957ab2b5bb2aa1490d87619480b860816e0c10c32
stage="$(mktemp -d "${TMPDIR:-/tmp}/gistify-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
bundle="$stage/Gistify.app"
contents="$bundle/Contents"
resources="$contents/Resources"
engine="$resources/engine"
mkdir -p "$contents/MacOS" "$contents/Library/LaunchAgents" "$resources/node/bin" "$engine/bookmark-job" "$engine/lib"

if [[ "$(lipo -archs "$node_binary")" == "$architecture" ]]; then
    cp "$node_binary" "$resources/node/bin/node"
else
    lipo -thin "$architecture" "$node_binary" -output "$resources/node/bin/node"
    chmod +x "$resources/node/bin/node"
fi
if [[ -n "${GISTIFY_NODE_LICENSE:-}" ]]; then
    cp "$GISTIFY_NODE_LICENSE" "$resources/node/LICENSE"
else
    curl --fail --silent --show-error --location \
        "https://raw.githubusercontent.com/nodejs/node/v$node_version/LICENSE" -o "$resources/node/LICENSE"
fi

archive="${GISTIFY_GIT_ARCHIVE:-$stage/git-$git_version.tar.gz}"
if [[ ! -f "$archive" ]]; then
    curl --fail --silent --show-error --location \
        "https://www.kernel.org/pub/software/scm/git/git-$git_version.tar.gz" -o "$archive"
fi
echo "$git_checksum  $archive" | shasum -a 256 -c -
tar -xzf "$archive" -C "$stage"
git_source="$stage/git-$git_version"
workers="$(sysctl -n hw.logicalcpu 2>/dev/null || true)"
if ! MACOSX_DEPLOYMENT_TARGET=13.0 make -C "$git_source" -j "${workers:-8}" \
    prefix="$resources/git" RUNTIME_PREFIX=YesPlease NO_GETTEXT=YesPlease NO_TCLTK=YesPlease \
    NO_PERL=YesPlease NO_OPENSSL=YesPlease install > "$stage/git-build.log" 2>&1; then
    tail -50 "$stage/git-build.log" >&2
    exit 1
fi
cp "$git_source/COPYING" "$resources/git/COPYING"

cp -R "$project_dir/config" "$engine/config"
cp "$project_dir/lib/markdown.js" "$engine/lib/"
cp -R "$project_dir/bookmark-job/lib" "$project_dir/bookmark-job/bin" "$engine/bookmark-job/"
cp "$project_dir/bookmark-job/package.json" "$project_dir/bookmark-job/package-lock.json" "$engine/bookmark-job/"
if [[ -d "$project_dir/bookmark-job/node_modules" ]]; then
    cp -R "$project_dir/bookmark-job/node_modules" "$engine/bookmark-job/"
else
    (cd "$engine/bookmark-job" && npm ci --omit=dev --ignore-scripts)
fi
"$node_binary" -e 'const { PROVIDERS } = require(process.argv[1]); process.stdout.write(JSON.stringify(Object.entries(PROVIDERS).map(([id, {name, model, keyHelp}]) => ({id, name, model, keyHelp}))))' \
    "$project_dir/config/providers.js" > "$resources/providers.json"

sips -s format png -z 512 512 "$project_dir/icons/icon-96.png" --out "$stage/icon.png" >/dev/null
sips -s format icns "$stage/icon.png" --out "$resources/Gistify.icns" >/dev/null
cp "$project_dir/mac-app/Info.plist" "$contents/Info.plist"
cp "$project_dir/mac-app/com.gistify.desktop.scheduler.plist" "$contents/Library/LaunchAgents/"
plutil -lint "$contents/Info.plist" "$contents/Library/LaunchAgents/com.gistify.desktop.scheduler.plist"
swiftc -disable-sandbox -target "$architecture-apple-macosx13.0" \
    -module-cache-path "$stage/swift-cache" -O "$project_dir"/mac-app/Sources/*.swift -o "$contents/MacOS/Gistify"

# Lipo rewrites the bundled executable, so sign it before sealing the app.
codesign --force --sign - "$resources/node/bin/node"
codesign --force --sign "${GISTIFY_SIGNING_IDENTITY:--}" "$bundle"
codesign --verify --strict "$bundle"

mkdir -p "$output_dir"
if [[ -d "$output_dir/Gistify.app" ]]; then
    mv "$output_dir/Gistify.app" "$stage/previous.app"
fi
mv "$bundle" "$output_dir/Gistify.app"
echo "$output_dir/Gistify.app"
