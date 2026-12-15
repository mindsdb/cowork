#!/usr/bin/env bash
# End-to-end test of the apt repository tools. On the host it starts one
# container per image; inside each it builds dummy packages and a throwaway
# key, serves the repository over HTTP on loopback, and drives a real apt
# client through first install, upgrade, a half-finished upload, a stale CDN
# cache, a hand-installed .deb, rollback and every input the tools must refuse.
#
# Usage: bash scripts/apt-repo/test-repo.sh
# APT_REPO_TEST_IMAGES overrides the images (default "debian:12 ubuntu:24.04").
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)

if [ "${1:-}" != "--inside" ]; then
  images=${APT_REPO_TEST_IMAGES:-"debian:12 ubuntu:24.04"}
  for image in $images; do
    echo "== $image"
    docker run --rm -e APT_REPO_TEST_CONTAINER=1 -v "$here:/apt-repo:ro" "$image" \
      bash /apt-repo/test-repo.sh --inside
  done
  echo "apt repository test passed on: $images"
  exit 0
fi

# Everything below changes the machine's apt setup, so it runs only in the
# throwaway container the host part starts.
[ "${APT_REPO_TEST_CONTAINER:-}" = 1 ] || {
  echo "test-repo.sh --inside runs only in the test container" >&2
  exit 2
}

readonly TOOLS=/apt-repo
readonly SERVE=/srv/www
readonly PUBLIC_PATH=mindshub-cowork/apt
readonly REPO="$SERVE/$PUBLIC_PATH"
readonly BASE_URL="http://127.0.0.1:8080/$PUBLIC_PATH"
readonly V0=2.261130.1 V1=2.261201.1 V2=2.261214.1
W=$(mktemp -d)
readonly W
NATIVE=$(dpkg --print-architecture)
readonly NATIVE

ok() { printf 'ok - %s\n' "$*"; }
fail() {
  printf 'FAIL - %s\n' "$*" >&2
  exit 1
}

# Runs a command that must fail, keeping its message for the log.
expect_fail() {
  local what="$1"
  shift
  if "$@" >"$W/expect-fail.log" 2>&1; then
    cat "$W/expect-fail.log" >&2
    fail "$what: the command succeeded"
  fi
  ok "$what ($(tail -n 1 "$W/expect-fail.log"))"
}

# Builds one dummy package; the marker changes the bytes of a same-version build.
make_deb() {
  local version="$1" arch="$2" marker="$3" out="$4" root
  root=$(mktemp -d)
  mkdir -p "$root/DEBIAN" "$root/opt/mindshub-cowork" "$(dirname "$out")"
  cat >"$root/DEBIAN/control" <<EOF
Package: mindshub-cowork
Version: $version
Architecture: $arch
Maintainer: apt repository test <test@example.invalid>
Description: apt repository test package
EOF
  printf '%s %s\n' "$version" "$marker" >"$root/opt/mindshub-cowork/VERSION"
  dpkg-deb --root-owner-group --build "$root" "$out" >/dev/null
  rm -rf "$root"
}

# Makes a key pair with no passphrase; prints nothing, writes <name>.{asc,secret}.
make_key() {
  local name="$1" home
  home=$(mktemp -d)
  chmod 700 "$home"
  GNUPGHOME="$home" gpg --batch --quiet --pinentry-mode loopback --passphrase '' \
    --quick-gen-key "apt test $name <$name@example.invalid>" default default 2y
  GNUPGHOME="$home" gpg --batch --armor --export >"$W/keys/$name.asc"
  GNUPGHOME="$home" gpg --batch --armor --export-secret-keys >"$W/keys/$name.secret"
  GNUPGHOME="$home" gpgconf --kill gpg-agent
  rm -rf "$home"
}

sign_with() {
  local key="$1" out="$2"
  APT_SIGNING_KEY=$(cat "$W/keys/$key.secret") bash "$TOOLS/sign-release.sh" "$out" "$W/keys/good.asc"
}

# Copies a built index into the served tree in manifest order, as the upload
# job does. With a function name, calls it after every file.
publish() {
  local out="$1" debs="$2" after_each="${3:-}" class path sha size arch src
  while read -r class path sha size arch; do
    if [ "$class" = pool ]; then
      src="$debs/$arch.deb"
      [ "$(sha256sum "$src" | awk '{print $1}')" = "$sha" ] || fail "manifest hash for $path"
      [ "$(wc -c <"$src" | tr -d ' ')" = "$size" ] || fail "manifest size for $path"
    else
      src="$out/$path"
    fi
    install -D -m 0644 "$src" "$REPO/$path"
    if [ -n "$after_each" ]; then "$after_each" "after $class $path"; fi
  done <"$out/manifest"
}

