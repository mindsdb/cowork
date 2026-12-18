import { createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryFirstStart } from '../../../../shared/factory-contract';
import { expectTurnedOff, expectTurnedOn } from '../../../../../tests/helpers/turnedOff';
import { uploadProjectImage, type ProjectImageUpload } from '../library/pages';
import { FactoryStartBox } from './FactoryStartBox';
import { readFirstStart, type ResolvedStartPrefill } from './firstStart';
import { createStartWorkItem, readStartPrefill } from './startRequest';
import { readCoordinator } from '../coordinator/coordinatorApi';

/* The Start box takes images pasted or dropped into its text
   (startBoxImages.ts): each goes to the box's project, and its link goes on
   a line of its own at the caret. */

const host = vi.hoisted(() => ({
  supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(), readMemory: vi.fn(), launch: vi.fn(),
  heldSetup: vi.fn(), onOpened: vi.fn(() => () => {}), agents: vi.fn(async () => []), readPermission: vi.fn(), mindshubNotices: vi.fn(async () => []),
  resumeStopped: vi.fn(), checkBranch: vi.fn(),
}));
const cliVersions = vi.hoisted(() => vi.fn());
const fetchProject = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  return { ...actual, host: { ...actual.host, factoryHealth: { cliVersions, codexModels: vi.fn() } }, factoryLaunch: host };
});
vi.mock('../../code/api', () => ({
  codingApi: { project: fetchProject, models: vi.fn(async () => ({ items: [] })) }, projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('./startRequest', async actual => ({ ...await actual<typeof import('./startRequest')>(), createStartWorkItem: vi.fn(), readStartPrefill: vi.fn() }));
vi.mock('./firstStart', async actual => ({ ...await actual<typeof import('./firstStart')>(), readFirstStart: vi.fn() }));
vi.mock('../asks/useFactoryAsks', () => ({ postFirstStartAnswer: vi.fn() }));
vi.mock('../library/pages', async actual => ({ ...await actual<typeof import('../library/pages')>(), uploadProjectImage: vi.fn() }));
vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), markWorkItemRead: vi.fn(async () => {}) }));
vi.mock('../coordinator/coordinatorApi', () => ({ readCoordinator: vi.fn(), startCoordinator: vi.fn() }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn(), useOpenBackendSettings: () => vi.fn() }));
vi.mock('../../components/ProjectPicker', () => ({ default: ({ project, projects, onChange }: {
  project: { id: string } | null; projects: { id: string; name: string }[]; onChange: (project: { id: string; name: string }) => void;
}) => <select aria-label="Project" value={project?.id ?? ''} onChange={event => onChange(projects.find(row => row.id === event.target.value)!)}>
  {projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
</select> }));

const alpha = { id: '09aca8eb-f48a-46a9-8771-b97447cbd320', name: 'alpha' };
const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
const props = { storeKey: 'user1/images', initialProjectId: alpha.id, projects: [alpha, beta] };
const harnessDefault: ResolvedStartPrefill = {
  prefill: { harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, mode: 'manual' },
  prefill_source: 'harness_default',
};
const MB = 1024 * 1024;
const LINK = '../images/0123456789abcdef0123456789abcdef.png';
const SAVING = 'Saving image\u2026';
const UNSUPPORTED = 'Only PNG, JPEG, GIF and WebP images can be added.';

/* A file of `size` bytes. The bytes stay small; the size is what the intake reads. */
function image(name: string, size = 2048, type = 'image/png'): File {
  const file = new File([new Uint8Array(8)], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}
const pdf = () => new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' });

/* A transfer as Chromium fills a paste's clipboard or a drop's dataTransfer. */
function transfer(files: readonly File[], strings: Record<string, string> = {}): DataTransfer {
  const items = [
    ...files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file, getAsString: () => {} })),
    ...Object.keys(strings).map(type => ({ kind: 'string', type, getAsFile: () => null, getAsString: () => {} })),
  ];
  return {
    files, items, types: [...(files.length > 0 ? ['Files'] : []), ...Object.keys(strings)],
    getData: (type: string) => strings[type] ?? '',
  } as unknown as DataTransfer;
}

function stored(link = LINK): ProjectImageUpload {
  return { ok: true, image: { path: link.slice(3), link, size: 2048, media_type: 'image/png', absolute_path: '/work/alpha/library/' + link.slice(3) } };
}

/* An upload that answers when the test says. */
function heldUpload() {
  let answer!: (upload: ProjectImageUpload) => void;
  vi.mocked(uploadProjectImage).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  return (upload: ProjectImageUpload = stored()) => answer(upload);
}

const description = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /describe the work/i });
const start = () => screen.getByRole('button', { name: /^Start/ });
/* The line under the box that says an image is on its way. Start's tooltip says the same words. */
const savingLine = () => screen.queryByText(SAVING, { selector: 'p' });
const projectPick = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Project' });

