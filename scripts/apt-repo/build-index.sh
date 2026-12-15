#!/usr/bin/env bash
# Builds the next index of the mindshub-cowork apt repository from the index
# that is already published and this release's .debs. It never signs and never
# uploads: sign-release.sh signs the Release written here, and the publish
# workflow uploads the files in the order of the manifest written here.
#
# Every published version stays in the index, so a user can roll back with
# `apt install mindshub-cowork=<version>`. Nothing in the output replaces an
# immutable file: pool and by-hash paths are named after their content.
set -euo pipefail

readonly SUITE=stable
readonly COMPONENT=main
readonly ARCHES=(amd64 arm64)

# Prints the usage and exits.
usage() {
  cat >&2 <<'EOF'
usage: build-index.sh <current-dists-dir | --first> <out-dir> <deb>...

  current-dists-dir  a copy of the published dists/stable/ directory
  --first            start from an empty repository (the very first publish)
  out-dir            must not exist; written only when every check passes

Writes <out-dir>/dists/stable/{Release, main/binary-*/Packages[.gz], by-hash}
and <out-dir>/manifest, the upload order. Paths are relative to the
repository root.
EOF
  exit 2
}

# Prints the problem and exits non-zero.
die() {
  printf 'build-index: %s\n' "$*" >&2
  exit 1
}

# Prints "package<TAB>version<TAB>sha256" for each stanza of a Packages file.
existing_entries() {
  awk 'BEGIN { RS = "" }
    {
      pkg = ""; ver = ""; sha = ""
      n = split($0, lines, "\n")
      for (i = 1; i <= n; i++) {
        if (lines[i] ~ /^Package: /) pkg = substr(lines[i], 10)
        else if (lines[i] ~ /^Version: /) ver = substr(lines[i], 10)
        else if (lines[i] ~ /^SHA256: /) sha = substr(lines[i], 9)
      }
      if (pkg != "") printf "%s\t%s\t%s\n", pkg, ver, sha
    }' "$1"
}

# Prints the Packages stanza for one deb, with its pool path as Filename.
scan_stanza() {
  local deb="$1" pool_path="$2" scan="$3" stanza
  rm -rf "$scan"
  mkdir -p "$scan/$(dirname "$pool_path")"
  cp "$deb" "$scan/$pool_path"
  stanza=$(cd "$scan" && dpkg-scanpackages --multiversion pool)
  printf '%s\n' "$stanza" | grep -qxF "Filename: $pool_path" \
    || die "dpkg-scanpackages did not record $pool_path for $deb"
  printf '%s\n' "$stanza"
}

[ $# -ge 3 ] || usage
current="$1"
out="$2"
shift 2

[ ! -e "$out" ] || die "$out already exists; give a directory that does not"
[ -d "$(dirname "$out")" ] || die "the parent of $out does not exist"
if [ "$current" != "--first" ]; then
  [ -d "$current" ] || die "no current index at $current (pass --first only for the very first publish)"
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
stage="$work/out"
dists="$stage/dists/$SUITE"
pool_lines="$work/pool-lines"
: >"$pool_lines"

for arch in "${ARCHES[@]}"; do
  mkdir -p "$dists/$COMPONENT/binary-$arch"
  raw="$dists/$COMPONENT/binary-$arch/Packages.in"
  if [ "$current" = "--first" ]; then
    : >"$raw"
  else
    published="$current/$COMPONENT/binary-$arch/Packages"
    [ -f "$published" ] || die "no $published; refusing to start the index over (use --first only for the very first publish)"
    cp "$published" "$raw"
  fi
done

for deb in "$@"; do
  [ -f "$deb" ] || die "no such deb: $deb"
  pkg=$(dpkg-deb -f "$deb" Package)
  version=$(dpkg-deb -f "$deb" Version)
  arch=$(dpkg-deb -f "$deb" Architecture)
  [[ "$pkg" =~ ^[a-z0-9][a-z0-9.+-]+$ ]] || die "$deb: unexpected Package '$pkg'"
  [[ "$version" =~ ^[0-9][A-Za-z0-9.+~-]*$ ]] || die "$deb: unexpected Version '$version'"
  case "$arch" in
    amd64 | arm64) ;;
    *) die "$deb: Architecture '$arch' is not one this repository serves" ;;
  esac

  sha=$(sha256sum "$deb" | awk '{print $1}')
  size=$(wc -c <"$deb" | tr -d ' ')
  pool_path="pool/$COMPONENT/${pkg:0:1}/$pkg/${pkg}_${version}_${arch}.deb"
  raw="$dists/$COMPONENT/binary-$arch/Packages.in"

  known=$(existing_entries "$raw" | awk -F'\t' -v p="$pkg" -v v="$version" '$1 == p && $2 == v { print $3 }')
  if [ -n "$known" ]; then
    [ "$known" = "$sha" ] \
      || die "$pkg $version ($arch) is already published with other bytes (published $known, given $sha); cut a new version"
    printf 'build-index: %s %s (%s) is already in the index with the same bytes\n' "$pkg" "$version" "$arch" >&2
  else
    while IFS=$'\t' read -r listed_pkg listed_version _; do
      [ "$listed_pkg" = "$pkg" ] || continue
      dpkg --compare-versions "$version" gt "$listed_version" \
        || die "$pkg $version ($arch) does not sort above $listed_version, which is already published"
    done < <(existing_entries "$raw")
    scan_stanza "$deb" "$pool_path" "$work/scan" >>"$raw"
    printf '\n' >>"$raw"
  fi
  printf 'pool %s %s %s %s\n' "$pool_path" "$sha" "$size" "$arch" >>"$pool_lines"
