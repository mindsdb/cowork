import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import type { RefusalError } from '../../api';
import { readErrorHeaders } from '../../lib/httpRefusal';
import { PROJECT_LOCATION_REFUSALS, locationRefusalOf } from './locationRefusal';

const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

interface RouteAnswer {
  readonly code: string;
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly folder: string;
}

/* The paired sidecar, in a home folder this test makes, posts New project's
   create once for each code its ProjectLocationRefusal names, with a folder
   that earns that code. */
const ROUTE_CALLS = [
  'import json, os, pathlib, tempfile',
  'base = pathlib.Path(tempfile.mkdtemp()).resolve()',
  'home = base / "home"',
  'for name in (".ssh", ".anton", "Documents/first/inner", "../data"):',
  '    (home / name).mkdir(parents=True)',
  'os.environ.update(HOME=str(home), COWORK_HOME=str(base / "data"), COWORK_PROJECTS_DIR=str(base / "data" / "projects"),',
  '                  COWORK_SHARED_DIR=str(base / "data"), COWORK_TENANCY_MODE="local", COWORK_REQUIRE_AUTH="false",',
  '                  DATABASE_URI=f"sqlite:///{base / \'data\' / \'cowork.db\'}")',
  'for name in ("CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "GNUPGHOME", "COWORK_SHARED_HOME"):',
  '    os.environ.pop(name, None)',
  'from fastapi.testclient import TestClient',
  'from sqlmodel import SQLModel',
  'from cowork.db.session import get_engine',
  'from cowork.factory.models import FACTORY_METADATA',
  'from cowork.schemas.projects import ProjectLocationRefusal',
  'from cowork.server import create_app',
  'engine = get_engine(os.environ["DATABASE_URI"])',
  'SQLModel.metadata.create_all(engine)',
  'FACTORY_METADATA.create_all(engine)',
  'client = TestClient(create_app(), base_url="http://127.0.0.1:26866", client=("127.0.0.1", 54321))',
  'first = client.post("/api/v1/projects/", json={"name": "first", "path": str(home / "Documents" / "first")})',
  'assert first.status_code == 201, first.text',
  'folders = {"location_agent_config": home / ".ssh", "location_cowork_data": home / ".anton",',
  '           "location_project_folder": home / "Documents" / "first" / "inner"}',
  'answers = []',
  'for code in ProjectLocationRefusal:',
  '    folder = folders[code.value]',
  '    res = client.post("/api/v1/projects/", json={"name": code.value, "path": str(folder)})',
  '    named = {key: value for key, value in res.headers.items() if key.lower().startswith("x-mindshub-error-")}',
  '    answers.append({"code": code.value, "status": res.status_code, "headers": named, "folder": str(folder)})',
  'print("ANSWERS " + json.dumps(answers))',
].join('\n');

it.skipIf(!sidecar)('reads each Location refusal the paired sidecar answers New project with', () => {
  const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', ROUTE_CALLS], {
    encoding: 'utf8',
    timeout: 50_000,
  });
  const line = output.split('\n').find((each) => each.startsWith('ANSWERS '));
  const answers = JSON.parse(line!.slice('ANSWERS '.length)) as RouteAnswer[];
  expect(answers.map((answer) => answer.code).sort()).toEqual([...PROJECT_LOCATION_REFUSALS].sort());
  for (const answer of answers) {
    const named = readErrorHeaders(new Headers(answer.headers));
    const reason = Object.assign(new Error('refused'), {
      status: answer.status, header_code: named.code, header_folder: named.folder,
    }) as RefusalError;
    expect(locationRefusalOf(reason)).toEqual({ code: answer.code, folder: answer.folder });
  }
}, 60_000);
