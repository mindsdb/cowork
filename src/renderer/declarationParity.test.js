// A hand-written .d.ts beside a JavaScript module is the only thing the type
// checker reads for that module. An export the declaration leaves out cannot
// be imported from typed code, and one it invents type-checks and then fails
// at run time. This holds each pair to the same list of value exports.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname);

function declarationFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : declarationFiles(full);
    return entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

const exported = (node) => (ts.canHaveModifiers(node) ? ts.getModifiers(node) || [] : [])
  .map((modifier) => modifier.kind);

// The names a module exports as values. Types and interfaces are left out:
// only a declaration file has them.
function valueExports(file) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const names = new Set();
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement)) {
      names.add('default');
    } else if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue;
      const clause = statement.exportClause;
      if (!clause) names.add(`* from ${statement.moduleSpecifier.text}`);
      else if (ts.isNamedExports(clause)) {
        clause.elements.filter((element) => !element.isTypeOnly).forEach((element) => names.add(element.name.text));
      } else names.add(clause.name.text);
    } else if (exported(statement).includes(ts.SyntaxKind.ExportKeyword)) {
      if (exported(statement).includes(ts.SyntaxKind.DefaultKeyword)) names.add('default');
      else if (ts.isVariableStatement(statement)) {
        statement.declarationList.declarations.forEach((declaration) => names.add(declaration.name.getText(source)));
      } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
        names.add(statement.name.text);
      }
    }
  }
  return names;
}

const pairs = declarationFiles(ROOT).flatMap((declaration) => {
  const base = declaration.slice(0, -'.d.ts'.length);
  const implementation = ['.js', '.jsx'].map((extension) => base + extension).find((file) => fs.existsSync(file));
  return implementation ? [[path.relative(ROOT, declaration), declaration, implementation]] : [];
});

describe('hand-written declaration files', () => {
  it('finds the declaration files', () => {
    expect(pairs.length).toBeGreaterThan(10);
  });

  it.each(pairs)('%s declares what its module exports', (_name, declaration, implementation) => {
    const declared = valueExports(declaration);
    const actual = valueExports(implementation);
    expect({
      undeclared: [...actual].filter((name) => !declared.has(name)),
      notExported: [...declared].filter((name) => !actual.has(name)),
    }).toEqual({ undeclared: [], notExported: [] });
  });
});