function type(text: string, caret = text.length) {
  fireEvent.change(description(), { target: { value: text } });
  description().focus();
  description().setSelectionRange(caret, caret);
}

function paste(data: DataTransfer): boolean {
  return fireEvent.paste(description(), { clipboardData: data });
}

let status: FactoryFirstStart;

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  host.supportsEngine.mockReturnValue(true);
  host.supportsHostedClaude.mockReturnValue(true);
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
  host.readMemory.mockResolvedValue({ level: 'warning', swap: 'total = 1024M' });
  host.heldSetup.mockResolvedValue(null);
  host.agents.mockResolvedValue([]);
  host.onOpened.mockReturnValue(() => {});
  host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's12', workItemId: 'w1' } });
  cliVersions.mockResolvedValue({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'not_installed' } });
  fetchProject.mockResolvedValue({ resources: [{ kind: 'repository', local_path: '/work/project' }] });
  vi.mocked(readCoordinator).mockRejectedValue(new Error('no coordinator read'));
  vi.mocked(readStartPrefill).mockResolvedValue(harnessDefault);
  status = { work_item_id: 'w1', ask_id: 'ask12', opened_seq: 3, original_opening: true, state: 'approved', work_kind: 'small_fix',
    flow_agent: 'start_work', pick: { model: null, effort: null, ultracode: false }, session_id: null };
  vi.mocked(readFirstStart).mockImplementation(async () => status);
  vi.mocked(createStartWorkItem).mockResolvedValue({ id: 'w1', proposal_ask_id: 'ask12', last_seq: 1 });
  vi.mocked(uploadProjectImage).mockResolvedValue(stored());
});

