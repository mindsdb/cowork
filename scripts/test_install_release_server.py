"""Release artifacts and preflight failures must preserve the reviewed selection."""

import contextlib
import datetime
import hashlib
import http.server
import importlib.metadata
import importlib.util
import io
import ipaddress
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import URLError
from urllib.request import install_opener
import zipfile

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID


spec = importlib.util.spec_from_file_location("install_release_server", Path(__file__).with_name("install_release_server.py"))
installer = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = installer
spec.loader.exec_module(installer)
CONTRACT = "anton-agent==1.0.0\nfixture-dependency==1.0.0\n"


def wheel(name="cowork_server", version="1.0.0", requirements=(), contract=CONTRACT, extra_files=None):
    archive = io.BytesIO()
    prefix = f"{name}-{version}.dist-info"
    with zipfile.ZipFile(archive, "w") as output:
        output.writestr(prefix + "/METADATA", f"Metadata-Version: 2.3\nName: {name}\nVersion: {version}\n" + "".join(f"Requires-Dist: {r}\n" for r in requirements))
        output.writestr(prefix + "/WHEEL", "Wheel-Version: 1.0\nGenerator: fixture\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
        if name == "cowork_server":
            output.writestr(prefix + "/entry_points.txt", "[console_scripts]\ncowork-server = fixture_server:main\n")
            output.writestr("fixture_server.py", "def main(): print('fixture server')\n")
        for filename, data in (extra_files or {}).items():
            output.writestr(filename, data)
        if contract is not None:
            output.writestr(installer.CONTRACT_MEMBER, contract)
        output.writestr(prefix + "/RECORD", "".join(f"{filename},,\n" for filename in [*output.namelist(), prefix + "/RECORD"]))
    return archive.getvalue()


def metadata(data):
    return json.dumps({"info": {"version": "1.0.0"}, "urls": [{"filename": "cowork_server-1.0.0-py3-none-any.whl", "url": "https://files.pythonhosted.org/server.whl", "digests": {"sha256": hashlib.sha256(data).hexdigest()}}]}).encode()


def source_project(directory, name, requirements=()):
    """A real PEP 517 source project whose backend needs only the standard library."""
    project = directory / name
    project.mkdir()
    (project / "pyproject.toml").write_text(
        '[build-system]\nrequires = []\nbuild-backend = "fixture_backend"\nbackend-path = ["."]\n'
    )
    prefix = name.replace("-", "_") + "-1.0.0.dist-info"
    metadata_text = f"Metadata-Version: 2.3\nName: {name}\nVersion: 1.0.0\n" + "".join(f"Requires-Dist: {requirement}\n" for requirement in requirements)
    (project / "PKG-INFO").write_text(metadata_text)
    (project / "fixture_backend.py").write_text(
        "from pathlib import Path\nimport zipfile\n"
        f"METADATA = {metadata_text!r}\nPREFIX = {prefix!r}\n"
        "def prepare_metadata_for_build_wheel(metadata_directory, config_settings=None):\n"
        "    target = Path(metadata_directory) / PREFIX\n"
        "    target.mkdir()\n"
        "    (target / 'METADATA').write_text(METADATA)\n"
        "    return PREFIX\n"
        "def build_wheel(wheel_directory, config_settings=None, metadata_directory=None):\n"
        "    filename = PREFIX.removesuffix('.dist-info') + '-py3-none-any.whl'\n"
        "    with zipfile.ZipFile(Path(wheel_directory) / filename, 'w') as archive:\n"
        "        archive.writestr(PREFIX + '/METADATA', METADATA)\n"
        "        archive.writestr(PREFIX + '/WHEEL', 'Wheel-Version: 1.0\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')\n"
        "        archive.writestr(PREFIX + '/RECORD', '')\n"
        "    return filename\n"
    )
    return project


def source_archive(directory, name):
    project = source_project(directory, name)
    archive = directory / f"{name}-1.0.0.tar.gz"
    with tarfile.open(archive, "w:gz") as output:
        output.add(project, arcname=f"{name}-1.0.0")
    return archive


def git_project(directory, name, requirements=()):
    project = source_project(directory, name, requirements)
    # Git projects need the backend to prepare metadata, as hatch-vcs does.
    # A pre-generated PKG-INFO would bypass the source-build restriction.
    (project / "PKG-INFO").unlink()
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    common = ["git", "-C", str(project), "-c", "user.name=Release fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false"]
    for args in (["init", "-q"], ["add", "."], ["commit", "-qm", "Source fixture"]):
        subprocess.run([*common, *args], check=True, capture_output=True, env=env)
    commit = subprocess.check_output([*common, "rev-parse", "HEAD"], text=True, env=env).strip()
    return "git+" + project.as_uri() + "@" + commit, commit


def tls_authority(directory, name, host="127.0.0.1"):
    """A throwaway root and a server certificate it signs for host, as PEM files."""
    now = datetime.datetime.now(datetime.timezone.utc)
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, f"{name} root")])
    usage = dict(digital_signature=True, content_commitment=False, key_encipherment=False, data_encipherment=False, key_agreement=False, encipher_only=False, decipher_only=False)
    root = (
        x509.CertificateBuilder().subject_name(subject).issuer_name(subject).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(minutes=5)).not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(x509.KeyUsage(**usage, key_cert_sign=True, crl_sign=True), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )
    server_key = ec.generate_private_key(ec.SECP256R1())
    try:
        alternative = x509.IPAddress(ipaddress.ip_address(host))
    except ValueError:
        alternative = x509.DNSName(host)
    server = (
        x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, host)])).issuer_name(subject).public_key(server_key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(minutes=5)).not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.KeyUsage(**usage, key_cert_sign=False, crl_sign=False), critical=True)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.SubjectAlternativeName([alternative]), critical=False)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )
    paths = {part: Path(directory) / f"{name}-{part}.pem" for part in ("root", "certificate", "key")}
    paths["root"].write_bytes(root.public_bytes(serialization.Encoding.PEM))
    paths["certificate"].write_bytes(server.public_bytes(serialization.Encoding.PEM))
    paths["key"].write_bytes(server_key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    paths["thumbprint"] = root.fingerprint(hashes.SHA1()).hex()
    return paths


@contextlib.contextmanager
def https_server(authority, body=b"release bytes"):
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(authority["certificate"], authority["key"])
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"https://127.0.0.1:{server.server_address[1]}/release"
    finally:
        server.shutdown()
        server.server_close()


class ReleaseTests(unittest.TestCase):
    def test_exact_artifact_contract_is_used(self):
        data = wheel()
        with tempfile.TemporaryDirectory() as directory, patch.object(installer, "download", side_effect=[metadata(data), data]):
            release = installer.prepare("cowork-server==1.0.0", Path(directory))
            self.assertEqual(release.contract, CONTRACT)
            self.assertEqual(Path(release.source).read_bytes(), data)
            self.assertEqual(release.version, "1.0.0")

    def test_bad_artifact_hash_fails(self):
        data = wheel()
        with tempfile.TemporaryDirectory() as directory, patch.object(installer, "download", side_effect=[metadata(data), data + b"changed"]):
            with self.assertRaisesRegex(ValueError, "hash"):
                installer.prepare("cowork-server==1.0.0", Path(directory))

    def test_old_release_requires_an_existing_installed_snapshot(self):
        data = wheel(contract=None)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.object(installer, "download", side_effect=[metadata(data), data]):
                with self.assertRaisesRegex(ValueError, "no reviewed dependency contract"):
                    installer.prepare("cowork-server==1.0.0", root)
            cache = root / "cache"
            cache.mkdir()
            key = hashlib.sha256(b"cowork-server==1.0.0").hexdigest()
            (cache / f"{key}.txt").write_text(CONTRACT)
            with patch.object(installer, "download", side_effect=[metadata(data), data]):
                self.assertEqual(installer.prepare("cowork-server==1.0.0", root, cache).contract, CONTRACT)

    def test_wrong_version_wheel_is_rejected_before_install(self):
        data = wheel(version="2.0.0")
        with tempfile.TemporaryDirectory() as directory, patch.object(installer, "download", side_effect=[metadata(data), data]):
            with self.assertRaisesRegex(ValueError, "identity"):
                installer.prepare("cowork-server==1.0.0", Path(directory))

    def test_incomplete_install_cannot_replace_saved_snapshot(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            tools = root / "tools"
            cache = root / installer.CACHE_NAME
            cache.mkdir()
            (cache / "install-incomplete").touch()
            python = tools / "cowork-server" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
            python.parent.mkdir(parents=True)
            python.touch()
            with patch.object(installer.subprocess, "run", side_effect=AssertionError("Rejected environment was inspected for snapshot")):
                self.assertEqual(installer.snapshot_installed("uv", tools), cache)

    def test_cache_left_among_tools_moves_beside_them(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            tools = root / "tools"
            legacy = tools / installer.CACHE_NAME
            legacy.mkdir(parents=True)
            (legacy / "install-incomplete").touch()
            moved = hashlib.sha256(b"cowork-server==1.0.0").hexdigest() + ".txt"
            (legacy / moved).write_text(CONTRACT)
            kept = hashlib.sha256(b"cowork-server==2.0.0").hexdigest() + ".txt"
            (legacy / kept).write_text("stale\n")
            cache = root / installer.CACHE_NAME
            cache.mkdir()
            (cache / kept).write_text(CONTRACT)
            self.assertEqual(installer.contract_cache(tools), cache)
            self.assertFalse(legacy.exists())
            self.assertTrue((cache / "install-incomplete").is_file())
            self.assertEqual((cache / moved).read_text(), CONTRACT)
            self.assertEqual((cache / kept).read_text(), CONTRACT)

    def test_moved_incomplete_marker_still_reports_a_changed_install(self):
        # The app rolls back on exit 1 and keeps the old server on exit 2, so a
        # marker lost in the move would leave a half-replaced server running.
        with tempfile.TemporaryDirectory() as directory:
            tools = Path(directory) / "tools"
            (tools / installer.CACHE_NAME).mkdir(parents=True)
            (tools / installer.CACHE_NAME / "install-incomplete").touch()
            with patch.object(installer.subprocess, "check_output", return_value=str(tools)), patch.object(installer, "prepare", side_effect=ValueError("missing contract")), patch.object(installer.subprocess, "run") as run, patch.object(sys, "argv", ["installer", "--", "tool", "install", "cowork-server==1.0.0"]):
                self.assertEqual(installer.main(), 1)
                run.assert_not_called()
            self.assertTrue((Path(directory) / installer.CACHE_NAME / "install-incomplete").is_file())

    def test_cli_reports_preflight_failure_without_replacement(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(installer.subprocess, "check_output", return_value=directory), patch.object(installer, "prepare", side_effect=ValueError("missing contract")), patch.object(installer.subprocess, "run") as run, patch.object(sys, "argv", ["installer", "--", "tool", "install", "cowork-server==1.0.0"]):
            self.assertEqual(installer.main(), 2)
            run.assert_not_called()

    def test_tool_install_refuses_an_interpreter_outside_the_private_folder_before_it_changes_anything(self):
        # The desktop app names its private interpreter folder; uv's shared one, which another account could change, is never built on.
        with tempfile.TemporaryDirectory() as tools, tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {"UV_PYTHON_INSTALL_DIR": folder}), patch.object(installer.subprocess, "check_output", return_value=tools), patch.object(installer.subprocess, "run") as run, patch.object(installer, "snapshot_installed") as snapshot:
            with self.assertRaisesRegex(ValueError, "outside the private interpreter folder"):
                installer.install("uv", ["tool", "install", "cowork-server==1.0.0"])
            snapshot.assert_not_called()
            run.assert_not_called()
            # Exit 2: nothing was replaced, so the app can start the server it had.
            with patch.object(sys, "argv", ["installer", "--", "tool", "install", "cowork-server==1.0.0"]):
                self.assertEqual(installer.main(), 2)
            run.assert_not_called()

    def test_tool_install_goes_on_when_it_runs_on_an_interpreter_inside_the_private_folder(self):
        folder = os.path.dirname(os.path.dirname(os.path.realpath(sys.executable)))
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"UV_PYTHON_INSTALL_DIR": folder}), patch.object(installer.subprocess, "check_output", return_value=directory), patch.object(installer, "snapshot_installed", side_effect=ValueError("stop before install")) as snapshot:
            with self.assertRaisesRegex(ValueError, "stop before install"):
                installer.install("uv", ["tool", "install", "cowork-server==1.0.0"])
            snapshot.assert_called_once()

    def test_tool_install_passes_uv_the_private_interpreter_settings_it_was_given(self):
        # Every uv call that builds the environment carries the app's three settings, and builds it on the interpreter running this.
        folder = os.path.dirname(os.path.dirname(os.path.realpath(sys.executable)))
        given = {"UV_PYTHON_INSTALL_DIR": folder, "UV_PYTHON_PREFERENCE": "only-managed", "UV_PYTHON_INSTALL_BIN": "0"}
        release = installer.Release("/release/cowork_server-1.0.0-py3-none-any.whl", CONTRACT, version="1.0.0")
        with tempfile.TemporaryDirectory() as tools, patch.dict(os.environ, {**given, "UV_OVERRIDE": ""}), patch.object(installer.subprocess, "check_output", return_value=tools), patch.object(installer, "snapshot_installed", return_value=Path(tools) / installer.CACHE_NAME), patch.object(installer, "prepare", return_value=release), patch.object(installer, "preflight"), patch.object(installer, "verify"), patch.object(installer.subprocess, "run") as run:
            installer.install("uv", ["tool", "install", "cowork-server==1.0.0", "--python", ">=3.12,<3.14"])
        builds = [call for call in run.call_args_list if call.args[0][:3] == ["uv", "tool", "install"]]
        self.assertEqual(len(builds), 1)
        self.assertEqual({key: builds[0].kwargs["env"].get(key) for key in given}, given)
        self.assertEqual(builds[0].args[0][builds[0].args[0].index("--python") + 1], sys.executable)

    @unittest.skipUnless(shutil.which("uv"), "requires uv")
    def test_forced_colour_does_not_reach_the_tools_path(self):
        with tempfile.TemporaryDirectory() as directory:
            tools = Path(directory) / "tools"
            env = {"UV_TOOL_DIR": str(tools), "FORCE_COLOR": "1", "CLICOLOR_FORCE": "1"}
            with patch.dict(os.environ, env), patch.object(installer, "snapshot_installed", side_effect=ValueError("stop before install")) as snapshot:
                with self.assertRaisesRegex(ValueError, "stop before install"):
                    installer.install(shutil.which("uv"), ["tool", "install", "cowork-server==1.0.0"])
            self.assertEqual(snapshot.call_args.args[1], tools)

    def test_contract_rejects_floating_and_external_requirements(self):
        for requirement in ["fixture>=1", "fixture @ https://example.com/f.whl", "--index-url https://example.com", "", "fixture==1.0"]:
            with self.subTest(requirement=requirement), self.assertRaises(ValueError):
                installer.requirement_lines(requirement)

    def test_markers_and_hashes_are_preserved(self):
        contract = 'anton-agent==1.0.0 \\\n    --hash=sha256:' + "a" * 64 + '\nfixture==1.0 ; sys_platform == "win32"\n'
        self.assertEqual(installer.requirement_lines(contract), ["anton-agent==1.0.0", 'fixture==1.0 ; sys_platform == "win32"'])
        self.assertEqual(installer.without_anton(contract), 'fixture==1.0 ; sys_platform == "win32"\n')

    def test_annotated_git_tag_is_bound_to_its_peeled_commit(self):
        output = f"{'a' * 40}\trefs/tags/v1\n{'b' * 40}\trefs/tags/v1^{{}}\n"
        with patch.object(installer.subprocess, "check_output", return_value=output):
            self.assertEqual(installer.git_commit(installer.REPOSITORY, "v1"), "b" * 40)

    def test_extra_dependency_fails_before_venv_creation_or_install(self):
        release = installer.Release("server.whl", CONTRACT, version="1.0.0")
        with patch.object(installer, "prepare", return_value=release), patch.object(installer.subprocess, "check_output", side_effect=[CONTRACT, CONTRACT + "unexpected==2.0\n"]), patch.object(installer.subprocess, "run") as run, patch.dict(os.environ, {"UV_OVERRIDE": ""}):
            with self.assertRaisesRegex(ValueError, "outside its reviewed contract"):
                installer.install("uv", ["tool", "install", "cowork-server==1.0.0"], Path("/unused/bin/python"))
            run.assert_not_called()

    @unittest.skipUnless(shutil.which("uv"), "requires uv")
    def test_real_resolver_keeps_exact_versions_and_refuses_missing_pin(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, version in [("anton_agent", "1.0.0"), ("fixture_dependency", "1.0.0"), ("fixture_dependency", "2.0.0")]:
                (root / f"{name}-{version}-py3-none-any.whl").write_bytes(wheel(name, version, contract=None))
            artifact = root / "cowork_server-1.0.0-py3-none-any.whl"
            artifact.write_bytes(wheel(requirements=["anton-agent>=1", "fixture-dependency>=1"]))
            contract = root / "contract.txt"
            contract.write_text(CONTRACT)
            env = {**os.environ, "UV_NO_INDEX": "true", "UV_FIND_LINKS": str(root), "UV_OVERRIDE": "", "UV_CONSTRAINT": "", "UV_CACHE_DIR": str(root / "cache")}
            actual_output = subprocess.check_output
            def local_output(args, **kwargs):
                return actual_output([*args, "--no-index", "--find-links", str(root)], **kwargs)
            release = installer.Release(str(artifact), CONTRACT)
            with patch.object(installer.subprocess, "check_output", side_effect=local_output):
                installer.preflight(shutil.which("uv"), release, root, contract, env)
                contract.write_text(CONTRACT.replace("fixture-dependency==1.0.0", "fixture-dependency==3.0.0"))
                with self.assertRaises(subprocess.CalledProcessError):
                    installer.preflight(shutil.which("uv"), release, root, contract, env)

    @unittest.skipUnless(shutil.which("uv") and shutil.which("git"), "requires uv and Git")
    def test_real_source_projects_do_not_allow_registry_source_builds(self):
        for server_source, anton_source in [(True, False), (False, True), (True, True)]:
            with self.subTest(server_source=server_source, anton_source=anton_source), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                registry = root / "registry"
                registry.mkdir()
                dependency = registry / "fixture_dependency-1.0.0-py3-none-any.whl"
                dependency.write_bytes(wheel("fixture_dependency", contract=None))
                (registry / "anton_agent-1.0.0-py3-none-any.whl").write_bytes(wheel("anton_agent", contract=None))
                requirements = ["anton-agent>=1", "fixture-dependency>=1"]
                server_commit = anton_commit = None
                if server_source:
                    source, server_commit = git_project(root, "cowork-server", requirements)
                else:
                    artifact = root / "cowork_server-1.0.0-py3-none-any.whl"
                    artifact.write_bytes(wheel(requirements=requirements))
                    source = str(artifact)
                env = {**os.environ, "UV_OFFLINE": "true", "UV_NO_CACHE": "true", "UV_OVERRIDE": "", "UV_CONSTRAINT": "", "UV_CACHE_DIR": str(root / "cache")}
                if anton_source:
                    override = root / "override.txt"
                    anton, anton_commit = git_project(root, "anton-agent")
                    override.write_text("anton-agent @ " + anton + "\n")
                    env["UV_OVERRIDE"] = str(override)
                contract = root / "contract.txt"
                contract.write_text(CONTRACT)
                release = installer.Release(source, CONTRACT, commit=server_commit, anton_commit=anton_commit)
                actual_output = subprocess.check_output
                def local_output(args, **kwargs):
                    return actual_output([*args, "--no-index", "--find-links", str(registry)], stderr=subprocess.PIPE, **kwargs)
                with patch.object(installer.subprocess, "check_output", side_effect=local_output):
                    try:
                        installer.preflight(shutil.which("uv"), release, root, contract, env)
                    except subprocess.CalledProcessError as failure:
                        self.fail("Selected source project was rejected: " + failure.stderr)
                    # The exact same registry version remains available as a valid
                    # source distribution, but only the selected projects may build.
                    dependency.unlink()
                    source_archive(registry, "fixture-dependency")
                    env["UV_CACHE_DIR"] = str(root / "source-only-cache")
                    with self.assertRaises(subprocess.CalledProcessError) as failure:
                        installer.preflight(shutil.which("uv"), release, root, contract, env)
                    self.assertIn("fixture-dependency", failure.exception.stderr)
                    self.assertIn("no usable wheels", failure.exception.stderr)

    def test_cached_wheel_and_snapshot_restore_without_http(self):
        data = wheel(contract=None)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cache = root / "cache"
            cache.mkdir()
            key = hashlib.sha256(b"cowork-server==1.0.0").hexdigest()
            (cache / f"{key}.txt").write_text(CONTRACT)
            with patch.object(installer, "download", side_effect=[metadata(data), data]):
                installer.prepare("cowork-server==1.0.0", root, cache)
            with patch.object(installer, "download", side_effect=AssertionError("rollback requested HTTP")):
                restored = installer.prepare("cowork-server==1.0.0", root, cache)
                self.assertEqual(restored.contract, CONTRACT)
                self.assertEqual(Path(restored.source).read_bytes(), data)

    def test_unrecoverable_healthy_install_stops_before_replacement(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            python = root / "cowork-server" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
            python.parent.mkdir(parents=True)
            python.touch()
            with patch.object(installer.subprocess, "run", side_effect=[subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], 1, "", "custom dependency source")]):
                with self.assertRaisesRegex(ValueError, "Cannot preserve"):
                    installer.snapshot_installed("uv", root)

    @unittest.skipUnless(shutil.which("uv") and shutil.which("git"), "requires uv, Git and packaging")
    def test_real_tool_install_native_hashes_and_legacy_git_snapshot(self):
        packaging = importlib.metadata.distribution("packaging")
        package_files = {str(file).replace("\\", "/"): file.locate().read_bytes() for file in packaging.files if str(file).startswith("packaging/") and str(file).endswith(".py")}
        packaging_wheel = wheel("packaging", packaging.version, contract=None, extra_files=package_files)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            registry = root / "registry"
            registry.mkdir()
            contract = ""
            for name, version, data in [
                ("anton_agent", "1.0.0", wheel("anton_agent", contract=None)),
                ("fixture_dependency", "1.0.0", wheel("fixture_dependency", contract=None)),
                ("packaging", packaging.version, packaging_wheel),
            ]:
                (registry / f"{name}-{version}-py3-none-any.whl").write_bytes(data)
                contract += f"{name.replace('_', '-')}=={version} \\\n    --hash=sha256:{hashlib.sha256(data).hexdigest()}\n"
            (registry / "fixture_dependency-2.0.0-py3-none-any.whl").write_bytes(wheel("fixture_dependency", "2.0.0", contract=None))
            data = wheel(requirements=["anton-agent>=1", "fixture-dependency>=1", "packaging"], contract=contract)
            local_anton, native_anton_commit = git_project(root, "anton-agent")
            official_anton = f"git+https://github.com/mindsdb/anton.git@{native_anton_commit}"
            local_override = root / "local-override.txt"
            local_override.write_text("anton-agent @ " + local_anton + "\n")
            actual_run, actual_output = subprocess.run, subprocess.check_output
            def command(args):
                args = [arg.replace(official_anton, local_anton) for arg in args]
                for arg in args:
                    if arg.endswith(".txt") and Path(arg).is_file():
                        text = Path(arg).read_text()
                        if official_anton in text:
                            Path(arg).write_text(text.replace(official_anton, local_anton))
                return [*args, "--no-index", "--find-links", str(registry)] if args[1:3] in (["pip", "compile"], ["pip", "install"], ["tool", "install"]) else args
            def run(args, **kwargs):
                environment = kwargs.get("env", os.environ)
                if environment.get("UV_OVERRIDE") and official_anton in Path(environment["UV_OVERRIDE"]).read_text():
                    # Redirect only Git transport. Preserve whether the real
                    # installer passes the override to each actual uv command.
                    kwargs["env"] = {**environment, "UV_OVERRIDE": str(local_override)}
                if "--require-hashes" in args:
                    kwargs["stderr"] = subprocess.PIPE
                return actual_run(command(args), **kwargs)
            def output(args, **kwargs):
                return actual_output(args, **kwargs)
            tools = root / "tools"
            env = {"UV_TOOL_DIR": str(tools), "UV_TOOL_BIN_DIR": str(root / "bin"), "UV_CACHE_DIR": str(root / "uv-cache"), "UV_OFFLINE": "true", "UV_OVERRIDE": "", "UV_CONSTRAINT": ""}
            with patch.dict(os.environ, env), patch.object(installer.subprocess, "run", side_effect=run), patch.object(installer.subprocess, "check_output", side_effect=output), patch.object(installer, "download", side_effect=lambda url: metadata(data) if url.endswith("json") else data):
                installer.install(shutil.which("uv"), ["tool", "install", "--force", "cowork-server==1.0.0"])
                python = tools / "cowork-server" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
                version = actual_output([str(python), "-c", "from importlib.metadata import version; print(version('fixture-dependency'))"], text=True)
                self.assertEqual(version.strip(), "1.0.0")
                # The app reads the installed version from this listing, which
                # uv refuses to print while a non-tool folder sits among tools.
                listing = actual_run([shutil.which("uv"), "tool", "list"], capture_output=True, text=True)
                self.assertEqual(listing.returncode, 0, listing.stderr)
                self.assertIn("cowork-server v1.0.0", listing.stdout)
                # An override must not hide the server's original Anton range:
                # reject the incompatible Git source before touching a working tool.
                candidate = root / "cowork_server-2.0.0-py3-none-any.whl"
                candidate.write_bytes(wheel(version="2.0.0", requirements=["anton-agent>=2,<3", "fixture-dependency>=1", "packaging"], contract=contract))
                rejected = installer.Release(str(candidate), contract, version="2.0.0", anton_commit=native_anton_commit)
                override = root / "official-override.txt"
                override.write_text("anton-agent @ " + official_anton + "\n")
                def tool_files():
                    return {str(path.relative_to(tools)): hashlib.sha256(path.read_bytes()).hexdigest()
                            for path in (tools / "cowork-server").rglob("*") if path.is_file()}
                before = tool_files()
                with patch.dict(os.environ, {"UV_OVERRIDE": str(override)}), patch.object(installer, "prepare", return_value=rejected):
                    state = installer.InstallState()
                    with self.assertRaises(subprocess.CalledProcessError):
                        installer.install(shutil.which("uv"), ["tool", "install", "--force", "--reinstall", "cowork-server==2.0.0"], state=state)
                    self.assertFalse(state.changed, "incompatible source reached live tool replacement")
                    self.assertEqual(tool_files(), before)
                    self.assertFalse((root / installer.CACHE_NAME / "install-incomplete").exists())
                    native_rejected = root / "native-rejected" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
                    with self.assertRaises(subprocess.CalledProcessError):
                        installer.install(shutil.which("uv"), ["tool", "install", "cowork-server==2.0.0"], native_rejected)
                    self.assertFalse(native_rejected.parent.parent.exists())
                # Compatible local drift must not supersede the embedded release contract.
                run([shutil.which("uv"), "pip", "install", "--python", str(python), "--no-deps", "fixture-dependency==2.0.0"], check=True)
                installer.install(shutil.which("uv"), ["tool", "install", "--force", "--reinstall", "cowork-server==1.0.0"])
                version = actual_output([str(python), "-c", "from importlib.metadata import version; print(version('fixture-dependency'))"], text=True)
                self.assertEqual(version.strip(), "1.0.0")
                with patch.object(installer, "verify", side_effect=ValueError("rejected inventory")), patch.object(sys, "argv", ["installer", "--uv", shutil.which("uv"), "--", "tool", "install", "--force", "--reinstall", "cowork-server==1.0.0"]):
                    self.assertEqual(installer.main(), 1)
                marker = root / installer.CACHE_NAME / "install-incomplete"
                self.assertTrue(marker.is_file())
                installer.install(shutil.which("uv"), ["tool", "install", "--force", "--reinstall", "cowork-server==1.0.0"])
                self.assertFalse(marker.exists())
                # Model an existing official Git-channel environment using real
                # installed metadata. Its commit must survive snapshot/prepare.
                site = Path(actual_output([str(python), "-c", "import sysconfig; print(sysconfig.get_paths()['purelib'])"], text=True).strip())
                server_commit, anton_commit = "a" * 40, "b" * 40
                for name, repo, commit in [("cowork_server", "cowork-server", server_commit), ("anton_agent", "anton", anton_commit)]:
                    (site / f"{name}-1.0.0.dist-info" / "direct_url.json").write_text(json.dumps({"url": f"https://github.com/mindsdb/{repo}.git", "vcs_info": {"vcs": "git", "commit_id": commit}}))
                cache = installer.snapshot_installed(shutil.which("uv"), tools)
                with patch.object(installer, "download", side_effect=AssertionError("rollback requested HTTP")):
                    restored = installer.prepare(f"git+{installer.REPOSITORY}@{server_commit}", root, cache)
                self.assertEqual(restored.anton_commit, anton_commit)
                installer.verify(python, restored)
                native = root / "native" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
                installer.install(shutil.which("uv"), ["tool", "install", "cowork-server==1.0.0"], native)
                override = root / "official-override.txt"
                override.write_text("anton-agent @ " + official_anton + "\n")
                with patch.dict(os.environ, {"UV_OVERRIDE": str(override)}):
                    # Desktop resolution must retain the selected Git override;
                    # the later native phases install that source explicitly.
                    installer.install(shutil.which("uv"), ["tool", "install", "--force", "--reinstall", "cowork-server==1.0.0"])
                    desktop_url = json.loads(actual_output([str(python), "-c", "from importlib.metadata import distribution; print(distribution('anton-agent').read_text('direct_url.json'))"], text=True))
                    self.assertEqual(desktop_url["vcs_info"]["commit_id"], native_anton_commit)
                    native_git = root / "native-git" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
                    try:
                        installer.install(shutil.which("uv"), ["tool", "install", "cowork-server==1.0.0"], native_git)
                    except subprocess.CalledProcessError as failure:
                        self.fail(f"Native Git install failed: {failure.stderr}")
                    direct_url = json.loads(actual_output([str(native_git), "-c", "from importlib.metadata import distribution; print(distribution('anton-agent').read_text('direct_url.json'))"], text=True))
                    self.assertEqual(direct_url["vcs_info"]["commit_id"], native_anton_commit)
                    # The Git exception must not bypass registry hash checking.
                    data = wheel(requirements=["anton-agent>=1", "fixture-dependency>=1", "packaging"], contract=contract.replace(hashlib.sha256(packaging_wheel).hexdigest(), "0" * 64))
                    with self.assertRaises(subprocess.CalledProcessError) as failure:
                        installer.install(shutil.which("uv"), ["tool", "install", "cowork-server==1.0.0"], root / "bad-hash" / ("Scripts/python.exe" if os.name == "nt" else "bin/python"))
                    self.assertIn(b"Hash mismatch", failure.exception.stderr)


class TrustTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(install_opener, None)
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)

    def test_bundled_roots_verify_a_server_the_platform_does_not_know(self):
        bundled = tls_authority(self.directory, "bundled")
        with https_server(bundled) as url:
            with self.assertRaisesRegex(URLError, "CERTIFICATE_VERIFY_FAILED"):
                installer.download(url)
            installer.trust_bundled_roots(bundled["root"])
            self.assertEqual(installer.download(url), b"release bytes")

    def test_platform_roots_still_verify_beside_the_bundle(self):
        # SSL_CERT_FILE stands in for the platform's roots: OpenSSL's default
        # paths read it everywhere, Windows included. A fix that passed the
        # bundle as create_default_context(cafile=...) would drop it.
        platform, bundled = tls_authority(self.directory, "platform"), tls_authority(self.directory, "bundled")
        with patch.dict(os.environ, {"SSL_CERT_FILE": str(platform["root"])}), https_server(platform) as url:
            installer.trust_bundled_roots(bundled["root"])
            self.assertEqual(installer.download(url), b"release bytes")

    def test_an_unrelated_root_or_a_wrong_host_still_fails(self):
        trusted, unrelated = tls_authority(self.directory, "trusted"), tls_authority(self.directory, "unrelated")
        wrong_host = tls_authority(self.directory, "wrong-host", host="example.invalid")
        for bundled, server, reason in ((trusted, unrelated, "unable to get local issuer"), (wrong_host, wrong_host, "mismatch")):
            with self.subTest(reason=reason), https_server(server) as url:
                installer.trust_bundled_roots(bundled["root"])
                with self.assertRaisesRegex(URLError, f"CERTIFICATE_VERIFY_FAILED.*{reason}"):
                    installer.download(url)

    def test_cli_trusts_the_bundle_before_any_download(self):
        bundled = tls_authority(self.directory, "bundled")
        with https_server(bundled) as url:
            for arguments, fetched in ((["--ca-file", str(bundled["root"])], [b"release bytes"]), ([], [])):
                received = []

                def fetch(*args):
                    received.append(installer.download(url))
                    raise ValueError("stop before install")

                argv = ["installer", *arguments, "--", "tool", "install", "cowork-server==1.0.0"]
                with self.subTest(arguments=arguments), patch.object(installer.subprocess, "check_output", return_value=str(self.directory)), patch.object(installer, "prepare", side_effect=fetch), patch.object(installer.subprocess, "run") as run, patch.object(sys, "argv", argv):
                    # Exit 2: a failed download, verified or not, replaced nothing.
                    self.assertEqual(installer.main(), 2)
                    run.assert_not_called()
                    self.assertEqual(received, fetched)
                install_opener(None)