done

byhash_lines="$work/byhash-lines"
index_lines="$work/index-lines"
: >"$byhash_lines"
: >"$index_lines"
for arch in "${ARCHES[@]}"; do
  dir="$dists/$COMPONENT/binary-$arch"
  rel="dists/$SUITE/$COMPONENT/binary-$arch"
  awk 'BEGIN { RS = ""; ORS = "\n\n" } { print }' "$dir/Packages.in" >"$dir/Packages"
  rm "$dir/Packages.in"
  gzip -9nc "$dir/Packages" >"$dir/Packages.gz"
  mkdir -p "$dir/by-hash/SHA256"
  for name in Packages Packages.gz; do
    hash=$(sha256sum "$dir/$name" | awk '{print $1}')
    cp "$dir/$name" "$dir/by-hash/SHA256/$hash"
    printf 'byhash %s/by-hash/SHA256/%s\n' "$rel" "$hash" >>"$byhash_lines"
    printf 'index %s/%s\n' "$rel" "$name" >>"$index_lines"
  done
done

# apt fetches by-hash under the strongest hash Release lists, so Release lists
# only the one the by-hash copies are named by; otherwise apt silently falls
# back to the plain Packages path, which a stale CDN copy breaks.
(
  cd "$dists"
  apt-ftparchive \
    -o APT::FTPArchive::Release::MD5=false \
    -o APT::FTPArchive::Release::SHA1=false \
    -o APT::FTPArchive::Release::SHA512=false \
    -o APT::FTPArchive::Release::Origin=mindshub \
    -o APT::FTPArchive::Release::Label=mindshub-cowork \
    -o APT::FTPArchive::Release::Suite="$SUITE" \
    -o APT::FTPArchive::Release::Codename="$SUITE" \
    -o APT::FTPArchive::Release::Architectures="${ARCHES[*]}" \
    -o APT::FTPArchive::Release::Components="$COMPONENT" \
    -o APT::FTPArchive::Release::Description="mindshub-cowork desktop app" \
    -o APT::FTPArchive::Release::Acquire-By-Hash=yes \
    release . >"$work/Release"
)
grep -qx 'Acquire-By-Hash: yes' "$work/Release" || die "apt-ftparchive did not write Acquire-By-Hash"
if [ "$(grep -cE '^(MD5Sum|SHA1|SHA256|SHA512):' "$work/Release")" -ne 1 ] || ! grep -qx 'SHA256:' "$work/Release"; then
  die "Release must list SHA256 only, the hash the by-hash copies are named by"
fi
mv "$work/Release" "$dists/Release"

{
  cat "$pool_lines" "$byhash_lines" "$index_lines"
  printf 'release dists/%s/Release\n' "$SUITE"
  printf 'release dists/%s/Release.gpg\n' "$SUITE"
  printf 'release dists/%s/InRelease\n' "$SUITE"
} >"$stage/manifest"

mv "$stage" "$out"