describe('images pasted into the Start box', () => {
  it('leaves a text paste to the text field', () => {
    render(<FactoryStartBox {...props} />);
    type('Fix the header');
    expect(paste(transfer([], { 'text/plain': 'the footer too' }))).toBe(true);
    expect(uploadProjectImage).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stores a pasted image in the project and writes its link on a line of its own at the caret', async () => {
    render(<FactoryStartBox {...props} />);
    type('Fix the header\nKeep the logo', 'Fix the header'.length);
    const shot = image('shot.png');
    expect(paste(transfer([shot]))).toBe(false);
    expect(uploadProjectImage).toHaveBeenCalledExactlyOnceWith(alpha.id, shot);
    await waitFor(() => expect(description()).toHaveValue(`Fix the header\n![shot](${LINK})\nKeep the logo`));
    expect(savingLine()).toBeNull();
  });

  it('replaces the selected text with the pasted image, as any paste does', async () => {
    render(<FactoryStartBox {...props} />);
    type('Fix the header here');
    description().setSelectionRange('Fix the header'.length, 'Fix the header here'.length);
    paste(transfer([image('shot.png')]));
    expect(description()).toHaveValue('Fix the header');
    await waitFor(() => expect(description()).toHaveValue(`Fix the header\n![shot](${LINK})`));
  });

  it('leaves a Finder copy of a file that is no image to the text field, which writes its name', () => {
    render(<FactoryStartBox {...props} />);
    type('Read ');
    expect(paste(transfer([pdf()], { 'text/plain': 'notes.pdf' }))).toBe(true);
    expect(uploadProjectImage).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses an image over the Library limit without sending it, until the next edit', async () => {
    render(<FactoryStartBox {...props} />);
    type('Fix the header');
    expect(paste(transfer([image('huge.png', 14 * MB)]))).toBe(false);
    expect(await screen.findByRole('alert')).toHaveTextContent('That image is 14 MB. Images up to 10 MB can be added.');
    expect(uploadProjectImage).not.toHaveBeenCalled();
    expect(description()).toHaveValue('Fix the header');
    expect(savingLine()).toBeNull();
    type('Fix the header now');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('holds Start, ⌘↵ included, while an upload is on its way, and lets it go once the link is in', async () => {
    render(<FactoryStartBox {...props} />);
    type('Fix the header');
    await waitFor(() => expectTurnedOn(start()));
    const answer = heldUpload();
    paste(transfer([image('shot.png')]));
    await waitFor(() => expectTurnedOff(start()));
    expect(savingLine()).toBeVisible();
    expect(start()).toHaveAccessibleDescription(SAVING);
    expect(description()).toHaveAccessibleDescription(SAVING);
    fireEvent.keyDown(description(), { key: 'Enter', metaKey: true });
    fireEvent.click(start());
    answer();
    await waitFor(() => expect(description()).toHaveValue(`Fix the header\n![shot](${LINK})`));
    await waitFor(() => expectTurnedOn(start()));
    expect(savingLine()).toBeNull();
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  it('writes nothing for an upload that returns after the project changed', async () => {
    render(<FactoryStartBox {...props} />);
    type('Fix the header');
    const answer = heldUpload();
    paste(transfer([image('shot.png')]));
    expect(savingLine()).toBeVisible();
    fireEvent.change(projectPick(), { target: { value: beta.id } });
    expect(projectPick()).toHaveValue(beta.id);
    expect(savingLine()).toBeNull();
    answer();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(description()).toHaveValue('Fix the header');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('writes the link where the paste was after the user typed before it, and at the caret once that text was replaced', async () => {
    render(<FactoryStartBox {...props} />);
    type('Fix the header\nKeep the logo', 'Fix the header'.length);
    const first = heldUpload();
    paste(transfer([image('shot.png')]));
    type('Now: Fix the header\nKeep the logo', 0);
    first();
    await waitFor(() => expect(description()).toHaveValue(`Now: Fix the header\n![shot](${LINK})\nKeep the logo`));
    const second = heldUpload();
    const LATER = '../images/fedcba9876543210fedcba9876543210.png';
    type('Fix it', 'Fix'.length);
    paste(transfer([image('later.png')]));
    type('Mend the footer', 'Mend the footer'.length);
    second(stored(LATER));
    await waitFor(() => expect(description()).toHaveValue(`Mend the footer\n![later](${LATER})`));
  });

  it('says why an upload failed', async () => {
    vi.mocked(uploadProjectImage).mockResolvedValueOnce({ ok: false, refusal: 'unsupported' });
    render(<FactoryStartBox {...props} />);
    type('Fix the header');
    paste(transfer([image('shot.png')]));
    expect(await screen.findByRole('alert')).toHaveTextContent(UNSUPPORTED);
    expect(description()).toHaveValue('Fix the header');
  });
});

describe('files dropped on the Start box', () => {
  const guard = vi.fn();
  beforeEach(() => { window.addEventListener('drop', guard); });
  afterEach(() => { window.removeEventListener('drop', guard); guard.mockReset(); });

  it('takes a drag of files as a copy', () => {
    render(<FactoryStartBox {...props} />);
    const drag = createEvent.dragOver(description(), { dataTransfer: transfer([image('shot.png')]) });
    fireEvent(description(), drag);
    expect(drag.defaultPrevented).toBe(true);
    expect((drag as DragEvent).dataTransfer!.dropEffect).toBe('copy');
  });

  it('stores a dropped image and writes its link at the caret, out of the window guard’s reach', async () => {
    render(<FactoryStartBox {...props} />);
    type('Fix the header');
    const shot = image('shot.png', 2048, '');
    expect(fireEvent.drop(description(), { dataTransfer: transfer([shot, pdf()]) })).toBe(false);
    expect(guard).not.toHaveBeenCalled();
    expect(uploadProjectImage).toHaveBeenCalledExactlyOnceWith(alpha.id, shot);
    expect(screen.getByRole('alert')).toHaveTextContent(UNSUPPORTED);
    await waitFor(() => expect(description()).toHaveValue(`Fix the header\n![shot](${LINK})`));
  });

  it('refuses a drop with no image as unsupported', () => {
    render(<FactoryStartBox {...props} />);
    type('Fix the header');
    expect(fireEvent.drop(description(), { dataTransfer: transfer([pdf()]) })).toBe(false);
    expect(guard).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(UNSUPPORTED);
    expect(uploadProjectImage).not.toHaveBeenCalled();
    expect(description()).toHaveValue('Fix the header');
  });

  it('leaves a drag of text alone', () => {
    render(<FactoryStartBox {...props} />);
    const data = transfer([], { 'text/plain': 'the footer' });
    expect(fireEvent.dragOver(description(), { dataTransfer: data })).toBe(true);
    expect(fireEvent.drop(description(), { dataTransfer: data })).toBe(true);
    expect(guard).toHaveBeenCalledOnce();
    expect(uploadProjectImage).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a change of project while the text links stored images', () => {
  async function linked() {
    render(<FactoryStartBox {...props} />);
    type('Fix the header');
    paste(transfer([image('shot.png')]));
    await waitFor(() => expect(description()).toHaveValue(`Fix the header\n![shot](${LINK})`));
    fireEvent.change(projectPick(), { target: { value: beta.id } });
    return screen.findByRole('dialog');
  }

  it('keeps the project and the links on Keep project', async () => {
    const dialog = await linked();
    expect(within(dialog).getByText('Change the project?')).toBeVisible();
    expect(within(dialog).getByText('The text links 1 image saved in alpha. Changing the project removes those links.')).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep project' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(projectPick()).toHaveValue(alpha.id);
    expect(description()).toHaveValue(`Fix the header\n![shot](${LINK})`);
  });

  it('removes the links and changes the project on Change and remove', async () => {
    const dialog = await linked();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change and remove' }));
    await waitFor(() => expect(projectPick()).toHaveValue(beta.id));
    expect(description()).toHaveValue('Fix the header');
    /* No link is left to ask about, so the next change goes at once. */
    fireEvent.change(projectPick(), { target: { value: alpha.id } });
    expect(projectPick()).toHaveValue(alpha.id);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
