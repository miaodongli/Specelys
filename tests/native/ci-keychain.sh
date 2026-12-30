#!/bin/bash
# Only on a disposable GitHub-hosted Apple Silicon runner. No imported keys,
# persistent secrets, developer identities, ACL exceptions or signing settings.
set -euo pipefail
[[ "$GITHUB_ACTIONS" == true && "$SPS_CI_HOST" == github-hosted ]]
[[ "$(uname -s)-$(uname -m)" == Darwin-arm64 && -d "$HOME" ]]
[[ "$HOME" =~ /(sps-vault|browser)-[[:alnum:]]{6}$ ]]
umask 077
mkdir -p "$HOME/Library/Keychains" "$HOME/Library/Preferences"
keychain="$HOME/Library/Keychains/sps.keychain-db"
test ! -e "$keychain"
password=$(openssl rand -hex 32)
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 3600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
unset password
security list-keychains -d user -s "$keychain"
security default-keychain -d user -s "$keychain"
security show-keychain-info "$keychain"
# The process that opens the Keychain must see the very same HOME as setup.
configured=$(security default-keychain -d user | sed -E 's/^[[:space:]]*//;s/"//g')
test "$configured" = "$keychain"