apt_update_clean() {
  if ! apt-get update >"$W/apt-update.log" 2>&1 || grep -Eq '^(W|E):' "$W/apt-update.log"; then
    cat "$W/apt-update.log" >&2
    fail "apt-get update is not clean: $1"
  fi
}

installed_version() {
  dpkg-query -W -f '${Version}' mindshub-cowork 2>/dev/null || true
}

expect_installed() {
  [ "$(installed_version)" = "$1" ] || fail "$2: installed '$(installed_version)', expected $1"
  ok "$2"
}

# --- tools and an apt that sees only the repository under test -------------

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  dpkg-dev apt-utils gnupg curl ca-certificates python3 >/dev/null
mkdir -p /root/distro-sources
find /etc/apt/sources.list.d -mindepth 1 -maxdepth 1 -exec mv {} /root/distro-sources/ \;
if [ -f /etc/apt/sources.list ]; then mv /etc/apt/sources.list /root/distro-sources/; fi
rm -rf /var/lib/apt/lists/*

mkdir -p "$W/keys" "$REPO"
# Python's server answers If-Modified-Since to the second, and this test
# rewrites files faster than that; a "not modified" would hide what is served.
cat >"$W/serve.py" <<'EOF_PY'
import http.server
import sys


class FullAnswers(http.server.SimpleHTTPRequestHandler):
    """Serves every request in full, never "not modified"."""

    def send_head(self):
        del self.headers["If-Modified-Since"]
        return super().send_head()


http.server.ThreadingHTTPServer.allow_reuse_address = True
handler = lambda *a, **k: FullAnswers(*a, directory=sys.argv[1], **k)
http.server.ThreadingHTTPServer(("127.0.0.1", 8080), handler).serve_forever()
EOF_PY
python3 "$W/serve.py" "$SERVE" >"$W/http.log" 2>&1 &
for _ in $(seq 50); do
  if curl -fs -o /dev/null "http://127.0.0.1:8080/" 2>/dev/null; then break; fi
  sleep 0.1
done
curl -fsS -o /dev/null "http://127.0.0.1:8080/" || fail "the local HTTP server did not start"

make_key good
make_key wrong
for arch in amd64 arm64; do
  make_deb "$V1" "$arch" a "$W/v1/$arch.deb"
  make_deb "$V2" "$arch" a "$W/v2/$arch.deb"
done
make_deb "$V1" "$NATIVE" b "$W/v1-other-bytes/$NATIVE.deb"
make_deb "$V0" "$NATIVE" a "$W/v0/$NATIVE.deb"
make_deb "$V2" amd64 a "$W/mixed/amd64.deb"
make_deb "$V1" arm64 a "$W/mixed/arm64.deb"

# --- inputs the publish must refuse ------------------------------------------

good_amd64="https://downloads.mindshub.ai/mindshub-cowork/linux-amd64/mindshub-cowork-$V1-amd64.deb"
good_arm64="https://downloads.mindshub.ai/mindshub-cowork/linux-arm64/mindshub-cowork-$V1-arm64.deb"
bash "$TOOLS/check-inputs.sh" --urls "$good_amd64" "$good_arm64" >/dev/null
bash "$TOOLS/check-inputs.sh" --debs "$W/v1/amd64.deb" "$W/v1/arm64.deb" >/dev/null
ok "check-inputs accepts a real pair of URLs and debs"
expect_fail "empty URL refused" bash "$TOOLS/check-inputs.sh" --urls "" "$good_arm64"
expect_fail "URL outside the prefix refused" bash "$TOOLS/check-inputs.sh" --urls \
  "https://example.com/mindshub-cowork/linux-amd64/x.deb" "$good_arm64"
expect_fail "directory URL refused" bash "$TOOLS/check-inputs.sh" --urls \
  "https://downloads.mindshub.ai/mindshub-cowork/linux-amd64/" "$good_arm64"
expect_fail "latest alias URL refused" bash "$TOOLS/check-inputs.sh" --urls \
  "https://downloads.mindshub.ai/mindshub-cowork/linux-amd64/mindshub-cowork-latest.deb" "$good_arm64"
expect_fail "preview build URL refused" bash "$TOOLS/check-inputs.sh" --urls \
  "https://downloads.mindshub.ai/mindshub-cowork/linux-amd64/mindshub-cowork-$V1-preview-abc1234-amd64.deb" "$good_arm64"
expect_fail "arm64 URL in the amd64 slot refused" bash "$TOOLS/check-inputs.sh" --urls "$good_arm64" "$good_arm64"
expect_fail "two debs of one arch refused" bash "$TOOLS/check-inputs.sh" --debs "$W/v1/amd64.deb" "$W/v1/amd64.deb"
expect_fail "two Versions refused" bash "$TOOLS/check-inputs.sh" --debs "$W/mixed/amd64.deb" "$W/mixed/arm64.deb"

mkdir -p "$W/no-index"
expect_fail "missing Packages without --first refused" \
  bash "$TOOLS/build-index.sh" "$W/no-index" "$W/refused-start" "$W/v1/amd64.deb" "$W/v1/arm64.deb"
[ ! -e "$W/refused-start" ] || fail "a refused build left $W/refused-start behind"

# --- first publish and first install -----------------------------------------

bash "$TOOLS/build-index.sh" --first "$W/out1" "$W/v1/amd64.deb" "$W/v1/arm64.deb"
for arch in amd64 arm64; do
  grep -qx "Architecture: $arch" "$W/out1/dists/stable/main/binary-$arch/Packages" \
    || fail "binary-$arch/Packages does not list the $arch package"
done
for field in 'Suite: stable' 'Codename: stable' 'Components: main' \
  'Architectures: amd64 arm64' 'Acquire-By-Hash: yes'; do
  grep -qx "$field" "$W/out1/dists/stable/Release" || fail "Release lacks '$field'"
done
ok "first index lists both arches and the Release fields apt needs"

cp -r "$W/out1" "$W/out1-wrong-key"
expect_fail "a key other than the pinned one signs nothing" sign_with wrong "$W/out1-wrong-key"
[ ! -e "$W/out1-wrong-key/dists/stable/InRelease" ] || fail "the wrong key left an InRelease"
expect_fail "no pinned key signs nothing" env APT_SIGNING_KEY="$(cat "$W/keys/good.secret")" \
  bash "$TOOLS/sign-release.sh" "$W/out1-wrong-key" "$W/keys/missing.asc"

sign_with good "$W/out1" >/dev/null
publish "$W/out1" "$W/v1"
install -m 0644 "$W/keys/good.asc" "$REPO/mindshub-cowork.asc"
gpg --batch --dearmor --output "$REPO/mindshub-cowork.gpg" "$W/keys/good.asc"

# Client setup, one-line form: the commands docs/linux-deb-package.md gives.
install -d -m 0755 /etc/apt/keyrings
curl -fsSL "$BASE_URL/mindshub-cowork.gpg" | tee /etc/apt/keyrings/mindshub-cowork.gpg >/dev/null
echo "deb [signed-by=/etc/apt/keyrings/mindshub-cowork.gpg] $BASE_URL stable main" \
  | tee /etc/apt/sources.list.d/mindshub-cowork.list >/dev/null
apt_update_clean "first publish"
apt-get install -y -qq mindshub-cowork >/dev/null
expect_installed "$V1" "clean install from the repository gets $V1"

# --- the next index refuses what it must ------------------------------------

cp -r "$REPO/dists/stable" "$W/current1"
expect_fail "same version with other bytes refused" \
  bash "$TOOLS/build-index.sh" "$W/current1" "$W/refused-bytes" "$W/v1-other-bytes/$NATIVE.deb"
expect_fail "lower version refused" \
  bash "$TOOLS/build-index.sh" "$W/current1" "$W/refused-lower" "$W/v0/$NATIVE.deb"
expect_fail "a batch with one refused deb writes nothing" \
  bash "$TOOLS/build-index.sh" "$W/current1" "$W/refused-mixed" "$W/v1-other-bytes/$NATIVE.deb" "$W/v2/amd64.deb"
for refused in refused-bytes refused-lower refused-mixed; do
  [ ! -e "$W/$refused" ] || fail "a refused build left $refused behind"
done
bash "$TOOLS/build-index.sh" "$W/current1" "$W/rerun" "$W/v1/amd64.deb" "$W/v1/arm64.deb" 2>/dev/null
for arch in amd64 arm64; do
  cmp -s "$W/rerun/dists/stable/main/binary-$arch/Packages" "$REPO/dists/stable/main/binary-$arch/Packages" \
    || fail "a rerun with the same debs changed binary-$arch/Packages"
done
ok "a rerun with the same debs leaves Packages unchanged"

# --- upgrade, one uploaded file at a time ------------------------------------

bash "$TOOLS/build-index.sh" "$W/current1" "$W/out2" "$W/v2/amd64.deb" "$W/v2/arm64.deb"
sign_with good "$W/out2" >/dev/null
cp -r "$REPO/dists/stable" "$W/served1"
publish "$W/out2" "$W/v2" apt_update_clean
ok "apt update is clean after every file of the upload"

# A CDN can keep serving an old copy of any 60 s file. With by-hash, apt never
# reads the plain Packages, and the old by-hash files are never deleted.
for arch in amd64 arm64; do
  for name in Packages Packages.gz; do
    cp "$W/served1/main/binary-$arch/$name" "$REPO/dists/stable/main/binary-$arch/$name"
  done
done
rm -rf /var/lib/apt/lists/*
apt_update_clean "new InRelease with stale Packages"
cp -r "$REPO/dists/stable" "$W/served2-stale"
for name in Release Release.gpg InRelease; do cp "$W/served1/$name" "$REPO/dists/stable/$name"; done
for arch in amd64 arm64; do
  for name in Packages Packages.gz; do
    cp "$W/out2/dists/stable/main/binary-$arch/$name" "$REPO/dists/stable/main/binary-$arch/$name"
  done
done
rm -rf /var/lib/apt/lists/*
apt_update_clean "old InRelease with new Packages"
for name in Release Release.gpg InRelease; do cp "$W/out2/dists/stable/$name" "$REPO/dists/stable/$name"; done
grep -q '"GET /mindshub-cowork/apt/dists/stable/main/binary-[a-z0-9]*/by-hash/SHA256/' "$W/http.log" \
  || fail "apt did not fetch the index by hash"
