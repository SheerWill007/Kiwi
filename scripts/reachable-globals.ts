import { Linter, type Rule } from 'eslint';

/** JavaScript's own ways to reach the global scope or to run text as code. */
const ESCAPES = { eval: 'off', Function: 'off', globalThis: 'off' } as const;

/** `globalThis.crypto` reaches one global. Any other use of `globalThis` could reach all of them. */
function describeUse(name: string, parent: Rule.Node | null): string {
  const isOneGlobal =
    name === 'globalThis' && parent?.type === 'MemberExpression' && !parent.computed;
  return isOneGlobal && parent.property.type === 'Identifier'
    ? `globalThis.${parent.property.name}`
    : name;
}

/**
 * Lists everything that some code uses from outside itself and outside the JavaScript language, such as
 * `fetch`, `globalThis.fetch` or `import()`. It reads finished code, so on a bundle it also covers every
 * dependency, which the import rules cannot do.
 */
export function reachableGlobals(code: string): string[] {
  const found = new Set<string>();
  const rule: Rule.RuleModule = {
    create: ({ sourceCode }) => ({
      Program() {
        for (const { identifier } of sourceCode.scopeManager.globalScope?.through ?? []) {
          const { parent } = identifier as Rule.Node;
          // Asking whether a global exists does not use it.
          if (parent?.type === 'UnaryExpression' && parent.operator === 'typeof') continue;
          found.add(describeUse(identifier.name, parent));
        }
      },
      ImportExpression: () => void found.add('import()'),
      ImportDeclaration: () => void found.add('import'),
      MetaProperty: () => void found.add('import.meta'),
    }),
  };

  const problems = new Linter().verify(
    code,
    {
      plugins: { kiwi: { rules: { collect: rule } } },
      languageOptions: { ecmaVersion: 2025, sourceType: 'module', globals: ESCAPES },
      rules: { 'kiwi/collect': 'error' },
    },
    { allowInlineConfig: false },
  );
  if (problems.length > 0) throw new Error(`Cannot read this code: ${problems[0]?.message ?? ''}`);
  return [...found].sort();
}
