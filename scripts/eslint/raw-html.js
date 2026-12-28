// Blocks the ways to turn a string into live HTML. The content security policy blocks most of them
// again at run time.

const message = 'Kiwi never renders raw HTML. Use React elements.';

export const RAW_HTML = [
  { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message },
  { selector: "Property[key.name='dangerouslySetInnerHTML']", message },
  { selector: "JSXAttribute[name.name='srcDoc']", message },
  {
    selector:
      'MemberExpression[property.name=/^(innerHTML|outerHTML|srcdoc|insertAdjacentHTML|setHTMLUnsafe|parseHTMLUnsafe|createContextualFragment)$/]',
    message,
  },
  { selector: "MemberExpression[object.name='document'][property.name=/^write(ln)?$/]", message },
  { selector: "NewExpression[callee.name='DOMParser']", message },
];
