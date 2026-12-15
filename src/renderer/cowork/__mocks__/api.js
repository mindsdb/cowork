// The api module as the App tests see it (`vi.mock('./api')`): the real module,
// with the calls App makes answered as an empty, healthy server would. The rest
// of the calls App tests change are spies that run the real code. Each is a
// vi.fn, so a test imports it and swaps what it needs after its imports:
//   fetchSessions.mockImplementation(async () => [conversation]);
import { vi } from 'vitest';

const real = await vi.importActual('../api.js');

export * from '../api.js';

export const fetchHealth = vi.fn(async () => ({ status: 'ok', config_ready: true }));
export const fetchSessions = vi.fn(async () => []);
export const fetchSession = vi.fn(async () => ({ messages: [] }));
export const fetchConversationList = vi.fn(async () => []);
export const fetchProjects = vi.fn(async () => [{ name: 'general', path: '/tmp/general' }]);
export const fetchArtifacts = vi.fn(async () => []);
export const fetchSettings = vi.fn(async () => ({}));
export const fetchPins = vi.fn(async () => ({ pins: [] }));
export const fetchSchedules = vi.fn(async () => []);
export const fetchDatasources = vi.fn(async () => ({ connections: [] }));
export const fetchInFlightList = vi.fn(async () => []);
export const fetchInFlightStatus = vi.fn(async () => ({ in_flight: false }));
export const fetchConnector = vi.fn(async () => ({}));
export const fetchSavedConnection = vi.fn(async () => ({}));
export const createProject = vi.fn(async () => ({}));
export const updateSettings = vi.fn(async () => ({}));
export const allocateConversationId = vi.fn(() => 'conv-new');
export const uploadAttachments = vi.fn(async () => []);
export const deleteAttachment = vi.fn(async () => ({}));
export const deletePickedFile = vi.fn(async () => ({}));
export const searchCowork = vi.fn(async () => ({ results: [] }));
export const pinTask = vi.fn(async () => ({}));
export const unpinTask = vi.fn(async () => ({}));
export const recordTaskVisit = vi.fn(async () => ({}));
export const createSchedule = vi.fn(async () => ({}));
export const updateSchedule = vi.fn(async () => ({}));
export const deleteSchedule = vi.fn(async () => ({}));
export const pauseSchedule = vi.fn(async () => ({}));
export const resumeSchedule = vi.fn(async () => ({}));
export const runScheduleNow = vi.fn(async () => ({}));
export const renameConversation = vi.fn(async () => ({}));
export const deleteConversation = vi.fn(async () => ({}));
export const deleteConversationTurn = vi.fn(async () => ({}));
export const moveConversation = vi.fn(async () => ({}));
export const moveTaskToProject = vi.fn(async () => ({}));
export const deleteProject = vi.fn(async () => ({}));
export const deleteDatasource = vi.fn(async () => ({}));
export const cancelScratchpad = vi.fn(async () => ({}));
export const cancelResponse = vi.fn(async () => ({}));
export const fetchRecommendedModels = vi.fn(async () => []);
export const fetchArtifactsStrict = vi.fn(async () => []);
export const fetchOlderMessages = vi.fn(async () => ({ messages: [] }));
export const fetchComparisons = vi.fn(async () => ({ comparisons: [], hasMore: false }));
export const listDatasourceConnections = vi.fn(async () => []);
export const listSharedDatasourceConnections = vi.fn(async () => ({ sharedWithYou: [], sharing: null }));
export const shareDatasourceConnection = vi.fn(async () => ({}));
export const fetchOrgConnectionSharing = vi.fn(async () => null);
export const setOrgConnectionSharing = vi.fn(async () => ({}));

export const deleteArtifact = vi.fn(real.deleteArtifact);
export const embedBrowser = vi.fn(real.embedBrowser);
export const fetchBrowseStatus = vi.fn(real.fetchBrowseStatus);
export const fetchCanBuildCustomConnector = vi.fn(real.fetchCanBuildCustomConnector);
export const fetchConnectors = vi.fn(real.fetchConnectors);
export const fetchSessionResult = vi.fn(real.fetchSessionResult);
export const fetchSharedArtifactPreview = vi.fn(real.fetchSharedArtifactPreview);
export const fetchSkills = vi.fn(real.fetchSkills);
export const fetchTeamsBotConnection = vi.fn(real.fetchTeamsBotConnection);
export const fetchVoiceStatus = vi.fn(real.fetchVoiceStatus);
export const listCustomConnections = vi.fn(real.listCustomConnections);
export const openBrowserAt = vi.fn(real.openBrowserAt);
export const provisionBrowser = vi.fn(real.provisionBrowser);
export const sendAddon = vi.fn(real.sendAddon);
export const startVoiceSession = vi.fn(real.startVoiceSession);
export const streamDataVaultSubmission = vi.fn(real.streamDataVaultSubmission);
export const streamMessage = vi.fn(real.streamMessage);
export const streamNewSession = vi.fn(real.streamNewSession);
export const submitAnswer = vi.fn(real.submitAnswer);
export const tailInFlight = vi.fn(real.tailInFlight);
export const withdrawAddon = vi.fn(real.withdrawAddon);
