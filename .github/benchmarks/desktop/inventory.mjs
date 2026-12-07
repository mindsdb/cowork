// Vitest reports project, file and full case name separately. A compiler copy
// of a renderer file therefore retains its own distinct execution identity.
import { writeFileSync } from 'node:fs';

export default class Inventory {
  onTestRunEnd(modules, errors, reason) {
    const files = modules.map(module => ({
      project: module.project.name,
      file: module.relativeModuleId,
      state: module.state(),
      cases: [...module.children.allTests()].map(test => ({
        name: test.fullName,
        id: test.id,
        state: test.result().state,
      })),
    }));
    writeFileSync(process.env.INVENTORY_FILE, JSON.stringify({ reason, errors: errors.length, files }));
  }
}