if grep -E '"GET /mindshub-cowork/apt/dists/stable/main/binary-[a-z0-9]*/Packages' "$W/http.log" >&2; then
  fail "apt fell back to a plain Packages path, which a stale CDN copy can break"
fi
ok "a stale cache of either side never breaks apt update, and apt reads the index by hash only"

# --- a rerun of an older run must not roll the published index back ----------

base1=$(sha256sum "$W/served1/InRelease" | awk '{print $1}')
sign_with good "$W/rerun" >/dev/null
expect_fail "a stale rerun built on the previous index is refused" \
  bash "$TOOLS/check-inputs.sh" --base "$base1" "$W/rerun/dists/stable/InRelease" "$REPO/dists/stable/InRelease"
expect_fail "a stale rerun of the first publish is refused" \
  bash "$TOOLS/check-inputs.sh" --base none "$W/out1/dists/stable/InRelease" "$REPO/dists/stable/InRelease"
expect_fail "a vanished index is refused" \
  bash "$TOOLS/check-inputs.sh" --base "$base1" "$W/out2/dists/stable/InRelease" none
bash "$TOOLS/check-inputs.sh" --base "$base1" "$W/out2/dists/stable/InRelease" "$W/served1/InRelease" >/dev/null
bash "$TOOLS/check-inputs.sh" --base "$base1" "$W/out2/dists/stable/InRelease" "$REPO/dists/stable/InRelease" >/dev/null
bash "$TOOLS/check-inputs.sh" --base none "$W/out1/dists/stable/InRelease" none >/dev/null
ok "the upload goes on over the index it built on, over its own, and on a first publish"

