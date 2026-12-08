#!/bin/bash
set -euo pipefail

# Build a local Maven staging bundle. Nothing is uploaded.
# Use the explicitly approved release workflow for remote publication.
cd "$(dirname "$0")"

if [ "$#" -ne 0 ]; then
    echo "Usage: ./publish.sh (local staging only)" >&2
    exit 2
fi

VERSION=$(sed -n 's/^version=//p' gradle.properties)
test -n "$VERSION"
echo "Preparing Artemis $VERSION in build/staging-deploy"
rm -rf build/staging-deploy build/artemis-sdk.zip
./gradlew publishAllPublicationsToLocalStagingRepository --no-daemon --stacktrace
test -d build/staging-deploy/xyz/selenus
find build/staging-deploy/xyz/selenus -name '*.pom' -print
(cd build/staging-deploy && zip -qr ../artemis-sdk.zip .)
echo "Local bundle: build/artemis-sdk.zip"
echo "No registry upload performed."
