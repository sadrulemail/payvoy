/**
 * A small XML reader and writer for business documents. The reader knows no DTDs and no entities beyond the five
 * standard ones, so the usual attacks on XML imports (reading server files, "billion laughs") have nothing to work with.
 */
export interface XmlNode {
  /** Without its namespace prefix. */
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const MAX_DEPTH = 60;
const localName = (name: string) => name.slice(name.indexOf(':') + 1);

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
    if (code.startsWith('#')) {
      const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    }
    return ENTITIES[code] ?? whole;
  });
}

export class XmlError extends Error {}

export function readXml(source: string): XmlNode {
  const root: XmlNode = { name: '', attributes: {}, children: [], text: '' };
  const stack = [root];
  const token =
    /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!([A-Z]+)|<\/\s*([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/gy;
  let at = 0;
  for (let match = token.exec(source); match; match = token.exec(source)) {
    at = token.lastIndex;
    const [, cdata, declaration, closing, opening, attributes, empty, text] = match;
    const parent = stack[stack.length - 1]!;
    if (declaration) throw new XmlError('This file declares its own XML types, which is not accepted.');
    if (cdata !== undefined) parent.text += cdata;
    else if (text !== undefined) parent.text += decode(text);
    else if (closing !== undefined) {
      if (stack.length < 2 || localName(closing) !== parent.name)
        throw new XmlError('The XML is not well formed.');
      parent.text = parent.text.trim();
      stack.pop();
    } else if (opening !== undefined) {
      if (stack.length > MAX_DEPTH) throw new XmlError('The XML is nested too deeply.');
      const node: XmlNode = { name: localName(opening), attributes: {}, children: [], text: '' };
      for (const [, key, double, single] of (attributes ?? '').matchAll(
        /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
      )) {
        node.attributes[localName(key!)] = decode(double ?? single ?? '');
      }
      parent.children.push(node);
      if (!empty) stack.push(node);
    }
  }
  const [first] = root.children;
  if (at !== source.length || stack.length !== 1 || root.children.length !== 1 || !first) {
    throw new XmlError('The XML is not well formed.');
  }
  return first;
}

/** Follows a path of element names; the first match at every step. */
export function findXml(node: XmlNode | undefined, path: string): XmlNode | undefined {
  let current = node;
  for (const name of path.split('/')) current = current?.children.find((child) => child.name === name);
  return current;
}
export const allXml = (node: XmlNode | undefined, name: string): XmlNode[] =>
  node?.children.filter((child) => child.name === name) ?? [];
export const xmlText = (node: XmlNode | undefined, path: string): string | null =>
  findXml(node, path)?.text || null;

const escape = (text: string) =>
  text
    // Characters XML 1.0 cannot carry at all.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Text that is already XML. */
class XmlText {
  constructor(readonly value: string) {}
}
type Child = string | number | null | undefined | false | XmlText | readonly Child[];

const render = (child: Child): string => {
  if (child === null || child === undefined || child === false) return '';
  if (child instanceof XmlText) return child.value;
  return typeof child === 'object' ? child.map(render).join('') : escape(String(child));
};

/** `tag('cbc:ID', { schemeID: 'EM' }, 'x')`. Children that are null or false are left out. */
export function tag(name: string, ...rest: (Child | Record<string, string>)[]): XmlText {
  const [first] = rest;
  const hasAttributes =
    typeof first === 'object' && first !== null && !Array.isArray(first) && !(first instanceof XmlText);
  const head = Object.entries(hasAttributes ? (first as Record<string, string>) : {})
    .map(([key, value]) => ` ${key}="${escape(value)}"`)
    .join('');
  const body = render((hasAttributes ? rest.slice(1) : rest) as Child[]);
  return new XmlText(body === '' ? `<${name}${head}/>` : `<${name}${head}>${body}</${name}>`);
}

/** The finished file, with one element per line so that people and version control can read it. */
export function writeXml(root: XmlText): string {
  let depth = 0;
  const lines = root.value.replace(/></g, '>\n<').split('\n');
  const indented = lines.map((line) => {
    if (/^<\//.test(line)) depth -= 1;
    const out = '  '.repeat(Math.max(depth, 0)) + line;
    if (/^<[^/!?][^>]*[^/]>$/.test(line) || /^<[^/!?]>$/.test(line)) depth += 1;
    return out;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${indented.join('\n')}\n`;
}
