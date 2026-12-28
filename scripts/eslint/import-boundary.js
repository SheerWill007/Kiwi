import { dirname, isAbsolute, relative, resolve } from 'node:path';

/** Selects the part of every kind of import or export that names the other module. */
const MODULE_NAMES = [
  ':matches(ImportDeclaration, ImportExpression, ExportAllDeclaration, ExportNamedDeclaration) > *.source',
  'TSImportType Literal',
  'TSExternalModuleReference > *',
  "CallExpression[callee.name='require'] > *.arguments",
].join(', ');

/** Allows every name a module exports. */
export const ANY_NAME = '*';

/**
 * Lists what an import brings in. Anything that cannot be limited to certain names, such as
 * `import * as x`, `export *` or `import()`, counts as every name.
 *
 * @param {import('eslint').Rule.Node} source
 * @returns {string[]}
 */
function importedNames({ parent }) {
  if (parent?.type !== 'ImportDeclaration' && parent?.type !== 'ExportNamedDeclaration') {
    return [ANY_NAME];
  }
  const names = parent.specifiers.map((specifier) => {
    if (specifier.type === 'ImportDefaultSpecifier') return 'default';
    if (specifier.type === 'ImportNamespaceSpecifier') return ANY_NAME;
    const name = specifier.type === 'ImportSpecifier' ? specifier.imported : specifier.local;
    return name.type === 'Identifier' ? name.name : String(name.value);
  });
  return names.length > 0 ? names : [ANY_NAME];
}

/**
 * Makes a lint rule that limits what the files in one folder may import. Names built at run time are
 * refused, because nobody can check them.
 *
 * @param {object} options
 * @param {string} options.root Relative imports must stay inside this folder
 * @param {string[]} [options.files] Files outside it that may be imported anyway
 * @param {string} options.reason Shown in every error
 * @param {Record<string, typeof ANY_NAME | string[]>} [options.allow] Every other import must be on
 *   this list, and may bring in only the names listed for its module
 * @param {string[]} [options.deny] No other import may be one of these packages
 * @returns {import('eslint').Rule.RuleModule}
 */
export const importBoundary = ({ root, files = [], reason, allow, deny = [] }) => ({
  meta: {
    type: 'problem',
    docs: { description: `Keep ${root} inside its security boundary` },
    schema: [],
    messages: {
      refused: `'{{source}}' may not be imported here. ${reason}`,
      name: `'{{name}}' from '{{source}}' may not be imported here. ${reason}`,
      outside: `'{{source}}' points outside ${root}. ${reason}`,
      dynamic: `Import a fixed name here, so the boundary can be checked. ${reason}`,
    },
  },

  create(context) {
    /** @param {string} source */
    const staysInside = (source) => {
      const target = resolve(dirname(context.filename), source);
      if (files.some((file) => resolve(context.cwd, file) === target)) return true;
      const path = relative(resolve(context.cwd, root), target);
      return !path.startsWith('..') && !isAbsolute(path);
    };

    /** @param {string} source */
    const isRefused = (source) =>
      allow
        ? !Object.hasOwn(allow, source)
        : deny.some((name) => source === name || source.startsWith(`${name}/`));

    /** @param {string} source */
    const allowedNames = (source) => allow?.[source] ?? ANY_NAME;

    return {
      /** @param {import('eslint').Rule.Node} node */
      [MODULE_NAMES](node) {
        const source = node.type === 'Literal' ? node.value : undefined;

        if (typeof source !== 'string') {
          context.report({ node, messageId: 'dynamic' });
        } else if (source.startsWith('.')) {
          if (!staysInside(source)) {
            context.report({ node, messageId: 'outside', data: { source } });
          }
        } else if (isRefused(source)) {
          context.report({ node, messageId: 'refused', data: { source } });
        } else {
          const allowed = allowedNames(source);
          if (allowed === ANY_NAME) return;
          for (const name of importedNames(node).filter((name) => !allowed.includes(name))) {
            context.report({ node, messageId: 'name', data: { source, name } });
          }
        }
      },
    };
  },
});
