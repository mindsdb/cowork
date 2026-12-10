# Runs as the standard (non-admin) local user: installs the same server and
# anton into this user's own profile, then runs the checks against it.
$ErrorActionPreference = 'Continue'
$out = 'C:\qa\out-std'
New-Item -ItemType Directory -Force $out | Out-Null
function Step($m) { "$(Get-Date -Format o) $m" | Out-File -Append "$out\progress.txt" }
try {
  whoami /all > "$out\whoami.txt"
  # Start-Process -Credential hands down the admin's variables; use this account's own profile.
  $h = [Environment]::GetFolderPath('UserProfile')
  $env:USERPROFILE = $h; $env:HOME = $h
  $env:APPDATA = [Environment]::GetFolderPath('ApplicationData'); $env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData')
  $env:TEMP = $env:TMP = Join-Path $env:LOCALAPPDATA 'Temp'
  New-Item -ItemType Directory -Force $env:TEMP | Out-Null
  "USERPROFILE=$h APPDATA=$env:APPDATA" | Out-File "$out\profile.txt"
  $env:UV_PYTHON_INSTALL_DIR = "$h\uv-python"; $env:UV_PYTHON_PREFERENCE = 'only-managed'; $env:UV_CACHE_DIR = "$h\uv-cache"
  $venv = "$h\.cowork-stable\uv\tools\cowork-server"
  Step 'install'
  & C:\qa\bin\uv.exe venv --python 3.13 $venv *> "$out\install.log"
  $env:VIRTUAL_ENV = $venv
  & C:\qa\bin\uv.exe pip install --prerelease allow -r C:\qa\release-requirements.txt *>> "$out\install.log"
  & C:\qa\bin\uv.exe pip install --prerelease allow --no-deps 'cowork-server==0.26.12.9.1rc11' *>> "$out\install.log"
  Remove-Item Env:VIRTUAL_ENV
  $py = "$venv\Scripts\python.exe"
  & $py -c "import importlib.metadata as m, sys; print('cowork-server', m.version('cowork-server'), 'anton-agent', m.version('anton-agent'), 'python', sys.version)" *> "$out\versions.txt"
  $env:QA_PG = Get-Content C:\qa\pg.json -Raw
  Step 'diag unpatched'
  & $py C:\qa\diag.py C:\qa\no-env.json $h "$out\diag-unpatched.txt" *> "$out\diag-unpatched.log"
  foreach ($run in @(@('on', 'on'), @('off', 'off'))) {
    Step "driver $($run[1])"
    & $py C:\qa\driver.py --server-exe "$venv\Scripts\cowork-server.exe" --home $h --cowork-home "$h\.cowork-stable" --out $out --sandbox $run[0] --label $run[1] *> "$out\driver-$($run[1]).log"
  }
  Step 'patch'
  & $py C:\qa\patch_hook.py *> "$out\patch.log"
  & $py C:\qa\diag.py C:\qa\no-env.json $h "$out\diag-patched.txt" *> "$out\diag-patched.log"
  Step 'driver on-patched'
  & $py C:\qa\driver.py --server-exe "$venv\Scripts\cowork-server.exe" --home $h --cowork-home "$h\.cowork-stable" --out $out --sandbox on --label on-patched *> "$out\driver-on-patched.log"
} catch {
  $_ | Out-File "$out\error.txt"
} finally {
  Step 'done'
  'done' | Out-File "$out\done.txt"
}
