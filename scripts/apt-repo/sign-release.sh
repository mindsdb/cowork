#!/usr/bin/env bash
# Signs the Release that build-index.sh wrote, with the private key in
# APT_SIGNING_KEY, and only when that key is the one pinned in the repository.
# Writes InRelease and Release.gpg next to Release, after gpgv accepts both
# against the pinned key; on any failure neither file is written.
set -euo pipefail

# Prints the usage and exits.
usage() {
  echo "usage: APT_SIGNING_KEY=<armored private key> sign-release.sh <out-dir> <pinned-public-key.asc>" >&2
  exit 2
}

# Prints the problem and exits non-zero.
die() {
  printf 'sign-release: %s\n' "$*" >&2
  exit 1
}

# Reads gpg --with-colons output and prints the fingerprint of each primary key.
primary_fingerprints() {
  awk -F: '
    $1 == "pub" || $1 == "sec" { want = 1; next }
    $1 == "sub" || $1 == "ssb" { want = 0; next }
    $1 == "fpr" && want { print $10; want = 0 }'
}

[ $# -eq 2 ] || usage
out="$1"
pinned="$2"
dists="$out/dists/stable"

[ -f "$dists/Release" ] || die "no Release in $dists"
[ -f "$pinned" ] || die "no pinned public key at $pinned; the repository signing key is not set up yet"
[ -n "${APT_SIGNING_KEY:-}" ] || die "APT_SIGNING_KEY is empty"

work=$(mktemp -d)
export GNUPGHOME="$work/gnupg"
mkdir -m 700 "$GNUPGHOME"
cleanup() {
  gpgconf --kill gpg-agent >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

pinned_fpr=$(gpg --batch --with-colons --import-options show-only --import "$pinned" 2>/dev/null | primary_fingerprints)
[ "$(printf '%s\n' "$pinned_fpr" | grep -c .)" -eq 1 ] || die "$pinned must hold exactly one public key"

printf '%s\n' "$APT_SIGNING_KEY" | gpg --batch --quiet --import 2>/dev/null \
  || die "APT_SIGNING_KEY is not a key gpg can import"
unset APT_SIGNING_KEY
secret_fpr=$(gpg --batch --with-colons --list-secret-keys | primary_fingerprints)
[ "$(printf '%s\n' "$secret_fpr" | grep -c .)" -eq 1 ] || die "APT_SIGNING_KEY must hold exactly one private key"
[ "$secret_fpr" = "$pinned_fpr" ] \
  || die "the signing key $secret_fpr is not the pinned key $pinned_fpr; nothing was signed"

# Signs with the checked key only, never gpg's default choice.
sign() {
  gpg --batch --yes --pinentry-mode loopback --digest-algo SHA512 \
    --local-user "$secret_fpr" "$@"
}
sign --clearsign --output "$work/InRelease" "$dists/Release"
sign --armor --detach-sign --output "$work/Release.gpg" "$dists/Release"

gpg --batch --dearmor --output "$work/pinned.gpg" "$pinned"
gpgv --keyring "$work/pinned.gpg" "$work/InRelease" 2>/dev/null \
  || die "gpgv rejected InRelease against the pinned key"
gpgv --keyring "$work/pinned.gpg" "$work/Release.gpg" "$dists/Release" 2>/dev/null \
  || die "gpgv rejected Release.gpg against the pinned key"

mv "$work/InRelease" "$work/Release.gpg" "$dists/"
printf 'sign-release: signed %s with %s\n' "$dists/Release" "$secret_fpr"
