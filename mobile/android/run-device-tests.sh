#!/usr/bin/env bash
# Run from mobile/android after building both debug APKs with -PcoworkTestApplicationId.
set -euo pipefail

package=ai.mindshub.cowork.sessiontest
runner="$package.test/androidx.test.runner.AndroidJUnitRunner"
restart=ai.mindshub.cowork.SessionRestartTest
results=$(mktemp -d)
trap 'rm -rf "$results"' EXIT

install_apk() {
  local apk=$1 expected=$2 badging
  local tools=("${ANDROID_HOME:-${ANDROID_SDK_ROOT:?Set ANDROID_HOME to the Android SDK}}"/build-tools/*/aapt)
  badging=$("${tools[${#tools[@]}-1]}" dump badging "$apk")
  if ! grep -Fq "package: name='$expected' " <<< "$badging"; then
    echo "$apk must have the isolated package name $expected" >&2
    return 1
  fi
  adb install -r -t "$apk"
}

run_cases() {
  local filter=$1 selection=$2 required
  shift 2
  adb shell am instrument -w -r -e "$filter" "$selection" "$runner" | tr -d '\r' | tee "$results/raw"
  # am instrument can exit zero even for failed, ignored, or missing tests.
  # A case's final status code is 0 when it passed and negative when it did not.
  : > "$results/passed"
  : > "$results/not-passed"
  awk -v passed="$results/passed" -v not_passed="$results/not-passed" '
    /^INSTRUMENTATION_STATUS: class=/ { sub(/^INSTRUMENTATION_STATUS: class=/, ""); cls=$0 }
    /^INSTRUMENTATION_STATUS: test=/ { sub(/^INSTRUMENTATION_STATUS: test=/, ""); method=$0 }
    /^INSTRUMENTATION_STATUS_CODE:/ {
      if ($2 == 0 && cls && method) print cls "#" method > passed
      if ($2 < 0) print "  " cls "#" method " (" $2 ")" > not_passed
      cls = method = ""
    }
  ' "$results/raw"
  if [ -s "$results/not-passed" ]; then
    echo "Device cases that did not pass in the run with -e $filter $selection, by status code: error (-1), failure (-2), ignored (-3), or assumption failure (-4)" >&2
    cat "$results/not-passed" >&2
    return 1
  fi
  if ! grep -qx 'INSTRUMENTATION_CODE: -1' "$results/raw" || ! grep -Eq '^OK \([0-9]+ tests?\)$' "$results/raw"; then
    echo "The device run with -e $filter $selection did not finish with OK" >&2
    return 1
  fi
  for required in "$@"; do
    if ! grep -Fxq "$required" "$results/passed"; then
      echo "Missing passing device case: $required" >&2
      return 1
    fi
  done
}

install_apk app/build/outputs/apk/debug/app-debug.apk "$package"
install_apk app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk "$package.test"
bridge=ai.mindshub.cowork.SessionBridgeTest
store=ai.mindshub.cowork.SessionStoreTest
run_cases notClass "$restart" \
  'com.getcapacitor.myapp.ExampleInstrumentedTest#useAppContext' \
  "$bridge#legacyRegistrationIsAbsentOnFirstPage" \
  "$bridge#mainFrameCanSaveButSameOriginChildCannotClear" \
  "$store#survivesStoreRecreationWithoutPlaintext" \
  "$store#signOutDestroysKeyAndCannotRestoreOldCiphertext" \
  "$store#otherDeploymentCannotReadOrClearSession" \
  "$store#corruptedCiphertextStartsSignedOut" \
  "$store#restoredBackupWithoutKeyStartsSignedOut"
run_cases class "$restart#aSave" "$restart#aSave"
adb shell am force-stop "$package"
run_cases class "$restart#bRestore" "$restart#bRestore"
