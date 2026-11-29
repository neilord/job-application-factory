import { SaxesParser } from "saxes";
import { JafError } from "../errors.js";

export interface XmlElement {
  name: string;
  text: string;
  children: XmlElement[];
}

export function invalidXml(source: URL): JafError {
  return new JafError("DISCOVERY", "Feed returned invalid or incomplete XML.", {
    url: source.href,
  });
}

export function parseXml(body: string, source: URL): XmlElement {
  const parser = new SaxesParser({ xmlns: true });
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  parser.on("doctype", () => {
    throw invalidXml(source);
  });
  parser.on("error", () => {
    throw invalidXml(source);
  });
  parser.on("opentag", ({ name, local, uri }) => {
    if (stack.length >= 64) throw invalidXml(source);
    const element = {
      name: uri === "https://teamtailor.com/locations" ? `tt:${local}` : name,
      text: "",
      children: [],
    };
    const parent = stack.at(-1);
    if (parent) parent.children.push(element);
    else root = element;
    stack.push(element);
  });
  const appendText = (value: string) => {
    const element = stack.at(-1);
    if (element) element.text += value;
  };
  parser.on("text", appendText);
  parser.on("cdata", appendText);
  parser.on("closetag", () => stack.pop());
  parser.write(body).close();
  if (!root) throw invalidXml(source);
  return root;
}

export function xmlChildren(element: XmlElement | undefined, name: string) {
  return element?.children.filter((child) => child.name === name) ?? [];
}

export function xmlChild(element: XmlElement | undefined, name: string) {
  return element?.children.find((child) => child.name === name);
}

export function xmlText(element: XmlElement | undefined, name: string) {
  return xmlChild(element, name)?.text.trim() || null;
}