# GlobalSign Root CA - R3 (pypi.org, files.pythonhosted.org) and ISRG Root X1
# (raw.githubusercontent.com). A fresh Windows downloads both only on demand.
# SHA-256 fingerprints; the workflow removes the same roots by SHA-1 thumbprint.
PUBLIC_ROOTS_WINDOWS_FETCHES = {"cbb522d7b7f127ad6a0113865bdf1cd4102e7d0759af635a7cf4720dc963c53b", "96bcec06264976f37460779acf28c5a7cfe8a3c0aae11a8ffcee05c0bddf08c6"}


@unittest.skipUnless(os.name == "nt" and os.environ.get("COWORK_PUBLIC_ROOTS"), "needs a Windows store without PyPI's and GitHub's roots, and the runtime's roots file")
class WindowsStoreTests(unittest.TestCase):
    """Real downloads on a Windows store trimmed to what a fresh machine holds."""

    def setUp(self):
        self.addCleanup(install_opener, None)
        self.bundled = Path(os.environ["COWORK_PUBLIC_ROOTS"])

    def test_the_store_lacks_the_roots_windows_fetches_on_demand(self):
        present = {hashlib.sha256(der).hexdigest() for store in ("ROOT", "CA") for der, encoding, _ in ssl.enum_certificates(store) if encoding == "x509_asn"}
        self.assertFalse(PUBLIC_ROOTS_WINDOWS_FETCHES & present)

    def test_downloads_fail_without_the_bundled_roots(self):
        for url in ("https://pypi.org/pypi/cowork-server/json", f"https://raw.githubusercontent.com/mindsdb/cowork-server/staging/{installer.CONTRACT_MEMBER}"):
            with self.subTest(url=url), self.assertRaisesRegex(URLError, "CERTIFICATE_VERIFY_FAILED"):
                installer.download(url)

    def test_bundled_roots_reach_pypi_and_github(self):
        installer.trust_bundled_roots(self.bundled)
        metadata = json.loads(installer.download("https://pypi.org/pypi/cowork-server/json"))
        artifact = next(item for item in metadata["urls"] if item["filename"].endswith("-py3-none-any.whl"))
        self.assertEqual(hashlib.sha256(installer.download(artifact["url"])).hexdigest(), artifact["digests"]["sha256"])
        with tempfile.TemporaryDirectory() as directory:
            release = installer.prepare(f"git+{installer.REPOSITORY}@staging", Path(directory))
        self.assertIn("anton-agent==", release.contract)

    def test_a_root_only_in_the_windows_store_still_verifies(self):
        with tempfile.TemporaryDirectory() as directory:
            organization = tls_authority(directory, "organization")
            with https_server(organization) as url:
                subprocess.run(["certutil", "-addstore", "Root", str(organization["root"])], check=True, capture_output=True)
                try:
                    installer.trust_bundled_roots(self.bundled)
                    self.assertEqual(installer.download(url), b"release bytes")
                finally:
                    subprocess.run(["certutil", "-delstore", "Root", organization["thumbprint"]], check=True, capture_output=True)
                installer.trust_bundled_roots(self.bundled)
                with self.assertRaisesRegex(URLError, "CERTIFICATE_VERIFY_FAILED"):
                    installer.download(url)


if __name__ == "__main__":
    unittest.main()