apt_update_clean "second publish"
apt-get upgrade -y -qq >/dev/null
expect_installed "$V2" "apt upgrade moves $V1 to $V2"
apt-get install -y -qq --allow-downgrades "mindshub-cowork=$V1" >/dev/null
expect_installed "$V1" "rollback with mindshub-cowork=$V1"

# --- a hand-installed .deb, then the deb822 source ---------------------------

apt-get purge -y -qq mindshub-cowork >/dev/null
rm -f /etc/apt/sources.list.d/mindshub-cowork.list /etc/apt/keyrings/mindshub-cowork.gpg
rm -rf /var/lib/apt/lists/*
apt-get install -y -qq "$W/v1/$NATIVE.deb" >/dev/null
expect_installed "$V1" "hand install of the $V1 .deb"
curl -fsSL "$BASE_URL/mindshub-cowork.gpg" | tee /etc/apt/keyrings/mindshub-cowork.gpg >/dev/null
cat >/etc/apt/sources.list.d/mindshub-cowork.sources <<EOF
Types: deb
URIs: $BASE_URL
Suites: stable
Components: main
Signed-By: /etc/apt/keyrings/mindshub-cowork.gpg
EOF
apt_update_clean "deb822 source"
apt-get upgrade -y -qq >/dev/null
expect_installed "$V2" "the hand-installed copy upgrades to $V2 once the source is added"

echo "all apt repository checks passed on $(grep -m1 "^PRETTY_NAME=" /etc/os-release | cut -d= -f2-) ($NATIVE)"
