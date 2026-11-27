import { createRequire } from "node:module";
import { buffer } from "node:stream/consumers";
import PDFDocument from "pdfkit";
import type { Config } from "../config/index.js";
import { JafError } from "../errors.js";
import type { CanonicalCV } from "./schema.js";

const require = createRequire(import.meta.url);
const regular = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf");
const bold = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf");
const bodyColor = "#202831";
const headingColor = "#23435a";

function collectUnsupported(
  doc: PDFKit.PDFDocument,
  font: string,
  lines: (string | undefined)[],
  unsupported: Set<string>,
) {
  doc.font(font);
  // PDFKit uses fontkit to load embedded fonts, but exposes no coverage API.
  const { _font } = doc as PDFKit.PDFDocument & {
    _font: { font: { hasGlyphForCodePoint(codePoint: number): boolean } };
  };
  for (const line of lines) {
    for (const character of line ?? "") {
      if (character === "\n" || character === "\r") continue;
      const codePoint = character.codePointAt(0) as number;
      if (!_font.font.hasGlyphForCodePoint(codePoint)) {
        const hex = codePoint.toString(16).toUpperCase().padStart(4, "0");
        unsupported.add(`${JSON.stringify(character)} (U+${hex})`);
      }
    }
  }
}

export async function renderCV(
  profile: Config["profile"],
  { headline, summary, sections }: Omit<CanonicalCV, "variants">,
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A4",
    margin: 48,
    font: regular,
    info: {
      Title: profile.identity.name,
      CreationDate: new Date(0),
      ModDate: new Date(0),
    },
  });
  doc.registerFont("Body", regular);
  doc.registerFont("Bold", bold);

  const location = [
    profile.location.city,
    profile.location.region,
    profile.location.country,
  ]
    .filter(Boolean)
    .join(", ");
  const contact = [
    profile.identity.email,
    profile.identity.phone,
    location,
  ].join("  |  ");
  const links = Object.values(profile.links);
  const entries = sections.flatMap((section) => section.entries);
  const unsupported = new Set<string>();
  collectUnsupported(
    doc,
    "Body",
    [
      headline,
      summary,
      contact,
      ...links,
      ...entries.flatMap(({ detail, dates, highlights }) => [
        detail,
        dates,
        ...highlights,
      ]),
    ],
    unsupported,
  );
  collectUnsupported(
    doc,
    "Bold",
    [
      profile.identity.name,
      ...sections.map(({ heading }) => heading),
      ...entries.map(({ title }) => title),
    ],
    unsupported,
  );
  if (unsupported.size) {
    throw new JafError(
      "INVALID_CONFIG",
      `The embedded CV fonts cannot render ${[...unsupported].join(", ")}.`,
    );
  }

  doc
    .fillColor(bodyColor)
    .font("Bold")
    .fontSize(25)
    .text(profile.identity.name);
  if (headline) {
    doc.fillColor(headingColor).font("Body").fontSize(13).text(headline);
  }
  doc
    .moveDown(0.45)
    .fillColor(bodyColor)
    .font("Body")
    .fontSize(10)
    .text(contact);
  for (const url of links) doc.text(url);
  if (summary) doc.moveDown(0.8).text(summary, { lineGap: 2 });

  for (const section of sections) {
    doc.font("Bold").fontSize(12);
    const headingHeight = doc.heightOfString(section.heading);
    const bottom = doc.page.height - doc.page.margins.bottom;
    if (doc.y + headingHeight + 42 > bottom) doc.addPage();
    else doc.moveDown(0.8);
    doc.fillColor(headingColor).text(section.heading);
    doc.moveDown(0.3);

    for (const entry of section.entries) {
      const detail = [entry.detail, entry.dates].filter(Boolean).join("  |  ");
      doc.font("Bold").fontSize(10.5);
      const titleHeight = doc.heightOfString(entry.title);
      if (
        doc.y +
          titleHeight +
          (detail ? 16 : 0) +
          (entry.highlights.length ? 18 : 0) >
        doc.page.height - doc.page.margins.bottom
      ) {
        doc.addPage();
      }
      doc.fillColor(bodyColor).text(entry.title);
      doc.font("Body").fontSize(10);
      if (detail) doc.text(detail);
      if (entry.highlights.length > 0) {
        doc.list(entry.highlights, {
          bulletIndent: 12,
          textIndent: 10,
          lineGap: 2,
        });
      }
      doc.moveDown(0.55);
    }
  }

  const result = buffer(doc);
  doc.end();
  return result;
}
