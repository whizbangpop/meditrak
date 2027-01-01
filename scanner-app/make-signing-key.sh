#!/bin/sh
# Creates the permanent signing key for the scanner app. Run it once, on your own
# computer or server. Needs Java's keytool, or Docker.
set -eu
umask 077
dir="${1:-$HOME/meditrak-signing}"
if [ -e "$dir/release.jks" ]; then
  echo "There is already a key in $dir. Keep using that one: a new key can't update installed apps." >&2
  exit 1
fi
mkdir -p "$dir"
dir=$(cd "$dir" && pwd)
pass=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
make_key() {
  "$@" -genkeypair -keystore "$store" -storetype PKCS12 -alias meditrak -keyalg RSA -keysize 4096 \
    -validity 20000 -dname "CN=Meditrak Scanner" -storepass:env KEY_PASS
}
export KEY_PASS="$pass"
if command -v keytool >/dev/null 2>&1; then
  store="$dir/release.jks"
  make_key keytool
else
  store=/out/release.jks
  make_key docker run --rm -u "$(id -u):$(id -g)" -e KEY_PASS -v "$dir:/out" eclipse-temurin:21-jdk keytool
fi
printf '%s' "$pass" > "$dir/SCANNER_KEYSTORE_PASSWORD.txt"
base64 < "$dir/release.jks" | tr -d '\n' > "$dir/SCANNER_KEYSTORE_BASE64.txt"
cat <<TXT

Key created in $dir

1. On GitHub: repository Settings > Secrets and variables > Actions > New repository secret.
   Add two secrets, each named after its file, with the file's contents as the value:
     SCANNER_KEYSTORE_BASE64
     SCANNER_KEYSTORE_PASSWORD
2. Back up the whole folder somewhere safe, such as your password manager.
   If it's lost, the app has to be uninstalled before it can be updated again.
   Never commit it or share it.
TXT
