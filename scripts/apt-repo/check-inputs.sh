#!/usr/bin/env bash
# Checks what the apt publish is handed before anything is built or written:
# the two versioned download URLs of a prod release, the two .debs behind them,
# and, before the upload, that the published index is still the one this run
# built on. Exits non-zero on the first problem and writes nothing.
set -euo pipefail

readonly PACKAGE=mindshub-cowork

# Prints the usage and exits.
usage() {
  cat >&2 <<'EOF'
usage: check-inputs.sh --urls <amd64-url> <arm64-url>
       check-inputs.sh --debs <deb> <deb>
       check-inputs.sh --base <base-sha256|none> <own-InRelease> <published-InRelease|none>
EOF
  exit 2
}

# Prints the problem and exits non-zero.
die() {
  printf 'check-inputs: %s\n' "$*" >&2
  exit 1
}

# Refuses anything but the versioned prod download of one architecture: never
# the `-latest` alias, which each release rewrites, nor a preview or stable name.
check_url() {
  local arch="$1" url="$2"
  local pattern="^https://downloads\\.mindshub\\.ai/mindshub-cowork/linux-${arch}/mindshub-cowork-[0-9][0-9A-Za-z.+~]*-${arch}\\.deb\$"
  [ -n "$url" ] || die "the $arch download URL is empty"
  [[ "$url" =~ $pattern ]] || die "the $arch download URL is not a versioned prod .deb under the linux-$arch prefix: $url"
}

# Requires one amd64 and one arm64 deb of the package, at one Version.
check_debs() {
  local deb pkg arch version first_version=""
  local seen_amd64=0 seen_arm64=0
  for deb in "$@"; do
    [ -f "$deb" ] || die "no such deb: $deb"
    pkg=$(dpkg-deb -f "$deb" Package)
    arch=$(dpkg-deb -f "$deb" Architecture)
    version=$(dpkg-deb -f "$deb" Version)
    [ "$pkg" = "$PACKAGE" ] || die "$deb is package '$pkg', not $PACKAGE"
    case "$arch" in
      amd64) seen_amd64=$((seen_amd64 + 1)) ;;
      arm64) seen_arm64=$((seen_arm64 + 1)) ;;
      *) die "$deb has Architecture '$arch'" ;;
    esac
    if [ -z "$first_version" ]; then
      first_version="$version"
    elif [ "$version" != "$first_version" ]; then
      die "the debs carry two Versions: $first_version and $version"
    fi
  done
  [ "$seen_amd64" -eq 1 ] && [ "$seen_arm64" -eq 1 ] \
    || die "expected one amd64 and one arm64 deb, got $seen_amd64 amd64 and $seen_arm64 arm64"
}

# The upload may go on only while the published InRelease is the one prepare
# built on (or, on a rerun of the upload alone, this run's own). Anything else
# means a later release published since, and uploading would roll it back.
check_base() {
  local base="$1" own="$2" published="$3" published_sha own_sha
  [ -f "$own" ] || die "no InRelease from this run at $own"
  own_sha=$(sha256sum "$own" | awk '{print $1}')
  if [ "$published" = none ]; then
    [ "$base" = none ] || die "the published InRelease is gone, but this run built on $base; refusing to upload"
    return
  fi
  [ -f "$published" ] || die "no published InRelease at $published"
  published_sha=$(sha256sum "$published" | awk '{print $1}')
  [ "$published_sha" = "$base" ] || [ "$published_sha" = "$own_sha" ] \
    || die "the published index moved on since this run read it (built on ${base}, published ${published_sha}); a later release has published, so this one is not needed"
}

case "${1:-}" in
  --urls)
    [ $# -eq 3 ] || usage
    check_url amd64 "$2"
    check_url arm64 "$3"
    ;;
  --debs)
    [ $# -eq 3 ] || usage
    check_debs "$2" "$3"
    ;;
  --base)
    [ $# -eq 4 ] || usage
    check_base "$2" "$3" "$4"
    ;;
  *) usage ;;
esac
echo "check-inputs: $1 ok"
