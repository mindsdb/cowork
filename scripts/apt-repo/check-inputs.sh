#!/usr/bin/env bash
# Checks what the apt publish is handed before anything is built from it: the
# two versioned download URLs of a prod release, then the two .debs behind
# them. Exits non-zero on the first problem and writes nothing.
set -euo pipefail

readonly PACKAGE=mindshub-cowork

usage() {
  cat >&2 <<'EOF'
usage: check-inputs.sh --urls <amd64-url> <arm64-url>
       check-inputs.sh --debs <deb> <deb>
EOF
  exit 2
}

die() {
  printf 'check-inputs: %s\n' "$*" >&2
  exit 1
}

check_url() {
  local arch="$1" url="$2"
  local pattern="^https://downloads\\.mindshub\\.ai/mindshub-cowork/linux-${arch}/[A-Za-z0-9._+~-]+\\.deb\$"
  [ -n "$url" ] || die "the $arch download URL is empty"
  [[ "$url" =~ $pattern ]] || die "the $arch download URL is not a versioned .deb under the linux-$arch prefix: $url"
}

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

[ $# -eq 3 ] || usage
case "$1" in
  --urls)
    check_url amd64 "$2"
    check_url arm64 "$3"
    ;;
  --debs)
    check_debs "$2" "$3"
    ;;
  *) usage ;;
esac
echo "check-inputs: $1 ok"
