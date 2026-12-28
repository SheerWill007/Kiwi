import { dirname, isAbsolute, relative, resolve } from 'node:path';

/** Selects the part of every kind of import or export that names the other module. */
const MODULE_NAMES = [
  ':matches(ImportDeclaration, ImportExpression, ExportAllDeclaration, ExportNamedDeclaration) > *.source',
  'TSImportType Literal',
  'TSExternalModuleReference > *',
  "CallExpression[callee.name='require'] > *.arguments",
].join(', ');

/**
 * Makes a lint rule that limits what the files in one folder may import. Names built at run time are
 * refused, because nobody can check them.
 *
 * @param {object} options
 * @param {string} options.root Relative imports must stay inside this folder
 * @param {string} options.reason Shown in every error
 * @param {string[]} [options.allow] Every other import must be on this list
 * @param {string[]} [options.deny] No other import may be one of these packages
 * @returns {import('eslint').Rule.RuleModule}
 */
export const importBoundary = ({ root, reason, allow, deny = [] }) => ({
  meta: {
    type: 'problem',
    docs: { description: `Keep ${root} inside its security boundary` },
    schema: [],
    messages: {
      refused: `'{{source}}' may not be imported here. ${reason}`,
      outside: `'{{source}}' points outside ${root}. ${reason}`,
      dynamic: `Import a fixed name here, so the boundary can be checked. ${reason}`,
    },
  },

  create(context) {
    /** @param {string} source */
    const staysInside = (source) => {
      const target = resolve(dirname(context.filename), source);
      const path = relative(resolve(context.cwd, root), target);
      return !path.startsWith('..') && !isAbsolute(path);
    };

    /** @param {string} source */
    const isRefused = (source) =>
      allow
        ? !allow.includes(source)
        : deny.some((name) => source === name || source.startsWith(`${name}/`));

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
        }
      },
    };
  },
});
