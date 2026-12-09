# Runs as the standard (non-admin) local user: installs the same server and
# anton into this user's own profile, then runs the checks against it.
$ErrorActionPreference = 'Continue'
$out = 'C:\qa\out-std'
New-Item -ItemType Directory -Force $out | Out-Null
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
  & C:\qa\bin\uv.exe venv --python 3.13 $venv *> "$out\install.log"
  $env:VIRTUAL_ENV = $venv
  & C:\qa\bin\uv.exe pip install --prerelease allow -r C:\qa\release-requirements.txt *>> "$out\install.log"
  & C:\qa\bin\uv.exe pip install --prerelease allow --no-deps 'cowork-server==0.26.12.9.1rc11' *>> "$out\install.log"
  Remove-Item Env:VIRTUAL_ENV
  & "$venv\Scripts\python.exe" -c "import importlib.metadata as m; print('cowork-server', m.version('cowork-server'), 'anton-agent', m.version('anton-agent'))" *> "$out\versions.txt"
  $env:QA_PG = Get-Content C:\qa\pg.json -Raw
  foreach ($mode in 'on', 'off') {
    & "$venv\Scripts\python.exe" C:\qa\driver.py --server-exe "$venv\Scripts\cowork-server.exe" --home $h --cowork-home "$h\.cowork-stable" --out $out --sandbox $mode *> "$out\driver-$mode.log"
  }
} catch {
  $_ | Out-File "$out\error.txt"
} finally {
  'done' | Out-File "$out\done.txt"
}
