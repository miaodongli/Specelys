#!/bin/bash
# Only on a disposable GitHub-hosted Apple Silicon runner. No imported keys,
# persistent secrets, developer identities, ACL exceptions or signing settings.
set -euo pipefail
[[ "$GITHUB_ACTIONS" == true && "$RUNNER_OS" == macOS && "$SPS_CI_HOST" == github-hosted ]]
[[ "$(uname -m)" == arm64 && -d "$RUNNER_TEMP" ]]
case "$RUNNER_TEMP" in /*) ;; *) exit 2;; esac
umask 077
folder=$(mktemp -d "$RUNNER_TEMP/credential-check.XXXXXXXX")
keychain="$folder/sps.keychain-db"
password=$(openssl rand -hex 32)
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 3600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
unset password
security list-keychains -d user -s "$keychain"
security default-keychain -d user -s "$keychain"
security show-keychain-info "$keychain"
