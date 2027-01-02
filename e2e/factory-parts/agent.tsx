/* Test-only entry: the hosted agent's visual fixture
   (src/renderer/factory-agent-fixture.html) on this suite's server, so
   Playwright can measure a Claude Code agent's own plan and question as its
   rows and cards. `?case=plan-cards` draws them alone, and `?case=plan` draws
   Build's page with its plan's row above the Terminal. */
import '../../src/renderer/visual-fixtures/factory-agent';
